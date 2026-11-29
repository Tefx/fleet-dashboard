import { renderMarkdownInline, stripMarkdown } from './markdown-inline.mjs';

const NS = 'http://www.w3.org/2000/svg';
const ROUTE_LIMIT = 12;
const rails = [
  { key: 'local', title: 'Local', align: 'end' },
  { key: 'remote', title: 'Remote / Human', align: 'start' },
];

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

// Normalize legacy single bindings and current binding lists for both the graph and the app.
export function normalizePanelBindings(model, panelKey) {
  const bindings = model?.panel_bindings;
  if (panelKey == null || bindings == null || !Object.prototype.hasOwnProperty.call(bindings, panelKey)) return [];
  const value = bindings[panelKey];
  return (Array.isArray(value) ? value : [value])
    .filter((row) => row != null && typeof row === 'object' && !Array.isArray(row));
}

function boundPeers(nodes, bindings) {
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

function arrow(point, control, tone) {
  const length = Math.hypot(point.x - control.x, point.y - control.y);
  const dx = (point.x - control.x) / length, dy = (point.y - control.y) / length;
  const tipX = point.x - 9 * dx, tipY = point.y - 9 * dy;
  const baseX = tipX - 8 * dx, baseY = tipY - 8 * dy;
  return svgElement('polygon', { class: `edge-marker ${tone}`,
    points: `${tipX},${tipY} ${baseX - 4 * dy},${baseY + 4 * dx} ${baseX + 4 * dy},${baseY - 4 * dx}` });
}

function formatAge(time, now) {
  if (!Number.isFinite(time)) return 'Age unknown';
  const seconds = Math.max(0, Math.floor((now - time) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

export function updateCitoAges(container, nowMs = Date.now()) {
  for (const age of container.querySelectorAll('.cito-age[data-ts]')) {
    const text = formatAge(Number(age.getAttribute('data-ts')), nowMs);
    if (age.textContent === text) continue;
    age.textContent = text;
    const prefix = age.previousSibling.textContent;
    const preview = age.nextElementSibling?.textContent.trim();
    age.parentNode.title = prefix + text + (preview ? ` · ${preview}` : '');
  }
}

function signalLines(model, labels, limit) {
  if (model.signals == null) {
    return (model.summary_lines ?? []).slice(0, limit).map((line, i) => {
      const from = labels.get(line.from), to = labels.get(line.to);
      const unread = i === 0 && model.unread_count ? `${model.unread_count} unread · ` : '';
      return { prefix: `${unread}${line.direction === 'inbound' ? 'Incoming' : 'Outgoing'}${from && to ? ' · ' : ''}`,
        route: from && to ? [from, ' → ', to] : undefined, preview: line.text };
    });
  }
  const signals = model.signals.slice(0, 30);
  const visible = limit === 2 && signals.length > 1 ?
    [signals[0], signals.find((signal, i) => i > 0 && signal.unread) ?? signals[1]] : signals.slice(0, limit);
  return visible.map((signal) => {
    const from = signal.from_label || labels.get(signal.from) || 'Unattributed';
    const to = signal.to_label || labels.get(signal.to) || 'Unattributed';
    const status = signal.unread ? 'Unread' : signal.acknowledged ? 'Ack' : 'Sent';
    return { route: [from, ' ╌●▶ ', to], suffix: ` · ${status} · `, preview: signal.text,
      time: typeof signal.ts === 'number' ? signal.ts : Date.parse(signal.ts) };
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

function badgePosition(a, b, c1, c2, width, height, placed, [left, right], top, bottom, grid) {
  const point = (t) => {
    const s = 1 - t;
    const at = (axis) => s ** 3 * a[axis] + 3 * s ** 2 * t * c1[axis] + 3 * s * t ** 2 * c2[axis] + t ** 3 * b[axis];
    return { x: at('x'), y: at('y') };
  };
  const pitch = height + 2;
  const fits = ({ x, y }) => placed.every((badge) => Math.abs(x - badge.x) >= (width + badge.width) / 2 + 2 ||
    y <= badge.y - pitch || y >= badge.y + pitch);
  const minY = top + height / 2, maxY = bottom - height / 2;
  const inChannel = ({ x }) => x - width / 2 >= left && x + width / 2 <= right;
  const anchor = point(0.5);
  for (const t of grid ? [] : [0.5, 0.35, 0.65, 0.25, 0.75, 0.15, 0.85]) {
    const center = point(t);
    if (center.y >= minY && center.y <= maxY && inChannel(center) && fits(center)) return center;
  }
  // Parallel routes can exhaust on-curve positions. Use a leader in the
  // channel if one fits, but never enlarge the viewBox to fit a badge.
  const lanes = grid ? [] : [(left + right) / 2];
  for (let x = left + width / 2; x + width / 2 <= right; x += width + 2) lanes.push(x);
  lanes.sort((x, y) => Math.abs(x - anchor.x) - Math.abs(y - anchor.x));
  // Dense groups use fixed rows so an early badge cannot straddle two slots.
  const rows = [];
  if (grid) {
    for (let y = minY; y <= maxY; y += pitch) rows.push(y);
  } else {
    rows.push(Math.max(minY, Math.min(maxY, anchor.y)), minY, maxY);
    for (const { y } of placed) rows.push(y - pitch, y + pitch);
  }
  rows.sort((a, b) => Math.abs(a - anchor.y) - Math.abs(b - anchor.y));
  for (const y of rows) for (const x of lanes) {
    const center = { x, y, anchor };
    if (y >= minY && y <= maxY && inChannel(center) && fits(center)) return center;
  }
  return null;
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
  const measured = Number.isFinite(options.width);
  const graphWidth = measured ? Math.max(360, Math.min(1800, Math.floor(options.width))) : (options.narrow ? 380 : 760);
  const large = graphWidth >= 1100;
  const shortDock = compact || (!full && !options.tv && measured && graphWidth < 760);
  const cap = shortDock ? 4 : 6;
  const headerY = large ? 25 : shortDock ? 13 : 20;
  const firstRow = large ? 48 : shortDock ? 27 : 43;
  const rowPitch = large ? 42 : shortDock ? 16 : 32;
  const allRails = rails.map(({ key }) => model.rails?.[key] ?? []);
  const nodes = allRails.flat();
  const labels = new Map(nodes.map(({ id, label }) => [id, label || 'Peer']));
  const focused = boundPeers(nodes, normalizePanelBindings(model, options.selectedPanelKey));
  const bound = boundPeers(nodes, Object.keys(model.panel_bindings ?? {}).flatMap((key) => normalizePanelBindings(model, key)));
  const peerActivity = new Map();
  const edges = (model.edges ?? []).map((link) => {
    const { from, to } = link;
    const unread = link.unread_count > 0 ? link.unread_count : Number(link.unread === true);
    const activity = unread ? 2 : link.recent ? 1 : 0;
    for (const id of [from, to]) peerActivity.set(id, Math.max(peerActivity.get(id) ?? 0, activity));
    const isFocused = focused.has(from) || focused.has(to);
    return { ...link, unread, activity, tone: unread ? 'unread' : activity ? 'recent' : 'quiet', focused: isFocused };
  });
  const priority = ({ id }) => focused.has(id) ? 4 : peerActivity.get(id) === 2 ? 3 :
    peerActivity.get(id) === 1 ? 2 : bound.has(id) ? 1 : 0;
  // Select by priority, then project back onto the producer's spatial order.
  const visible = new Set(allRails.flatMap((rail) => [...rail].sort((a, b) => priority(b) - priority(a))
    .slice(0, cap).map(({ id }) => id)));
  const ordered = allRails.map((rail) => rail.filter(({ id }) => visible.has(id)));
  const links = edges.filter(({ from, to }) => visible.has(from) && visible.has(to))
    .sort((a, b) => b.activity - a.activity || Number(b.focused) - Number(a.focused)).slice(0, ROUTE_LIMIT);
  const drawnActive = links.filter(({ activity }) => activity > 0).length;
  const drawnUnread = links.filter(({ unread }) => unread > 0).length;
  const activeOverflow = edges.filter(({ activity }) => activity > 0).length - drawnActive;
  const quietOverflow = nodes.filter(({ id }) => !visible.has(id) && !peerActivity.get(id)).length;
  const overflow = [activeOverflow ? `+${activeOverflow} active/unread` : '', quietOverflow ? `+${quietOverflow} quiet` : '']
    .filter(Boolean).join(' · ');
  const channelWidth = Math.round(Math.max(108, Math.min(large ? 495 : 208, graphWidth * 0.275)));
  const leftX = Math.round((graphWidth - channelWidth) / 2);
  const rightX = leftX + channelWidth;
  const labelOffset = large ? 15 : 10;
  const leftLabelX = leftX - labelOffset, rightLabelX = rightX + labelOffset;
  const labelBudget = leftX - labelOffset - 14;
  const bend = Math.round(channelWidth * 0.163);
  const graphRails = rails.map((rail, i) => ({ ...rail, x: i ? rightX : leftX, labelX: i ? rightLabelX : leftLabelX }));
  const positions = new Map();
  ordered.forEach((rail, index) => rail.forEach(({ id }, i) => {
    positions.set(id, { ...graphRails[index], y: firstRow + rowPitch * i });
  }));

  const fragment = document.createDocumentFragment();
  const peerLabels = [];
  const header = document.createElement('div');
  header.className = 'section-head cito-head';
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
  let graphHeight;
  if (positions.size) {
    const bottom = Math.max(shortDock && drawnUnread ? 84 : 0,
      firstRow + (Math.max(...ordered.map(({ length }) => length)) - 1) * rowPitch + (large ? 24 : shortDock ? 9 : 17));
    const footerHeight = overflow ? (large ? 30 : shortDock ? 16 : 20) : 0;
    const channel = [leftX, rightX];
    const badgeHeight = large ? 30 : shortDock ? 16 : 22;
    const aria = `Cito topology: ${ordered[0].length} local and ${ordered[1].length} remote / human peers; ` +
      `${drawnActive} active routes, ${drawnUnread} unread routes shown` +
      (activeOverflow ? `; ${activeOverflow} active/unread routes omitted` : '') +
      (quietOverflow ? `; ${quietOverflow} quiet peers omitted` : '');
    graphHeight = bottom + footerHeight;
    svg = svgElement('svg', { role: 'img', 'aria-label': aria,
      viewBox: `0 0 ${graphWidth} ${graphHeight}`, class: `topology${stale ? ' stale' : ''}` });
    for (const [i, { x, labelX, align, title }] of graphRails.entries()) {
      const count = ordered[i].length;
      if (count > 0) svg.append(svgElement('line', { x1: x, y1: headerY + 4, x2: x,
        y2: firstRow + (count - 1) * rowPitch, class: 'rail' }));
      svg.append(svgElement('text', { x: labelX, y: headerY, 'text-anchor': align, class: 'rail-label' }, title));
    }
    let particles = 0;
    const badges = [];
    const leaders = [];
    const placed = [];
    for (const { from, to, tone, unread, focused, bidirectional } of links.sort((a, b) => Number(a.focused) - Number(b.focused))) {
      const a = positions.get(from), b = positions.get(to);
      const { c1, c2, d } = connector(a, b, bend);
      const edge = svgElement('path', { d,
        class: `edge ${tone}${focused ? ' focused' : ''}${bidirectional ? ' bidirectional' : ''}` });
      if (paused) edge.setAttribute('stroke-dasharray', '6 5');
      svg.append(svgElement('path', { d, class: 'edge-underlay' }), edge, arrow(b, c2, tone));
      if (bidirectional && a !== b) svg.append(arrow(a, c1, tone));
      if (unread) {
        const label = `●${unread}`;
        const width = 8 + (large ? 16 : options.tv ? 10 : 8) * label.length;
        const position = badgePosition(a, b, c1, c2, width, badgeHeight, placed, channel,
          shortDock ? headerY + 1 : headerY + 4, bottom, shortDock || drawnUnread > 3);
        edge.append(svgElement('title', {}, `${labels.get(from)} → ${labels.get(to)} · ${unread} unread`));
        if (position) {
          const { x, y, anchor } = position;
          placed.push({ x, y, width });
          if (anchor) leaders.push(svgElement('line', { class: 'badge-leader', x1: anchor.x, y1: anchor.y,
            x2: x, y2: y, 'stroke-dasharray': '2 2' }));
          const badge = svgElement('g', { class: 'edge-unread-badge' });
          badge.append(svgElement('rect', { x: x - width / 2, y: y - badgeHeight / 2, width, height: badgeHeight, rx: 9999 }),
            svgElement('text', { x, y, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, label));
          badges.push(badge);
        }
      }
      if (live && tone === 'recent' && particles < 6) {
        const circle = svgElement('circle', { r: 3, class: 'packet' });
        circle.append(svgElement('animateMotion', { path: d, dur: '3s', begin: `${particles++ * -0.45}s`, repeatCount: 'indefinite' }));
        svg.append(circle);
      }
    }
    if (overflow) svg.append(svgElement('text', { x: graphWidth / 2, y: bottom + footerHeight / 2,
      'text-anchor': 'middle', 'dominant-baseline': 'central', class: 'topology-overflow' }, `[${overflow}]`));
    svg.append(...leaders, ...badges);
    for (const [id, { x, y, labelX, align }] of positions) {
      const label = labels.get(id);
      const group = svgElement('g');
      const name = svgElement('text', { x: labelX, y, 'text-anchor': align,
        'dominant-baseline': 'central' }, label);
      const peer = svgElement('circle', { cx: x, cy: y, r: focused.has(id) ? 7 : 5,
        class: focused.has(id) ? 'peer focused' : 'peer' });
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
  if (full && lines.length) feed.tabIndex = 0;
  const now = model.now_ms ?? Date.now();
  const fallback = { prefix: model.unread_count ? `${model.unread_count} unread` : 'No recent signals' };
  const handle = (text) => {
    const node = document.createElement('span');
    node.className = 'peer-handle';
    node.textContent = text;
    return node;
  };
  for (const { prefix, route, suffix, time, preview } of lines.length ? lines : [fallback]) {
    const summary = document.createElement('li');
    summary.className = lines.length ? 'signal' : 'signal muted';
    const heading = document.createElement('span');
    if (prefix) heading.append(document.createTextNode(prefix));
    if (route) {
      const [from, arrow, to] = route;
      heading.append(handle(from), document.createTextNode(arrow), handle(to));
    }
    if (suffix) heading.append(document.createTextNode(suffix));
    summary.append(heading);
    let title = heading.textContent;
    if (time !== undefined) {
      const age = document.createElement('span');
      age.className = 'cito-age mono';
      if (Number.isFinite(time)) age.setAttribute('data-ts', time);
      age.textContent = formatAge(time, now);
      title += age.textContent;
      summary.append(age);
    }
    const plain = stripMarkdown(preview);
    if (plain) {
      const prose = document.createElement('span');
      prose.append(renderMarkdownInline(preview));
      summary.append(document.createTextNode(' · '), prose);
      title += ` · ${plain}`;
    }
    summary.title = title;
    feed.append(summary);
  }
  fragment.append(feed);
  container.textContent = '';
  container.append(fragment);
  const svgWidth = svg && !options.collapsed ? Math.floor(svg.getBoundingClientRect().width) : 0;
  if (svgWidth > 0) {
    // A compact dock's scrollbar can narrow the SVG after insertion. Spend the
    // side gutters rather than scaling the 12px rail headers down with it.
    const crop = shortDock ? Math.min(20, Math.max(0, graphWidth - svgWidth)) : 0;
    if (crop) svg.setAttribute('viewBox', `${crop / 2} 0 ${graphWidth - crop} ${graphHeight}`);
    for (const name of peerLabels) fitLabel(name, labelBudget);
  }
  if (restoreExpand) expand.focus({ preventScroll: true });
  if (full && lines.length) {
    if (previousFeed && active === previousFeed) feed.focus({ preventScroll: true });
    feed.scrollTop = scroll;
  }
  return !svg || svgWidth > 0;
}
