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
          peers.length
            ? peers.reduce((total, peer) => total + rank.get(peer), 0) / peers.length
            : rank.get(id),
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

function curve(a, b, radius, channel, offsetA, offsetB, rail) {
  // Fan the connections out along the circle instead of stacking all paths
  // on one horizontal tangent. A self-loop needs two distinct ports, too.
  const arc = a === b ? radius * 0.56 : 0;
  const dyA = arc ? -arc : offsetA,
    dyB = arc || offsetB;
  const start = a.x + a.sign * Math.sqrt(radius * radius - dyA * dyA),
    end = b.x + b.sign * Math.sqrt(radius * radius - dyB * dyB);
  const reach =
    a.sign !== b.sign
      ? Math.abs(end - start) * (rail ? 0.24 : 0.46)
      : Math.min(channel * 0.55, radius * 3 + Math.abs(a.y - b.y) * 0.35);
  const loop = a === b ? radius * 0.8 : 0;
  return [
    [start, a.y + dyA],
    [start + a.sign * reach, a.y + dyA - loop],
    [end + b.sign * reach, b.y + dyB + loop],
    [end, b.y + dyB],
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

// The narrow TV rail has no pointer targets. The top portrait on each side
// can reach Human directly. Lower branches use the space between rows so
// even a full inbox leaves the listener names and central channel clear.
function railBranch(bar, peer, diameter, unit, towardPeer) {
  const { x, y, sign } = peer;
  const top = y - diameter / 2;
  if (peer.first) {
    const end = bar.x - sign * bar.width * 0.19;
    const path = [
      [x, top],
      [x, top + (bar.y - top) * 0.35],
      [end - sign * 6 * unit, bar.y + 5 * unit],
      [end, bar.y],
    ];
    const mark = along(path, 0.64);
    if (towardPeer) mark.angle += Math.PI;
    return { d: 'M' + path[0] + ' C' + path.slice(1).join(' '), line: path.map(([x, y]) => ({ x, y })), mark };
  }
  const start = bar.x - sign * bar.width * 0.25;
  const edge = bar.x - sign * (bar.width / 2 - 2 * unit);
  const lane = top - 7.5 * unit;
  const bend = 7 * unit;
  const turn = sign * bend;
  const d = `M${start},${bar.y} H${edge + turn} Q${edge},${bar.y} ${edge},${bar.y + bend}` +
    ` V${lane - bend} Q${edge},${lane} ${edge + turn},${lane} H${x - turn} Q${x},${lane} ${x},${top}`;
  const line = [{ x: edge, y: lane }, { x, y: lane }];
  const mark = { x: x - sign * 24 * unit, y: lane, angle: towardPeer === (sign > 0) ? 0 : Math.PI };
  return { d, line, mark };
}

function networkLayout(root, field, count, owner, totals, rail, tv, compact) {
  const height = root.clientHeight;
  if (rail) {
    const w = root.clientWidth;
    field.style.height = px(height);
    const scale = Math.min(w / 385, height / 340);
    const header = owner ? (totals.length ? 74 : 40) * scale : 0;
    const space = owner && count <= 5 ? 24 * scale : 0;
    const body = height - header - space;
    const rowHeight = body / count;
    // Scale the peer labels independently from the always-readable inbox.
    // Keep the gap between portraits open for mail branches and focus rings.
    const unit = Math.min(scale, rowHeight / 38);
    return {
      w, header, body, rowHeight, unit,
      origin: header + (count > 2 ? space / 2 : 0),
      diameter: Math.min((count <= 2 ? 60 : 40) * unit, rowHeight - (owner ? 16 : 8) * unit),
      font: (count <= 6 ? 18 : 17) * unit,
      inset: w * 0.32,
      gutter: owner && count > 1 ? 8 * unit : 0,
      size: 23 * unit,
      inboxFont: 18 * scale,
    };
  }
  const scale = tv ? Math.max(0.8, Math.min(root.clientWidth / 640, height / 340)) : 1;
  const header = owner
    ? Math.min((compact || height < 210 ? 34 : 40) * scale, tv ? height / (count + 1) : 40)
    : 0;
  const h = tv ? height : Math.max(height, count * (owner ? 24 : 26) + header);
  const body = h - header;
  field.style.height = px(h);
  const w = field.clientWidth || root.clientWidth;
  const rowHeight = body / count;
  const unit = tv ? Math.min(scale, rowHeight / 27) : 1;
  const diameter = Math.min((tv ? 34 : compact ? 26 : 32) * unit, rowHeight - 7 * unit, w / 11);
  const font = tv ? 17 * unit : compact || w < 440 || rowHeight < 31 ? 11.5 : 13;
  const size = Math.min(rowHeight, (compact && !tv ? 22 : 26) * unit);
  const gutter = owner ? size + 4 * unit : 0;
  const inset = Math.min(
    w * (owner ? 0.34 : 0.325),
    Math.max(w * 0.244, 9.25 * font + diameter * 0.5 + gutter),
  );
  return { w, header, body, rowHeight, unit, diameter, font, size, gutter, inset };
}

// Shared by marker placement and pointer hit testing. SVG's topmost hit
// region can belong to a different curve than the nearest visible stroke.
function distanceTo(p, line) {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1],
      b = line[i];
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const x = p.x - a.x,
      y = p.y - a.y;
    const t = Math.max(0, Math.min(1, (x * dx + y * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, (x - dx * t) ** 2 + (y - dy * t) ** 2);
  }
  return Math.sqrt(best);
}

function markRoute(link, links, previous, size) {
  const { path } = link;
  let best,
    clearance = -1;
  for (const t of [0.5, 0.65, 0.35, 0.76, 0.24, 0.58, 0.42]) {
    const p = along(path, t);
    let space = Math.min(Math.abs(p.x - path[0][0]), Math.abs(p.x - path[3][0])) * 1.65;
    for (const q of previous) space = Math.min(space, Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y)));
    // Leave room for the entire arrow, not just its center, at crossings.
    for (const other of links) {
      if (other !== link) space = Math.min(space, distanceTo(p, other.line) * 2);
    }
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
  if (r.bidirectional && r.unread && r.laneUnread?.length === 2 && r.laneUnread.some(Boolean)) {
    const forward = `${a} to ${b}, ${r.laneUnread[0]} unread.`;
    const reverse = `${b} to ${a}, ${r.laneUnread[1]} unread.`;
    const unknown = r.pairUnread ? ` ${r.pairUnread} more unread with unknown direction.` : '';
    return forward + ' ' + reverse + unknown;
  }
  return (
    (r.bidirectional ? a + ' and ' + b + ' in both directions' : a + ' to ' + b) +
    (Number.isFinite(r.unread) ? ', ' + r.unread + ' unread' : '')
  );
}

// Keep the distinguishing suffix on long listener names. The accessible name,
// tooltip and ledger still receive the complete identity. Estimate in em to
// avoid forcing layout for every node on each resize.
function displayName(name, width, twoLines) {
  const chars = Array.from(name.replace(/^◇ peer · (?=#)/, ''));
  const size = (ch) => (/[MW@]|[^\x00-\xff]/.test(ch) ? 1 : 0.62);
  if (chars.reduce((sum, ch) => sum + size(ch), 0) <= width * (twoLines ? 1.75 : 1)) return chars.join('');
  const fit = (text) => {
    let room = (width - 1.1) / 2;
    const limit = text.findIndex((ch) => (room -= size(ch)) < 0);
    return limit < 0 ? text : text.slice(0, limit);
  };
  const head = fit(chars).join('').trimEnd();
  const tail = fit(chars.reverse()).reverse().join('').trimStart();
  return head + '…' + tail;
}

function duplicateGroups(names) {
  const groups = new Map();
  for (const [id, label] of names) {
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(id);
  }
  return Array.from(groups.values()).filter((ids) => ids.length > 1);
}

function captions(names, width, twoLines) {
  const result = new Map();
  for (const [id, name] of names) result.set(id, displayName(name, width, twoLines));
  // Sessions with identical prefixes and suffixes can collapse to the same
  // abbreviation. Show the part of their labels where they actually differ.
  for (const ids of duplicateGroups(result)) {
    const labels = ids.map((id) => Array.from(names.get(id)));
    let start = 0;
    while (start < labels[0].length && labels.every((chars) => chars[start] === labels[0][start])) start++;
    const offset = Math.max(0, start - 2);
    const take = Math.max(3, Math.floor(width - 2));
    labels.forEach((chars, i) =>
      result.set(
        ids[i],
        (offset ? '…' : '') +
          chars.slice(offset, offset + take).join('') +
          (chars.length > offset + take ? '…' : ''),
      ),
    );
  }
  return result;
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

function panelLookup(panels) {
  const bound = new Map(panels.filter((p) => p.panel_key).map((p) => [p.panel_key, p]));
  return (actor) => (actor.kind === 'human' ? null : bound.get(actor.panel_key));
}

// Share one name per canonical actor between the graph, filters and ledger.
// Two listeners can share a callsign, hub and panel without being the same actor.
export function actorNames(actors, panels = []) {
  const panel = panelLookup(panels);
  const byId = new Map(actors.map((a) => [a.id, a]));
  const names = new Map(
    actors.map((a) => [a.id, panel(a)?.callsign || a.label || (a.kind === 'human' ? '@Human' : 'Peer')]),
  );
  for (const ids of duplicateGroups(names)) {
    const label = names.get(ids[0]);
    const hubs = new Set(ids.map((id) => byId.get(id).hub));
    const uniqueHubs = hubs.size === ids.length && Array.from(hubs).every(Boolean);
    ids
      .sort()
      .forEach((id, index) => names.set(id, label + ' · ' + (uniqueHubs ? byId.get(id).hub : index + 1)));
  }
  return names;
}

export function createNetwork({
  cito,
  panels = [],
  avatar,
  ui,
  compact = false,
  tv = false,
  focusPanel = null,
  select,
  selected = [],
  arrivals = [],
  controlsId = compact ? '' : 'aux-ledger',
}) {
  const root = node('div', 'fleet-network' + (cito?.stale ? ' network-stale' : ''));
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Cito peers and routes');
  root.draw = () => {};
  root.focusPanel = () => {};
  root.nameFor = () => undefined;
  const byId = new Map((cito?.actors || []).map((a) => [a.id, a]));
  const actors = Array.from(byId.values());
  if (!actors.length) return root;
  const routes = (cito.routes || []).filter((r) => byId.has(r.from) && byId.has(r.to));
  // Keep the shared recipient out of the peer layout. Activity on the inbox
  // must not reorder the collaboration graph or cover a direct peer link.
  const owners = actors.filter((a) => a.kind === 'human');
  const owner =
    owners.length === 1 &&
    actors.length > 1 &&
    routes.some((r) => r.from === owners[0].id || r.to === owners[0].id) &&
    !routes.some((r) => r.from === owners[0].id && r.to === r.from)
      ? owners[0]
      : null;
  const inbox = (r) => owner && (r.from === owner.id || r.to === owner.id);
  const rows = banks(
    actors.filter((a) => a !== owner),
    routes.filter((r) => !inbox(r)),
  );
  const incoming =
    owner && Array.isArray(cito.signals)
      ? cito.signals.filter((s) => s.toActor === owner.id && s.fromActor !== owner.id)
      : null;
  const senders = new Set(incoming?.map((s) => s.fromActor).filter(Boolean));
  // The published topology may span more history than the preview feed.
  // Zero incoming previews says nothing about the number of connected peers.
  const branches = routes.filter(inbox).length;
  const noPreviews = incoming?.length === 0;
  const totals = noPreviews
    ? [branches + (branches === 1 ? ' route' : ' routes'), 'No inbox previews']
    : incoming
      ? [incoming.length + ' received', senders.size + (senders.size === 1 ? ' sender' : ' senders')]
      : [];
  const panel = panelLookup(panels);
  const names = actorNames(actors, panels);
  const name = (id) => names.get(id);
  root.nameFor = name;

  const field = node('div', 'network-field');
  const wires = svg('svg', { class: 'network-wires', 'aria-hidden': true, width: '100%', height: '100%' });
  const controls = node('div', 'network-controls');
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', 'Signal routes');
  root.append(field);
  field.append(wires);
  const nodes = new Map(),
    labels = new Map(),
    links = [],
    positions = new Map();
  const filters = selected || [];
  const connected = (ids, route) =>
    ids.length === 1
      ? route.includes(ids[0])
      : ids.length === 2 && ids.every((id) => route.includes(id)) && route.every((id) => ids.includes(id));
  const interactive = typeof select === 'function';
  const rail = tv && compact && !interactive;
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
  const ordered = rows[0].concat(rows[1]);
  if (owner) ordered.unshift(owner.id);
  for (const id of ordered) {
    const actor = byId.get(id),
      p = panel(actor);
    const info = [name(id), p?.repo_name, p?.host_id || actor.hub].filter(Boolean).join(' · ');
    const button = target(
      'network-actor' + (actor === owner ? ' network-human' : ''),
      [id],
      (interactive ? 'Filter signals for ' : '') +
        info +
        (actor === owner && totals.length ? ' · ' + totals.join(' · ') + ' in the current feed' : ''),
      'actor' + id,
    );
    if (filters.includes(id)) button.classList.add('chosen');
    const icon = node('span', 'network-icon');
    icon.setAttribute('aria-hidden', 'true');
    const label = node('span', 'network-name');
    label.textContent = name(id).replace(/^◇ peer · (?=#)/, '');
    labels.set(id, label);
    if (rail && actor === owner && ui?.ico) icon.append(ui.ico('UserRound'));
    else if (avatar && (p || actor.kind === 'human')) icon.append(avatar(p || { human: true }, 'tiny'));
    else if (label.textContent.startsWith('#')) icon.classList.add('unbound');
    else icon.textContent = Array.from(label.textContent.replace(/^@/, ''))[0]?.toUpperCase() || '';
    button.append(icon, label);
    if (actor === owner && totals.length) {
      const summary = rail ? node('span', 'network-totals') : button;
      if (rail) {
        button.classList.add('has-totals');
        button.append(summary);
      }
      for (const [i, text] of totals.entries()) {
        const count = node(
          'span',
          i ? 'network-senders' : noPreviews ? 'network-branches' : 'network-received',
        );
        count.textContent = text;
        summary.append(count);
      }
    }
    field.append(button);
    nodes.set(id, button);
  }

  // Canonical processing order keeps shared route controls in the same place
  // when the hub re-ranks edges by activity.
  const pairKey = (r) => JSON.stringify([r.from, r.to].sort());
  routes.sort((a, b) => (pairKey(a) < pairKey(b) ? -1 : pairKey(a) > pairKey(b) ? 1 : 0));
  const ports = new Map(actors.map((a) => [a.id, []]));
  for (const { from, to } of routes) {
    if (from === to || (owner && (from === owner.id || to === owner.id))) continue;
    ports.get(from).push(to);
    ports.get(to).push(from);
  }
  function nearest(event, fallback) {
    if (!Number.isFinite(event?.clientX) || !fallback.line) return fallback;
    const bounds = wires.getBoundingClientRect();
    const p = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    let best = fallback,
      distance = distanceTo(p, fallback.line);
    for (const link of links) {
      const d = distanceTo(p, link.line);
      if (d < distance) {
        best = link;
        distance = d;
      }
    }
    return best;
  }
  for (const r of routes) {
    const ids = [r.from, r.to];
    const fresh = arrivals.some((s) => connected(ids, [s.fromActor, s.toActor]));
    const cls =
      (fresh ? ' network-arrival' : '') +
      (inbox(r) ? ' network-mail' : '') +
      (r.unread ? ' unread' : '') +
      (connected(filters, ids) ? ' chosen' : '');
    const label = routeLabel(r, name);
    const button = target('network-route' + cls, ids, label, JSON.stringify(['network', ...ids]));
    const arrow = svg('svg', { viewBox: '0 0 20 20', 'aria-hidden': true });
    const lane = (i, d) => {
      const known = !r.pairUnread && r.unread && r.laneUnread?.length === 2;
      const state = known ? (r.laneUnread[i] ? ' pending' : ' clear') : '';
      arrow.append(svg('path', { class: 'network-direction' + state, d }));
    };
    lane(0, r.bidirectional ? 'M13 5 19 10 13 15' : 'M6 4 14 10 6 16');
    if (r.bidirectional) lane(1, 'M7 5 1 10 7 15');
    button.append(arrow);
    controls.append(button);
    const stroke = svg('path', { class: 'network-edge' + cls });
    wires.append(stroke);
    const link = { ids, button, arrow, stroke, mail: inbox(r) };
    links.push(link);
    if (interactive) {
      const hit = svg('path', { class: 'network-hit' });
      link.hit = hit;
      const title = svg('title', {});
      title.textContent = label;
      hit.append(title);
      hit.onclick = (event) => nearest(event, link).button.onclick();
      let hovered;
      hit.onmouseenter = hit.onmousemove = (event) => {
        const match = nearest(event, link);
        if (match === hovered) return;
        hovered = match;
        title.textContent = match.button.title;
        match.button.onmouseenter();
      };
      hit.onmouseleave = () => {
        hovered = null;
        button.onmouseleave();
      };
      wires.append(hit);
    }
  }
  field.append(controls);
  if (interactive) root.onkeydown = (e) => navigate(e, positions);

  // Panel focus follows the roster independently of hover and signal filters.
  // Only an explicit binding establishes identity, never a matching label.
  let focusKey = null;
  root.focusPanel = (next) => {
    const key = typeof next?.panel_key === 'string' && next.panel_key.trim() ? next.panel_key : null;
    if (key === focusKey) return;
    focusKey = key;
    const current = new Set();
    for (const [id, button] of nodes) {
      const actor = byId.get(id);
      const match = key !== null && actor.kind !== 'human' && actor.panel_key === key;
      if (match) current.add(id);
      button.classList.toggle('network-current', match);
      button.setAttribute('aria-label', button.title + (match ? ' · Current agent' : ''));
    }
    for (const link of links) {
      const match = link.ids.some((id) => current.has(id));
      link.stroke.classList.toggle('network-current', match);
      link.button.classList.toggle('network-current', match);
    }
  };
  root.focusPanel(focusPanel);

  root.draw = () => {
    if (!root.clientHeight || !root.clientWidth) return;
    const count = Math.max(...rows.map((row) => row.length));
    const { w, header, origin = header, body, rowHeight, unit, diameter, font, size, gutter, inset, inboxFont } =
      networkLayout(root, field, count, owner, totals, rail, tv, compact);
    const twoLines = (rail ? diameter : Math.min(rowHeight, diameter + 7 * unit)) >= font * 2.4;
    const labelSpace = (inset - gutter - diameter * 0.5) / font;
    const labelWidth = rail ? (labelSpace - 0.38) * 1.08 : labelSpace - 0.6;
    const visibleNames = captions(names, labelWidth, twoLines);
    field.style.setProperty('--network-font', px(font));
    field.classList.toggle('two-lines', twoLines);
    field.style.setProperty('--network-node', px(diameter));
    field.style.setProperty('--network-unit', String(unit));
    field.style.setProperty('--network-hit', px(size));
    if (owner) {
      const bar = nodes.get(owner.id);
      const width = rail ? w : Math.min(w - gutter * 2, (noPreviews ? 25 : 22) * font);
      if (rail) bar.style.fontSize = px(inboxFont);
      bar.style.width = px(width);
      bar.style.height = px(rail ? header : header - 3 * unit);
      bar.style.top = px(header / 2);
      bar.style.left = px((w - width) / 2);
      bar.classList.toggle('short', !rail && width < (noPreviews ? 21 : 17) * font);
      positions.set(bar, { x: w / 2, y: rail && totals.length ? header * 0.75 : header / 2, width });
    }
    rows.forEach((row, side) => {
      const pitch = Math.min(body / row.length, rowHeight * 1.5);
      row.forEach((id, i) => {
        const button = nodes.get(id);
        const label = labels.get(id);
        const text = visibleNames.get(id);
        if (label.textContent !== text) label.textContent = text;
        const p = {
          x: side ? w - inset : inset,
          y: origin + Math.max(0, body - row.length * pitch) / 2 + (i + 0.5) * pitch,
          sign: side ? -1 : 1,
          first: i === 0,
        };
        button.classList.toggle('west', !side);
        button.style[side ? 'right' : 'left'] = px(gutter);
        button.style.width = px(inset + diameter / 2 - gutter);
        button.style.height = px(Math.min(pitch, diameter + 7 * unit));
        button.style.top = px(p.y);
        positions.set(button, p);
      });
    });
    const placement = (id) => positions.get(nodes.get(id));
    for (const peers of ports.values()) peers.sort((a, b) => placement(a).y - placement(b).y);
    const offset = (id, peer) => {
      const peers = ports.get(id);
      return peers.length < 2 || id === peer
        ? 0
        : (peers.indexOf(peer) / (peers.length - 1) - 0.5) * diameter * 0.62;
    };
    for (const link of links) {
      const [a, b] = link.ids.slice().sort();
      if (link.mail) {
        // The shared trunk is passive. Each peer gets its own arrow and
        // independent hit target at the outer edge of its name.
        const bar = placement(owner.id);
        const peer = placement(a === owner.id ? b : a);
        if (rail) {
          const branch = railBranch(bar, peer, diameter, unit, link.ids[0] === owner.id);
          link.stroke.setAttribute('d', branch.d);
          link.line = branch.line;
          link.mark = branch.mark;
          continue;
        }
        const x = peer.sign > 0 ? 4 * unit : w - 4 * unit;
        const label = labels.get(a === owner.id ? b : a);
        // End just outside the rendered name, leaving enough room for a
        // full tap target even if a long label fills the entire column.
        const textWidth = label.offsetWidth || labelWidth * font;
        const length = Math.max(size, inset - diameter / 2 - textWidth - font - 4 * unit);
        const tip = peer.sign * length;
        const start = bar.x - (peer.sign * bar.width) / 2;
        const bend = 6 * unit,
          turn = bend * peer.sign;
        link.line = [
          { x, y: peer.y },
          { x: x + tip, y: peer.y },
        ];
        const d =
          'M' +
          start +
          ',' +
          bar.y +
          ' H' +
          (x + turn) +
          ' q' +
          -turn +
          ',0 ' +
          -turn +
          ',' +
          bend +
          ' V' +
          (peer.y - bend) +
          ' q0,' +
          bend +
          ' ' +
          turn +
          ',' +
          bend +
          ' H' +
          (x + tip);
        link.stroke.setAttribute('d', d);
        if (link.hit) link.hit.setAttribute('d', 'M' + x + ',' + peer.y + ' h' + tip);
        const towardPeer = link.ids[0] === owner.id;
        link.mark = {
          x: x + tip - peer.sign * size * 0.47,
          y: peer.y,
          angle: towardPeer === peer.sign > 0 ? 0 : Math.PI,
        };
        continue;
      }
      const path = curve(placement(a), placement(b), diameter / 2, w - inset * 2, offset(a, b), offset(b, a), rail);
      link.path = path;
      link.line = Array.from({ length: 21 }, (_, i) => along(path, i / 20));
      const d = 'M' + path[0] + ' C' + path.slice(1).join(' ');
      link.stroke.setAttribute('d', d);
      if (link.hit) link.hit.setAttribute('d', d);
    }
    const markers = links.filter((link) => link.mail).map((link) => link.mark);
    for (const link of links) {
      const reverse = !link.mail && link.ids[0] > link.ids[1];
      const point = link.mail ? link.mark : markRoute(link, links, markers, size);
      if (!link.mail) markers.push(point);
      link.button.style.left = px(point.x);
      link.button.style.top = px(point.y);
      link.arrow.style.transform = 'rotate(' + (point.angle + (reverse ? Math.PI : 0)) + 'rad)';
      positions.set(link.button, point);
    }
  };
  return root;
}

// Observe live samples, never DOM creation. A newly visible station first
// establishes a baseline, as does the first good sample after an outage.
export function createStationFeedback({ root, sessionKey, isCitoUncertain }) {
  const doc = root.ownerDocument;
  const reduced = doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)');
  const playing = new Map();
  const seen = new Set();
  let previous;

  function stop(card) {
    clearTimeout(playing.get(card));
    playing.delete(card);
    card.classList.remove('station-received', 'station-finished');
  }

  function reset() {
    for (const card of playing.keys()) stop(card);
    previous = null;
    seen.clear();
  }

  return (frame, connection) => {
    if (
      !frame || !connection.connected || connection.paused || connection.lost || connection.authRequired ||
      doc.hidden || reduced.matches || frame.bootstrapping || frame.stale ||
      (frame.frame_truncated && !frame.omitted_sections?.length) ||
      frame.omitted_sections?.includes('inventory') || frame.summary?.complete_inventory === false ||
      root.closest('.paused, .lost') || root.querySelector('.wall.paused, .wall-dim, .wshade')
    ) return reset();

    const cards = new Map();
    for (const card of root.querySelectorAll('.workshop .station[data-panel-key]')) {
      cards.set(card.dataset.panelKey, card);
    }
    if (!cards.size) return reset();
    for (const card of playing.keys()) {
      if (cards.get(card.dataset.panelKey) !== card) stop(card);
    }

    const rev = frame.snapshot_rev;
    const sampled = frame.generated_at_ms;
    if (previous && (rev < previous.rev || sampled < previous.sampled)) reset();
    const fresh = previous && (Number.isFinite(rev) ? rev !== previous.rev : sampled > previous.sampled);
    const panels = new Map();
    for (const panel of frame.panels) {
      if (!panel.stale && cards.has(panel.panel_key)) {
        panels.set(panel.panel_key, { id: sessionKey(panel), state: panel.display_state });
      }
    }

    // A count can also rise on rebinding or an inbox recovery. Require a
    // new, timestamped incoming envelope with an unambiguous recipient.
    const c = frame.cito;
    const mail = c && !c.stale && !isCitoUncertain(c) && !frame.omitted_sections?.includes('cito') &&
      c.source !== 'disabled' && c.source !== 'osc_only';
    const clock = mail ? c.now_ms ?? sampled : null;
    const recipients = new Set();
    if (mail) {
      const actors = new Map();
      for (const actor of c.actors || []) {
        if (!actor.id) continue;
        actors.set(actor.id, actor.kind === 'human' || actors.has(actor.id) ? null : actor.panel_key);
      }
      for (const s of c.signals || []) {
        if (!s.id || s.direction !== 'inbound' || s.source !== 'sqlite') continue;
        const key = JSON.stringify([s.hub, s.id]);
        if (seen.has(key)) continue;
        seen.add(key);
        if (seen.size > 512) seen.delete(seen.values().next().value);
        if (!fresh || !Number.isFinite(previous.clock) || !Number.isFinite(clock) ||
            !Number.isFinite(s.ts) || s.ts <= previous.clock || s.ts > clock) continue;
        const recipient = actors.get(s.toActor);
        if (recipient) recipients.add(recipient);
      }
    } else seen.clear();

    if (fresh) for (const [key, panel] of panels) {
      const prior = previous.panels.get(key);
      if (!prior || prior.id !== panel.id) continue;
      const card = cards.get(key);
      const done = panel.state === 'done' && card.dataset.state === 'done' &&
        ['working', 'sub_wait', 'rem_wait'].includes(prior.state);
      const arrived = recipients.has(key);
      if (!done && !arrived) continue;
      if (done) card.classList.add('station-finished');
      if (arrived) card.classList.add('station-received');
      clearTimeout(playing.get(card));
      playing.set(card, setTimeout(() => stop(card), 850));
    }
    previous = { rev, sampled, clock, panels };
  };
}

// A character can represent multiple listeners. Only draw routes with two
// proven, distinct, visible endpoints. The full graph retains every listener.
export function workshopLinks(cito, keys, selected) {
  const actors = new Map(
    (cito?.actors || [])
      .filter((a) => a.kind !== 'human' && a.panel_key && keys.has(a.panel_key))
      .map((a) => [a.id, a.panel_key]),
  );
  const lanes = new Map();
  for (const route of cito?.routes || []) {
    const a = actors.get(route.from),
      b = actors.get(route.to);
    if (!a || !b || a === b) continue;
    const key = JSON.stringify([a, b].sort());
    const focused = a === selected || b === selected;
    if (keys.size > 12 && !focused && !route.unread) continue;
    const lane = lanes.get(key) || { a, b, focused, key };
    lane.both = Boolean(lane.both || route.bidirectional || lane.a !== a);
    lane.recent = Boolean(lane.recent || route.recent);
    lane.unread = Boolean(lane.unread || route.unread);
    lanes.set(key, lane);
  }
  const priority = (x) => 4 * Number(x.focused) + 2 * Number(x.unread) + Number(x.recent);
  return [...lanes.values()]
    .sort((a, b) => priority(b) - priority(a) || a.key.localeCompare(b.key))
    .slice(0, 10)
    .reverse();
}

// Run along the aisles above workbenches and down the space between columns.
// The final bend points at the receiving portrait, never at the text beneath it.
function aisle(start, end, offset, rows) {
  const bend = 13;
  function corner(from, to) {
    const dx = to.x - from.x,
      dy = to.y - from.y;
    const t = Math.min(0.45, bend / (Math.hypot(dx, dy) || 1));
    return [from.x + t * dx, from.y + t * dy];
  }
  const a = start.top <= end.top ? start : end;
  const b = a === start ? end : start;
  const points = [a];
  if (Math.abs(a.top - b.top) < 3) {
    const y = Math.max(4, a.top - 3 + offset);
    points.push({ x: a.x, y }, { x: b.x, y });
  } else {
    // A short final row may not share a column boundary with earlier rows.
    // Stay in the sender's aisle until the next row, then change lanes in
    // the row gap. Avoid crossing any name, task line or work surface.
    let x = a.left - 3 + offset;
    points.push({ x, y: a.y });
    for (const [top, aisles] of rows) {
      if (top <= a.top || top > b.top) continue;
      const y = top - 4 + offset;
      const next =
        top === b.top
          ? b.x
          : aisles.reduce((near, v) => (Math.abs(v - b.x) < Math.abs(near - b.x) ? v : near)) - 3 + offset;
      if (Math.abs(x - next) > 2) {
        points.push({ x, y }, { x: next, y });
        x = next;
      }
    }
  }
  points.push(b);
  if (start !== a) points.reverse();
  let d = 'M' + start.x + ',' + start.y;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    d += ' L' + corner(p, points[i - 1]) + ' Q' + p.x + ',' + p.y + ' ' + corner(p, points[i + 1]);
  }
  return d + ' L' + end.x + ',' + end.y;
}

// The illustrated TV row has one horizontal channel under the artwork.
// Adjacent runs can share a track. A longer run passes below those runs,
// with its arrow inset farther from the badge if they share a destination.
function featuredLanes(links, seats) {
  const lanes = [];
  const runs = links.map(link => {
    const a = seats.get(link.a).x, b = seats.get(link.b).x;
    return { link, left: Math.min(a, b), right: Math.max(a, b), width: Math.abs(a - b) };
  });
  for (const run of runs.sort((a, b) => a.width - b.width)) {
    let index = lanes.findIndex(lane => lane.every(r => run.left >= r.right || run.right <= r.left));
    if (index < 0) index = lanes.push([]) - 1;
    lanes[index].push(run);
    run.link.track = index;
  }
  return lanes.length;
}

function featuredRoute(group, link, seats, tracks) {
  const a = seats.get(link.a), b = seats.get(link.b);
  const sign = Math.sign(b.x - a.x);
  const gap = Math.min(a.gap, b.gap);
  const track = link.track;
  const y = Math.max(a.bottom, b.bottom) + gap * (tracks === 1 ? 0.47 : 0.3 + 0.48 * track / (tracks - 1));
  const port = p => p.mailWidth / 2 + gap * (0.45 + 0.55 * track);
  const start = a.x + sign * port(a);
  const end = b.x - sign * port(b);
  let d = 'M' + start + ',' + y;
  // A letter in an intervening seat belongs to a different conversation.
  // Curve below it instead of making the path look like a delivery there.
  for (const p of [...seats.values()].sort((p, q) => sign * (p.x - q.x))) {
    if (!p.mailWidth || sign * (p.x - start) <= 0 || sign * (end - p.x) <= 0) continue;
    const side = sign * (p.mailWidth / 2 + gap * 0.18);
    const reach = sign * gap * 1.3;
    const low = p.mailBottom + gap * 0.07;
    d += ` H${p.x - side - reach} q${reach * 0.6},0 ${reach},${low - y} H${p.x + side}` +
      ` q${reach * 0.4},${y - low} ${reach},${y - low}`;
  }
  const weight = gap / (tracks > 3 ? 16 : 12);
  group.append(svg('path', { d: d + ' H' + end, 'stroke-width': weight, 'stroke-dasharray': `${gap * 0.26} ${gap * 0.2}` }));
  const arrow = (x, direction) => group.append(svg('path', {
    class: 'workshop-arrow',
    d: 'M-4 -4 L1 0 -4 4',
    transform: `translate(${x} ${y}) scale(${direction * gap / 25} ${gap / 25})`,
  }));
  arrow(end, sign);
  if (link.both) arrow(start, -sign);
}

export function drawWorkshop(stage, cito, selected) {
  if (!stage.getBoundingClientRect) return;
  const viewport = stage.classList.contains('wscroll-scene') ? stage.querySelector('.wscroll-viewport') || stage : stage;
  const old = stage.querySelector('.workshop-lines');
  const cards = Array.from(viewport.querySelectorAll('.station[data-panel-key]')).filter(card => card.dataset.inView !== 'false');
  const tv = stage.classList.contains('wstage');
  // TV portraits and mail use CSS positioning. Skip the entire geometry pass
  // for a human-only feed or when every other endpoint is off this page.
  const visible = tv && new Set(Array.from(cards, card => card.dataset.panelKey));
  const routes = tv && workshopLinks(cito, visible, selected?.panel_key);
  if (tv && !routes.length) {
    old?.remove();
    return;
  }
  const base = viewport.getBoundingClientRect();
  const featured = stage.classList.contains('wfeatured');
  const seats = new Map(),
    rows = new Map();
  for (const card of cards) {
    const pilot = card.querySelector('.station-pilot');
    if (!pilot) continue;
    if (!tv) {
      const beat = pilot.querySelector('.pilot')?.style.getPropertyValue('--portrait-beat');
      if (beat) pilot.style.setProperty('--portrait-beat', beat);
    }
    const r = pilot.getBoundingClientRect(),
      c = card.getBoundingClientRect();
    const left = c.left - base.left + stage.scrollLeft,
      top = c.top - base.top + stage.scrollTop;
    if (!r.width || !r.height) continue;
    const x = r.left - base.left + stage.scrollLeft + r.width / 2;
    const y = r.top - base.top + stage.scrollTop + r.height / 2;
    if (!rows.has(top)) rows.set(top, []);
    rows.get(top).push(left);
    const seat = { x, y, left, top, radius: Math.min(r.width, r.height) / 2 };
    if (featured) {
      const badge = pilot.querySelector('.station-mail')?.getBoundingClientRect();
      seat.bottom = r.bottom - base.top + stage.scrollTop;
      seat.gap = Math.max(1, card.querySelector('.wagent-label').getBoundingClientRect().top - r.bottom);
      seat.mailWidth = badge?.width || 0;
      seat.mailBottom = badge ? badge.bottom - base.top + stage.scrollTop : seat.bottom;
    }
    seats.set(card.dataset.panelKey, seat);
    const mail = !tv && card.querySelector('.ov-mail');
    if (mail) {
      mail.style.left = px(x - left + Math.min(r.width, r.height) * 0.44);
      mail.style.top = px(Math.max(12, y - top - r.height * 0.32));
    }
  }
  const links = tv && seats.size === visible.size ? routes : workshopLinks(cito, seats, selected?.panel_key);
  if (!links.length) {
    old?.remove();
    return;
  }
  const width = viewport.clientWidth,
    height = Math.max(viewport.clientHeight, ...Array.from(seats.values(), (s) => s.y + s.radius));
  const lines = svg('svg', { class: 'workshop-lines', width, height, 'aria-hidden': 'true' });
  const stale = !!cito?.stale;
  const tracks = featured ? featuredLanes(links, seats) : 0;
  for (const [i, link] of links.entries()) {
    const group = svg('g', {
      class:
        'workshop-link' +
        (link.focused ? ' linked' : '') +
        (!stale && link.unread ? ' incoming' : '') +
        (stale || !(link.recent || link.unread) ? ' past' : ''),
    });
    if (featured) {
      featuredRoute(group, link, seats, tracks);
      lines.append(group);
      continue;
    }
    const from = seats.get(link.a),
      to = seats.get(link.b);
    const d = aisle(from, to, (i % 3) * 2.4 - 2.4, rows);
    const path = svg('path', { d });
    group.append(path);
    lines.append(group);
    const length = path.getTotalLength();
    const arrow = (point, sign) => {
      const a = path.getPointAtLength(point),
        b = path.getPointAtLength(point + sign * 2);
      const rotation = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
      group.append(
        svg('path', {
          class: 'workshop-arrow',
          d: 'M-4 -4 L1 0 -4 4',
          transform: 'translate(' + a.x + ' ' + a.y + ') rotate(' + rotation + ')',
        }),
      );
    };
    const port = (p) => Math.min(length * 0.4, p.radius + 14);
    arrow(length - port(to), 1);
    if (link.both) arrow(port(from), -1);
  }
  if (old?.parentNode === viewport) old.replaceWith(lines);
  else {
    old?.remove();
    viewport.append(lines);
  }
}
