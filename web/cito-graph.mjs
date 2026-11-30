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
  function readableTitle({ id, label, kind, listener_id, public_id }) {
    const title = label?.trim();
    if (!title || title === '@Human' || (kind === 'peer' && title === 'Peer')) return;
    const prefix = title.endsWith('…') ? title.slice(0, -1) : '';
    if ([id, listener_id, public_id, address(id)[2]].some((raw) => raw === title || (prefix && raw?.startsWith(prefix)))) return;
    if (/^(?:[a-f\d]{16,}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i.test(title)) return;
    return label;
  }
  function include(node, reported) {
    const { id, kind } = node;
    if (!identifier(id)) return undefined;
    const [key, panelKey, rawKey] = identity(id, node.hub, node.listener_id ?? node.public_id ?? id);
    // Producers may use @Human as a display fallback on a positively typed peer.
    const human = isHuman(node);
    const actorId = human ? HUMAN : key;
    const panel = !human && panelIndex.get(panelKey);
    const persona = panel?.meta?.persona;
    const actor = {
      id: actorId, rawId: id, kind: human ? 'human' : panel ? 'agent' : kind ?? 'peer',
      label: human ? '@Human' : readableTitle(node),
      callsign: panel ? panel.callsign || panel.repo_name || 'Agent' : undefined,
      monogram: human ? '◈' : panel ? options.personaMonogram?.(persona) || panel.monogram || '◇' : '◇',
      repo_name: panel?.repo_name, projectKey: panel?.mission_key,
      archetype: panel ? options.personaArchetype?.(persona) ?? panel.archetype : undefined,
      display_state: panel?.display_state, focused: panelKey != null && panelKey === options.selectedPanelKey,
    };
    if (panel) actor.label = `${actor.monogram} ${actor.callsign}`;
    const previous = actors.get(actorId);
    if (!previous || (panel && !previous.callsign) || (!previous.label && actor.label)) actors.set(actorId, actor);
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
  function endpoint(id, hub, label, kind) {
    if (!identifier(id)) return [];
    const [key, , rawKey] = identity(id, hub);
    const match = observed.get(rawKey)?.actorId ?? aliases.get(key);
    const resolved = match ? [rawKey, match] : !identifier(hub) && byRaw.has(id) ? byRaw.get(id) :
      [rawKey, include({ id, hub, kind, label: kind == null && label === '@Human' ? undefined : label }, false)];
    const actor = actors.get(resolved[1]);
    if (actor && !actor.label) actor.label = readableTitle({ id, label, kind: kind ?? actor.kind });
    if (resolved[0] !== undefined) rawConnected.add(resolved[0]);
    return resolved;
  }
  const signals = (model.signals ?? model.summary_lines ?? []).map((signal) => {
    const [fromRaw, fromActor] = endpoint(signal.from, signal.hub, signal.from_label, signal.from_kind);
    const [toRaw, toActor] = endpoint(signal.to, signal.hub, signal.to_label, signal.to_kind);
    return { ...signal, fromRaw, fromActor, toRaw, toActor };
  });
  const routes = new Map();
  function add(from, to, link) {
    if (!from || !to) return;
    const key = pair(from, to);
    const unread = link.unread_count > 0 ? link.unread_count : Number(link.unread === true);
    let route = routes.get(key);
    if (!route) {
      route = { key, from, to, laneUnread: [0, 0], pairUnread: 0, recent: false, bidirectional: false };
      routes.set(key, route);
    }
    const aggregate = from !== to && link.bidirectional === true;
    route.bidirectional = route.bidirectional || route.from !== from || aggregate;
    route.recent = route.recent || link.recent === true;
    if (aggregate) route.pairUnread += unread;
    else route.laneUnread[Number(route.from !== from)] += unread;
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
  const shortIds = new Set();
  for (const id of [...actors.keys()].sort()) {
    const actor = actors.get(id);
    if (actor.label) continue;
    let short = hash(id) & 0xffff;
    while (shortIds.has(short)) short = (short + 1) & 0xffff;
    shortIds.add(short);
    actor.label = `◇ peer · #${short.toString(16).padStart(4, '0')}`;
  }
  const omittedActive = Math.max(0, (model.omitted_active_routes ?? 0) - rawReconstructed.size);
  const connected = new Set();
  for (const route of routes.values()) {
    connected.add(route.from);
    connected.add(route.to);
    route.unread = route.pairUnread + route.laneUnread[0] + route.laneUnread[1];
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
  const seconds = Math.max(0, Math.floor((now - time) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

export function updateCitoAges(container, nowMs = Date.now()) {
  const scene = scenes.get(container);
  if (!scene || container.contains?.(scene.header) === false) return;
  for (const { age, time, row, title } of scene.ages) {
    const elapsed = Number.isFinite(time) ? formatAge(time, nowMs) : undefined;
    const description = elapsed ? `${elapsed} ago` : 'Age unknown';
    const text = elapsed?.endsWith('s') ? description : elapsed ?? '—';
    if (age.textContent === text) continue;
    age.textContent = text;
    row.title = `${description} · ${title}`;
  }
}

function routeLabel(from, to, options, bidirectional = false) {
  const route = element('span', 'cito-route');
  if (!to) route.textContent = from;
  else {
    const arrow = options.createStatusIcon?.(bidirectional ? 'arrow_both' : 'arrow_right', 'cito-arrow') ??
      element('span', 'cito-arrow', bidirectional ? '↔' : '→');
    route.setAttribute('aria-label', bidirectional ? `${from} and ${to}, both directions` : `${from} to ${to}`);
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
    // Known endpoints use canonical labels; incomplete envelopes can still
    // supply a display label without inventing a topology identity.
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
    const scroll = scrollFeed && scene.ledgerKey !== undefined ? feed.scrollTop : 0;
    scene.ledgerKey = key;
    scene.markdown = options.markdown;
    scene.icon = options.createStatusIcon;
    const fragment = document.createDocumentFragment();
    feed.className = scrollFeed ? 'cito-signals signal-feed' : 'cito-signals';
    if (scrollFeed) feed.tabIndex = 0;
    else feed.removeAttribute?.('tabindex');
    scene.ages = rows.map(({ time, from, to, status, preview }) => {
      const row = element('li', 'signal cito-signal');
      const age = element('span', 'cito-age mono');
      if (Number.isFinite(time)) age.setAttribute('data-ts', time);
      const route = routeLabel(from, to, options);
      const prose = element('span', 'signal-preview');

      if (status === 'Unread') {
        const mark = element('span', 'signal-unread', '● ');
        mark.setAttribute('aria-label', 'Unread');

        prose.append(mark);
      }
      const plain = options.markdown?.stripMarkdown?.(preview) ?? String(preview ?? '').trim();
      if (plain) {
        if (options.markdown?.renderMarkdownInline) prose.append(options.markdown.renderMarkdownInline(preview));
        else prose.append(document.createTextNode(plain));
      }
      row.append(age, route, prose);
      fragment.append(row);
      return { age, time, row, title: `${from} → ${to} · ${status}${plain ? ` · ${plain}` : ''}` };
    });
    if (!rows.length) fragment.append(element('li', 'signal muted', empty));
    feed.textContent = '';
    feed.append(...fragment.children);
    if (scroll) feed.scrollTop = scroll;
  }
  const ageNow = options.nowMs ?? model.now_ms ?? Date.now();
  updateCitoAges(scene.container, ageNow);
}

const style = (node) => typeof getComputedStyle === 'function' ? getComputedStyle(node) : {};
const px = (value) => parseFloat(value) || 0;

function fitRows(group, measureBottom) {
  if (group.hidden) group.hidden = false;
  const rows = Array.from(group.children);
  for (const row of rows) if (row.hidden) row.hidden = false;
  if (!measureBottom) return rows.length;
  const bottom = measureBottom();
  const firstClipped = rows.findIndex((row) => row.getBoundingClientRect().bottom > bottom);
  if (firstClipped < 0) return rows.length;
  for (const row of rows.slice(firstClipped)) row.hidden = true;
  group.hidden = firstClipped === 0;
  return firstClipped;
}

function fitLedger({ container, header, feed }, fitDock) {
  fitRows(feed, fitDock ? () => {
    const css = style(container);
    const dockBottom = container.getBoundingClientRect().bottom - px(css.borderBottomWidth) - px(css.paddingBottom);
    // Budget the ledger immediately after the header, ignoring any topology
    // still mounted above it. Routes may then take only the space left over.
    const ledgerTop = header.getBoundingClientRect().bottom + px(css.rowGap);
    return dockBottom + (feed.getBoundingClientRect().top - ledgerTop);
  } : undefined);
}

function drawable(scene, options, full) {
  const { container, header, feed } = scene;
  const viewport = globalThis.window;
  if (options.collapsed || options.narrow || container.hidden || (viewport?.innerHeight > 0 && viewport.innerHeight < 620)) return;
  const box = container.getBoundingClientRect?.();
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
  const portrait = viewport?.innerWidth < 1024;
  const fullTv = options.tv && width >= 700 && height >= 200;
  const [minW, minH, sprite, font, label, clearance, cap] = large ? [1040, 300, 60, 24, 232, 18, 10] :
    fullTv ? [700, 200, 40, 16, 174, 12, 6] :
      [480, full ? 272 : 132, 20, portrait ? 16 : 12, portrait ? 174 : 112, 12, full && !options.tv ? 12 : 6];
  if (width >= minW && height >= minH) return { width, height, sprite, font, label, clearance, cap };
}

function admit({ actors, routes, omittedActive }, cap) {
  const ids = new Set(actors.some(({ id }) => id === HUMAN) ? [HUMAN] : []);
  const links = [];
  for (const route of routes) {
    if (Number.isFinite(cap) && links.length === ROUTE_LIMIT) break;
    const missing = new Set([route.from, route.to].filter((id) => !ids.has(id)));
    if (ids.size + missing.size > cap) continue;
    for (const id of missing) ids.add(id);
    links.push(route);
  }
  const hidden = routes.length - links.length;
  const hiddenActive = routes.filter(({ activity }) => activity).length - links.filter(({ activity }) => activity).length;
  return { actors: actors.filter(({ id }) => ids.has(id)).sort((a, b) => a.id < b.id ? -1 : 1), links,
    omitted: omittedActive + hiddenActive, quietOmitted: hidden - hiddenActive };
}

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

function lattice(actors, { width, height, sprite, font, label, clearance }, extraLabelHeight) {
  const x0 = width * 0.42, y0 = height * 0.5;
  const left = label / 2 + clearance, top = sprite / 2 + 2;
  const bottom = height - sprite / 2 - font * 2 - extraLabelHeight - 5;
  // Give clustered project actors' ports room below the preceding label row when the dock can spare it.
  const projects = new Set();
  const clustered = actors.some(({ projectKey }) => {
    if (!projectKey) return false;
    if (projects.has(projectKey)) return true;
    projects.add(projectKey);
    return false;
  });
  const row = sprite + font * 2 + extraLabelHeight + 6;
  const pitchX = label + 8, pitchY = clustered && bottom - top >= 2 * (row + clearance) ? row + clearance : row;
  const fitAxis = (anchor, low, high, pitch, slide) => {
    const slotsIn = (span) => Math.floor(span / pitch) + 1;
    const count = slotsIn(high - low);
    const index = slide ? clamp(Math.round((anchor - low) / pitch), 0, count - 1) : slotsIn(anchor - low) - 1;
    const first = slide ? clamp(anchor - index * pitch, low, high - (count - 1) * pitch) : anchor - index * pitch;
    return { first, index, count: slide ? count : slotsIn(high - first) };
  };
  let x = fitAxis(x0, left, width - left, pitchX, false);
  let y = fitAxis(y0, top, bottom, pitchY, false);
  // Keep the human at the focal well unless moving the lattice recovers slots.
  if (x.count * y.count < actors.length) {
    y = fitAxis(y0, top, bottom, pitchY, true);
    if (x.count * y.count < actors.length) x = fitAxis(x0, left, width - left, pitchX, true);
  }
  return { x, y, x0, y0, left, top, bottom, pitchX, pitchY };
}

function relax(actors, links, { width, height }, packing) {
  const { x, y, x0, y0, left, top, bottom, pitchX, pitchY } = packing;
  const humanIndex = actors.findIndex(({ id }) => id === HUMAN);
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
  // Admission has reserved a distinct legal slot for every actor.
  const crowded = pts.some((a, i) => pts.some((b, j) => i < j && Math.abs(a.x - b.x) < pitchX && Math.abs(a.y - b.y) < pitchY));
  if (crowded) {
    const slots = [];
    for (let row = 0; row < y.count; row++) {
      for (let col = 0; col < x.count; col++) {
        const slot = { x: x.first + col * pitchX, y: y.first + row * pitchY };
        if (humanIndex >= 0 && col === x.index && row === y.index) Object.assign(pts[humanIndex], slot);
        else slots.push(slot);
      }
    }
    pts.forEach((p, i) => {
      if (actors[i].id === HUMAN) return;
      let best = 0, distance = Infinity;
      slots.forEach(({ x, y }, j) => {
        const d = ((x - p.x) / pitchX) ** 2 + ((y - p.y) / pitchY) ** 2;
        if (d < distance) { best = j; distance = d; }
      });
      Object.assign(p, slots.splice(best, 1)[0]);
    });
  }
  return new Map(actors.map(({ id }, i) => [id, { x: Math.round(pts[i].x), y: Math.round(pts[i].y) }]));
}

const ACTOR_PAD = 5;
const rect = (x, y, w, h, pad = 0) => ({ left: x - pad, top: y - pad, right: x + w + pad, bottom: y + h + pad });
const overlaps = (a, b) => a.left <= b.right && b.left <= a.right && a.top <= b.bottom && b.top <= a.bottom;
function cubicPoint([a, b, c, d], t) {
  const s = 1 - t;
  const axis = (k) => s ** 3 * a[k] + 3 * s * s * t * b[k] + 3 * s * t * t * c[k] + t ** 3 * d[k];
  return { x: axis('x'), y: axis('y') };
}

function cubic(points) {
  const [startPos, c1, c2, endPos] = points;
  const xy = ({ x, y }) => `${x} ${y}`;
  return { d: `M ${xy(startPos)} C ${xy(c1)}, ${xy(c2)}, ${xy(endPos)}`, startPos, endPos, tipFrom: c2,
    point: (t) => cubicPoint(points, t) };
}

const midpoint = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

function cubicHull(points) {
  const [a, b, c, d] = points;
  const left = Math.min(a.x, b.x, c.x, d.x), right = Math.max(a.x, b.x, c.x, d.x);
  const top = Math.min(a.y, b.y, c.y, d.y), bottom = Math.max(a.y, b.y, c.y, d.y);
  return { points, left, right, top, bottom, span: Math.max(right - left, bottom - top), halves: undefined };
}

const halfPoint = ([a, b, c, d]) => ({ x: (a.x + 3 * b.x + 3 * c.x + d.x) / 8,
  y: (a.y + 3 * b.y + 3 * c.y + d.y) / 8 });

function splitHull(hull, center) {
  if (!hull.halves) {
    const [a, b, c, d] = hull.points;
    const ab = midpoint(a, b), bc = midpoint(b, c), cd = midpoint(c, d);
    const e = midpoint(ab, bc), f = midpoint(bc, cd), m = center ?? halfPoint(hull.points);
    hull.halves = [cubicHull([a, ab, e, m]), cubicHull([m, f, cd, d])];
  }
  return hull.halves;
}

function pointClear({ x, y }, labels, disks) {
  for (const { left, top, right, bottom } of labels) if (left <= x && x <= right && top <= y && y <= bottom) return false;
  for (const p of disks) if ((x - p.x) ** 2 + (y - p.y) ** 2 <= p.r ** 2) return false;
  return true;
}

function outsideLabel(hull, label) {
  if (!overlaps(hull, label)) return true;
  if (hull.span <= 0.25) return false;
  const center = hull.halves?.[0].points[3] ?? halfPoint(hull.points);
  if (center.x >= label.left && center.x <= label.right && center.y >= label.top && center.y <= label.bottom) return false;
  const [first, second] = splitHull(hull, center);
  return outsideLabel(first, label) && outsideLabel(second, label);
}

function outsideDisk(hull, disk) {
  const { x, y, r } = disk;
  const dx = Math.max(0, hull.left - x, x - hull.right), dy = Math.max(0, hull.top - y, y - hull.bottom);
  if (dx * dx + dy * dy > r * r) return true;
  if (hull.span <= 0.25) return false;
  const center = hull.halves?.[0].points[3] ?? halfPoint(hull.points);
  if ((center.x - x) ** 2 + (center.y - y) ** 2 <= r * r) return false;
  const [first, second] = splitHull(hull, center);
  return outsideDisk(first, disk) && outsideDisk(second, disk);
}

function hullClear(hull, labels, disks) {
  const [a, b, c, d] = hull.points;
  if (!pointClear(halfPoint(hull.points), labels, disks) ||
      !pointClear({ x: (27 * a.x + 27 * b.x + 9 * c.x + d.x) / 64,
        y: (27 * a.y + 27 * b.y + 9 * c.y + d.y) / 64 }, labels, disks) ||
      !pointClear({ x: (a.x + 9 * b.x + 27 * c.x + 27 * d.x) / 64,
        y: (a.y + 9 * b.y + 27 * c.y + 27 * d.y) / 64 }, labels, disks)) return false;
  // Certify each obstacle independently, reusing each De Casteljau split
  // across obstacles and the later twin check instead of copying obstacle lists.
  for (const label of labels) if (!outsideLabel(hull, label)) return false;
  for (const disk of disks) if (!outsideDisk(hull, disk)) return false;
  return true;
}

function closePoints(p, q) {
  const dx = p.x - q.x, dy = p.y - q.y;
  return dx * dx + dy * dy < 9;
}

function hullsSeparated(a, b) {
  const x = a.left > b.right ? a.left - b.right : b.left > a.right ? b.left - a.right : 0;
  if (x >= 3) return true;
  const y = a.top > b.bottom ? a.top - b.bottom : b.top > a.bottom ? b.top - a.bottom : 0;
  if (x * x + y * y >= 9) return true;
  if (closePoints(a.points[0], b.points[0]) || closePoints(a.points[3], b.points[3]) ||
      closePoints(a.points[0], b.points[3]) || closePoints(a.points[3], b.points[0])) return false;
  // A close sample can reject a pair, but only disjoint bounds can certify
  // its clearance. An ambiguous subpixel hull must never approve a crossing.
  if (a.span < b.span) { const temp = a; a = b; b = temp; }
  if (a.span <= 0.25) return false;
  const [first, second] = splitHull(a);
  const center = first.points[3], dx = a.points[3].x - a.points[0].x, dy = a.points[3].y - a.points[0].y;
  // Look for a failed certificate in the half closer to the opposing hull first.
  if (dx * (b.left + b.right - 2 * center.x) + dy * (b.top + b.bottom - 2 * center.y) > 0) {
    return hullsSeparated(second, b) && hullsSeparated(first, b);
  }
  return hullsSeparated(first, b) && hullsSeparated(second, b);
}

function curves(from, to, positions, labels, { sprite, width, height }, twin) {
  const a = positions.get(from), b = positions.get(to);
  const r = sprite / 2, dock = r + 7;
  const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
  // Keep control points inside the frame, which also bounds the whole cubic.
  const snap = (value, limit) => Math.round(2 * clamp(value, 5, limit - 5)) / 2;
  const at = (p, x, y) => ({ x: snap(p.x + x, width), y: snap(p.y + y, height) });
  const disks = [...positions].map(([id, p]) => ({ ...p, r: id === from || id === to ? r : r + 3 }));
  // Callers admit both ports before testing the cubic interior.
  const fit = (points) => {
    const hull = cubicHull(points);
    if (hullClear(hull, labels, disks)) return hull;
  };
  if (!length) {
    // Prefer an upper loop, then try either shoulder if the label row above blocks it.
    const side = a.x < width / 2 ? 1 : -1;
    const up = [0, -1], shoulders = [[side, 0], [-side, 0]];
    for (const [ux, uy] of a.y >= 2 * dock + 5 ? [up, ...shoulders] : [...shoulders, up]) {
      const p = (reach, across) => at(a, ux * reach - uy * across, uy * reach + ux * across);
      const start = p(dock, -r * 0.7), end = p(dock, r * 0.7);
      if (!pointClear(start, labels, disks) || !pointClear(end, labels, disks)) continue;
      const loop = fit([start, p(2 * dock, -dock), p(2 * dock, dock), end]);
      if (loop) return [cubic(loop.points)];
    }
  } else {
    const ux = dx / length, uy = dy / length;
    const point = (p, along, across) => at(p, along * ux - across * uy, along * uy + across * ux);
    const shoulder = (p, c, along, bow, offset, steer) => {
      if (!bow) return point(p, along, offset / 2);
      const x = c.x - p.x, y = c.y - p.y;
      const forward = x * ux + y * uy, side = (y * ux - x * uy) * steer;
      const scale = dock / (Math.hypot(forward, side) || dock);
      return point(p, forward * scale, side * scale + offset / 2);
    };
    const lane = twin ? Math.max(10, r * 0.55) : 0;
    const bows = [0, 0.5, -0.5, 1, -1, 1.5, -1.5, 2, -2, 3, -3];
    const reach = Math.max(dock, length / 3);
    const arm = (base, along, bow, steer, offset) => {
      const control = point(base, along, bow * dock + offset);
      return { port: shoulder(base, control, Math.sign(along) * dock, bow, offset, steer), control };
    };
    const through = (start, end) => fit([start.port, start.control, end.control, end.port]);
    const reaches = new Set([reach, dock, dock / 2]);
    const steers = [1, 0.3, 2, 0];
    const extent = (x, y) => Math.abs(x) * (width - 10) + Math.abs(y) * (height - 10);
    const long = extent(ux, uy), normal = extent(-uy, ux) / dock;
    const mirror = (values) => values.flatMap((value) => [value, -value]);
    const compact = [...bows, ...mirror([4, 5])];
    const spread = (span, steps) => [...new Set([...steps, span / 3, span * 2 / 3, span]
      .map((value) => Math.min(value, span)))];
    if (!twin) {
      for (const along of reaches) for (const bow of bows) {
        const start = arm(a, along, bow, 1, 0), end = arm(b, -along, bow, 1, 0);
        if (!pointClear(start.port, labels, disks) || !pointClear(end.port, labels, disks)) continue;
        const hull = through(start, end);
        if (hull) return [cubic(hull.points)];
      }
      const shoulders = [0, ...mirror(spread(normal, [0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]))];
      const lengths = new Set([length / 2, ...reaches, ...spread(long, [2, 3, 4, 5, 6, 6.75, 8, 10].map((n) => n * dock))]);
      for (const steer of steers) for (const along of lengths) {
        const options = (base, distance) => shoulders.map((bow) => arm(base, distance, bow, steer, 0))
          .filter(({ port }) => pointClear(port, labels, disks));
        const starts = options(a, along), ends = options(b, -along);
        for (const start of starts) for (const end of ends) {
          const hull = through(start, end);
          if (hull) return [cubic(hull.points)];
        }
      }
      return;
    }
    // A large constellation can contend for the same narrow passages across
    // many links. Spend its search on distinct shoulder directions rather
    // than certifying every cross-product of almost identical lanes.
    const dense = positions.size > 8;
    const wide = [...new Set([...compact, ...mirror([normal / 3, normal].filter((bow) => bow > 5))])];
    const lengths = new Set([...reaches, length / 2, length * 2 / 3, ...(!dense ? [length * 3 / 4, long] : []),
      ...(dense ? [4, 6.75] : [2, 4, 6.75]).map((n) => Math.min(n * dock, long))]);
    const pools = [[], []];
    const ports = pools.map(() => [new Map(), new Map()]);
    const armSets = new Map();
    const arms = (atStart, along, steer, i) => {
      const index = `${atStart},${along},${steer},${i}`;
      if (armSets.has(index)) return armSets.get(index);
      const offset = i ? -lane : lane;
      const base = atStart ? a : b, sign = atStart ? 1 : -1;
      const portCache = ports[i][Number(!atStart)];
      const entries = wide.map((bow) => {
        const { port, control } = arm(base, sign * along, bow, steer, offset);
        const key = `${port.x},${port.y};${control.x},${control.y}`;
        if (!portCache.has(key)) portCache.set(key, pointClear(port, labels, disks) ? { port, control, arcs: new Map() } : null);
        return portCache.get(key);
      });
      armSets.set(index, entries);
      return entries;
    };
    const laneHull = (start, end, i) => {
      if (!start || !end) return;
      if (!start.arcs.has(end)) {
        const hull = through(start, end);
        if (hull) {
          hull.stations = [0.15, 0.5, 0.85].map((t) => {
            const p = cubicPoint(hull.points, t);
            return ux * (p.y - a.y) - uy * (p.x - a.x);
          });
          pools[i].push(hull);
        }
        start.arcs.set(end, hull);
      }
      return start.arcs.get(end);
    };
    const gap = (p, q) => Math.min(p.stations[0] - q.stations[0], p.stations[1] - q.stations[1], p.stations[2] - q.stations[2]);
    const separated = (p, q) => p && q && gap(p, q) >= 6 && hullsSeparated(p, q);
    const drawPair = (p, q) => [cubic(p.points), cubic([...q.points].reverse())];
    const grid = (along, end, steer, tuples, visit, requireBoth = false) => {
      const a0 = arms(true, along, steer, 0), a1 = arms(true, along, steer, 1);
      const b0 = arms(false, end, steer, 0), b1 = arms(false, end, steer, 1);
      if (requireBoth && ((!pools[0].length && (!a0.some(Boolean) || !b0.some(Boolean))) ||
          (!pools[1].length && (!a1.some(Boolean) || !b1.some(Boolean))))) return;
      for (let i = 0; i < tuples.length; i++) {
        const tuple = tuples[i], first = tuple[0], last = tuple[1];
        if (!(a0[first] && b0[last]) && !(a1[first] && b1[last])) continue;
        const result = visit(a0[first], b0[last], a1[first], b1[last]);
        if (result) return result;
      }
    };
    const shared = (a0, b0, a1, b1) => {
      const p = laneHull(a0, b0, 0), q = laneHull(a1, b1, 1);
      if (separated(p, q)) return drawPair(p, q);
    };
    const symmetric = wide.map((_, i) => [i, i]);
    for (const along of reaches) {
      const arcs = grid(along, along, 1, symmetric.slice(0, bows.length), shared);
      if (arcs) return arcs;
    }
    for (const steer of dense ? [1, 0.3] : steers) for (const along of lengths) {
      const arcs = grid(along, along, steer, symmetric, shared);
      if (arcs) return arcs;
    }
    const shoulders = (indices) => indices.flatMap((first) => indices.map((last) => [first, last]));
    const compactShoulders = shoulders(compact.map((_, i) => i).filter((i) => !dense || Number.isInteger(compact[i])))
      .filter(([first, last]) => first !== last);
    for (const steer of dense ? [1] : steers) for (const along of lengths) {
      const arcs = grid(along, along, steer, compactShoulders, shared);
      if (arcs) return arcs;
    }
    // Stations rank fallback pairs but never certify clearance. Only a
    // bounded shortlist advances to the expensive continuous twin check.
    const [forward, reverse] = pools;
    const shortlist = [];
    const limit = 32;
    const nominate = (p, q) => {
      if (!dense) {
        if (separated(p, q)) return drawPair(p, q);
        return;
      }
      const score = gap(p, q);
      if (score < 6 || (shortlist.length === limit && score <= shortlist[limit - 1].score) ||
          closePoints(p.points[0], q.points[0]) || closePoints(p.points[3], q.points[3])) return;
      const i = shortlist.findIndex((entry) => score > entry.score);
      if (i === -1) shortlist.push({ p, q, score });
      else shortlist.splice(i, 0, { p, q, score });
      if (shortlist.length > limit) shortlist.pop();
    };
    const certify = () => {
      const pair = shortlist.find(({ p, q }) => hullsSeparated(p, q));
      shortlist.length = 0;
      if (pair) return drawPair(pair.p, pair.q);
    };
    for (const p of forward) for (const q of reverse) {
      const arcs = nominate(p, q);
      if (arcs) return arcs;
    }
    const matched = certify();
    if (matched) return matched;
    const match = (start, end, i) => {
      if (!start || !end || start.arcs.has(end)) return;
      const hull = laneHull(start, end, i);
      if (!hull) return;
      for (const other of pools[1 - i]) {
        const arcs = i ? nominate(other, hull) : nominate(hull, other);
        if (arcs) return arcs;
      }
    };
    const straddle = (a0, b0, a1, b1) => match(a0, b0, 0) ?? match(a1, b1, 1);
    const full = shoulders(wide.map((_, i) => i).filter((i) => !dense || i >= compact.length || Number.isInteger(wide[i])));
    const outerShoulders = full.filter(([first, last]) => first >= compact.length || last >= compact.length);
    const asymmetric = [[2 / 3, 1 / 3], [3 / 4, 1 / 4], [1 / 2, 1 / 4]]
      .flatMap(([a, b]) => [[a * length, b * length], [b * length, a * length]]);
    // A blocked end can need a longer shoulder at one port, not both.
    for (const steer of [1, 2]) {
      for (const [along, end] of asymmetric) {
        const arcs = grid(along, end, steer, dense ? outerShoulders : full, straddle, true) ?? certify();
        if (arcs) return arcs;
      }
      for (const along of lengths) {
        const arcs = grid(along, along, steer, outerShoulders, straddle, true) ?? certify();
        if (arcs) return arcs;
      }
    }
  }
}

function fitText(node, text, width, measure, lineStep = 0) {
  const fits = (copy) => measure(node, copy) <= width;
  const ellipsize = (word) => {
    const chars = Array.from(word);
    const prefix = (n) => chars.slice(0, n).join('') + '…';
    let lo = 0, hi = chars.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (fits(prefix(mid))) lo = mid;
      else hi = mid - 1;
    }
    return prefix(lo);
  };
  if (!lineStep) {
    node.textContent = ellipsize(text);
    return;
  }
  const lines = [];
  let line = '';
  for (const token of text.trim().split(/\s+/)) {
    const next = line ? `${line} ${token}` : token;
    if (fits(next)) line = next;
    else {
      if (line) lines.push(line);
      if (lines.length === 2) {
        const last = lines[1];
        if (!last.endsWith('…')) lines[1] = fits(last + '…') ? last + '…' : ellipsize(last);
        line = '';
        break;
      }
      line = fits(token) ? token : ellipsize(token);
    }
  }
  if (line) lines.push(line);
  node.textContent = '';
  if (lines.length === 1) node.textContent = lines[0];
  else lines.forEach((copy, i) => node.append(svgElement('tspan', { x: 0, dy: i ? lineStep : 0 }, copy)));
}

function paintActors(scene, actors, size, options) {
  const { names, nodes } = scene;
  const pending = [];
  const radius = size.sprite / 2, lineStep = size.font + 2, baseline = radius + size.font - 2;
  const ink = 'paint-order:stroke;stroke:var(--ground);stroke-width:3px;stroke-linejoin:round';
  const attrs = { 'text-anchor': 'middle',
    style: `font:500 ${size.font}px var(--font-sans,sans-serif);fill:var(--text,currentColor);${ink}` };
  const repoY = radius + size.font * 2 - 4;
  const ids = new Set(actors.map(({ id }) => id));
  for (const [id, { group }] of nodes) if (!ids.has(id)) { group.remove(); nodes.delete(id); }
  for (const actor of actors) {
    const { id, label, monogram, repo_name, focused, archetype, display_state } = actor;
    const cache = options.spriteCache;
    const poses = cache?.get?.(archetype);
    const state = options.spritePose?.(display_state) ?? display_state;
    const frame = id === HUMAN ? cache?.human?.[0] : (poses?.get(state) ?? poses?.get('working'))?.[0];
    const url = frame && options.spriteDataUrl?.(frame);
    const png = typeof url === 'string' && url.startsWith('data:image/png;base64,') ? url : undefined;
    const key = JSON.stringify([actor, size.sprite, size.font, size.label]);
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
    group.textContent = '';
    group.append(svgElement('title', {}, repo_name ? `${label} · ${repo_name}` : label));
    const urgent = state === 'blocked';
    const ink = urgent ? 'var(--danger)' : state === 'working' ? 'var(--good)' : 'var(--accent)';
    group.append(svgElement('circle', { r: radius, class: `peer${focused ? ' focused' : ''}`,
      style: `fill:var(--ground);stroke:${focused && !urgent ? 'var(--focus)' : ink};stroke-width:${focused ? 2 : 1}px` }));
    if (png) {
      const zoom = Math.max(1, Math.floor(size.sprite / (frame.width || 20)));
      const w = (frame.width || 20) * zoom, h = (frame.height || 20) * zoom;
      group.append(svgElement('image', { href: png, x: -Math.floor(w / 2), y: -Math.floor(h / 2), width: w, height: h,
        style: 'image-rendering:pixelated' }));
    } else group.append(svgElement('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central',
      style: `font-size:${size.font}px;fill:${ink}` }, monogram));
    const name = svgElement('text', { ...attrs, class: 'cito-actor-name', y: baseline }, label);
    group.append(name);
    const repo = repo_name && svgElement('text', { ...attrs, class: 'cito-actor-repo', y: repoY,
      style: `font:${size.font}px var(--font-sans,sans-serif);${ink}` }, repo_name);
    if (repo) group.append(repo);
    pending.push({ record, name, repo, label, repo_name, wrapHeight: 0 });
  }
  // Batch the initial ink reads and final obstacle measurements, so mounting
  // a fresh lattice does not force layout for each actor's writes.
  // Scope font metrics to this paint: subsequent paints may see new fonts.
  const measure = () => {
    const lengths = new Map();
    return (node, text) => {
      if (!lengths.has(text)) {
        if (node.textContent !== text) node.textContent = text;
        lengths.set(text, node.getComputedTextLength?.() ?? 0);
      }
      return lengths.get(text);
    };
  };
  const nameLength = measure(), repoLength = measure();
  const overflow = pending.flatMap((entry) => {
    const nameFits = nameLength(entry.name, entry.label) <= size.label;
    const repoFits = !entry.repo || repoLength(entry.repo, entry.repo_name) <= size.label;
    return nameFits && repoFits ? [] : [{ entry, nameFits, repoFits }];
  });
  for (const { entry, nameFits, repoFits } of overflow) {
    const { name, repo, label, repo_name } = entry;
    if (!nameFits) fitText(name, label, size.label, nameLength, lineStep);
    if (name.children.length > 1) entry.wrapHeight = lineStep;
    if (repo) {
      if (!repoFits) fitText(repo, repo_name, size.label, repoLength);
      if (entry.wrapHeight) repo.setAttribute('y', repoY + entry.wrapHeight);
    }
  }
  const bounds = (node, y, extra = 0) => {
    const box = node.getBBox?.();
    if (box?.width && box.height) return rect(box.x, box.y, box.width, box.height, ACTOR_PAD);
    const width = Math.min(node.getComputedTextLength?.() || size.label, size.label);
    return rect(-width / 2, y - size.font, width, size.font * 1.25 + extra, ACTOR_PAD);
  };
  for (const { record, name, repo, wrapHeight } of pending) {
    record.obstacles = [rect(-radius, -radius, size.sprite, size.sprite, 5), bounds(name, baseline, wrapHeight)];
    // A wrapped name without a repository still has a lower second baseline
    // than the unwrapped name/repository pair used by the layout budget.
    record.extraLabelHeight = wrapHeight && (repo ? wrapHeight : 4);
    if (repo) record.obstacles.push(bounds(repo, repoY + wrapHeight));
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

function paintRoutes(scene, actors, links, size) {
  const { routes, projects, leaders, badges, positions } = scene;
  projects.textContent = routes.textContent = leaders.textContent = badges.textContent = '';
  const labelBoxes = [];
  const placed = actors.flatMap(({ id }) => {
    const { x, y } = positions.get(id);
    const boxes = scene.nodes.get(id).obstacles.map(({ left, top, right, bottom }) =>
      ({ left: left + x, right: right + x, top: top + y, bottom: bottom + y }));
    // Text needs room for its painted outline; badges keep the full actor padding.
    const inset = ACTOR_PAD - 2;
    for (const { left, top, right, bottom } of boxes.slice(1)) {
      labelBoxes.push({ left: left + inset, top: top + inset, right: right - inset, bottom: bottom - inset });
    }
    return boxes;
  });
  const previous = new Map();
  for (const { id, projectKey } of actors) {
    if (!projectKey) continue;
    const neighbor = previous.get(projectKey);
    const arc = neighbor && curves(neighbor, id, positions, labelBoxes, size)?.[0];
    if (arc) projects.append(svgElement('path', { class: 'cito-project-arc', d: arc.d,
      fill: 'none', stroke: 'var(--chart-grid)', 'stroke-width': 1, 'stroke-dasharray': '2 4' }));
    previous.set(projectKey, id);
  }
  scene.curves = new Map();
  const labels = new Map(actors.map(({ id, label }) => [id, label]));
  const drawnKeys = new Set();
  for (const { key, from, to, unread, laneUnread, pairUnread, recent, focused, bidirectional } of links) {
    const arcs = curves(from, to, positions, labelBoxes, size, bidirectional);
    if (!arcs) continue;
    drawnKeys.add(key);
    const pairTotal = pairUnread > 0;
    for (const [i, arc] of arcs.entries()) {
      const [a, b] = i ? [to, from] : [from, to];
      scene.curves.set(direction(a, b), arc);
      const badgeCount = pairTotal ? (i ? 0 : unread) : laneUnread[i];
      const tone = (pairTotal || badgeCount) ? 'unread' : recent ? 'recent' : 'quiet';
      const ink = tone === 'unread' ? 'var(--violet)' : tone === 'recent' ? 'var(--cpu)' : 'var(--subtle)';
      const edge = svgElement('path', { class: `edge ${tone}${focused ? ' focused' : ''}`,
        d: arc.d, fill: 'none', stroke: ink, 'stroke-width': focused ? 4 : 2 });
      const laneTitle = `${labels.get(a)} → ${labels.get(b)}`;
      const badgeTitle = pairTotal ? `${labels.get(from)} ↔ ${labels.get(to)} · ${unread} unread across both directions` :
        `${laneTitle} · ${badgeCount} unread`;
      edge.append(svgElement('title', {}, !pairTotal && badgeCount ? badgeTitle : laneTitle));
      routes.append(svgElement('path', { class: 'edge-underlay', d: arc.d, fill: 'none', stroke: 'var(--ground)',
        'stroke-width': size.font >= 24 ? 9 : 5 }), edge);
      const tip = arc.endPos, base = arc.tipFrom;
      const angle = Math.atan2(tip.y - base.y, tip.x - base.x) * 180 / Math.PI;
      routes.append(svgElement('path', { class: 'cito-route-tip', d: 'M0 0 L-7 -4 L-7 4 Z', fill: ink,
        transform: `translate(${tip.x} ${tip.y}) rotate(${angle})` }));
      if (!badgeCount) continue;
      const text = `${pairTotal ? '↔ ' : ''}•${badgeCount}`;
      const h = size.font + 4, w = text.length * size.font * 0.65 + 8;
      const point = arc.point(pairTotal ? 0.5 : 0.78);
      const dock = dockBadge(point, w, h, size, placed);
      if (!dock) {
        if (pairTotal) edge.append(svgElement('desc', {}, badgeTitle));
        continue;
      }
      const { x, y } = dock;
      const badge = svgElement('g', { class: 'edge-unread-badge', 'aria-label': badgeTitle });
      if (x !== point.x || y !== point.y) leaders.append(svgElement('line', { x1: point.x, y1: point.y, x2: x, y2: y,
        stroke: 'var(--violet)', 'stroke-dasharray': '2 2' }));
      badge.append(svgElement('rect', { x: x - w / 2, y: y - h / 2, width: w, height: h, rx: h / 2,
        stroke: 'var(--violet)', fill: 'var(--ground)' }), svgElement('text', { x, y, 'text-anchor': 'middle',
        'dominant-baseline': 'central', style: `font-size:${size.font}px;fill:var(--violet)` }, text));
      badges.append(badge);
    }
  }
  return drawnKeys;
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
  scene.routes.append(dot);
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

function clearRoutes(scene) {
  scene.list?.remove();
  scene.list = scene.listKey = scene.listIcon = undefined;
}

function showRoutes(scene, routes, resolved, options, full) {
  const rows = routes.length ? routes.map(({ from, to, unread, bidirectional }) =>
    [resolved.label(from), resolved.label(to), unread, bidirectional]) : resolved.actors.map(({ label }) => [label]);
  const noneHidden = { hiddenActive: 0, hiddenQuiet: 0 };
  if (!rows.length) { clearRoutes(scene); return noneHidden; }
  if (!scene.list) {
    scene.list = element('ul', 'cito-route-list');
    scene.list.setAttribute('style', 'list-style:none;padding:0');
    scene.container.insertBefore(scene.list, scene.feed);
  }
  const key = JSON.stringify(rows);
  const { list } = scene;
  const label = scene.svg?.parentNode === scene.container ? 'Omitted Cito routes' : 'Canonical Cito routes';
  if (list.getAttribute('aria-label') !== label) list.setAttribute('aria-label', label);
  if (scene.listKey !== key || scene.listIcon !== options.createStatusIcon) {
    scene.listKey = key;
    scene.listIcon = options.createStatusIcon;
    list.textContent = '';
    for (const [from, to, unread, bidirectional] of rows) {
      const row = element('li', 'cito-canonical-route');
      row.append(routeLabel(from, to, options, bidirectional));
      if (unread) row.append(element('span', 'signal-unread', ` · •${unread} unread`));
      list.append(row);
    }
  }
  // Refit even on a cache hit: unchanged routes can have a different height budget.
  const shown = fitRows(list, full || options.collapsed ? undefined : () => list.getBoundingClientRect().bottom);
  const hiddenRoutes = routes.slice(shown);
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
  const actorCount = resolved.actors.length;
  const prefix = `◈ CITO MESH · ${actorCount} ${actorCount === 1 ? 'actor' : 'actors'} · `;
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
    scene.expand.addEventListener('click', () => scene.onExpand?.());
    scene.header.append(scene.expand);
  } else if (typeof scene.onExpand !== 'function' && scene.expand) {
    scene.expand.remove();
    scene.expand = undefined;
  }
  renderLedger(scene, model, resolved, full, options);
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
  const arrivals = observeSignals(scene, resolved.signals);
  const fitDock = !full && !options.collapsed && container.clientHeight > 0;
  const fallback = () => {
    stopPulse(scene);
    scene.svg?.remove();
    scene.geometry = undefined;
    const { links, omitted, quietOmitted } = admit(resolved, Infinity);
    const fitFallback = () => {
      fitLedger(scene, fitDock);
      const { hiddenActive, hiddenQuiet } = showRoutes(scene, links, resolved, options, full);
      setOverflow(omitted + hiddenActive, quietOmitted + hiddenQuiet);
    };
    setOverflow(omitted, quietOmitted);
    const height = fitDock ? scene.header.getBoundingClientRect().height : 0;
    fitFallback();
    // Dock omissions can add a header line, reducing both budgets.
    if (fitDock && scene.header.getBoundingClientRect().height > height) fitFallback();
  };
  const fitConstellation = () => {
    fitLedger(scene, fitDock);
    let measured = drawable(scene, options, full);
    if (!measured && fitDock && scene.feed.children.length > 1 && !scene.feed.children[1].hidden) {
      // Keep the constellation and omission counts ahead of the second ledger row.
      scene.feed.children[1].hidden = true;
      measured = drawable(scene, options, full);
    }
    return measured;
  };
  setOverflow(resolved.omittedActive);
  let size = resolved.actors.length ? fitConstellation() : undefined;
  if (!size) return fallback();
  if (!scene.svg) {
    scene.svg = svgElement('svg', { role: 'img' });
    scene.projects = svgElement('g');
    scene.routes = svgElement('g');
    scene.leaders = svgElement('g');
    scene.badges = svgElement('g');
    scene.names = svgElement('g');
    scene.svg.append(scene.projects, scene.routes, scene.leaders, scene.badges, scene.names);
  }
  const { svg } = scene;
  const className = `topology cito-constellation${stale ? ' stale' : ''}`;
  if (svg.getAttribute('class') !== className) svg.setAttribute('class', className);
  if (svg.parentNode !== container) container.insertBefore(svg, scene.list ?? scene.feed);
  let admitted = admit(resolved, size.cap);
  const shrinkTo = (measured) => {
    if (measured.height >= size.height) return false;
    size = measured;
    if (admitted.actors.length > size.cap) admitted = admit(resolved, size.cap);
    return true;
  };
  while (true) {
    paintActors(scene, admitted.actors, size, options);
    const { actors, links } = admitted;
    const extraLabelHeight = Math.max(0, ...actors.map(({ id }) => scene.nodes.get(id).extraLabelHeight));
    const height = fitDock ? scene.header.getBoundingClientRect().height : 0;
    setOverflow(admitted.omitted, admitted.quietOmitted);
    if (fitDock && scene.header.getBoundingClientRect().height > height) {
      const measured = fitConstellation();
      if (!measured) return fallback();
      if (shrinkTo(measured)) continue;
    }
    const packing = lattice(actors, size, extraLabelHeight);
    if (actors.length > packing.x.count * packing.y.count) {
      // Refit after each reduction: losing a wrapped label can recover a row.
      admitted = admit(resolved, actors.length - 1);
      continue;
    }
    const geometry = JSON.stringify([size, extraLabelHeight, actors.map(({ id, projectKey }) => [id, projectKey]),
      links.map(({ key }) => key).sort()]);
    if (scene.geometry !== geometry) {
      stopPulse(scene);
      scene.geometry = geometry;
      scene.positions = relax(actors, links, size, packing);
      for (const { id } of actors) {
        const { x, y } = scene.positions.get(id);
        scene.nodes.get(id).group.setAttribute('transform', `translate(${x} ${y})`);
      }
      scene.routeKey = undefined;
      svg.setAttribute('viewBox', `0 0 ${size.width} ${size.height}`);
      svg.setAttribute('style', `display:block;width:100%;height:${size.height}px;margin:0;flex:none`);
    }
    const routeKey = JSON.stringify([links, actors.map(({ label, repo_name }) => [label, repo_name])]);
    if (routeKey !== scene.routeKey) {
      stopPulse(scene);
      scene.drawnKeys = paintRoutes(scene, actors, links, size);
      scene.routeKey = routeKey;
    }
    const omittedRoutes = resolved.routes.filter(({ key }) => !scene.drawnKeys.has(key));
    const activeOmitted = omittedRoutes.filter(({ activity }) => activity > 0).length;
    const beforeOverflow = fitDock ? scene.header.getBoundingClientRect().height : 0;
    const overflow = setOverflow(resolved.omittedActive + activeOmitted, omittedRoutes.length - activeOmitted);
    if (fitDock && scene.header.getBoundingClientRect().height > beforeOverflow) {
      const measured = fitConstellation();
      if (!measured) return fallback();
      if (shrinkTo(measured)) continue;
    }
    const label = `Cito constellation: ${actors.length} actors, ${scene.drawnKeys.size} routes${overflow ? `; ${overflow}` : ''}`;
    if (svg.getAttribute('aria-label') !== label) svg.setAttribute('aria-label', label);
    if (full && !options.tv && omittedRoutes.length) showRoutes(scene, omittedRoutes, resolved, options, full);
    else clearRoutes(scene);
    break;
  }
  if (paused || model.lifecycle !== 'running') stopPulse(scene);
  else pulseAlong(scene, arrivals.map(({ fromActor, toActor }) => scene.curves.get(direction(fromActor, toActor))).find(Boolean));
}
