export function createInsights({
  ui,
  state,
  widgets,
  avatar,
  hasCito,
  uncertain,
  ageTag,
  prose,
  elapsed,
  side,
  pick,
  detail,
  renderMain,
  openCito,
  nUnread,
  mesh,
  rerender,
  remember,
  reserve,
  folds,
  foldKey,
  roster,
  show,
  tracked,
  planActivity,
  backStack,
  back,
  samePlan,
  goProject,
  disclosure,
  forward,
}) {
  const { paintHistory, paintSeismograph } = widgets;
  const {
    el,
    sp,
    b,
    div,
    svg,
    ico,
    iconBtn,
    press,
    label,
    time,
    auxFocus,
    countWord,
    readable,
    titleBar,
    urgent,
  } = ui;
  function auxNote(text, cls = '') {
    const n = div('aux-note small muted ' + cls, text);
    n.setAttribute('role', 'status');
    return n;
  }
  function auxTime(ts) {
    const sec = ((state.cito.now_ms ?? state.snapshot.generated_at_ms) - ts) / 1000;
    return Number.isFinite(ts) && Number.isFinite(sec)
      ? ageTag(Math.max(0, Math.round(sec)))
      : sp('muted small', 'Age unknown');
  }
  function auxInspect(p) {
    if (!p) return;
    pick(p);
    side.scrollTop = 0;
    auxFocus(side);
  }
  function auxModel() {
    const omitted = state.snapshot.omitted_sections?.includes('cito'),
      empty = !omitted && !hasCito(state.cito, uncertain(state.cito));
    const model = empty || omitted ? {} : state.cito || {};
    const actors = model.actors || [],
      routes = model.routes || [],
      signals = model.signals || [];
    const names = new Map(
      actors.map((a) => [
        a.id,
        (a.kind !== 'human' && state.panels.find((p) => p.panel_key === a.panel_key)?.callsign) ||
          a.label ||
          (a.kind === 'human' ? '@Human' : 'Peer'),
      ]),
    );
    const duplicates = new Set([...names.values()].filter((v, i, all) => all.indexOf(v) !== i));
    for (const a of actors)
      if (duplicates.has(names.get(a.id))) names.set(a.id, names.get(a.id) + ' · ' + (a.hub || a.id));
    const name = (id) => names.get(id) || id || 'Unattributed';
    const toId = (key) => {
      if (!key || names.has(key)) return key;
      const found = actors.filter((a) => names.get(a.id) === key || a.label === key);
      if (found.length === 1) return found[0].id;
      const bound = actors.filter(
        (a) =>
          a.panel_key &&
          []
            .concat(model.panel_bindings?.[a.panel_key] || [])
            .some((b) => b.public_id === key || b.listener_id === key),
      );
      return bound.length === 1 ? bound[0].id : key;
    };
    const pair = (s) => [s.fromActor || s.from_label || s.from, s.toActor || s.to_label || s.to];
    const selection = state.route ? [].concat(state.route).map(toId) : [];
    const same = (ids) => ids.length === selection.length && ids.every((id) => selection.includes(id));
    const stale = !empty && (state.connection.lost || uncertain(state.cito));
    const count = Number.isFinite(model.unread_count) ? model.unread_count : null;
    const partial = state.snapshot.frame_truncated;
    const status = omitted
      ? 'Cito topology omitted from this update.'
      : empty
        ? ''
        : stale
          ? 'Last known signals. Counts may have changed.'
          : partial
            ? 'Partial telemetry. Some signal previews may be missing.'
            : count === null && actors.length
              ? 'Unread count unavailable.'
              : '';
    return {
      actors,
      routes,
      signals,
      name,
      pair,
      selection,
      same,
      stale,
      omitted,
      count,
      status,
      empty,
      topology: model.topology_counts || {},
    };
  }
  function canDockCito() {
    const z = auxModel();
    return (
      !z.empty &&
      Boolean(z.actors.length || z.signals.length || z.routes.length || z.omitted || z.count || z.stale)
    );
  }
  function auxCito(next, only = false, focusKey = '') {
    if (state.view !== 'cito') openCito(next, only);
    else {
      state.route = next;
      state.unreadOnly = only;
      renderMain();
    }
    const target =
      focusKey &&
      Array.from(detail.querySelectorAll('[data-aux-key]')).find((x) => x.dataset.auxKey === focusKey);
    if (target) {
      auxFocus(target);
      return;
    }
    const node = detail.querySelector('.aux-ledger-head') || detail;
    auxFocus(node);
    if (
      node !== detail &&
      node.getBoundingClientRect().top > detail.getBoundingClientRect().top + detail.clientHeight * 0.58
    )
      node.scrollIntoView({ block: 'start' });
  }
  function messagesFor(p) {
    const m = auxModel();
    if (m.empty || m.omitted) return null;
    const ids = m.actors.filter((a) => a.panel_key === p.panel_key).map((a) => a.id);
    const messages = m.signals.filter((s) => s.unread && ids.includes(m.pair(s)[1]));
    const count = Math.max(nUnread(p) || 0, messages.length);
    if (!count) return null;
    const rows = messages.slice(0, 3).map((s) => {
      const pair = m.pair(s);
      const actor = m.actors.find((x) => x.id === pair[0]);
      const who = state.panels.find((x) => x.panel_key === actor?.panel_key);
      return b(
        'inbox-row aux-inbox',
        () => auxCito(pair),
        avatar(who || { human: actor?.kind === 'human' }, 'tiny'),
        el('strong', 'truncate', m.name(pair[0])),
        sp('inbox-msg', prose(s.text || 'Preview unavailable')),
        auxTime(s.ts),
      );
    });
    const id = ids.length === 1 ? ids[0] : null;
    return div(
      'received',
      div(
        'line',
        el('h3', 'subhead flex gap', m.stale ? 'Cito · Last unread' : 'Cito · Unread', sp('badge', count)),
        b('link flex', () => auxCito(id, true), 'View unread', ico('ArrowUpRight', 14)),
      ),
      rows,
      count > rows.length
        ? sp(
            'muted small',
            messages.length > rows.length
              ? '+' + (count - rows.length) + ' more'
              : countWord(count - rows.length, 'preview') + ' unavailable',
          )
        : null,
    );
  }
  function auxPairLabel(r, z) {
    const a = z.name(r.from),
      b = z.name(r.to);
    const both = r.bidirectional ? a + ' and ' + b + ' in both directions' : a + ' to ' + b;
    const lanes = r.laneUnread || [];
    if (r.bidirectional && !r.pairUnread && lanes.length === 2 && r.unread)
      return a + ' to ' + b + ', ' + lanes[0] + ' unread. ' + b + ' to ' + a + ', ' + lanes[1] + ' unread.';
    return both + (Number.isFinite(r.unread) ? ', ' + r.unread + ' unread' : '');
  }
  function auxRouteButton(r, z, kind) {
    const pair = [r.from, r.to],
      on = z.same(pair);
    const arrow = ico(r.bidirectional ? 'ArrowLeftRight' : 'ArrowRight', kind === 'packet' ? 13 : 15);
    const counts = r.unread ? sp('accent', String(r.unread) + (kind === 'packet' ? '' : ' unread')) : null;
    const key = JSON.stringify([kind, r.from, r.to]);
    const button = press(
      b(
        kind + (kind === 'packet' && r.unread ? ' hot' : ''),
        () => auxCito(on ? null : pair, false, kind === 'route' && state.narrow ? '' : key),
        kind === 'packet'
          ? arrow
          : sp('flex gap', sp('truncate', z.name(r.from)), arrow, sp('truncate', z.name(r.to))),
        counts,
      ),
      on,
    );
    button.dataset.auxKey = key;
    if (state.view === 'cito') button.setAttribute('aria-controls', 'aux-ledger');
    return label(button, auxPairLabel(r, z));
  }
  function auxRoutes(z) {
    const list = div(
      'route-list aux-routes',
      z.routes.map((r) => auxRouteButton(r, z, 'route')),
    );
    list.setAttribute('aria-label', 'Signal routes');
    list.setAttribute('role', 'group');
    return list;
  }
  function graph(full = false) {
    const z = auxModel(),
      n = div('map aux-map' + (full ? ' large-map' : '') + (z.stale ? ' stale' : ''));
    n.setAttribute('role', 'group');
    n.setAttribute('aria-label', 'Cito peers and routes');
    const net = svg('svg', { 'aria-hidden': 'true', class: 'net', width: '100%', height: '100%' });
    n.append(net);
    const places =
      z.actors.length === 6
        ? [
            [10, 64],
            [34, 64],
            [21, 18],
            [56, 21],
            [90, 28],
            [74, 65],
          ]
        : z.actors.map((a, i) => [
            50 + 38 * Math.sin((2 * Math.PI * i) / z.actors.length),
            43 - 26 * Math.cos((2 * Math.PI * i) / z.actors.length),
          ]);
    const ids = new Map(z.actors.map((a, i) => [a.id, i]));
    const positions = [],
      points = [];
    const activate = (button, xy) => {
      button.style.left = xy[0] + '%';
      button.style.top = xy[1] + '%';
      positions.push(xy);
      points.push(button);
      n.append(button);
    };
    z.actors.forEach((actor, i) => {
      const p = actor.kind === 'human' ? null : state.panels.find((x) => x.panel_key === actor.panel_key);
      const key = 'actor' + actor.id,
        only = z.same([actor.id]);
      const point = press(
        b(
          'node' +
            (p === state.selected ? ' main-node' : '') +
            (z.selection.includes(actor.id) ? ' chosen' : ''),
          () => auxCito(only ? null : actor.id, false, key),
          sp('vertex', avatar(p || { human: actor.kind === 'human' }, 'tiny')),
          sp('node-title', z.name(actor.id)),
        ),
        only,
      );
      label(
        point,
        'Filter signals for ' + z.name(actor.id) + (p ? ' · ' + p.repo_name + ' · ' + p.host_id : ''),
      );
      point.dataset.auxKey = key;
      if (full) point.setAttribute('aria-controls', 'aux-ledger');
      activate(point, places[i]);
    });
    const edges = [];
    z.routes.forEach((r) => {
      if (!ids.has(r.from) || !ids.has(r.to) || r.from === r.to) return;
      const xy = places[ids.get(r.from)],
        uv = places[ids.get(r.to)];
      const button = auxRouteButton(r, z, 'packet');
      const activeEdge = z.selection.length > 0 && z.selection.every((id) => id === r.from || id === r.to);
      const edge = svg('path', {
        fill: 'none',
        stroke: activeEdge ? 'var(--accent)' : r.unread ? 'var(--route)' : 'var(--wire)',
        'stroke-width': activeEdge ? 2.5 : r.unread ? 1.9 : 1.4,
        'stroke-dasharray': z.stale || !r.unread ? '4 3' : 'none',
      });
      net.append(edge);
      const center = [(xy[0] + uv[0]) / 2, (xy[1] + uv[1]) / 2];
      activate(button, center);
      edges.push({ xy, uv, button, edge, center });
    });
    n.onkeydown = (e) => {
      const target = points.indexOf(e.target);
      const dir = { ArrowDown: [0, 1], ArrowUp: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
      if (!dir || target < 0) return;
      let distance = Infinity,
        nearest = null;
      positions.forEach(([x, y], i) => {
        const dx = (x - positions[target][0]) * n.clientWidth,
          dy = (y - positions[target][1]) * n.clientHeight;
        const along = dx * dir[0] + dy * dir[1],
          across = Math.abs(dy * dir[0] - dx * dir[1]);
        if (along > 0 && along + 2 * across < distance) {
          distance = along + 2 * across;
          nearest = points[i];
        }
      });
      if (nearest) {
        e.preventDefault();
        e.stopPropagation();
        nearest.focus();
      }
    };
    n.draw = () => {
      const w = n.clientWidth,
        h = n.clientHeight;
      if (!w || !h) return;
      edges.forEach(({ xy, uv, button, edge, center }, index) => {
        const x = (xy[0] * w) / 100,
          y = (xy[1] * h) / 100,
          u = (uv[0] * w) / 100,
          v = (uv[1] * h) / 100;
        const angle = Math.atan2(v - y, u - x),
          bow = ([-9, 13, -10, -4, 12][index] || 0) * (full ? 1.3 : 0.65);
        const cx = (x + u) / 2 - Math.sin(angle) * bow,
          cy = (y + v) / 2 + Math.cos(angle) * bow;
        edge.setAttribute('d', 'M' + x + ' ' + y + ' Q ' + cx + ' ' + cy + ' ' + u + ' ' + v);
        center[0] = (((x + u) / 4 + cx / 2) * 100) / w;
        center[1] = (((y + v) / 4 + cy / 2) * 100) / h;
        button.style.left = center[0] + '%';
        button.style.top = center[1] + '%';
        button.firstChild.style.transform = 'rotate(' + angle + 'rad)';
      });
    };
    return n;
  }
  function message(s, z, brief = false) {
    const pair = z.pair(s),
      age = auxTime(s.ts);
    const profile = (id) => {
      const p = state.panels.find((x) => x.panel_key === z.actors.find((a) => a.id === id)?.panel_key);
      return !p || brief
        ? sp('', z.name(id))
        : label(
            b('aux-person', () => auxInspect(p), z.name(id)),
            'Inspect ' + p.callsign + ' on ' + p.host_id,
          );
    };
    const names = sp('flex signal-names', profile(pair[0]), ico('ArrowRight', 13, 'muted'), profile(pair[1]));
    const t = sp('msg-body', prose(s.text || 'Preview unavailable'));
    const status = s.unread ? 'Unread' : s.acknowledged ? 'Acknowledged' : 'Sent';
    if (brief)
      return b(
        'latest flex',
        () => auxCito(pair.every(Boolean) ? pair : null),
        s.unread ? sp('new') : null,
        names,
        t,
        age,
      );
    const row = div(
      'signal',
      div(
        'line gap aux-signal-head',
        names,
        sp(
          'flex gap',
          s.unread ? sp('accent small', 'Unread') : null,
          Number.isFinite(s.ts) ? sp('muted small mono', time(s.ts)) : null,
          age,
        ),
      ),
      t,
    );
    row.title = [s.direction, status, s.hub].filter(Boolean).join(' · ');
    return row;
  }
  function meshDock() {
    if (!canDockCito()) return [];
    const m = auxModel();
    const title = b(
      'flex gap',
      () => openCito(),
      el('strong', '', 'Cito mesh'),
      sp('small muted', m.stale ? 'Last known' : m.omitted ? 'Omitted' : countWord(m.actors.length, 'peer')),
      ico('Maximize2', 14, 'muted'),
    );
    const control = iconBtn(
      state.collapsed ? 'ChevronUp' : 'ChevronDown',
      state.collapsed ? 'Show mesh' : 'Collapse mesh',
      () => {
        state.collapsed = !state.collapsed;
        rerender();
        auxFocus(mesh.querySelector('.aux-expand'));
      },
      'aux-expand',
    );
    control.setAttribute('aria-expanded', String(!state.collapsed));
    const unread =
      m.count > 0
        ? b('link small', () => auxCito(null, true), m.count + ' unread')
        : sp('small muted', m.count === 0 ? '0 unread' : '— unread');
    const rows = [div('line mesh-head', title, div('flex gap', unread, control))];
    if (state.collapsed) return rows;
    const sig = m.signals.find((s) => s.unread) || m.signals[0];
    if (m.actors.length > 0 && m.actors.length <= 6) rows.push(graph());
    else if (m.routes.length) rows.push(auxRoutes(m));
    else rows.push(auxNote(m.status || 'No routes reported.'));
    if (sig) rows.push(message(sig, m, true));
    return rows;
  }
  function citoView() {
    const z = auxModel();
    const box = div(
      'signals',
      titleBar(
        'Cito mesh',
        canDockCito() && !z.omitted
          ? sp(
              'muted small',
              countWord(z.actors.length, 'peer') + ' · ' + countWord(z.routes.length, 'route'),
            )
          : null,
      ),
    );
    if (!canDockCito() || z.omitted) {
      box.append(auxNote(z.status || 'No Cito activity available.'));
      return box;
    }
    if (z.status) box.append(auxNote(z.status));
    if (z.actors.length && z.actors.length <= 6 && z.routes.length) box.append(graph(true));
    if (z.actors.length > 6 || (!z.routes.length && z.actors.length)) {
      box.append(
        div(
          'aux-routes route-list',
          z.actors.map((a) =>
            press(
              b('route', () => auxCito(z.same([a.id]) ? null : a.id), z.name(a.id)),
              z.same([a.id]),
            ),
          ),
        ),
      );
    }
    if (z.routes.length) box.append(auxRoutes(z));
    const extra = [];
    if (z.topology.standby_count) extra.push(z.topology.standby_count + ' standby');
    if (z.topology.omitted_active_routes)
      extra.push(countWord(z.topology.omitted_active_routes, 'active route') + ' omitted');
    if (extra.length) box.append(auxNote(extra.join(' · ')));
    const rows = z.signals.filter(
      (s) => (!state.unreadOnly || s.unread) && z.selection.every((id) => z.pair(s).includes(id)),
    );
    const toggle = press(
      b(
        'link small aux-unread',
        () => auxCito(state.route, !state.unreadOnly, 'unread'),
        state.unreadOnly ? 'Show all' : 'Unread only',
      ),
      state.unreadOnly,
    );
    toggle.dataset.auxKey = 'unread';
    toggle.setAttribute('aria-controls', 'aux-ledger');
    const tag = state.route
      ? label(
          b(
            'filter-tag flex gap',
            () => auxCito(null, state.unreadOnly, 'unread'),
            sp('truncate', z.selection.map(z.name).join(' / ')),
            ico('X', 14),
          ),
          'Clear route filter',
        )
      : null;
    const num = sp('muted small', String(rows.length));
    num.setAttribute('aria-live', 'polite');
    const ledger = div(
      'section aux-ledger',
      div('line aux-ledger-head', el('h3', 'subhead flex gap', 'Signal ledger', num), toggle),
      tag,
      rows.length
        ? rows.map((s) => message(s, z))
        : div(
            'empty muted',
            !z.signals.length
              ? 'No signal previews reported.'
              : state.unreadOnly
                ? 'No unread signals in this view.'
                : 'No recent signals for this route.',
            state.route || state.unreadOnly
              ? b('link', () => auxCito(null, false, 'unread'), 'Clear filters')
              : null,
          ),
    );
    ledger.firstChild.tabIndex = -1;
    ledger.id = 'aux-ledger';
    ledger.setAttribute('aria-label', 'Signal ledger');
    box.append(ledger);
    return box;
  }

  // Use the same sixty observation slots in the dock, chart and time cursor.
  function auxSamples(h) {
    const samples = Array.isArray(h.history) ? h.history.slice(-60) : [];

    return Array.from({ length: 60 }, (_, i) => samples[i - 60 + samples.length] || null);
  }
  const auxPct = (n) => (Number.isFinite(n) ? Math.round(n) + '%' : '—');
  const auxGB = (n) => (Number.isFinite(n) ? +(n / 1073741824).toFixed(1) : '—');
  function hostTrend(h, large) {
    const c = el('canvas', 'spark' + (large ? ' full-spark' : ''));
    c.host = h;
    c.samples = auxSamples(h);
    c.setAttribute('role', 'img');
    c.setAttribute(
      'aria-label',
      h.host_id + ' CPU and RAM over 15 minutes. Solid CPU, dashed RAM. Gaps indicate missing samples.',
    );
    return c;
  }
  function spark(c) {
    if (!c.clientWidth) return;
    const wide = c.classList.contains('full-spark');
    if (wide) {
      paintHistory(c, c.samples, { inline: false });
      return;
    }
    const w = c.clientWidth,
      hh = c.clientHeight,
      scale = Math.min(2, window.devicePixelRatio || 1);
    c.width = w * scale;
    c.height = hh * scale;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.scale(scale, scale);
    const ink = getComputedStyle(c),
      get = (v) => ink.getPropertyValue('--' + v).trim();
    ctx.lineWidth = 1;
    ctx.strokeStyle = get('line');
    for (let i = 0; i <= 4; i++) {
      const x = Math.round(((w - 1) * i) / 4) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 1);
      ctx.lineTo(x, hh);
      ctx.stroke();
    }
    for (const [prop, color, ram] of [
      ['cpu_pct', 'cpu', false],
      ['mem_pct', 'ram', true],
    ]) {
      const runs = [];
      let run = null;
      c.samples.forEach((v, i) => {
        if (!Number.isFinite(v?.[prop])) {
          run = null;
          return;
        }
        if (!run) {
          run = [];
          runs.push(run);
        }
        run.push([(i * (w - 2)) / 59 + 1, (1 - v[prop] / 100) * (hh - 2) + 1]);
      });
      const wash = ctx.createLinearGradient(0, 0, 0, hh);
      wash.addColorStop(0, get('cpu') + '42');
      wash.addColorStop(1, get('cpu') + '04');
      ctx.lineWidth = ram ? 1.45 : 1.65;
      ctx.strokeStyle = get(color);
      ctx.lineJoin = 'round';
      ctx.setLineDash(ram ? [4, 3] : []);
      for (const pts of runs) {
        ctx.beginPath();
        pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        if (pts.length === 1) {
          ctx.fillStyle = get(color);
          ctx.fillRect(pts[0][0] - 1, pts[0][1] - 1, 2, 2);
          continue;
        }
        ctx.stroke();
        if (!ram) {
          ctx.lineTo(pts[pts.length - 1][0], hh);
          ctx.lineTo(pts[0][0], hh);
          ctx.closePath();
          ctx.fillStyle = wash;
          ctx.fill();
        }
      }
    }
  }
  const hostCursors = new Map();
  function auxChart(h, stale) {
    const c = hostTrend(h, true);
    const valid = c.samples.filter((x) => Number.isFinite(x?.cpu_pct) || Number.isFinite(x?.mem_pct)).length;
    if (!valid)
      return div(
        'stack',
        sp(
          'aux-reading flex',
          sp('cpu', 'CPU ' + auxPct(h.sys?.cpu_pct)),
          sp('ram', 'RAM ' + auxPct(h.sys?.mem_pct)),
        ),
        auxNote('Host history unavailable.'),
      );
    const cursor = sp('aux-marker');
    const input = el('input', 'aux-range');
    input.type = 'range';
    input.min = '0';
    input.max = '59';
    input.value = '59';
    input.step = '1';
    input.setAttribute('aria-label', h.host_id + ' · Inspect CPU and RAM history');
    const stamp = sp('mono muted'),
      cpu = sp('cpu'),
      ram = sp('ram');
    const latest = b(
      'link small aux-now',
      () => {
        update(59);
        input.focus({ preventScroll: true });
      },
      stale ? 'Last sample' : 'Latest',
    );
    const readout = div('aux-reading flex', stamp, cpu, ram, latest);
    const track = div('aux-track', cursor, input);
    const panel = div(
      'aux-chart',
      readout,
      div('aux-plot', c, track),
      div(
        'line muted small',
        sp('', '15 min ago'),
        sp('', valid < 60 ? countWord(60 - valid, 'missing sample') : ''),
        sp('', stale ? 'Last known' : 'Now'),
      ),
    );
    function update(i) {
      hostCursors.set(h.host_id, i);
      const slot = c.samples[i];
      const at = slot?.ts ?? state.snapshot.generated_at_ms - (59 - i) * 15000;
      stamp.textContent = time(at);
      cpu.textContent = 'CPU ' + auxPct(slot?.cpu_pct);
      ram.textContent = 'RAM ' + auxPct(slot?.mem_pct);
      input.value = String(i);
      latest.hidden = i === 59;
      cursor.style.left = (i * 100) / 59 + '%';
      cursor.hidden = i === 59 && document.activeElement !== input;
      input.setAttribute(
        'aria-valuetext',
        stamp.textContent + ', ' + (slot ? cpu.textContent + ', ' + ram.textContent : 'Sample unavailable'),
      );
    }
    input.oninput = () => update(+input.value);
    input.onfocus = input.onblur = () => update(+input.value);
    input.onkeydown = (e) => {
      if (
        ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageDown', 'PageUp'].includes(
          e.key,
        )
      )
        e.stopPropagation();
    };
    input.onpointermove = (e) => {
      if (e.pointerType !== 'mouse' || e.buttons || document.activeElement === input) return;
      const bounds = track.getBoundingClientRect();
      update(Math.max(0, Math.min(59, Math.round((59 * (e.clientX - bounds.left)) / bounds.width))));
    };
    input.onpointerleave = (e) => {
      if (e.pointerType === 'mouse' && document.activeElement !== input) update(59);
    };
    update(hostCursors.get(h.host_id) ?? 59);
    return panel;
  }
  function hostSummary(h, full) {
    const s = h.sys || {},
      ls = state.panels.filter((p) => p.host_id === h.host_id);
    const load = s.load1 ?? s.load_avg?.[0];
    const level = state.connection.lost
      ? 'last'
      : h.reachable === false
        ? state.snapshot.bootstrapping
          ? 'unavailable'
          : 'offline'
        : h.stale
          ? 'stale'
          : h.load_level || (h.sys ? 'nominal' : 'unavailable');
    const health =
      {
        last: 'Last known',
        offline: 'Offline',
        unavailable: 'No sample',
        stale: 'Stale',
        eco: 'Eco',
        nominal: 'Connected',
        elevated: 'Busy',
        overloaded: 'Overloaded',
      }[level] || 'Unknown';
    const tone =
      level === 'nominal'
        ? 'good'
        : level === 'overloaded'
          ? 'red'
          : ['elevated', 'offline', 'stale'].includes(level)
            ? 'amber'
            : 'muted';
    const noLive = ['stale', 'offline', 'last', 'unavailable'].includes(level);
    const known =
      !noLive && h.complete_inventory === true && !state.snapshot.omitted_sections?.includes('inventory');
    const name = sp('flex host-name', sp('dot aux-dot ' + tone), sp('truncate', h.host_id));
    if (!full) {
      const caption = noLive
        ? sp('telemetry muted', health)
        : sp(
            'flex telemetry',
            sp('cpu', 'CPU ', el('strong', 'mono', auxPct(s.cpu_pct))),
            sp('ram', 'RAM ', el('strong', 'mono', auxPct(s.mem_pct))),
          );
      const summary = b(
        'host-card',
        () => {
          if (state.view !== 'hosts') forward('hosts');
          const target = detail.querySelectorAll('.host-full')[state.snapshot.hosts.indexOf(h)];
          if (target) {
            target.scrollIntoView({ block: 'start' });
            target.focus({ preventScroll: true });
          }
        },
        sp('stack', name, caption),
        hostTrend(h, false),
      );
      return label(
        summary,
        'View ' + h.host_id + ' · ' + health + ' · CPU ' + auxPct(s.cpu_pct) + ' · RAM ' + auxPct(s.mem_pct),
      );
    }
    const memory =
      Number.isFinite(s.mem_used_bytes) && Number.isFinite(s.mem_total_bytes)
        ? auxGB(s.mem_used_bytes) + ' / ' + auxGB(s.mem_total_bytes) + ' GB'
        : '—';
    const specs = [
      ['Memory', memory],
      ['Load · 1m', Number.isFinite(load) ? load.toFixed(1) : '—'],
      ['Swap', Number.isFinite(s.swap_gb) ? s.swap_gb + ' GB' : '—'],
      ['Pressure', s.pressure ? readable(s.pressure) : '—'],
    ];
    const counts = known
      ? [
          countWord(ls.length, 'agent'),
          ls.filter(urgent).length + ' urgent',
          ls.filter((p) => p.display_state === 'working').length + ' working',
          ls.filter((p) => p.display_state === 'idle').length + ' idle',
        ].join(' · ')
      : 'Inventory unverified';
    const action = ls.length
      ? b(
          'link small aux-view-agents',
          () => {
            remember();
            state.host = h.host_id;
            state.filter = 'all';
            state.q = '';
            state.searching = state.mobileFilters = false;
            if (!ls.includes(state.selected)) state.selected = ls[0];
            if (reserve(state.selected)) state.shelf = true;
            folds.delete(foldKey(state.selected));
            roster.scrollTop = 0;
            show('stage');
            detail.scrollTop = 0;
            roster.scrollTop = 0;
            auxFocus(state.narrow ? roster : detail);
          },
          'View agents',
        )
      : null;
    const row = el(
      'section',
      'section host-full stack',
      div(
        'line gap',
        name,
        sp(
          'flex small gap',
          Number.isFinite(s.cores) ? sp('muted', countWord(s.cores, 'core')) : null,
          sp(tone, health),
        ),
      ),
      auxChart(h, noLive),
      div(
        'specs',
        specs.map(([field, val]) => div('stack', sp('small muted', field), sp('mono', val))),
      ),
      div('line aux-host-bottom', sp('muted small', counts), action),
    );
    row.tabIndex = -1;
    row.setAttribute('aria-label', h.host_id + ' · ' + health);
    return row;
  }
  function hostsView() {
    const hosts = state.snapshot.hosts || [];
    const missing = state.snapshot.omitted_sections?.includes('inventory')
      ? 'Host inventory omitted from this update.'
      : 'No host telemetry available.';
    return div(
      'all-hosts',
      titleBar('Hosts', sp('small muted', 'Last 15 minutes')),
      hosts.length ? hosts.map((h) => hostSummary(h, true)) : auxNote(missing),
    );
  }
  function pulseView() {
    const p = state.onlyPlan ? tracked() : null;
    const end = state.snapshot.generated_at_ms + elapsed() * 1000,
      minutes = p ? state.windowMinutes : 15;
    const start = end - minutes * 60000;
    const omitted = state.snapshot.omitted_sections?.includes('events');
    const source =
      omitted || !Array.isArray(state.snapshot.events) ? [] : p ? planActivity(p) : state.snapshot.events;
    const history = source;
    const events = history.filter((e) => !Number.isFinite(e.ts) || (e.ts >= start && e.ts <= end));
    const earlier = history.filter((e) => Number.isFinite(e.ts) && e.ts < start);
    const chart = el('canvas', 'pulse-chart');
    chart.height = 16;
    chart.setAttribute('role', 'img');
    chart.setAttribute(
      'aria-label',
      omitted
        ? 'Event history omitted'
        : countWord(events.length, 'observed event') +
            ' in ' +
            minutes +
            ' minutes. Continuous coverage unknown.',
    );
    const title = div(
      'section stack',
      div('line gap', el('h2', 'title', 'Fleet Pulse'), sp('muted small', 'Last ' + minutes + ' min')),
      chart,
      div(
        'line small muted aux-pulse-cap',
        sp('mono', time(start)),
        sp(
          '',
          omitted
            ? 'History omitted'
            : state.snapshot.frame_truncated
              ? 'Partial telemetry'
              : 'Coverage unknown',
        ),
        sp('mono', time(end)),
      ),
    );
    const box = div('aux-pulse', title);
    requestAnimationFrame(() => {
      if (!chart.isConnected) return;
      chart.width = chart.clientWidth || 300;
      paintSeismograph(chart, events, {
        snapshot: state.snapshot,
        generatedAtMs: end,
        windowMs: minutes * 60000,
        omitted,
      });
    });
    const scope = () => {
      state.onlyPlan = !p;
      renderMain();
      auxFocus(detail.querySelector('.aux-scope'));
    };
    if (p)
      box.append(
        div(
          'line progress-scope',
          sp('flex gap', ico('ListChecks', 16), p.plan.project + ' · Vectl progress'),
          b('link small aux-scope', scope, 'All events'),
        ),
      );
    const heading = el(
      'h3',
      'subhead',
      'Recent events ',
      sp('muted mono', omitted ? '—' : String(events.length)),
    );
    const holder = el(
      'section',
      'section',
      div(
        'line gap',
        heading,
        !p && tracked() && !omitted
          ? b('link small aux-scope', scope, tracked().plan.project + ' progress')
          : null,
      ),
    );
    const panels = new Map(state.panels.map((x) => [x.panel_key, x]));
    function eventRow(e) {
      const panel = panels.get(e.panel_key);
      const progress = e.kind === 'vectl_progress' && panel?.plan;
      const [icon, tone] = ['blocked', 'error', 'unattended'].includes(e.to)
        ? ['CircleAlert', 'amber']
        : e.kind === 'subagents_spawned'
          ? ['Users', 'accent']
          : e.kind === 'vectl_progress' || e.to === 'done'
            ? ['CircleCheck', 'good']
            : e.to === 'working'
              ? ['CircleDot', 'accent']
              : ['CircleDashed', 'muted'];
      const actor =
        e.actor && e.action
          ? el('strong', '', e.actor, panel && !progress ? sp('small muted', ' / ' + panel.callsign) : null)
          : null;
      const action = actor ? ' ' + e.action.replace('completed +', 'completed ') : e.text || 'State changed';
      const target = progress
        ? 'Open ' + panel.plan.project + ' plan'
        : panel
          ? 'Inspect ' + panel.callsign + ' on ' + panel.host_id
          : '';
      const item = el(
        panel ? 'button' : 'div',
        'pulse-row flex gap' + (panel && panel === state.selected ? ' aux-current' : ''),
        sp('mono muted', Number.isFinite(e.ts) ? time(e.ts) : '—'),
        sp('flex ' + tone, ico(icon, 16)),
        sp('stack fill', sp('', actor, action), e.reason ? sp('muted small', prose(e.reason)) : null),
        panel ? sp('flex dim', ico('ChevronRight', 15)) : null,
      );
      if (panel) {
        item.type = 'button';
        item.title = target;
        item.setAttribute('aria-label', item.textContent + ' · ' + target);
        item.onclick = () => {
          if (progress) {
            if (p && backStack[backStack.length - 1]?.view === 'plan' && samePlan(panel, p)) back();
            else goProject(panel);
            auxFocus(detail);
          } else auxInspect(panel);
        };
      }
      return item;
    }
    if (events.length) holder.append(...events.slice().reverse().map(eventRow));
    else
      holder.append(
        auxNote(
          omitted ? 'Fleet transitions omitted from this update.' : 'No events observed in this window.',
        ),
      );
    if (earlier.length)
      holder.append(
        disclosure(
          'older',
          'History',
          'Earlier events',
          sp('muted small', earlier.length),
          div('', earlier.slice().reverse().map(eventRow)),
        ),
      );
    box.append(holder);
    return box;
  }

  return { canDockCito, messagesFor, meshDock, citoView, hostSummary, hostsView, pulseView, spark };
}
