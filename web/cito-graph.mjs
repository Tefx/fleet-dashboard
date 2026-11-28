const NS = 'http://www.w3.org/2000/svg';
const rails = ['local', 'remote'];

function svgElement(name, attributes = {}, text) {
  const node = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

export function hasCito(model) {
  return Boolean(model && (rails.some((rail) => model.rails?.[rail]?.length > 0) ||
    model.edges?.length > 0 || model.summary_lines?.length > 0 || model.unread_count > 0 ||
    model.lifecycle === 'degraded' || model.db_status === 'degraded' ||
    model.lifecycle === 'stale' || model.db_status === 'stale'));
}

export function renderCito(container, model, degraded, reducedMotion) {
  const stale = degraded || ['stale', 'degraded', 'offline'].includes(model.lifecycle) ||
    ['stale', 'degraded', 'offline'].includes(model.db_status) ||
    (model.lifecycle !== 'running' && model.source !== 'osc_only');
  const live = !stale && !reducedMotion && model.lifecycle === 'running';
  const positions = new Map();
  for (const [index, rail] of rails.entries()) {
    model.rails[rail].slice(0, 6).forEach((node, i) => {
      positions.set(node.id, { label: node.label || 'Peer', x: 112 + 121 * i, y: index ? 106 : 48 });
    });
  }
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
    for (const link of model.edges.slice(0, 12)) {
      const a = positions.get(link.from);
      const b = positions.get(link.to);
      if (!a || !b) continue;
      const mid = (a.y + b.y) / 2 + (a.y === b.y ? (a.y === 48 ? 35 : -35) : 0);
      const bend = a === b ? 40 : 0;
      const d = `M ${a.x} ${a.y} C ${a.x + bend} ${mid}, ${b.x - bend} ${mid}, ${b.x} ${b.y}`;
      svg.append(svgElement('path', { d, class: 'edge-underlay' }), svgElement('path', { d, class: 'edge' }));
      if (live && particles < 6) {
        const circle = svgElement('circle', { r: 3, class: 'packet' });
        circle.append(svgElement('animateMotion', { path: d, dur: '3s', begin: `${particles++ * -0.45}s`, repeatCount: 'indefinite' }));
        svg.append(circle);
      }
    }
    for (const { label, x, y } of positions.values()) {
      const group = svgElement('g');
      const chars = Array.from(label);
      const name = svgElement('text', { x, y: y + (y === 48 ? -12 : 22), 'text-anchor': 'middle' },
        chars.length > 10 ? `${chars.slice(0, 9).join('')}…` : label);
      group.append(svgElement('title', {}, label), svgElement('circle', { cx: x, cy: y, r: 5, class: 'peer' }), name);
      svg.append(group);
      peerLabels.push(name);
    }
    fragment.append(svg);
  }
  for (const [i, line] of model.summary_lines.slice(0, 2).entries()) {
    const summary = document.createElement('p');
    const from = positions.get(line.from)?.label;
    const to = positions.get(line.to)?.label;
    const unread = i === 0 && model.unread_count ? `${model.unread_count} unread · ` : '';
    summary.className = 'signal';
    summary.textContent = `${unread}${line.direction === 'inbound' ? 'Incoming' : 'Outgoing'}${from && to ? ` · ${from} → ${to}` : ''}${line.text ? ` · ${line.text}` : ''}`;
    summary.title = summary.textContent;
    fragment.append(summary);
  }
  if (!model.summary_lines.length) {
    const summary = document.createElement('p');
    summary.className = 'signal muted';
    summary.textContent = model.unread_count ? `${model.unread_count} unread` : 'No recent signals';
    fragment.append(summary);
  }
  container.textContent = '';
  container.append(fragment);
  // Bound wide labels in rail coordinates without shrinking their height.
  for (const name of peerLabels.filter((node) => node.getComputedTextLength() > 110)) {
    name.setAttribute('textLength', '110');
    name.setAttribute('lengthAdjust', 'spacingAndGlyphs');
  }
}
