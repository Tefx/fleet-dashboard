const NS = 'http://www.w3.org/2000/svg';
const ROUTE_LIMIT = 12;
const SIGNAL_HISTORY_LIMIT = 4096;
const scenes = new WeakMap();
const identifier = (value) => typeof value === 'string' && value.length > 0;
const direction = (from, to) => JSON.stringify([from, to]);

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
  return Boolean(model && (citoUncertain || model.actors?.length || model.routes?.length || model.signals?.length ||
    model.unread_count || model.unread_count === null || model.topology_counts?.standby_count ||
    model.topology_counts?.omitted_active_routes));
}

export function normalizePanelBindings(model, panelKey) {
  const bindings = model?.panel_bindings;
  if (panelKey == null || bindings == null || !Object.prototype.hasOwnProperty.call(bindings, panelKey)) return [];
  const value = bindings[panelKey];
  return (Array.isArray(value) ? value : [value])
    .filter((row) => row != null && typeof row === 'object' && !Array.isArray(row));
}

function joinPanel(actor, panel, panelKey, options) {
  const focused = panelKey != null && (options.selectedPanelKey == null ? panel?.focused === true : panelKey === options.selectedPanelKey);
  if (!panel) return { ...actor, focused };
  const persona = panel.meta?.persona ?? panel.persona;
  const callsign = panel.callsign || panel.repo_name || 'Agent';
  const monogram = options.personaMonogram?.(persona) || panel.monogram || '◇';
  return { ...actor, kind: 'agent', label: `${monogram} ${callsign}`, callsign, persona, monogram,
    repo_name: panel.repo_name, projectKey: panel.mission_key, archetype: options.personaArchetype?.(persona) ?? panel.archetype,
    display_state: panel.display_state, stale: panel.stale, focused };
}

// Canonical endpoints already refer to actor IDs. The panel join adds only
// presentation data; it does not reinterpret IDs or reconstruct routes from signals.
function canonicalCito(model, panels, options) {
  const actors = model.actors.map((actor) => {
    const human = actor.kind === 'human';
    const base = { ...actor, monogram: human ? '◈' : '◇' };
    return human ? base : joinPanel(base, panels.get(actor.panel_key), actor.panel_key, options);
  });
  const index = new Map(actors.map((actor) => [actor.id, actor]));
  const routes = model.routes.map((route) => ({ ...route,
    focused: Boolean(index.get(route.from)?.focused || index.get(route.to)?.focused),
  })).sort((a, b) => b.activity - a.activity || Number(b.focused) - Number(a.focused));
  return { actors, routes, signals: model.signals ?? [],
    standbyCount: model.topology_counts?.standby_count ?? 0,
    omittedActive: model.topology_counts?.omitted_active_routes ?? 0,
    label: (id) => index.get(id)?.label };
}

export function resolveCitoActors(model, panels = [], options = {}) {
  if (!model?.actors || !model.routes) {
    return { actors: [], routes: [], signals: [], standbyCount: 0, omittedActive: 0, label: () => undefined };
  }
  const panelIndex = new Map(panels.map((panel) => [panel.panel_key ?? JSON.stringify([panel.host_id, panel.block_id]), panel]));
  return canonicalCito(model, panelIndex, options);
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

function routeDirection(from, to, bidirectional) {
  return bidirectional ? `${from} and ${to}, both directions` : `${from} to ${to}`;
}

function routeSummary(from, to, { bidirectional, laneUnread, pairUnread }) {
  const direction = routeDirection(from, to, bidirectional);
  if (!bidirectional) return `${direction}; ${laneUnread[0]} unread`;
  const lanes = !pairUnread || laneUnread.some(Boolean) ?
    `; ${from} to ${to}: ${laneUnread[0]} unread; ${to} to ${from}: ${laneUnread[1]} unread` : '';
  return `${direction}${lanes}${pairUnread ? `; ${pairUnread} unread across both directions` : ''}`;
}

function routeLabel(from, to, options, bidirectional = false, summary = routeDirection(from, to, bidirectional)) {
  const route = element('span', 'cito-route');
  if (!to) route.textContent = from;
  else {
    const arrow = options.createStatusIcon?.(bidirectional ? 'arrow_both' : 'arrow_right', 'cito-arrow') ??
      element('span', 'cito-arrow', bidirectional ? '↔' : '→');
    route.setAttribute('role', 'group');
    route.setAttribute('aria-label', summary);
    arrow.setAttribute('aria-hidden', 'true');
    const handle = (label) => element('span', 'peer-handle', label);
    route.append(handle(from), arrow, handle(to));
  }
  return route;
}

function renderLedger(scene, model, resolved, full, options) {
  const { feed } = scene;
  // The ledger can display canonical envelopes without a topology (using their display labels).
  const all = (model.signals ?? []).slice(0, 30);
  const lines = full ? all : options.compact ? all.slice(0, 1) : all.length <= 2 ? all :
    [all[0], all.find((signal, i) => i > 0 && signal.unread) ?? all[1]];
  const rows = lines.map((signal) => {
    // Known endpoints use canonical labels; incomplete envelopes can still
    // supply a display label without inventing a topology identity.
    const from = resolved.label(signal.fromActor) ?? (signal.fromActor == null && signal.from_label || 'Unattributed');
    const to = resolved.label(signal.toActor) ?? (signal.toActor == null && signal.to_label || 'Unattributed');
    return { from, to, status: signal.unread ? 'Unread' : signal.acknowledged ? 'Ack' : 'Sent',
    time: typeof signal.ts === 'number' ? signal.ts : Date.parse(signal.ts), preview: signal.text };
  });
  const empty = model.unread_count === null ? 'Cito data unavailable' :
    model.unread_count ? `${model.unread_count} unread` : 'No recent signals';
  const key = JSON.stringify([rows, empty]);
  if (key !== scene.ledgerKey || options.markdown !== scene.markdown || options.createStatusIcon !== scene.icon) {
    scene.ledgerKey = key;
    scene.markdown = options.markdown;
    scene.icon = options.createStatusIcon;
    const fragment = document.createDocumentFragment();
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
  // provide their own chrome budget. Still respect a zero-width (hidden) mount.
  const height = Math.floor(options.height ?? available);
  const large = options.tv && viewport?.innerWidth >= 2560 && viewport.innerHeight >= 1400;
  const portrait = viewport?.innerWidth < 1024;
  const standardTv = options.tv && (portrait || (width >= 700 && height >= 200));
  const fullWeb = full && !options.tv;
  const [minW, minH, sprite, font, label, limit] = large ? [1040, 300, 60, 24, 232, 10] :
    standardTv ? [700, 200, 40, 16, 174, 6] :
      [480, fullWeb ? 272 : 132, 20, portrait ? 16 : 12, portrait ? 174 : 112, fullWeb ? 12 : 6];
  if (!(width >= minW && height >= minH)) return;
  const columns = Math.floor(width / (label + 8));
  const rows = Math.floor(height / (sprite + 2 * font + 10));
  return { width, height, sprite, font, label, columns, rows, cap: Math.min(limit, columns * rows) };
}

function admit({ actors, routes, omittedActive }, cap) {
  const human = actors.find(({ kind }) => kind === 'human');
  const ids = new Set(human ? [human.id] : []);
  const links = [], omittedRoutes = [];
  let omitted = omittedActive, quietOmitted = 0;
  for (const route of routes) {
    const { from, to, activity } = route;
    const missing = Number(!ids.has(from)) + Number(to !== from && !ids.has(to));
    if (links.length === ROUTE_LIMIT || ids.size + missing > cap) {
      omittedRoutes.push(route);
      if (activity) omitted++;
      else quietOmitted++;
    } else {
      ids.add(from);
      ids.add(to);
      links.push(route);
    }
  }
  return { actors: actors.filter(({ id }) => ids.has(id)).sort((a, b) => a.id < b.id ? -1 : 1), links,
    omittedRoutes, omitted, quietOmitted };
}

function gridPositions(actors, size) {
  const count = actors.length;
  if (!count) return new Map();
  const { width, height, font, label, sprite } = size;
  const columns = Math.min(size.columns, Math.max(Math.ceil(Math.sqrt(count)), Math.ceil(count / size.rows)));
  const rows = Math.ceil(count / columns);
  const cellWidth = width / columns, cellHeight = height / rows;
  const human = actors.find(({ kind }) => kind === 'human');
  // Reserve a middle cell and place the human as close to the center as that cell allows.
  const anchor = Math.floor((rows - 1) / 2) * columns + Math.floor((columns - 1) / 2);
  const toward = (mid, center, slack) => Math.max(mid - slack, Math.min(center, mid + slack));
  let next = 0;
  return new Map(actors.map(({ id }) => {
    const focal = id === human?.id;
    if (!focal && human && next === anchor) next++;
    const slot = focal ? anchor : next++;
    let x = (slot % columns + 0.5) * cellWidth;
    let y = (Math.floor(slot / columns) + 0.5) * cellHeight - (rows === 1 ? 0 : font);
    if (focal) {
      x = toward(x, width / 2, (cellWidth - label - 8) / 2);
      if (rows > 1) y = toward(y, height / 2, (cellHeight - sprite - 2 * font - 10) / 2);
    }
    return [id, { x: Math.round(x), y: Math.round(y) }];
  }));
}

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

// Construct each lane directly from its endpoints. Crossings with other
// routes and actor labels are resolved by SVG paint order, not by rerouting.
function curves(from, to, positions, { sprite, width, height, font }, twin) {
  const a = positions.get(from), b = positions.get(to);
  const r = sprite / 2, dock = r + 7, inset = (font + 4) / 2 + 1;
  const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
  if (from === to) {
    const up = a.y >= 2 * dock + inset;
    const ux = up ? 0 : a.x < width / 2 ? 1 : -1, uy = up ? -1 : 0;
    const shoulder = up ? dock : Math.min(dock, a.y - inset, height - inset - a.y);
    const port = Math.min(r * 0.7, shoulder * 0.7);
    const p = (reach, across) => ({ x: a.x + ux * reach - uy * across, y: a.y + uy * reach + ux * across });
    return [cubic([p(dock, -port), p(2 * dock, -shoulder), p(2 * dock, shoulder), p(dock, port)])];
  }
  const ux = dx / length, uy = dy / length;
  const at = (along) => ({ x: a.x + along * ux, y: a.y + along * uy });
  const shift = (p, normal) => ({ x: p.x - normal * uy, y: p.y + normal * ux });
  const along = Math.min(dock, length / 3);
  const start = at(along), end = at(length - along);
  const first = at((length + along) / 3), second = at((2 * length - along) / 3);
  const room = ({ x, y }) => Math.min(uy ? Math.min(x - inset, width - inset - x) / Math.abs(uy) : Infinity,
    ux ? Math.min(y - inset, height - inset - y) / Math.abs(ux) : Infinity);
  const bow = Math.min(dock, length / 6, room(first), room(second));
  if (!twin) return [cubic([start, shift(first, bow), shift(second, bow), end])];
  const lane = Math.min(Math.max(5, r * 0.35), room(start), room(end));
  const spread = Math.max(lane, bow);
  return [cubic([shift(start, lane), shift(first, spread), shift(second, spread), shift(end, lane)]),
    cubic([shift(end, -lane), shift(second, -spread), shift(first, -spread), shift(start, -lane)])];
}

function truncateLabel(text, limit) {
  let count = 0, end = 0, previous = 0;
  for (const char of text) {
    if (count === limit) return `${text.slice(0, previous)}…`;
    previous = end;
    end += char.length;
    count++;
  }
  return text;
}

function paintActors(scene, actors, size, options) {
  const { names, nodes } = scene;
  const radius = size.sprite / 2, baseline = radius + size.font - 2;
  // Budget one em per code point, including wide glyphs, plus room for the halo.
  const labelLimit = Math.floor((size.label - 6) / size.font);
  const repoY = baseline + size.font;
  const ids = new Set(actors.map(({ id }) => id));
  for (const [id, { group }] of nodes) if (!ids.has(id)) { group.remove(); nodes.delete(id); }
  for (const actor of actors) {
    const { id, label, monogram, repo_name, focused, archetype, display_state } = actor;
    const cache = options.spriteCache;
    const poses = cache?.get?.(archetype);
    const state = actor.stale ? 'sleep' : options.spritePose?.(display_state) ?? display_state;
    const frame = actor.kind === 'human' ? cache?.human?.[0] : (poses?.get(state) ?? poses?.get('working'))?.[0];
    const url = frame && options.spriteDataUrl?.(frame);
    const png = typeof url === 'string' && url.startsWith('data:image/png;base64,') ? url : undefined;
    const key = JSON.stringify([actor, size.sprite, size.font, size.label]);
    let record = nodes.get(id);
    if (record?.group.parentNode !== names) {
      record = { group: svgElement('g', { class: 'cito-actor' }) };
      nodes.set(id, record);
      names.append(record.group);
    }
    if (record.key === key && record.png === png) continue;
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
    const appendLabel = (className, y, text) => group.append(svgElement('text', {
      'text-anchor': 'middle', class: className, y, style: `font-size:${size.font}px`,
    }, truncateLabel(text, labelLimit)));
    appendLabel('cito-actor-name', baseline, label);
    if (repo_name) appendLabel('cito-actor-repo', repoY, repo_name);
  }
}

function unreadBadge({ x, y }, font, text, title) {
  const h = font + 4, w = text.length * font * 0.65 + 8;
  const badge = svgElement('g', { class: 'edge-unread-badge', 'aria-label': title });
  badge.append(svgElement('rect', { x: x - w / 2, y: y - h / 2, width: w, height: h, rx: h / 2 }),
    svgElement('text', { x, y, 'text-anchor': 'middle', 'dominant-baseline': 'central', style: `font-size:${font}px` }, text));
  return badge;
}

function paintRoutes(scene, actors, links, size) {
  const { routes, projects, badges, positions } = scene;
  projects.textContent = routes.textContent = badges.textContent = '';
  const previous = new Map();
  for (const { id, projectKey } of actors) {
    if (!projectKey) continue;
    const neighbor = previous.get(projectKey);
    const arc = neighbor && curves(neighbor, id, positions, size)[0];
    if (arc) projects.append(svgElement('path', { class: 'cito-project-arc', d: arc.d,
      fill: 'none', stroke: 'var(--chart-grid)', 'stroke-width': 1, 'stroke-dasharray': '2 4' }));
    previous.set(projectKey, id);
  }
  scene.curves = new Map();
  const labels = new Map(actors.map(({ id, label }) => [id, label]));
  for (const { from, to, laneUnread, pairUnread, recent, focused, bidirectional } of links) {
    const arcs = curves(from, to, positions, size, bidirectional);
    const group = svgElement('g', { role: 'group', 'aria-label': routeSummary(labels.get(from), labels.get(to),
      { bidirectional, laneUnread, pairUnread }) });
    routes.append(group);
    if (pairUnread) {
      const title = `${labels.get(from)} ↔ ${labels.get(to)} · ${pairUnread} unread across both directions`;
      badges.append(unreadBadge(arcs[0].point(0.5), size.font, `↔ •${pairUnread}`, title));
    }
    for (const [i, arc] of arcs.entries()) {
      const [a, b] = i ? [to, from] : [from, to];
      scene.curves.set(direction(a, b), arc);
      const badgeCount = laneUnread[i];
      const tone = (pairUnread || badgeCount) ? 'unread' : recent ? 'recent' : 'quiet';
      const edge = svgElement('path', { class: `edge ${tone}${focused ? ' focused' : ''}`, d: arc.d });
      const laneTitle = `${labels.get(a)} → ${labels.get(b)}`;
      const badgeTitle = `${laneTitle} · ${badgeCount} unread`;
      edge.append(svgElement('title', {}, badgeCount ? badgeTitle : laneTitle));
      group.append(svgElement('path', { class: 'edge-underlay', d: arc.d }), edge);
      const tip = arc.endPos, base = arc.tipFrom;
      const angle = Math.atan2(tip.y - base.y, tip.x - base.x) * 180 / Math.PI;
      group.append(svgElement('path', { class: `cito-route-tip ${tone}`, d: 'M0 0 L-7 -4 L-7 4 Z', fill: 'var(--route-ink)',
        transform: `translate(${tip.x} ${tip.y}) rotate(${angle})` }));
      if (badgeCount) badges.append(unreadBadge(arc.point(0.72), size.font, `•${badgeCount}`, badgeTitle));
    }
  }
}

function stopPulse(scene) {
  const pulse = scene.pulse;
  if (!pulse) return;
  scene.pulse = undefined;
  globalThis.cancelAnimationFrame?.(pulse.frame);
  document.removeEventListener?.('visibilitychange', pulse.visibility);
  pulse.dot.remove();
}

// Observe IDs in arrival order; repeated IDs do not refresh their FIFO position.
export function observeSignals(history, signals) {
  const { seen, observed } = history;
  const arrivals = [];
  for (const signal of signals) {
    if (!identifier(signal.id) || seen.has(signal.id)) continue;
    seen.add(signal.id);
    if (seen.size > SIGNAL_HISTORY_LIMIT) seen.delete(seen.values().next().value);
    if (observed) arrivals.push(signal);
  }
  history.observed = true;
  return arrivals;
}

function pulseAlong(scene, arc) {
  if (!arc || scene.pulse || !scene.svg.isConnected || !globalThis.requestAnimationFrame) return;
  const { x, y } = arc.startPos;
  const dot = svgElement('rect', { class: 'packet', x: Math.round(x) - 2, y: Math.round(y) - 2,
    width: 4, height: 4, style: 'stroke:none' });
  scene.packets.append(dot);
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
  const scene = { container, header, title, status, overflow, feed, nodes: new Map(), seen: previous?.seen ?? new Set(),
    observed: previous?.observed };
  scenes.set(container, scene);
  return scene;
}

function clearRoutes(scene) {
  scene.list?.remove();
  scene.list = scene.listKey = scene.listIcon = undefined;
}

function showRoutes(scene, routes, resolved, options, full) {
  const rows = routes.length ? routes.map((route) => {
    const from = resolved.label(route.from), to = resolved.label(route.to);
    return [from, to, route.unread, route.bidirectional, routeSummary(from, to, route)];
  }) : resolved.actors.map(({ label }) => [label]);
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
    for (const [from, to, unread, bidirectional, summary] of rows) {
      const row = element('li', 'cito-canonical-route');
      row.append(routeLabel(from, to, options, bidirectional, summary));
      if (unread) {
        const count = element('span', 'signal-unread', ` · •${unread} unread`);
        count.setAttribute('aria-hidden', 'true');
        row.append(count);
      }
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
  if (options.tv && options.collapsed) {
    container.classList?.remove('collapsed');
    options = { ...options, collapsed: false };
  }
  let scene = scenes.get(container);
  if (!scene || (scene.header.parentNode && scene.header.parentNode !== container) ||
    (typeof container.contains === 'function' && !container.contains(scene.header))) scene = mount(container, scene);
  const full = options.full ?? (options.tv === false && !options.compact);
  const stale = degraded || options.citoUncertain === true;
  const paused = stale || reducedMotion || options.dim || options.quiet || options.galleryDim || document.hidden;
  const resolved = resolveCitoActors(model, options.panels, options);
  const unread = model.unread_count === null ? null : model.unread_count ?? 0;
  const actorCount = resolved.actors.length;
  const prefix = `◈ CITO MESH · ${actorCount} ${actorCount === 1 ? 'actor' : 'actors'} · `;
  const count = unread === null ? '— unread' : `${unread && !options.createStatusIcon ? '●' : ''}${unread} unread`;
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
  const shared = options.network && options.tv && full && actorCount;
  if (shared) {
    const names = options.network.actorNames(model.actors, options.panels);
    resolved.label = id => names.get(id);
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
  // The TV workbench keeps the same actor identities and Human inbox as
  // Overview. Preserve the full ledger and fall back for older snapshots.
  if (shared) {
    stopPulse(scene);
    scene.svg?.remove();
    clearRoutes(scene);
    setOverflow(resolved.omittedActive);
    const key = JSON.stringify([resolved.actors, resolved.routes, stale, options.height,
      resolved.signals.map(s => [s.id, s.fromActor, s.toActor])]);
    if (key !== scene.mapKey) {
      scene.mapKey = key;
      scene.map?.remove();
      scene.map = options.network.createNetwork({ cito: stale ? { ...model, stale } : model,
        tv: true, panels: options.panels, avatar: options.avatar, arrivals: paused ? [] : arrivals });
      scene.map.style.height = options.height + 'px';
      container.insertBefore(scene.map, scene.feed);
    }
    scene.map.focusPanel(options.focusPanel);
    scene.map.draw();
    return;
  }
  if (scene.map) {
    scene.map.remove();
    scene.map = scene.mapKey = null;
  }
  const fitDock = !full && !options.collapsed && container.clientHeight > 0;
  const fallback = () => {
    stopPulse(scene);
    scene.svg?.remove();
    scene.geometry = undefined;
    const fitFallback = () => {
      fitLedger(scene, fitDock);
      const { hiddenActive, hiddenQuiet } = showRoutes(scene, resolved.routes, resolved, options, full);
      setOverflow(resolved.omittedActive + hiddenActive, hiddenQuiet);
    };
    setOverflow(resolved.omittedActive);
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
  let admitted = admit(resolved, size.cap);
  const headerHeight = fitDock ? scene.header.getBoundingClientRect().height : 0;
  let overflow = setOverflow(admitted.omitted, admitted.quietOmitted);
  if (fitDock && scene.header.getBoundingClientRect().height > headerHeight) {
    const nextSize = fitConstellation();
    if (!nextSize) return fallback();
    admitted = admit(resolved, nextSize.cap);
    overflow = setOverflow(admitted.omitted, admitted.quietOmitted);
    size = nextSize;
  }
  const { actors, links, omittedRoutes } = admitted;
  if (!scene.svg) {
    scene.svg = svgElement('svg', { role: 'group' });
    scene.projects = svgElement('g');
    scene.routes = svgElement('g');
    scene.packets = svgElement('g', { 'aria-hidden': 'true' });
    scene.badges = svgElement('g');
    scene.names = svgElement('g');
    scene.svg.append(scene.projects, scene.routes, scene.packets, scene.badges, scene.names);
  }
  const { svg } = scene;
  const className = `topology cito-constellation${stale ? ' stale' : ''}`;
  if (svg.getAttribute('class') !== className) svg.setAttribute('class', className);
  if (svg.parentNode !== container) container.insertBefore(svg, scene.list ?? scene.feed);
  paintActors(scene, actors, size, options);
  const geometry = JSON.stringify([size, actors.map(({ id, kind }) => [id, kind])]);
  if (scene.geometry !== geometry) {
    stopPulse(scene);
    scene.geometry = geometry;
    scene.positions = gridPositions(actors, size);
    scene.routeKey = undefined;
    svg.setAttribute('viewBox', `0 0 ${size.width} ${size.height}`);
    svg.setAttribute('style', `height:${size.height}px;margin:0`);
  }
  for (const { id } of actors) {
    const { x, y } = scene.positions.get(id);
    const { group } = scene.nodes.get(id);
    const transform = `translate(${x} ${y})`;
    if (group.getAttribute('transform') !== transform) group.setAttribute('transform', transform);
  }
  const routeKey = JSON.stringify([links, actors.map(({ label, projectKey }) => [label, projectKey])]);
  if (routeKey !== scene.routeKey) {
    paintRoutes(scene, actors, links, size);
    scene.routeKey = routeKey;
  }
  const label = `Cito constellation: ${actors.length} actors, ${links.length} routes${overflow ? `; ${overflow}` : ''}`;
  if (svg.getAttribute('aria-label') !== label) svg.setAttribute('aria-label', label);
  if (full && !options.tv && omittedRoutes.length) showRoutes(scene, omittedRoutes, resolved, options, full);
  else clearRoutes(scene);
  if (paused || model.lifecycle !== 'running') stopPulse(scene);
  else pulseAlong(scene, arrivals.map(({ fromActor, toActor }) => scene.curves.get(direction(fromActor, toActor))).find(Boolean));
}
