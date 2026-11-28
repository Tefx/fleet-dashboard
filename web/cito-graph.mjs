const NS = 'http://www.w3.org/2000/svg';
const rails = ['local', 'remote'];
const edgeColors = {
  unread: 'var(--ram, #c8b5ff)', recent: 'var(--cpu, #6cdffa)', quiet: 'var(--muted, #8c9bad)',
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
  return Boolean(model && (isStale(model) || rails.some((rail) => model.rails?.[rail]?.length > 0) ||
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

function signalLines(model, labels, tv) {
  if (model.signals == null) {
    return (model.summary_lines ?? []).slice(0, tv ? 2 : 30).map((line, i) => {
      const from = labels.get(line.from), to = labels.get(line.to);
      const unread = i === 0 && model.unread_count ? `${model.unread_count} unread · ` : '';
      return `${unread}${line.direction === 'inbound' ? 'Incoming' : 'Outgoing'}${from && to ? ` · ${from} → ${to}` : ''}${line.text ? ` · ${line.text}` : ''}`;
    });
  }
  const signals = model.signals.slice(0, 30);
  const now = model.now_ms ?? Date.now();
  const visible = tv && signals.length > 1 ?
    [signals[0], signals.find((signal, i) => i > 0 && signal.unread) ?? signals[1]] : signals;
  return visible.map((signal) => {
    const from = signal.from_label || labels.get(signal.from) || 'Unattributed';
    const to = signal.to_label || labels.get(signal.to) || 'Unattributed';
    const status = signal.unread ? 'Unread' : signal.acknowledged ? 'Ack' : 'Sent';
    return `${from} → ${to} · ${status} · ${formatAge(signal.ts, now)}${signal.text ? ` · ${signal.text}` : ''}`;
  });
}

export function renderCito(container, model, degraded, reducedMotion, options = {}) {
  // The legacy app passes four arguments in both layouts.
  const tv = options.tv ?? Boolean(container.closest?.('.tv'));
  const stale = degraded || isStale(model) || [model.lifecycle, model.db_status].includes('offline') ||
    (model.lifecycle !== 'running' && model.source !== 'osc_only');
  const live = !stale && !reducedMotion && model.lifecycle === 'running';
  const [local, remote] = rails.map((rail) => (model.rails?.[rail] ?? []).slice(0, 6));
  const nodes = local.concat(remote);
  const labels = new Map(nodes.map(({ id, label }) => [id, label || 'Peer']));
  const bound = boundPeers(nodes, model, options.selectedPanelKey);
  const links = (model.edges ?? []).filter(({ from, to }) => labels.has(from) && labels.has(to)).slice(0, 12).map((link) => {
    const unread = link.unread_count > 0 ? link.unread_count : Number(link.unread === true);
    const tone = unread ? 'unread' : link.recent ? 'recent' : 'quiet';
    const focused = bound.has(link.from) || bound.has(link.to);
    return { ...link, unread, tone, focused, weight: 1 + (unread ? 4 : 0) + (focused ? 8 : 0) };
  });
  const positions = new Map();
  // The producer that supplies both rich fields already orders its rails.
  const ordered = model.signals != null && model.panel_bindings != null ? [local, remote] : orderRails(local, remote, links);
  ordered.forEach((rail, index) => rail.forEach(({ id }, i) => {
    positions.set(id, { x: 112 + 121 * i, y: index ? 106 : 48 });
  }));

  const fragment = document.createDocumentFragment();
  const peerLabels = [];
  const header = document.createElement('div');
  header.className = 'section-head cito-head';
  const title = document.createElement('h2');
  title.textContent = 'Cito';
  header.append(title);
  if (stale) {
    const badge = document.createElement('span');
    badge.className = 'badge cito-status';
    badge.textContent = 'STALE';
    header.append(badge);
  }
  fragment.append(header);
  if (positions.size) {
    const svg = svgElement('svg', { viewBox: '0 0 800 136', role: 'img',
      'aria-label': 'Cito topology: local and remote peers', class: stale ? 'topology stale' : 'topology' });
    for (const [i, rail] of rails.entries()) {
      const y = i ? 106 : 48;
      svg.append(svgElement('line', { x1: 70, y1: y, x2: 784, y2: y, class: 'rail' }),
        svgElement('text', { x: 8, y: y + 5 }, rail === 'local' ? 'Local' : 'Remote'));
    }
    let particles = 0;
    const badges = [];
    for (const { from, to, tone, unread, focused, bidirectional } of links.sort((a, b) => Number(a.focused) - Number(b.focused))) {
      const a = positions.get(from), b = positions.get(to);
      const mid = (a.y + b.y) / 2 + (a.y === b.y ? (a.y === 48 ? 35 : -35) : 0);
      const bend = a === b ? 40 : 0;
      const c1 = { x: a.x + bend, y: mid }, c2 = { x: b.x - bend, y: mid };
      const d = `M ${a.x} ${a.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${b.x} ${b.y}`;
      const color = edgeColors[tone];
      const edge = svgElement('path', { d, class: `edge ${tone}${focused ? ' focused' : ''}${bidirectional ? ' bidirectional' : ''}` });
      edge.style.stroke = color;
      if (focused) edge.style.strokeWidth = '4';
      svg.append(svgElement('path', { d, class: 'edge-underlay' }), edge, arrow(b, c2, color));
      if (bidirectional && a !== b) svg.append(arrow(a, c1, color));
      if (unread) {
        const x = (a.x + 3 * c1.x + 3 * c2.x + b.x) / 8;
        const y = (a.y + 6 * mid + b.y) / 8;
        const label = String(unread);
        const width = 12 + 11 * label.length;
        const badge = svgElement('g', { class: 'edge-unread-badge' });
        const rect = svgElement('rect', { x: x - width / 2, y: y - 11, width, height: 22, rx: 8 });
        rect.style.fill = 'var(--ground, #0b0e14)';
        rect.style.stroke = color;
        const text = svgElement('text', { x, y: y + 6, 'text-anchor': 'middle' }, label);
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
    svg.append(...badges);
    for (const [id, { x, y }] of positions) {
      const label = labels.get(id);
      const group = svgElement('g');
      const chars = Array.from(label);
      const name = svgElement('text', { x, y: y + (y === 48 ? -12 : 22), 'text-anchor': 'middle' },
        chars.length > 10 ? `${chars.slice(0, 9).join('')}…` : label);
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
  const hadFocus = previousFeed && previousFeed === document.activeElement;
  const lines = signalLines(model, labels, tv);
  let feed;
  if (!tv && lines.length) {
    feed = document.createElement('div');
    feed.className = 'signal-feed';
    feed.setAttribute('role', 'region');
    feed.setAttribute('aria-label', 'Recent Cito signals');
    feed.tabIndex = 0;
    feed.style.maxHeight = '16rem';
    feed.style.overflowY = 'auto';
    fragment.append(feed);
  }
  for (const text of lines.length ? lines : [model.unread_count ? `${model.unread_count} unread` : 'No recent signals']) {
    const summary = document.createElement('p');
    summary.className = lines.length ? 'signal' : 'signal muted';
    summary.textContent = summary.title = text;
    if (feed) {
      summary.style.whiteSpace = 'normal';
      summary.style.overflowWrap = 'anywhere';
    }
    (feed ?? fragment).append(summary);
  }
  container.textContent = '';
  container.append(fragment);
  if (feed) {
    if (hadFocus) feed.focus({ preventScroll: true });
    feed.scrollTop = scroll;
  }
  // Bound wide labels in rail coordinates without shrinking their height.
  for (const name of peerLabels.filter((node) => node.getComputedTextLength() > 110)) {
    name.setAttribute('textLength', '110');
    name.setAttribute('lengthAdjust', 'spacingAndGlyphs');
  }
}
