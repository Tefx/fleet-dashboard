const NS = 'http://www.w3.org/2000/svg';
const rails = [
  { key: 'local', title: 'Local', align: 'end' },
  { key: 'remote', title: 'Remote / Human', align: 'start' },
];
const edgeColors = {
  unread: 'var(--violet, var(--ram))', recent: 'var(--cpu)', quiet: 'var(--subtle, var(--muted))',
};

function svgElement(name, attributes = {}, text) {
  const node = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

function isStale(model) {
  return [model.lifecycle, model.db_status].some((status) => status === 'stale' || status === 'degraded');
}

export function hasCito(model) {
  return Boolean(model && (isStale(model) || rails.some(({ key }) => model.rails?.[key]?.length > 0) ||
    model.edges?.length > 0 || (model.signals ?? model.summary_lines)?.length > 0 || model.unread_count > 0));
}

function boundPeers(nodes, model, key) {
  const value = key != null ? model.panel_bindings?.[key] : undefined;
  const bindings = Array.isArray(value) ? value : value ? [value] : [];
  const bound = new Set();
  for (const { hub, listener_id, public_id } of bindings) {
    for (const id of [listener_id, public_id]) {
      if (id == null) continue;
      const scoped = JSON.stringify(['listener', hub, id]);
      const peer = nodes.find((node) => node.id === scoped) ??
        nodes.find((node) => node.id === id && (node.hub == null || node.hub === hub));
      if (peer) { bound.add(peer.id); break; }
    }
  }
  return bound;
}

function ranks(nodes) {
  return new Map(nodes.map(({ id }, index) => [id, index]));
}

// Keep the producer's order on ties. A bounded barycenter sweep may improve
// it (especially for legacy models), but never increases weighted crossings.
function orderRails(local, remote, links) {
  const localIds = ranks(local);
  const crossRail = links.filter(({ from, to }) => localIds.has(from) !== localIds.has(to)).map((link) =>
    localIds.has(link.from) ? link : { ...link, from: link.to, to: link.from });
  if (crossRail.length < 2) return [local, remote];

  function crossings(left, right) {
    const a = ranks(left), b = ranks(right);
    let score = 0;
    for (const [i, edge] of crossRail.entries()) {
      for (let j = i + 1; j < crossRail.length; j++) {
        const peer = crossRail[j];
        if ((a.get(edge.from) - a.get(peer.from)) * (b.get(edge.to) - b.get(peer.to)) < 0) {
          score += edge.weight * peer.weight;
        }
      }
    }
    return score;
  }

  function sweep(nodes, opposite, endpoint, peer) {
    const fixed = ranks(opposite);
    const votes = new Map(nodes.map(({ id }) => [id, { sum: 0, weight: 0 }]));
    for (const link of crossRail) {
      const vote = votes.get(link[endpoint]);
      vote.sum += fixed.get(link[peer]) * link.weight;
      vote.weight += link.weight;
    }
    const barycenters = nodes.map((node, i) => {
      const { sum, weight } = votes.get(node.id);
      return { node, rank: weight ? sum / weight : i };
    });
    return barycenters.sort((a, b) => a.rank - b.rank).map(({ node }) => node);
  }

  let best = [local, remote];
  let score = crossings(...best);
  let left = local, right = remote;
  for (let i = 0; i < 4 && score > 0; i++) {
    if (i % 2 === 0) right = sweep(right, left, 'to', 'from');
    else left = sweep(left, right, 'from', 'to');
    const candidate = crossings(left, right);
    if (candidate < score) {
      best = [left, right];
      score = candidate;
    }
  }
  return best;
}

function arrow(point, control, color) {
  const length = Math.hypot(point.x - control.x, point.y - control.y);
  const dx = (point.x - control.x) / length, dy = (point.y - control.y) / length;
  const tipX = point.x - 9 * dx, tipY = point.y - 9 * dy;
  const baseX = tipX - 8 * dx, baseY = tipY - 8 * dy;
  const head = svgElement('polygon', { class: 'edge-marker',
    points: `${tipX},${tipY} ${baseX - 4 * dy},${baseY + 4 * dx} ${baseX + 4 * dy},${baseY - 4 * dx}` });
  head.style.fill = color;
  return head;
}

function formatAge(ts, now) {
  const time = typeof ts === 'number' ? ts : Date.parse(ts);
  if (!Number.isFinite(time)) return 'Age unknown';
  const seconds = Math.max(0, Math.floor((now - time) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

function signalLines(model, labels, limit) {
  if (model.signals == null) {
    return (model.summary_lines ?? []).slice(0, limit).map((line, i) => {
      const from = labels.get(line.from), to = labels.get(line.to);
      const unread = i === 0 && model.unread_count ? `${model.unread_count} unread · ` : '';
      return `${unread}${line.direction === 'inbound' ? 'Incoming' : 'Outgoing'}${from && to ? ` · ${from} → ${to}` : ''}${line.text ? ` · ${line.text}` : ''}`;
    });
  }
  const signals = model.signals.slice(0, 30);
  const now = model.now_ms ?? Date.now();
  const visible = limit === 2 && signals.length > 1 ?
    [signals[0], signals.find((signal, i) => i > 0 && signal.unread) ?? signals[1]] : signals.slice(0, limit);
  return visible.map((signal) => {
    const from = signal.from_label || labels.get(signal.from) || 'Unattributed';
    const to = signal.to_label || labels.get(signal.to) || 'Unattributed';
    const status = signal.unread ? 'Unread' : signal.acknowledged ? 'Ack' : 'Sent';
    return `${from} ╌●▶ ${to} · ${status} · ${formatAge(signal.ts, now)}${signal.text ? ` · ${signal.text}` : ''}`;
  });
}

function connector(a, b, bend) {
  const sameRail = a.x === b.x;
  const offset = a.key === 'local' ? bend : -bend;
  const c1 = { x: sameRail ? a.x + offset : a.x + (b.x - a.x) * 0.4, y: a.y };
  const c2 = { x: sameRail ? b.x + offset : b.x + (a.x - b.x) * 0.4, y: b.y };
  if (a === b) {
    // Self-routes loop instead of retracing the same segment.
    c1.y -= 18;
    c2.y += 18;
  }
  return { c1, c2, d: `M ${a.x} ${a.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${b.x} ${b.y}` };
}

function badgePosition(a, b, c1, c2, width, height, placed, [left, right], top, bottom) {
  const point = (t) => {
    const s = 1 - t;
    const at = (axis) => s ** 3 * a[axis] + 3 * s ** 2 * t * c1[axis] + 3 * s * t ** 2 * c2[axis] + t ** 3 * b[axis];
    return { x: at('x'), y: at('y') };
  };
  const pitch = height + 2;
  const fits = ({ x, y }) => placed.every((badge) => Math.abs(x - badge.x) >= (width + badge.width) / 2 + 2 ||
    y <= badge.y - pitch || y >= badge.y + pitch);
  const inChannel = ({ x }) => x - width / 2 >= left && x + width / 2 <= right;
  const anchor = point(0.5);
  for (const t of [0.5, 0.35, 0.65, 0.25, 0.75, 0.15, 0.85]) {
    const center = point(t);
    if (inChannel(center) && fits(center)) return center;
  }
  // Parallel routes and self-loops can exhaust their on-curve positions.
  // Use a leader to a free lane; add space below the rails if necessary.
  const mid = (left + right) / 2;
  const inset = width / 2 + 4;
  const start = left + inset, end = right - inset;
  const lanes = [mid, start, end, (mid + start) / 2, (mid + end) / 2].filter((x) => inChannel({ x }));
  const minY = top + height / 2, maxY = bottom - height / 2;
  // In each lane a free interval starts or ends at a bound or alongside an existing badge.
  const rows = [Math.max(minY, Math.min(maxY, anchor.y)), minY, maxY,
    ...placed.flatMap(({ y }) => [y - pitch, y + pitch])]
    .filter((y) => y >= minY && y <= maxY)
    .sort((a, b) => Math.abs(a - anchor.y) - Math.abs(b - anchor.y));
  for (const y of rows) for (const x of lanes) {
    const center = { x, y, anchor };
    if (fits(center)) return center;
  }
  return { x: mid, y: Math.max(bottom + height / 2 + 2, ...placed.map(({ y }) => y + pitch)), anchor };
}

function fitLabel(node, width) {
  const label = node.textContent;
  if (node.getComputedTextLength() <= width) return;
  const chars = Array.from(label);
  let low = 0, high = chars.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    node.textContent = `${chars.slice(0, mid).join('')}…`;
    if (node.getComputedTextLength() <= width) low = mid;
    else high = mid - 1;
  }
  node.textContent = `${chars.slice(0, low).join('')}…`;
}

export function renderCito(container, model, degraded, reducedMotion, options = {}) {
  const compact = options.compact === true;
  // Until the app passes full explicitly, its non-TV caller is the standalone Cito tab.
  const full = options.full ?? (options.tv === false && !compact);
  const stale = degraded || isStale(model) || [model.lifecycle, model.db_status].includes('offline') ||
    (model.lifecycle !== 'running' && model.source !== 'osc_only');
  const paused = stale || reducedMotion || options.galleryDim === true;
  const live = !paused && model.lifecycle === 'running';
  const graphWidth = Number.isFinite(options.width) ? Math.max(360, Math.min(760, Math.round(options.width))) : (options.narrow ? 380 : 760);
  const shortDock = !options.full && !options.tv && Number.isFinite(options.width) && graphWidth < 760;
  const cap = compact || shortDock ? 4 : 6;
  const firstRow = shortDock ? 38 : 43;
  const rowPitch = shortDock ? 27 : 32;
  const allRails = rails.map(({ key }) => model.rails?.[key] ?? []);
  const [local, remote] = allRails.map((rail) => rail.slice(0, cap));
  const nodes = local.concat(remote);
  const labels = new Map(allRails.flat().map(({ id, label }) => [id, label || 'Peer']));
  const visible = new Set(nodes.map(({ id }) => id));
  const activeRoutes = new Set();
  const edges = model.edges ?? [];
  for (const { from, to, recent, unread, unread_count } of edges) {
    if (recent || unread || unread_count > 0) { activeRoutes.add(from); activeRoutes.add(to); }
  }
  const quietOverflow = allRails.reduce((total, rail) => total +
    rail.slice(cap).filter(({ id }) => !activeRoutes.has(id)).length, 0);
  const bound = boundPeers(nodes, model, options.selectedPanelKey);
  const links = edges.filter(({ from, to }) => visible.has(from) && visible.has(to)).slice(0, 12).map((link) => {
    const unread = link.unread_count > 0 ? link.unread_count : Number(link.unread === true);
    const tone = unread ? 'unread' : link.recent ? 'recent' : 'quiet';
    const focused = bound.has(link.from) || bound.has(link.to);
    return { ...link, unread, tone, focused, weight: 1 + (unread ? 4 : 0) + (focused ? 8 : 0) };
  });
  const channelWidth = Math.round(Math.max(108, Math.min(208, graphWidth * 0.275)));
  const leftX = Math.round((graphWidth - channelWidth) / 2);
  const rightX = leftX + channelWidth;
  const leftLabelX = leftX - 10, rightLabelX = rightX + 10;
  const labelBudget = Math.max(96, leftX - 24);
  const bend = Math.round(channelWidth * 0.163);
  const graphRails = rails.map((rail, i) => ({ ...rail, x: i ? rightX : leftX, labelX: i ? rightLabelX : leftLabelX }));
  const positions = new Map();
  // The producer that supplies both rich fields already orders its rails.
  const ordered = model.signals != null && model.panel_bindings != null ? [local, remote] : orderRails(local, remote, links);
  ordered.forEach((rail, index) => rail.forEach(({ id }, i) => {
    positions.set(id, { ...graphRails[index], y: firstRow + rowPitch * i });
  }));

  const fragment = document.createDocumentFragment();
  const peerLabels = [];
  const header = document.createElement('div');
  header.className = 'section-head cito-head cito-header';
  const title = document.createElement('h2');
  title.textContent = `◈ CITO MESH · ${labels.size} active · ●${model.unread_count ?? 0} unread`;
  header.append(title);
  if (stale) {
    const badge = document.createElement('span');
    badge.className = 'badge cito-status';
    badge.textContent = 'STALE';
    header.append(badge);
  }
  let expand;
  if (typeof options.onExpand === 'function') {
    expand = document.createElement('button');
    expand.className = 'cito-expand';
    expand.type = 'button';
    expand.textContent = 'Expand';
    expand.addEventListener('click', () => options.onExpand());
    header.append(expand);
  }
  fragment.append(header);
  let svg;
  if (positions.size) {
    const bottom = firstRow + (Math.max(local.length, remote.length) - 1) * rowPitch + 17;
    const channel = [leftX, rightX];
    const badgeHeight = graphWidth < 460 ? 20 : 28;
    const fontSize = options.tv && graphWidth >= 760 ? 15 : 13;
    svg = svgElement('svg', { role: 'img', 'aria-label': 'Cito topology: local and remote peers',
      'font-size': fontSize, class: `topology${stale ? ' stale' : ''}` });
    for (const [i, { x, labelX, align, title }] of graphRails.entries()) {
      const count = ordered[i].length;
      if (count > 0) svg.append(svgElement('line', { x1: x, y1: 26, x2: x,
        y2: firstRow + (count - 1) * rowPitch, class: 'rail' }));
      svg.append(svgElement('text', { x: labelX, y: 20, 'text-anchor': align }, title));
    }
    let particles = 0;
    const badges = [];
    const leaders = [];
    const placed = [];
    for (const { from, to, tone, unread, focused, bidirectional } of links.sort((a, b) => Number(a.focused) - Number(b.focused))) {
      const a = positions.get(from), b = positions.get(to);
      const { c1, c2, d } = connector(a, b, bend);
      const color = edgeColors[tone];
      const edge = svgElement('path', { d, fill: 'none', 'stroke-width': 2,
        class: `edge ${tone}${focused ? ' focused' : ''}${bidirectional ? ' bidirectional' : ''}` });
      edge.style.stroke = color;
      if (focused) edge.style.strokeWidth = '4';
      if (paused) edge.setAttribute('stroke-dasharray', '6 5');
      svg.append(svgElement('path', { d, class: 'edge-underlay', fill: 'none', stroke: 'var(--ground)',
        'stroke-width': 5 }), edge, arrow(b, c2, color));
      if (bidirectional && a !== b) svg.append(arrow(a, c1, color));
      if (unread) {
        const label = `●${unread}`;
        const width = 8 + (graphWidth < 460 ? 8 : 15) * label.length;
        const { x, y, anchor } = badgePosition(a, b, c1, c2, width, badgeHeight, placed, channel, firstRow - 14, bottom);
        placed.push({ x, y, width });
        if (anchor) {
          const leader = svgElement('line', { x1: anchor.x, y1: anchor.y, x2: x, y2: y, 'stroke-dasharray': '2 2' });
          leader.style.stroke = color;
          leaders.push(leader);
        }
        const badge = svgElement('g', { class: 'edge-unread-badge' });
        const rect = svgElement('rect', { x: x - width / 2, y: y - badgeHeight / 2, width, height: badgeHeight, rx: 9999 });
        rect.style.fill = 'var(--ground)';
        rect.style.stroke = color;
        const text = svgElement('text', { x, y, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, label);
        text.style.fill = color;
        badge.append(rect, text);
        badges.push(badge);
      }
      if (live && tone === 'recent' && particles < 6) {
        const circle = svgElement('circle', { r: 3, class: 'packet' });
        circle.style.fill = color;
        circle.append(svgElement('animateMotion', { path: d, dur: '3s', begin: `${particles++ * -0.45}s`, repeatCount: 'indefinite' }));
        svg.append(circle);
      }
    }
    const graphBottom = Math.max(bottom, ...placed.map(({ y }) => y + badgeHeight / 2 + 2));
    if (quietOverflow) svg.append(svgElement('text', { x: graphWidth / 2, y: graphBottom + 13, 'text-anchor': 'middle',
      class: 'quiet-overflow' }, `[+${quietOverflow} quiet]`));
    svg.setAttribute('viewBox', `0 0 ${graphWidth} ${graphBottom + (quietOverflow ? 20 : 0)}`);
    svg.append(...leaders, ...badges);
    for (const [id, { x, y, labelX, align }] of positions) {
      const label = labels.get(id);
      const group = svgElement('g');
      const name = svgElement('text', { x: labelX, y, 'text-anchor': align,
        'dominant-baseline': 'central' }, label);
      const peer = svgElement('circle', { cx: x, cy: y, r: bound.has(id) ? 7 : 5, class: 'peer' });
      if (bound.has(id)) peer.style.fill = 'var(--focus, #a3dfff)';
      group.append(svgElement('title', {}, label), peer, name);
      svg.append(group);
      peerLabels.push(name);
    }
    fragment.append(svg);
  }

  const previousFeed = container.querySelector?.('.signal-feed');
  const scroll = previousFeed?.scrollTop ?? 0;
  const active = document.activeElement;
  const restoreExpand = expand && active === container.querySelector?.('.cito-expand');
  const lines = signalLines(model, labels, full ? 30 : compact ? 1 : 2);
  const feed = document.createElement('ul');
  feed.className = full && lines.length ? 'cito-signals signal-feed' : 'cito-signals';
  feed.setAttribute('aria-label', 'Recent Cito signals');
  if (full && lines.length) {
    feed.tabIndex = 0;
    feed.style.maxHeight = '16rem';
    feed.style.overflowY = 'auto';
  }
  for (const text of lines.length ? lines : [model.unread_count ? `${model.unread_count} unread` : 'No recent signals']) {
    const summary = document.createElement('li');
    summary.className = lines.length ? 'signal' : 'signal muted';
    summary.textContent = summary.title = text;
    if (full) {
      summary.style.whiteSpace = 'normal';
      summary.style.overflowWrap = 'anywhere';
    }
    feed.append(summary);
  }
  fragment.append(feed);
  container.textContent = '';
  container.append(fragment);
  const fitted = !svg || (!options.collapsed && svg.getBoundingClientRect().width > 0);
  if (fitted) for (const name of peerLabels) fitLabel(name, labelBudget);
  if (restoreExpand) expand.focus({ preventScroll: true });
  if (full && lines.length) {
    if (previousFeed && active === previousFeed) feed.focus({ preventScroll: true });
    feed.scrollTop = scroll;
  }
  return fitted;
}
