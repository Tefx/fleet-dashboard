const NS = 'http://www.w3.org/2000/svg';
const ROUTE_LIMIT = 12;
const HUMAN = JSON.stringify(['human']);
const scenes = new WeakMap();
const identifier = (value) => typeof value === 'string' && value.length > 0;
const scoped = (hub, id) => JSON.stringify(['listener', hub, id]);
const direction = (from, to) => JSON.stringify([from, to]);
const pair = (from, to) => from < to ? direction(from, to) : direction(to, from);
const inputNodes = (model) => [...(model.rails?.local ?? []), ...(model.rails?.remote ?? [])];

function svgElement(name, attributes = {}, text) {
  const node = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function hasCito(model, citoUncertain = false) {
  return Boolean(model && (citoUncertain || model.rails?.local?.length || model.rails?.remote?.length ||
    model.edges?.length || (model.signals ?? model.summary_lines)?.length || model.unread_count || model.standby_count ||
    model.omitted_active_routes));
}

export function normalizePanelBindings(model, panelKey) {
  const bindings = model?.panel_bindings;
  if (panelKey == null || bindings == null || !Object.prototype.hasOwnProperty.call(bindings, panelKey)) return [];
  const value = bindings[panelKey];
  return (Array.isArray(value) ? value : [value])
    .filter((row) => row != null && typeof row === 'object' && !Array.isArray(row));
}

function address(id) {
  if (id.startsWith('["listener",')) {
    try {
      const row = JSON.parse(id);
      if (Array.isArray(row) && row.length === 3 && identifier(row[1]) && identifier(row[2])) return row;
    } catch { /* Not a collector-scoped address. */ }
  }
  return [];
}

function hash(text) {
  let value = 2166136261;
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 16777619);
  return value >>> 0;
}

/** Reconcile producer counts in raw address space before folding aliases. */
export function resolveCitoActors(model, panels = [], options = {}) {
  const bindings = new Map();
  for (const key of Object.keys(model.panel_bindings ?? {})) {
    for (const row of normalizePanelBindings(model, key)) {
      const { hub, listener_id, public_id } = row;
      for (const id of [listener_id, public_id]) {
        if (!identifier(id) || (!identifier(hub) && !id.startsWith('["osc",'))) continue;
        const alias = scoped(hub ?? null, id);
        const canonical = scoped(hub ?? null, identifier(listener_id) ? listener_id : id);
        const match = bindings.get(alias);
        if (!match) bindings.set(alias, { canonical, key });
        else if (match.canonical !== canonical) match.ambiguous = true;
        else if (match.key !== key) match.key = undefined;
      }
    }
  }
  const panelIndex = new Map(panels.map((panel) => [panel.panel_key ?? JSON.stringify([panel.host_id, panel.block_id]), panel]));
  const identity = (id, hub, listenerId = id) => {
    const [, embeddedHub, embeddedId] = address(id);
    const scope = embeddedHub ?? (id.startsWith('["osc",') || id.startsWith('["osc-peer",') ? null : identifier(hub) ? hub : null);
    const alias = scoped(scope, embeddedId ?? listenerId);
    const binding = bindings.get(alias);
    return [binding && !binding.ambiguous ? binding.canonical : scope ? alias : JSON.stringify(['opaque', id]),
      binding && !binding.ambiguous ? binding.key : undefined, scoped(scope, embeddedId ?? id)];
  };
  const nodes = inputNodes(model);
  const aliases = new Map();
  const actors = new Map();
  const observed = new Map();
  const routeEvidence = new Set();
  const remember = (node, rawKey, actorId) => {
    observed.set(rawKey, { id: node.id, actorId, hasRoutes: node.has_routes === true || observed.get(rawKey)?.hasRoutes });
    if (node.has_routes === true) routeEvidence.add(actorId);
  };
  const isHuman = ({ id, kind, label }) => kind === 'human' || (kind == null && (id === '@Human' || label === '@Human'));
  function include(node, reported) {
    const { id, kind } = node;
    if (!identifier(id)) return undefined;
    const [key, panelKey, rawKey] = identity(id, node.hub, node.listener_id ?? node.public_id ?? id);
    // Producers may use @Human as a display fallback on a positively typed peer.
    const human = isHuman(node);
    const actorId = human ? HUMAN : key;
    const panel = !human && panelIndex.get(panelKey);
    const persona = panel?.meta?.persona;
    const external = !panel && (kind === 'peer' || !node.label ||
      [id, node.listener_id, node.public_id, address(id)[2]].includes(node.label));
    const short = `#${hash(actorId).toString(16).slice(-4).padStart(4, '0')}`;
    const actor = {
      id: actorId, rawId: id, kind: human ? 'human' : panel ? 'agent' : kind ?? 'peer',
      label: human ? '@Human' : panel ? undefined : external ? `◇ peer · ${short}` : node.label,
      callsign: panel ? panel.callsign || panel.repo_name || 'Agent' : undefined,
      monogram: human ? '◈' : panel ? options.personaMonogram?.(persona) || panel.monogram || '◇' : '◇',
      repo_name: panel?.repo_name, projectKey: panel?.mission_key,
      archetype: panel ? options.personaArchetype?.(persona) ?? panel.archetype : undefined,
      display_state: panel?.display_state, focused: panelKey != null && panelKey === options.selectedPanelKey,
    };
    if (panel) actor.label = `${actor.monogram} ${actor.callsign}`;
    const previous = actors.get(actorId);
    if (!previous || (panel && !previous.callsign)) actors.set(actorId, actor);
    else if (actor.focused) previous.focused = true;
    aliases.set(key, actorId);
    if (reported) remember(node, rawKey, actorId);
    return actorId;
  }
  // Index authoritative humans before other copies of the same scoped listener.
  for (const node of nodes) if (isHuman(node)) include(node, true);
  for (const node of nodes) {
    if (!identifier(node.id) || isHuman(node)) continue;
    const [key, , rawKey] = identity(node.id, node.hub, node.listener_id ?? node.public_id ?? node.id);
    if (aliases.get(key) === HUMAN) remember(node, rawKey, HUMAN);
    else include(node, true);
  }
  const byRaw = new Map();
  for (const [rawKey, { id, actorId }] of observed) {
    // An unqualified endpoint may resolve only if the raw key is unambiguous.
    byRaw.set(id, byRaw.has(id) ? [undefined, null] : [rawKey, actorId]);
  }
  const rawConnected = new Set();
  function endpoint(id, hub) {
    if (!identifier(id)) return [];
    const [key, , rawKey] = identity(id, hub);
    const match = observed.get(rawKey)?.actorId ?? aliases.get(key);
    const resolved = match ? [rawKey, match] : !identifier(hub) && byRaw.has(id) ? byRaw.get(id) :
      [rawKey, include({ id, hub }, false)];
    if (resolved[0] !== undefined) rawConnected.add(resolved[0]);
    return resolved;
  }
  const signals = (model.signals ?? model.summary_lines ?? []).map((signal) => {
    const [fromRaw, fromActor] = endpoint(signal.from, signal.hub);
    const [toRaw, toActor] = endpoint(signal.to, signal.hub);
    return { ...signal, fromRaw, fromActor, toRaw, toActor };
  });
  const routes = new Map();
  function add(from, to, link) {
    if (!from || !to) return;
    const key = pair(from, to);
    const unread = link.unread_count > 0 ? link.unread_count : Number(link.unread === true);
    const previous = routes.get(key);
    if (previous) {
      previous.bidirectional = previous.bidirectional || previous.from !== from || link.bidirectional === true;
      previous.recent = previous.recent || link.recent === true;
      previous.unread += unread;
    } else routes.set(key, { key, from, to, unread, recent: link.recent === true, bidirectional: from !== to && link.bidirectional === true });
  }
  const rawRanked = new Set();
  for (const edge of model.edges ?? []) {
    const [fromRaw, fromActor] = endpoint(edge.from, edge.hub);
    const [toRaw, toActor] = endpoint(edge.to, edge.hub);
    if (fromRaw !== undefined && toRaw !== undefined) rawRanked.add(pair(fromRaw, toRaw));
    add(fromActor, toActor, edge);
  }
  const rawReconstructed = new Set();
  const now = model.now_ms ?? options.nowMs;
  for (const { fromRaw, toRaw, fromActor, toActor, ts, unread } of signals) {
    if (!fromActor || !toActor) continue;
    const rawPair = pair(fromRaw, toRaw);
    if (rawRanked.has(rawPair)) continue;
    const time = typeof ts === 'number' ? ts : Date.parse(ts);
    const recent = Number.isFinite(now) && time <= now && now - time <= 1800000;
    add(fromActor, toActor, { unread, recent });
    if (unread === true || recent) rawReconstructed.add(rawPair);
  }
  const omittedActive = Math.max(0, (model.omitted_active_routes ?? 0) - rawReconstructed.size);
  const connected = new Set();
  for (const route of routes.values()) {
    connected.add(route.from);
    connected.add(route.to);
    route.activity = route.unread ? 2 : route.recent ? 1 : 0;
    route.focused = actors.get(route.from).focused || actors.get(route.to).focused;
  }
  const standby = new Set();
  let knownOvercount = 0;
  // The producer count already covers retained standbys, including aliases.
  for (const [rawKey, { actorId, hasRoutes }] of observed) {
    if (rawConnected.has(rawKey) || hasRoutes) continue;
    if (actorId === HUMAN || connected.has(actorId) || routeEvidence.has(actorId) || standby.has(actorId)) knownOvercount++;
    else standby.add(actorId);
  }
  const standbyCount = Math.max(standby.size, (model.standby_count ?? 0) - knownOvercount);
  return { actors: [...actors.values()].filter(({ id }) => connected.has(id) || id === HUMAN),
    routes: [...routes.values()].sort((a, b) => b.activity - a.activity || Number(b.focused) - Number(a.focused)),
    standbyCount, omittedActive, label: (id) => actors.get(id)?.label, signals };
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
  const scene = scenes.get(container);
  if (!scene || container.contains?.(scene.header) === false) return;
  for (const { age, time, row, title } of scene.ages) {
    const text = formatAge(time, nowMs);
    if (age.textContent === text) continue;
    age.textContent = text;
    row.title = `${text} · ${title}`;
  }
}

function routeLabel(from, to, options) {
  const route = element('span', 'cito-route');
  if (!to) route.textContent = from;
  else {
    const arrow = options.createStatusIcon?.('arrow_right', 'cito-arrow') ??
      globalThis[Symbol.for('fleet.createStatusIcon')]?.('arrow_right', 'cito-arrow') ?? element('span', 'cito-arrow', '→');
    route.setAttribute('aria-label', `${from} to ${to}`);
    const handle = (label) => element('span', 'peer-handle', label);
    route.append(handle(from), arrow, handle(to));
  }
  return route;
}

function renderLedger(scene, model, resolved, full, options) {
  const { feed } = scene;
  const all = resolved.signals.slice(0, 30);
  const lines = full ? all : options.compact ? all.slice(0, 1) : all.length <= 2 ? all :
    [all[0], all.find((signal, i) => i > 0 && signal.unread) ?? all[1]];
  const rows = lines.map((signal) => {
    // Envelope labels are hints only for endpoints without an ID. The collector
    // may otherwise populate them from raw IDs or default them to @Human.
    const from = resolved.label(signal.fromActor) ?? (!signal.from && signal.from_label || 'Unattributed');
    const to = resolved.label(signal.toActor) ?? (!signal.to && signal.to_label || 'Unattributed');
    return { from, to, status: signal.unread ? 'Unread' : signal.acknowledged ? 'Ack' :
      model.signals == null ? signal.direction === 'inbound' ? 'Incoming' : 'Outgoing' : 'Sent',
    time: typeof signal.ts === 'number' ? signal.ts : Date.parse(signal.ts), preview: signal.text };
  });
  const empty = model.unread_count ? `${model.unread_count} unread` : 'No recent signals';
  const scrollFeed = full && rows.length && options.signalFeed !== false;
  const key = JSON.stringify([rows, empty, full, scrollFeed]);
  if (key !== scene.ledgerKey || options.markdown !== scene.markdown || options.createStatusIcon !== scene.icon) {
    scene.ledgerKey = key;
    scene.markdown = options.markdown;
    scene.icon = options.createStatusIcon;
    const scroll = feed.scrollTop;
    feed.textContent = '';
    feed.className = scrollFeed ? 'cito-signals signal-feed' : 'cito-signals';
    if (scrollFeed) feed.tabIndex = 0;
    else feed.removeAttribute?.('tabindex');
    scene.ages = rows.map(({ time, from, to, status, preview }) => {
      const row = element('li', 'signal');
      row.className += ' cito-signal';
      const age = element('span', 'cito-age mono');
      age.setAttribute('style', 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap');
      if (Number.isFinite(time)) age.setAttribute('data-ts', time);
      const route = routeLabel(from, to, options);
      const prose = element('span', 'signal-preview');
      prose.setAttribute('style', 'min-width:0;overflow:hidden;text-overflow:ellipsis');
      if (status === 'Unread') {
        const mark = element('span', 'signal-unread', '● ');
        mark.setAttribute('aria-label', 'Unread');
        mark.setAttribute('style', 'color:var(--violet)');
        prose.append(mark);
      }
      const plain = options.markdown?.stripMarkdown?.(preview) ?? String(preview ?? '').trim();
      if (plain) {
        if (options.markdown?.renderMarkdownInline) prose.append(options.markdown.renderMarkdownInline(preview));
        else prose.append(document.createTextNode(plain));
      }
      row.append(age, route, prose);
      feed.append(row);
      return { age, time, row, title: `${from} → ${to} · ${status}${plain ? ` · ${plain}` : ''}` };
    });
    if (!rows.length) feed.append(element('li', 'signal muted', empty));
    if (full) feed.scrollTop = scroll;
  }
  const ageNow = options.nowMs ?? model.now_ms ?? Date.now();
  updateCitoAges(scene.container, ageNow);
}

function drawable(scene, options, full) {
  const { container, header, feed } = scene;
  const viewport = globalThis.window;
  if (options.collapsed || options.narrow || container.hidden || (viewport?.innerHeight > 0 && viewport.innerHeight < 620)) return;
  const box = container.getBoundingClientRect?.();
  const style = (node) => typeof getComputedStyle === 'function' ? getComputedStyle(node) : {};
  const px = (value) => parseFloat(value) || 0;
  const css = style(container);
  // A previous SVG/list can temporarily summon a scrollbar during resize.
  // Use the measured content box that the replacement scene will fit into.
  const outerWidth = box?.width ? box.width - px(css.borderLeftWidth) - px(css.borderRightWidth) : container.clientWidth ?? 0;
  const width = Math.floor(Math.min(options.width ?? Infinity, outerWidth) - px(css.paddingLeft) - px(css.paddingRight));
  // The full tab's viewport is owned by Workbench; the section itself grows
  // with the ledger. Measure the viewport, not the height of our own SVG.
  const frame = full && container.parentElement?.id === 'workbench' ? container.parentElement : container;
  const heightOf = (node) => {
    const ink = style(node);
    return (node.getBoundingClientRect?.().height ?? 0) + px(ink.marginTop) + px(ink.marginBottom);
  };
  const frameCss = frame === container ? css : style(frame);
  const reserve = heightOf(header) + heightOf(feed) + 2 * px(css.rowGap);
  let available = (frame.clientHeight ?? box?.height ?? 0) - px(frameCss.paddingTop) - px(frameCss.paddingBottom) - reserve;
  if (full && !options.tv && frame !== container && viewport?.innerWidth < 1024) {
    const navTop = document.getElementById('views')?.getBoundingClientRect().top ?? viewport.innerHeight;
    // The document owns portrait scrolling. Leave a ledger preview above the
    // fixed tabs; the rest of the ledger can continue below the fold.
    const ledger = Math.min(heightOf(feed), 3 * heightOf(feed.firstElementChild ?? feed));
    available = Math.max(0, navTop - (box?.top ?? 0) - (viewport.scrollY ?? 0) - px(css.paddingTop) -
      px(css.paddingBottom) - heightOf(header) - ledger - 2 * px(css.rowGap));
  }
  // An explicit height is a drawable budget, e.g. for standalone hosts that
  // measure their own chrome. Still respect a known zero-width (hidden) mount.
  const height = Math.floor(options.height ?? available);
  const large = options.tv && viewport?.innerWidth >= 2560 && viewport.innerHeight >= 1400;
  const [minW, minH, sprite, font, label, clearance] = large ? [1040, 300, 60, 24, 232, 18] :
    options.tv ? [700, 200, 40, 16, 174, 12] : [520, full ? 272 : 144, 20, 12, 112, 12];
  if (width >= minW && height >= minH) return { width, height, sprite, font, label, clearance, cap: full && !options.tv ? 12 : 6 };
}

function admit({ actors, routes, omittedActive }, cap) {
  const ids = new Set(actors.some(({ id }) => id === HUMAN) ? [HUMAN] : []);
  const links = [];
  for (const route of routes) {
    const missing = new Set([route.from, route.to].filter((id) => !ids.has(id)));
    if (ids.size + missing.size > cap || links.length === ROUTE_LIMIT) continue;
    for (const id of missing) ids.add(id);
    links.push(route);
  }
  const active = routes.filter(({ activity }) => activity);
  return { actors: actors.filter(({ id }) => ids.has(id)).sort((a, b) => a.id < b.id ? -1 : 1), links,
    omitted: omittedActive + active.length - links.filter(({ activity }) => activity).length };
}

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

function relax(actors, links, { width, height, sprite, font, label, clearance }) {
  const x0 = width * 0.42, y0 = height * 0.5;
  const left = label / 2 + clearance, top = sprite / 2 + 2;
  const bottom = height - sprite / 2 - font * 2 - 5;
  // Give clustered project actors' ports room below the preceding label row when the dock can spare it.
  const projects = new Set();
  const clustered = actors.some(({ projectKey }) => {
    if (!projectKey) return false;
    if (projects.has(projectKey)) return true;
    projects.add(projectKey);
    return false;
  });
  const row = sprite + font * 2 + 6;
  const pitchX = label + 8, pitchY = clustered && bottom - top >= 2 * (row + clearance) ? row + clearance : row;
  const hasHuman = actors.some(({ id }) => id === HUMAN);
  const pts = actors.map(({ id }) => {
    const angle = hash(id) / 4294967296 * 2 * Math.PI;
    return id === HUMAN ? { x: x0, y: y0, vx: 0, vy: 0 } : {
      x: clamp(x0 + Math.cos(angle) * width * 0.34, left, width - left),
      y: clamp(y0 + Math.sin(angle) * height * 0.37, top, bottom), vx: 0, vy: 0,
    };
  });
  const routed = new Set(links.map(({ key }) => key));
  const count = pts.length;
  const springs = new Float64Array(count * (count - 1) / 2);
  let k = 0;
  for (let i = 0; i < count; i++) for (let j = i + 1; j < count; j++) {
    const key = actors[i].projectKey;
    const project = key && key === actors[j].projectKey;
    springs[k++] = project ? 0.014 : routed.has(pair(actors[i].id, actors[j].id)) ? 0.004 : 0;
  }
  for (let step = 0; step < 35; step++) {
    k = 0;
    for (let i = 0; i < count; i++) {
      const a = pts[i];
      for (let j = i + 1; j < count; j++) {
        const b = pts[j];
        const dx = (b.x - a.x) / pitchX, dy = (b.y - a.y) / pitchY;
        const gap = dx * dx + dy * dy;
        const force = springs[k++] - 0.11 * Math.max(0, 2 - gap);
        if (force === 0) continue;
        const fx = (dx || (gap === 0 ? 0.1 : 0)) * force * pitchX, fy = dy * force * pitchY;
        a.vx += fx; a.vy += fy; b.vx -= fx; b.vy -= fy;
      }
    }
    for (let i = 0; i < count; i++) {
      if (actors[i].id === HUMAN) continue;
      const p = pts[i];
      p.vx = (p.vx + (x0 - p.x) * 0.002) * 0.65;
      p.vy = (p.vy + (y0 - p.y) * 0.002) * 0.65;
      p.x = clamp(p.x + p.vx, left, width - left);
      p.y = clamp(p.y + p.vy, top, bottom);
    }
  }
  // Dense scenes fall back to nearest legal slots, still in the same SVG.
  // Include the sovereign's exact focal point in the packing lattice.
  const crowded = pts.some((a, i) => pts.some((b, j) => i < j && Math.abs(a.x - b.x) < pitchX && Math.abs(a.y - b.y) < pitchY));
  if (crowded) {
    const slots = [];
    for (let y = y0 - Math.floor((y0 - top) / pitchY) * pitchY; y <= bottom; y += pitchY) {
      for (let x = x0 - Math.floor((x0 - left) / pitchX) * pitchX; x <= width - left; x += pitchX) {
        if (x !== x0 || y !== y0 || !hasHuman) slots.push({ x, y });
      }
    }
    pts.forEach((p, i) => {
      if (actors[i].id === HUMAN) return;
      let best = 0, distance = Infinity;
      slots.forEach(({ x, y }, j) => {
        const d = ((x - p.x) / pitchX) ** 2 + ((y - p.y) / pitchY) ** 2;
        if (d < distance) { best = j; distance = d; }
      });
      if (slots.length) Object.assign(p, slots.splice(best, 1)[0]);
    });
  }
  return new Map(actors.map(({ id }, i) => [id, { x: Math.round(pts[i].x), y: Math.round(pts[i].y) }]));
}

const rect = (x, y, w, h, pad = 0) => ({ left: x - pad, top: y - pad, right: x + w + pad, bottom: y + h + pad });
const overlaps = (a, b) => a.left <= b.right && b.left <= a.right && a.top <= b.bottom && b.top <= a.bottom;
const span = (points) => ({ left: Math.min(...points.map(({ x }) => x)), top: Math.min(...points.map(({ y }) => y)),
  right: Math.max(...points.map(({ x }) => x)), bottom: Math.max(...points.map(({ y }) => y)) });
const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const inFrame = ({ x, y }, { width, height }) => x >= 2 && y >= 2 && x <= width - 2 && y <= height - 2;

function clearSegment(a, b, obstacles) {
  return obstacles.every(({ left, top, right, bottom }) => {
    let enter = 0, exit = 1;
    for (const [start, end, min, max] of [[a.x, b.x, left, right], [a.y, b.y, top, bottom]]) {
      if (start === end) { if (start < min || start > max) return true; }
      else {
        const u = (min - start) / (end - start), v = (max - start) / (end - start);
        enter = Math.max(enter, Math.min(u, v));
        exit = Math.min(exit, Math.max(u, v));
        if (enter > exit) return true;
      }
    }
    return false;
  });
}

function clearCubic(points, obstacles, depth = 0) {
  const box = span(points);
  const hit = obstacles.filter((obstacle) => overlaps(box, obstacle));
  if (!hit.length) return true;
  if (depth === 9) return false; // Conservatively reject unresolved near-tangencies.
  const [a, b, c, d] = points;
  const ab = lerp(a, b, 0.5), bc = lerp(b, c, 0.5), cd = lerp(c, d, 0.5);
  const l = lerp(ab, bc, 0.5), r = lerp(bc, cd, 0.5), mid = lerp(l, r, 0.5);
  return clearCubic([a, ab, l, mid], hit, depth + 1) && clearCubic([mid, r, cd, d], hit, depth + 1);
}

function segment(a, b) {
  return { a, b, left: Math.min(a.x, b.x), right: Math.max(a.x, b.x),
    top: Math.min(a.y, b.y), bottom: Math.max(a.y, b.y) };
}

function strokeSamples(points) {
  return points.slice(1).map((point, i) => segment(points[i], point));
}

function routeClear({ a, b, left, right, top, bottom }, { from, to }, occupied, gap, positions, trim, start = a, end = b) {
  const cross = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const samePoint = (p, q) => p.x === q.x && p.y === q.y;
  return occupied.every(({ from: oFrom, to: oTo, startPos, endPos, samples }) => {
    // Shared ports relax clearance, never the prohibition on crossings.
    let shared;
    const exempt = (p, q) => {
      shared = shared ?? [from, to].filter((id) => id === oFrom || id === oTo).map((id) => positions.get(id));
      return shared.some((center) => distance(p, center) < trim && distance(q, center) < trim);
    };
    const near = (p, u, v) => {
      const dx = v.x - u.x, dy = v.y - u.y;
      const t = clamp(((p.x - u.x) * dx + (p.y - u.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
      const closest = lerp(u, v, t);
      return (p.x - closest.x) ** 2 + (p.y - closest.y) ** 2 < gap ** 2 && !exempt(p, closest);
    };
    return samples.every((other) => {
      if (right + gap <= other.left || other.right + gap <= left || bottom + gap <= other.top || other.bottom + gap <= top) return true;
      const { a: c, b: d } = other;
      const u = cross(c, d, a), v = cross(c, d, b);
      if (overlaps({ left, right, top, bottom }, other) && u * v <= 0 && cross(a, b, c) * cross(a, b, d) <= 0) {
        const joint = samePoint(a, c) || samePoint(a, d) ? a : samePoint(b, c) || samePoint(b, d) ? b : undefined;
        if (!joint) return false;
        // Opposing lanes may share a port, not an interior waypoint of either path.
        if (from === oTo && to === oFrom && (!(samePoint(joint, start) || samePoint(joint, end)) ||
            !(samePoint(joint, startPos) || samePoint(joint, endPos)))) return false;
        // Segments may touch at a shared endpoint, but not retrace their approach.
        if (u === 0 && v === 0 && (Math.min(right, other.right) > Math.max(left, other.left) ||
            Math.min(bottom, other.bottom) > Math.max(top, other.top))) return false;
      }
      return !(near(a, c, d) || near(b, c, d) || near(c, a, b) || near(d, a, b));
    });
  });
}

// Walk visible obstacle corners, including wider lanes when the inner one is taken.
function detour(start, end, size, obstacles, clear, gap, hasTraffic, gates) {
  const points = [start, end, ...gates];
  for (const { left, right, top, bottom } of obstacles) {
    for (const pad of hasTraffic ? [1, gap + 2, 2 * gap + 3] : [1]) {
      for (const x of [left - pad, right + pad]) for (const y of [top - pad, bottom + pad]) {
        const p = { x, y };
        if (inFrame(p, size) && clearSegment(p, p, obstacles)) points.push(p);
      }
    }
  }
  const cost = points.map((_, i) => i ? Infinity : 0);
  const previous = new Map();
  const pending = new Set(points.keys());
  while (pending.size) {
    let i;
    for (const j of pending) if (cost[j] < (cost[i] ?? Infinity)) i = j;
    if (i === undefined) return;
    if (i === 1) break;
    pending.delete(i);
    for (const j of pending) {
      const length = distance(points[i], points[j]);
      const next = cost[i] + length;
      if (!length || next >= cost[j] || !clearSegment(points[i], points[j], obstacles)) continue;
      if (clear(segment(points[i], points[j]))) {
        cost[j] = next;
        previous.set(j, i);
      }
    }
  }
  const path = [end];
  for (let i = 1; i !== 0;) { i = previous.get(i); path.push(points[i]); }
  path.reverse();
  const lengths = path.slice(1).map((p, i) => distance(path[i], p));
  return { samples: strokeSamples(path), d: path.map(({ x, y }, i) => `${i ? 'L' : 'M'} ${x} ${y}`).join(' '),
    startPos: start, endPos: end, tipFrom: path[path.length - 2], point(t) {
      let at = t * cost[1];
      for (let i = 0; i < lengths.length; i++) {
        if (at <= lengths[i] && lengths[i]) return lerp(path[i], path[i + 1], at / lengths[i]);
        at -= lengths[i];
      }
      return end;
    } };
}

function curve(from, to, positions, size, obstacles, twin = false, occupied = []) {
  const a = positions.get(from), b = positions.get(to);
  const endpoints = { from, to };
  const dock = size.sprite / 2 + 6;
  const gap = size.font >= 24 ? 11 : 7;
  const trim = size.font >= 24 ? 32 : 24;
  const clear = (part, start, end) => routeClear(part, endpoints, occupied, gap, positions, trim, start, end);
  const multipliers = twin ? [1, -1, 1.85, -1.85, 0.35, -0.35, 2.6, -2.6, 0] : [1, -1, 2, -2, 0];
  // Prefer the center of each side/top port; use adjacent points on the sprite clearance box when occupied.
  const ports = (p) => {
    const offsets = [[-dock, 0], [0, -dock], [dock, 0]];
    for (const n of [-dock / 2, dock / 2]) {
      offsets.push([n, -dock], [-dock, n], [dock, n]);
    }
    offsets.push([-dock, -dock], [dock, -dock], [-dock, dock], [0, dock], [dock, dock]);
    return offsets.map(([x, y]) => ({ x: p.x + x, y: p.y + y }))
      .filter((port) => inFrame(port, size) && clearSegment(port, port, obstacles) && clear(segment(port, port)));
  };
  const choices = [];
  const ends = ports(b);
  for (const start of ports(a)) for (const end of ends) {
    if (distance(start, end) > 0) choices.push([start, end]);
  }
  const portCost = (p, center) => p.x !== center.x && p.y !== center.y ? dock : 0;
  const startCost = (p) => distance(p, b) + portCost(p, a);
  const endCost = (p) => distance(p, a) + portCost(p, b);
  const cost = ([start, end]) => startCost(start) + endCost(end);
  choices.sort((p, q) => cost(p) - cost(q));
  for (const [start, end] of choices) {
    const length = distance(start, end), ux = (end.x - start.x) / length, uy = (end.y - start.y) / length;
    const reach = Math.min(64, Math.max(dock, length * 0.3));
    const bend = Math.min(twin ? 30 : 18, length * 0.23);
    for (const multiplier of multipliers) {
      const offset = bend * multiplier;
      // Controls leave each port outwards before steering towards the other end.
      const control = (port, center) => ({
        x: clamp(port.x + (port.x - center.x) / dock * reach - uy * offset, 2, size.width - 2),
        y: clamp(port.y + (port.y - center.y) / dock * reach + ux * offset, 2, size.height - 2),
      });
      const c1 = control(start, a), c2 = control(end, b);
      if (!clearCubic([start, c1, c2, end], obstacles)) continue;
      const arc = { d: `M ${start.x} ${start.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${end.x} ${end.y}`, tipFrom: c2, point(t) {
        const s = 1 - t;
        const axis = (k) => s ** 3 * start[k] + 3 * s ** 2 * t * c1[k] + 3 * s * t ** 2 * c2[k] + t ** 3 * end[k];
        return { x: axis('x'), y: axis('y') };
      } };
      arc.samples = strokeSamples(Array.from({ length: 33 }, (_, i) => arc.point(i / 32)));
      if (arc.samples.every((part) => clear(part, start, end))) return { ...arc, from, to, startPos: start, endPos: end };
    }
  }
  if (!choices.length) return;
  // Already occupied ports can need an approach lane between the obstacle corners.
  const gates = [a, b].flatMap((center, i) => {
    const id = i ? to : from;
    if (!occupied.some((arc) => arc.from === id || arc.to === id)) return [];
    const radius = trim + gap;
    const crowdedPort = [...positions.values()].some((p) => p !== center && distance(center, p) < 2 * (radius + dock));
    if (!crowdedPort) return [];
    const count = Math.ceil(2 * Math.PI * radius / gap);
    return Array.from({ length: count }, (_, i) => i * 2 * Math.PI / count).map((angle) => ({
      x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius,
    })).filter((p) => inFrame(p, size) && clearSegment(p, p, obstacles) && clear(segment(p, p)));
  });
  for (const [start, end] of choices) {
    const arc = detour(start, end, size, obstacles, (part) => clear(part, start, end), gap, occupied.length > 0, gates);
    if (arc) return { ...arc, from, to };
  }
}

function fittedText(parent, attributes, text, width) {
  const node = svgElement('text', attributes, text);
  parent.append(node);
  if (!node.getComputedTextLength || node.getComputedTextLength() <= width) return node;
  const chars = Array.from(text);
  let lo = 0, hi = chars.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    node.textContent = chars.slice(0, mid).join('') + '…';
    if (node.getComputedTextLength() <= width) lo = mid;
    else hi = mid - 1;
  }
  node.textContent = chars.slice(0, lo).join('') + '…';
  return node;
}

function paintActors(scene, actors, size, options) {
  const { names, positions, nodes } = scene;
  const ids = new Set(actors.map(({ id }) => id));
  for (const [id, { group }] of nodes) if (!ids.has(id)) { group.remove(); nodes.delete(id); }
  for (const actor of actors) {
    const { id, rawId, label, monogram, repo_name, focused, archetype, display_state } = actor;
    const { x, y } = positions.get(id);
    const cache = options.spriteCache;
    const poses = cache?.get?.(archetype);
    const state = ['blocked', 'error', 'unattended'].includes(display_state) ? 'blocked' :
      display_state === 'rem_wait' ? 'sub_wait' : display_state;
    const frame = id === HUMAN ? cache?.human?.[0] : (poses?.get(state) ?? poses?.get('working'))?.[0];
    const url = frame && options.spriteDataUrl?.(frame);
    const png = typeof url === 'string' && url.startsWith('data:image/png;base64,') ? url : undefined;
    const key = JSON.stringify([x, y, actor, size.sprite, size.font, size.label]);
    let record = nodes.get(id);
    if (record?.key === key && record.png === png) continue;
    if (!record) {
      record = { group: svgElement('g', { class: 'cito-actor' }) };
      nodes.set(id, record);
      names.append(record.group);
    }
    record.key = key;
    record.png = png;
    const { group } = record;
    const radius = size.sprite / 2;
    group.textContent = '';
    group.setAttribute('transform', `translate(${Math.round(x)} ${Math.round(y)})`);
    group.append(svgElement('title', {}, id === HUMAN ? label : `${label} · ${rawId}`));
    const urgent = state === 'blocked';
    const ink = urgent ? 'var(--danger)' : state === 'working' ? 'var(--good)' : 'var(--accent)';
    group.append(svgElement('circle', { r: radius, class: `peer${focused ? ' focused' : ''}`,
      style: `fill:var(--ground);stroke:${focused ? 'var(--focus)' : ink};stroke-width:${focused ? 2 : 1}px` }));
    if (png) {
      const zoom = Math.max(1, Math.floor(size.sprite / (frame.width || 20)));
      const w = (frame.width || 20) * zoom, h = (frame.height || 20) * zoom;
      group.append(svgElement('image', { href: png, x: -Math.floor(w / 2), y: -Math.floor(h / 2), width: w, height: h,
        style: 'image-rendering:pixelated' }));
    } else group.append(svgElement('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central',
      style: `font-size:${size.font}px;fill:${ink}` }, monogram));
    const attrs = { 'text-anchor': 'middle', style: `font:500 ${size.font}px var(--font-sans,sans-serif);fill:var(--text,currentColor)` };
    const textBounds = (className, baseline, text, style) => {
      const node = fittedText(group, { ...attrs, class: className, y: baseline, style }, text, size.label);
      const box = node.getBBox?.();
      if (box?.width && box.height) return rect(x + box.x, y + box.y, box.width, box.height, 5);
      const width = node.getComputedTextLength?.() || size.label;
      return rect(x - width / 2, y + baseline - size.font, width, size.font * 1.25, 5);
    };
    record.obstacles = [rect(x - radius, y - radius, size.sprite, size.sprite, 5),
      textBounds('cito-actor-name', radius + size.font - 2, label, attrs.style)];
    if (repo_name) record.obstacles.push(textBounds('cito-actor-repo', radius + size.font * 2 - 4, repo_name,
      `font:${size.font}px var(--font-sans,sans-serif)`));
  }
}

function dockBadge(point, w, h, size, placed) {
  const { width, height } = size;
  const x0 = clamp(point.x, w / 2, width - w / 2), y0 = clamp(point.y, h / 2, height - h / 2);
  const candidate = (x, y) => {
    const box = rect(x - w / 2, y - h / 2, w, h);
    return box.left >= 0 && box.top >= 0 && box.right <= width && box.bottom <= height &&
      placed.every((other) => !overlaps(box, other));
  };
  // Try the exact dock first, then search a bounded grid nearest the route.
  if (candidate(x0, y0)) { placed.push(rect(x0 - w / 2, y0 - h / 2, w, h, 2)); return { x: x0, y: y0 }; }
  let closest = Infinity, dock;
  for (let y = h / 2; y <= height - h / 2; y += h / 2) {
    for (let x = w / 2; x <= width - w / 2; x += w / 2) {
      const d = (x - x0) ** 2 + (y - y0) ** 2;
      if (d < closest && candidate(x, y)) { closest = d; dock = { x, y }; }
    }
  }
  if (dock) placed.push(rect(dock.x - w / 2, dock.y - h / 2, w, h, 2));
  return dock;
}

function paintRoutes(scene, actors, links, size, paused) {
  const { routes, projects, badges, positions } = scene;
  projects.textContent = routes.textContent = badges.textContent = '';
  const obstacles = actors.flatMap(({ id }) => scene.nodes.get(id).obstacles);
  const previous = new Map();
  for (const { id, projectKey } of actors) {
    if (!projectKey) continue;
    const neighbor = previous.get(projectKey);
    const arc = neighbor && curve(neighbor, id, positions, size, obstacles);
    if (arc) projects.append(svgElement('path', { class: 'cito-project-arc', d: arc.d,
      fill: 'none', stroke: 'var(--chart-grid)', 'stroke-width': 1, 'stroke-dasharray': '2 4' }));
    previous.set(projectKey, id);
  }
  scene.curves = new Map();
  const labels = new Map(actors.map(({ id, label }) => [id, label]));
  const placed = [...obstacles];
  const occupied = [];
  let skippedActive = 0, drawn = 0;
  const failed = { fit: false, skippedActive: 0 };
  const degrees = new Map();
  for (const { from, to } of links) {
    degrees.set(from, (degrees.get(from) ?? 0) + 1);
    if (to !== from) degrees.set(to, (degrees.get(to) ?? 0) + 1);
  }
  const maxDegree = Math.max(0, ...degrees.values());
  for (const { from, to, unread, activity, focused, bidirectional } of links) {
    const twin = bidirectional && from !== to;
    const required = unread || !drawn;
    let forward = curve(from, to, positions, size, obstacles, twin, occupied);
    let reverse = twin && forward && curve(to, from, positions, size, obstacles, true, [...occupied, forward]);
    if ((!forward || (twin && !reverse)) && required) {
      // Prefer bridges between unrelated arcs. Only low-degree or compact meshes
      // may bridge incident arcs, and opposing lanes must still stay separate.
      const shared = occupied.filter((arc) => arc.from === from || arc.to === from || arc.from === to || arc.to === to);
      const tiers = [];
      if (shared.length < occupied.length) tiers.push(shared);
      if (shared.length && (actors.length <= 6 || maxDegree < 8)) tiers.push([]);
      for (const lanes of tiers) {
        forward = curve(from, to, positions, size, obstacles, twin, lanes);
        reverse = twin && forward && curve(to, from, positions, size, obstacles, true, [...lanes, forward]);
        if (forward && (!twin || reverse)) break;
      }
    }
    if (!forward || (twin && !reverse)) {
      if (required) return failed;
      skippedActive += Number(activity > 0);
      continue;
    }
    const text = `•${unread}`, h = size.font + 4, w = text.length * size.font * 0.65 + 8;
    const point = unread && forward.point(0.78);
    const dock = unread && dockBadge(point, w, h, size, placed);
    if (unread && !dock) return failed;
    const arcs = reverse ? [forward, reverse] : [forward];
    drawn++;
    occupied.push(...arcs);
    for (const arc of arcs) {
      const { from: a, to: b } = arc;
      scene.curves.set(direction(a, b), arc);
      const tone = activity === 2 ? 'unread' : activity ? 'recent' : 'quiet';
      const dash = paused ? { 'stroke-dasharray': '6 5' } : {};
      const ink = tone === 'unread' ? 'var(--violet)' : tone === 'recent' ? 'var(--cpu)' : 'var(--subtle)';
      const edge = svgElement('path', { class: `edge ${tone}${focused ? ' focused' : ''}`, d: arc.d, fill: 'none',
        stroke: ink, 'stroke-width': focused ? 4 : 2, ...dash });
      edge.append(svgElement('title', {}, `${labels.get(a)} → ${labels.get(b)}${unread && a === from ? ` · ${unread} unread` : ''}`));
      routes.append(svgElement('path', { class: 'edge-underlay', d: arc.d, fill: 'none', stroke: 'var(--ground)',
        'stroke-width': size.font >= 24 ? 9 : 5, ...dash }), edge);
      const tip = arc.endPos, base = arc.tipFrom;
      const angle = Math.atan2(tip.y - base.y, tip.x - base.x) * 180 / Math.PI;
      routes.append(svgElement('path', { class: 'cito-route-tip', d: 'M0 0 L-7 -4 L-7 4 Z', fill: ink,
        transform: `translate(${tip.x} ${tip.y}) rotate(${angle})` }));
    }
    if (dock) {
      const { x, y } = dock;
      const badge = svgElement('g', { class: 'edge-unread-badge' });
      if ((x !== point.x || y !== point.y) && clearSegment(point, dock, obstacles)) badge.append(svgElement('line', {
        x1: point.x, y1: point.y, x2: x, y2: y,
        stroke: 'var(--violet)', 'stroke-dasharray': '2 2' }));
      badge.append(svgElement('rect', { x: x - w / 2, y: y - h / 2, width: w, height: h, rx: h / 2,
        stroke: 'var(--violet)', fill: 'var(--ground)' }), svgElement('text', { x, y, 'text-anchor': 'middle',
        'dominant-baseline': 'central', style: `font-size:${size.font}px;fill:var(--violet)` }, text));
      badges.append(badge);
    }
  }
  return { fit: true, skippedActive, drawn };
}

function stopPulse(scene) {
  const pulse = scene.pulse;
  if (!pulse) return;
  scene.pulse = undefined;
  globalThis.cancelAnimationFrame?.(pulse.frame);
  document.removeEventListener?.('visibilitychange', pulse.visibility);
  pulse.dot.remove();
}

// Keep an exact recent history. Older producer envelopes have immutable
// timestamps; the high-water mark prevents a displaced history from replaying.
function observeSignals(scene, signals) {
  const arrivals = [];
  for (const signal of signals) {
    const { id, ts } = signal;
    if (!identifier(id) || scene.seen.has(id)) continue;
    const time = typeof ts === 'number' ? ts : Date.parse(ts);
    scene.seen.set(id, Number.isFinite(time) ? time : -Infinity);
    if (scene.observed && (scene.retired === undefined || time > scene.retired)) arrivals.push(signal);
  }
  while (scene.seen.size > 4096) {
    const [key, time] = scene.seen.entries().next().value;
    scene.retired = Math.max(scene.retired ?? -Infinity, time);
    scene.seen.delete(key);
  }
  scene.observed = true;
  return arrivals;
}

function pulseAlong(scene, arc) {
  if (!arc || scene.pulse || !scene.svg.isConnected || !globalThis.requestAnimationFrame) return;
  const { x, y } = arc.startPos;
  const dot = svgElement('rect', { class: 'packet', x: Math.round(x) - 2, y: Math.round(y) - 2,
    width: 4, height: 4, style: 'fill:var(--cpu);stroke:none' });
  scene.svg.append(dot);
  const pulse = { dot, visibility: () => { if (document.hidden) stopPulse(scene); } };
  scene.pulse = pulse;
  document.addEventListener?.('visibilitychange', pulse.visibility);
  let start;
  function tick(time) {
    if (document.hidden || !scene.svg.isConnected || scene.container.hidden) { stopPulse(scene); return; }
    start = start ?? time;
    const t = (time - start) / 650;
    if (t >= 1) { stopPulse(scene); return; }
    const at = arc.point(t);
    dot.setAttribute('x', Math.round(at.x) - 2);
    dot.setAttribute('y', Math.round(at.y) - 2);
    pulse.frame = requestAnimationFrame(tick);
  }
  pulse.frame = requestAnimationFrame(tick);
}

function mount(container, previous) {
  if (previous) stopPulse(previous);
  const header = element('div', 'section-head cito-head');
  const title = element('h2', 'cito-title');
  const status = element('span', 'badge cito-status', 'STALE');
  const overflow = element('span', 'topology-overflow muted');
  overflow.setAttribute('style', 'min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap');
  const feed = element('ul', 'cito-signals');
  feed.setAttribute('aria-label', 'Recent Cito signals');
  header.append(title, overflow);
  const fragment = document.createDocumentFragment();
  fragment.append(header, feed);
  container.textContent = '';
  container.append(fragment);
  const scene = { container, header, title, status, overflow, feed, nodes: new Map(), seen: previous?.seen ?? new Map(),
    observed: previous?.observed, retired: previous?.retired };
  scenes.set(container, scene);
  return scene;
}

function showRoutes(scene, routes, resolved, options) {
  const rows = routes.length ? routes.map(({ from, to, unread, bidirectional }) =>
    [resolved.label(from), resolved.label(to), unread, bidirectional]) : resolved.actors.map(({ label }) => [label]);
  const noneHidden = { hiddenActive: 0, hiddenQuiet: 0 };
  if (!rows.length) { scene.list?.remove(); scene.list = undefined; scene.listKey = undefined; return noneHidden; }
  if (!scene.list) {
    scene.list = element('ul', 'cito-route-list');
    scene.list.setAttribute('aria-label', 'Canonical Cito routes');
    scene.list.setAttribute('style', 'list-style:none;padding:0');
    scene.container.insertBefore(scene.list, scene.feed);
  }
  const key = JSON.stringify(rows);
  const { list } = scene;
  if (scene.listKey !== key || scene.listIcon !== options.createStatusIcon) {
    scene.listKey = key;
    scene.listIcon = options.createStatusIcon;
    list.textContent = '';
    for (const [from, to, unread, bidirectional] of rows) {
      const row = element('li', 'cito-canonical-route');
      row.append(routeLabel(from, to, options));
      if (bidirectional) row.append(element('span', 'muted', ' · two-way'));
      if (unread) row.append(element('span', 'signal-unread', ` · •${unread} unread`));
      list.append(row);
    }
  }
  // Refit even on a cache hit: unchanged routes can have a different height budget.
  const items = Array.from(list.children);
  for (const row of items) if (row.hidden) row.hidden = false;
  if (!options.tv) return noneHidden;
  const { bottom } = list.getBoundingClientRect();
  const firstClipped = items.findIndex((row) => row.getBoundingClientRect().bottom > bottom);
  if (firstClipped < 0) return noneHidden;
  for (const row of items.slice(firstClipped)) row.hidden = true;
  const hiddenRoutes = routes.slice(firstClipped);
  const hiddenActive = hiddenRoutes.filter(({ activity }) => activity > 0).length;
  return { hiddenActive, hiddenQuiet: hiddenRoutes.length - hiddenActive };
}

export function renderCito(container, model, degraded, reducedMotion, options = {}) {
  let scene = scenes.get(container);
  if (!scene || (scene.header.parentNode && scene.header.parentNode !== container) ||
    (typeof container.contains === 'function' && !container.contains(scene.header))) scene = mount(container, scene);
  const full = options.full ?? (options.tv === false && !options.compact);
  const stale = degraded || options.citoUncertain === true;
  const paused = stale || reducedMotion || options.dim || options.quiet || options.galleryDim || document.hidden;
  const resolved = resolveCitoActors(model, options.panels, { ...options, nowMs: options.nowMs ?? Date.now() });
  const unread = model.unread_count ?? 0;
  const prefix = `◈ CITO MESH · ${resolved.actors.length} active · `;
  const count = `${unread && !options.createStatusIcon ? '●' : ''}${unread} unread`;
  if (scene.title.textContent !== prefix + count || options.createStatusIcon !== scene.titleIcon) {
    scene.titleIcon = options.createStatusIcon;
    scene.title.textContent = prefix;
    if (unread && options.createStatusIcon) scene.title.append(options.createStatusIcon('unread'));
    scene.title.append(document.createTextNode(count));
  }
  if (stale && !scene.status.parentNode) scene.header.append(scene.status);
  else if (!stale && scene.status.parentNode) scene.status.remove();
  scene.onExpand = options.onExpand;
  if (typeof scene.onExpand === 'function' && !scene.expand) {
    scene.expand = element('button', 'cito-expand', 'Expand');
    scene.expand.type = 'button';
    scene.expand.setAttribute('style', 'min-width:44px;min-height:44px');
    scene.expand.addEventListener('click', () => scene.onExpand?.());
    scene.header.append(scene.expand);
  } else if (typeof scene.onExpand !== 'function' && scene.expand) {
    scene.expand.remove();
    scene.expand = undefined;
  }
  renderLedger(scene, model, resolved, full, options);
  const size = resolved.actors.length ? drawable(scene, options, full) : undefined;
  const { actors, links, omitted } = admit(resolved, size?.cap ?? Infinity);
  const setOverflow = (activeOmitted, quietOmitted = 0) => {
    const overflow = [resolved.standbyCount ? `+${resolved.standbyCount} standby` : '',
      activeOmitted ? `+${activeOmitted} active/unread omitted` : '',
      quietOmitted ? `+${quietOmitted} quiet omitted` : ''].filter(Boolean).join(' · ');
    if (scene.overflow.textContent !== overflow) {
      scene.overflow.textContent = overflow;
      scene.overflow.title = overflow;
    }
    return overflow;
  };
  const showFallback = () => {
    const { hiddenActive, hiddenQuiet } = showRoutes(scene, links, resolved, options);
    setOverflow(omitted + hiddenActive, hiddenQuiet);
  };
  const arrivals = observeSignals(scene, resolved.signals);
  if (!size) {
    stopPulse(scene);
    scene.svg?.remove();
    scene.geometry = undefined;
    showFallback();
    return;
  }
  if (!scene.svg) {
    scene.svg = svgElement('svg', { role: 'img' });
    scene.projects = svgElement('g');
    scene.routes = svgElement('g');
    scene.badges = svgElement('g');
    scene.names = svgElement('g');
    scene.svg.append(scene.projects, scene.routes, scene.badges, scene.names);
  }
  const { svg } = scene;
  const className = `topology cito-constellation${stale ? ' stale' : ''}`;
  if (svg.getAttribute('class') !== className) svg.setAttribute('class', className);
  const geometry = JSON.stringify([size, actors.map(({ id, projectKey }) => [id, projectKey]), links.map(({ key }) => key).sort()]);
  if (scene.geometry !== geometry) {
    stopPulse(scene);
    scene.geometry = geometry;
    scene.positions = relax(actors, links, size);
    scene.routeKey = undefined;
    svg.setAttribute('viewBox', `0 0 ${size.width} ${size.height}`);
    svg.setAttribute('style', `display:block;width:100%;height:${size.height}px;margin:0;flex:none`);
  }
  const routeKey = JSON.stringify([links, actors.map(({ label, repo_name }) => [label, repo_name]), Boolean(paused)]);
  if (routeKey !== scene.routeKey || scene.routeLayout.fit) {
    if (svg.parentNode !== container) container.insertBefore(svg, scene.feed);
    paintActors(scene, actors, size, options);
  }
  if (routeKey !== scene.routeKey) {
    stopPulse(scene);
    scene.routeKey = routeKey;
    scene.routeLayout = paintRoutes(scene, actors, links, size, paused);
  }
  const { fit, skippedActive, drawn } = scene.routeLayout;
  if (!fit) {
    svg.remove();
    showFallback();
    return;
  }
  const overflow = setOverflow(omitted + skippedActive);
  const label = `Cito constellation: ${actors.length} actors, ${drawn} routes${overflow ? `; ${overflow}` : ''}`;
  if (svg.getAttribute('aria-label') !== label) svg.setAttribute('aria-label', label);
  if (scene.list) { scene.list.remove(); scene.list = undefined; scene.listKey = undefined; }
  if (paused || model.lifecycle !== 'running') stopPulse(scene);
  else pulseAlong(scene, arrivals.map(({ fromActor, toActor }) => scene.curves.get(direction(fromActor, toActor))).find(Boolean));
}
