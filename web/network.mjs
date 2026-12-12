// Two banks leave a continuous channel for routes, with all names outside it.
// Partition connected components before ordering the banks. Neither feed order,
// message direction nor unread counts participate in the layout.
function banks(actors, routes) {
  const neighbors = new Map(actors.map((a) => [a.id, new Set()]));
  for (const { from, to } of routes) {
    if (from === to) continue;
    neighbors.get(from).add(to);
    neighbors.get(to).add(from);
  }
  const degree = (id) => neighbors.get(id).size;
  const byDegree = (a, b) => degree(b) - degree(a) || (a < b ? -1 : a > b ? 1 : 0);
  const roots = actors.slice().sort((a, b) => byDegree(a.id, b.id));
  const side = new Map();
  const rows = [[], []];
  for (const root of roots) {
    if (side.has(root.id)) continue;
    const group = [[], []];
    const queue = [root.id];
    side.set(root.id, 0);
    for (const id of queue) {
      group[side.get(id)].push(id);
      for (const peer of Array.from(neighbors.get(id)).sort(byDegree)) {
        if (side.has(peer)) continue;
        side.set(peer, 1 - side.get(id));
        queue.push(peer);
      }
    }
    const imbalance = (rows[0].length - rows[1].length) * (group[0].length - group[1].length);
    const flip = imbalance > 0 || (imbalance === 0 && root.rail === 'remote');
    rows[0].push(...group[flip ? 1 : 0]);
    rows[1].push(...group[flip ? 0 : 1]);
  }

  // A large star can exhaust one bank. Fold leaves onto the other side
  // and draw the resulting links as inward arcs.
  const [long, short] = rows[0].length > rows[1].length ? rows : [rows[1], rows[0]];
  while (long.length > short.length + 1) {
    const leaf = long.reduce((a, b) => (degree(a) < degree(b) ? a : b));
    short.push(long.splice(long.indexOf(leaf), 1)[0]);
  }
  // Group each actor opposite the mean position of its neighbors.
  const rank = new Map();
  const index = (row) => row.forEach((id, i) => rank.set(id, (i + 0.5) / row.length));
  rows.forEach(index);
  for (let pass = 0; pass < 3; pass++) {
    for (const row of rows) {
      const mean = new Map();
      for (const id of row) {
        const peers = Array.from(neighbors.get(id));
        mean.set(
          id,
          peers.length ? peers.reduce((total, peer) => total + rank.get(peer), 0) / peers.length : rank.get(id)
        );
      }
      row.sort((a, b) => mean.get(a) - mean.get(b));
      index(row);
    }
  }
  return rows;
}

const px = (n) => n + 'px';
const node = (tag, cls) => {
  const n = document.createElement(tag);
  n.className = cls;
  return n;
};
function svg(tag, attrs) {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) n.setAttribute(key, value);
  return n;
}

function curve(a, b, radius, channel) {
  const start = a.x + a.sign * radius,
    end = b.x + b.sign * radius;
  const reach =
    a.sign !== b.sign
      ? Math.abs(end - start) * 0.46
      : Math.min(channel * 0.55, radius * 3 + Math.abs(a.y - b.y) * 0.35);
  const loop = a === b ? radius * 1.25 : 0;
  return [
    [start, a.y - loop * 0.35],
    [start + a.sign * reach, a.y - loop],
    [end + b.sign * reach, b.y + loop],
    [end, b.y + loop * 0.35],
  ];
}

// Evaluate the cubic and its tangent together. Keep the directional controls
// on the visible strokes, even on same-side arcs and self-addressed routes.
function along([a, b, c, d], t) {
  const u = 1 - t;
  const coord = (i) => u * u * u * a[i] + 3 * u * u * t * b[i] + 3 * u * t * t * c[i] + t * t * t * d[i];
  const slope = (i) => u * u * (b[i] - a[i]) + 2 * u * t * (c[i] - b[i]) + t * t * (d[i] - c[i]);
  return { x: coord(0), y: coord(1), angle: Math.atan2(slope(1), slope(0)) };
}

function markRoute(path, previous, size) {
  let best,
    clearance = -1;
  for (const t of [0.5, 0.65, 0.35, 0.76, 0.24, 0.58, 0.42]) {
    const p = along(path, t);
    let space = Math.min(Math.abs(p.x - path[0][0]), Math.abs(p.x - path[3][0])) * 1.65;
    for (const q of previous) space = Math.min(space, Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y)));
    if (space > clearance) {
      clearance = space;
      best = p;
    }
    if (space >= size + 2) break;
  }
  return best;
}

function routeLabel(r, name) {
  const a = name(r.from),
    b = name(r.to);
  if (r.bidirectional && r.unread && !r.pairUnread && r.laneUnread?.length === 2) {
    return (
      a + ' to ' + b + ', ' + r.laneUnread[0] + ' unread. ' + b + ' to ' + a + ', ' + r.laneUnread[1] + ' unread.'
    );
  }
  return (
    (r.bidirectional ? a + ' and ' + b + ' in both directions' : a + ' to ' + b) +
    (Number.isFinite(r.unread) ? ', ' + r.unread + ' unread' : '')
  );
}

function navigate(e, points) {
  const p = points.get(e.target);
  const axis = { ArrowDown: [0, 1], ArrowUp: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
  if (!p || !axis || e.altKey || e.metaKey || e.ctrlKey) return;
  let nearest,
    distance = Infinity;
  for (const [button, q] of points) {
    const dx = q.x - p.x,
      dy = q.y - p.y;
    const ahead = dx * axis[0] + dy * axis[1],
      across = Math.abs(dy * axis[0] - dx * axis[1]);
    if (ahead > 0 && ahead + 2 * across < distance) {
      distance = ahead + 2 * across;
      nearest = button;
    }
  }
  if (nearest) {
    e.preventDefault();
    e.stopPropagation();
    nearest.focus();
  }
}

export function createNetwork({
  cito,
  panels = [],
  avatar,
  compact = false,
  tv = false,
  select,
  selected = [],
  controlsId = compact ? '' : 'aux-ledger',
}) {
  const root = node('div', 'fleet-network' + (cito?.stale ? ' network-stale' : ''));
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Cito peers and routes');
  root.draw = () => {};
  root.nameFor = () => undefined;
  const actors = cito?.actors || [];
  if (!actors.length) return root;
  const byId = new Map(actors.map((a) => [a.id, a]));
  const routes = (cito.routes || []).filter((r) => byId.has(r.from) && byId.has(r.to));
  const rows = banks(actors, routes);
  const bound = new Map(panels.filter((p) => p.panel_key).map((p) => [p.panel_key, p]));
  const panel = (a) => (a.kind === 'human' ? null : bound.get(a.panel_key));
  const names = new Map(
    actors.map((a) => [
      a.id,
      cito.name?.(a.id) || panel(a)?.callsign || a.label || (a.kind === 'human' ? '@Human' : 'Peer'),
    ])
  );
  const name = (id) => names.get(id);
  root.nameFor = name;
  const matching = new Map();
  for (const [id, label] of names) {
    if (!matching.has(label)) matching.set(label, []);
    matching.get(label).push(id);
  }
  for (const [label, ids] of matching) {
    if (ids.length < 2) continue;
    const hubs = new Set(ids.map((id) => byId.get(id).hub));
    const uniqueHubs = hubs.size === ids.length && Array.from(hubs).every(Boolean);
    ids.sort().forEach((id, index) => names.set(id, label + ' · ' + (uniqueHubs ? byId.get(id).hub : index + 1)));
  }

  const field = node('div', 'network-field');
  const wires = svg('svg', { class: 'network-wires', 'aria-hidden': true, width: '100%', height: '100%' });
  const controls = node('div', 'network-controls');
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', 'Signal routes');
  root.append(field);
  field.append(wires);
  const nodes = new Map(),
    links = [],
    positions = new Map();
  const filters = selected || [];
  const connected = (ids, route) =>
    ids.length === 1
      ? route.includes(ids[0])
      : ids.length === 2 && ids.every((id) => route.includes(id)) && route.every((id) => ids.includes(id));
  const interactive = typeof select === 'function';
  function highlight(ids) {
    const near = new Set(ids);
    for (const link of links) {
      const match = connected(ids, link.ids);
      link.stroke.classList.toggle('linked', match);
      link.button.classList.toggle('linked', match);
      if (match) link.ids.forEach((id) => near.add(id));
    }
    for (const [id, button] of nodes) button.classList.toggle('linked', near.has(id));
  }
  function target(cls, ids, label, key) {
    const button = node(interactive ? 'button' : 'span', cls);
    button.title = label;
    button.setAttribute('aria-label', label);
    if (interactive) {
      const on = ids.length === filters.length && connected(filters, ids);
      button.type = 'button';
      button.dataset.auxKey = key;
      button.setAttribute('aria-pressed', String(Boolean(on)));
      if (controlsId) button.setAttribute('aria-controls', controlsId);
      button.onclick = () => select(on ? [] : ids, key);
      button.onmouseenter = button.onfocus = () => highlight(ids);
      button.onmouseleave = button.onblur = () => highlight([]);
    }
    return button;
  }
  for (const id of rows[0].concat(rows[1])) {
    const actor = byId.get(id),
      p = panel(actor);
    const info = [name(id), p?.repo_name, p?.host_id || actor.hub].filter(Boolean).join(' · ');
    const button = target('network-actor', [id], (interactive ? 'Filter signals for ' : '') + info, 'actor' + id);
    if (filters.includes(id)) button.classList.add('chosen');
    const icon = node('span', 'network-icon');
    icon.setAttribute('aria-hidden', 'true');
    const label = node('span', 'network-name');
    label.textContent = name(id).replace(/^◇ peer · (?=#)/, '');
    if (avatar && (p || actor.kind === 'human')) icon.append(avatar(p || { human: true }, 'tiny'));
    else if (label.textContent.startsWith('#')) icon.classList.add('unbound');
    else icon.textContent = Array.from(label.textContent.replace(/^@/, ''))[0]?.toUpperCase() || '';
    button.append(icon, label);
    field.append(button);
    nodes.set(id, button);
  }

  // Canonical processing order keeps shared route controls in the same place
  // when the hub re-ranks edges by activity.
  const pairKey = (r) => JSON.stringify([r.from, r.to].sort());
  routes.sort((a, b) => (pairKey(a) < pairKey(b) ? -1 : pairKey(a) > pairKey(b) ? 1 : 0));
  for (const r of routes) {
    const ids = [r.from, r.to];
    const cls = (r.unread ? ' unread' : '') + (connected(filters, ids) ? ' chosen' : '');
    const label = routeLabel(r, name);
    const button = target('network-route' + cls, ids, label, JSON.stringify(['network', ...ids]));
    const arrow = svg('svg', { viewBox: '0 0 20 20', 'aria-hidden': true });
    arrow.append(svg('path', { d: r.bidirectional ? 'M7 5 1 10 7 15M13 5 19 10 13 15' : 'M6 4 14 10 6 16' }));
    button.append(arrow);
    controls.append(button);
    const stroke = svg('path', { class: 'network-edge' + cls });
    wires.append(stroke);
    if (interactive) {
      const hit = svg('path', { class: 'network-hit' });
      const title = svg('title', {});
      title.textContent = label;
      hit.append(title);
      hit.onclick = button.onclick;
      hit.onmouseenter = button.onmouseenter;
      hit.onmouseleave = button.onmouseleave;
      wires.append(hit);
      links.push({ ids, button, arrow, stroke, hit });
    } else links.push({ ids, button, arrow, stroke });
  }
  field.append(controls);
  if (interactive) root.onkeydown = (e) => navigate(e, positions);

  root.draw = () => {
    const height = root.clientHeight;
    if (!height || !root.clientWidth) return;
    const count = Math.max(...rows.map((row) => row.length));
    const scale = tv ? Math.max(0.8, Math.min(root.clientWidth / 700, height / 340)) : 1;
    const h = tv ? height : Math.max(height, count * 26);
    field.style.height = px(h);
    const w = field.clientWidth || root.clientWidth;
    const rowHeight = h / count;
    const unit = tv ? Math.min(scale, rowHeight / 27) : 1;
    const diameter = Math.min((tv ? 34 : compact ? 26 : 32) * unit, rowHeight - 7 * unit, w / 11);
    const font = tv ? 17 * unit : compact || w < 440 || rowHeight < 31 ? 11.5 : 13;
    const inset = Math.min(w * 0.334, Math.max(w * 0.244, 8 * font + diameter * 0.5));
    const size = (compact && !tv ? 22 : 26) * unit;
    field.style.setProperty('--network-font', px(font));
    field.classList.toggle('two-lines', Math.min(rowHeight, diameter + 7 * unit) >= font * 2.4);
    field.style.setProperty('--network-node', px(diameter));
    field.style.setProperty('--network-unit', String(unit));
    field.style.setProperty('--network-hit', px(size));
    rows.forEach((row, side) => {
      const pitch = Math.min(h / row.length, rowHeight * 1.5);
      row.forEach((id, i) => {
        const button = nodes.get(id);
        const p = {
          x: side ? w - inset : inset,
          y: h / 2 + (i - (row.length - 1) / 2) * pitch,
          sign: side ? -1 : 1,
        };
        button.classList.toggle('west', !side);
        button.style[side ? 'right' : 'left'] = '0';
        button.style.width = px(inset + diameter / 2);
        button.style.height = px(Math.min(pitch, diameter + 7 * unit));
        button.style.top = px(p.y);
        positions.set(button, p);
      });
    });
    const markers = [];
    for (const link of links) {
      const reverse = link.ids[0] > link.ids[1];
      const [a, b] = link.ids
        .slice()
        .sort()
        .map((id) => positions.get(nodes.get(id)));
      const path = curve(a, b, diameter / 2, w - inset * 2);
      const d = 'M' + path[0] + ' C' + path.slice(1).join(' ');
      link.stroke.setAttribute('d', d);
      if (link.hit) link.hit.setAttribute('d', d);
      const point = markRoute(path, markers, size);
      markers.push(point);
      link.button.style.left = px(point.x);
      link.button.style.top = px(point.y);
      link.arrow.style.transform = 'rotate(' + (point.angle + (reverse ? Math.PI : 0)) + 'rad)';
      positions.set(link.button, point);
    }
  };
  return root;
}
