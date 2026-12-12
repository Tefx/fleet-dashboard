const TAB_KEYS = ['inspect', 'plan', 'cito'];
const GROUPS = ['persona', 'mission', 'attention', 'host'];
const directions = { A: 'up', B: 'down', C: 'right', D: 'left', '5~': 'pageup', '6~': 'pagedown', Z: '[' };

/** Decode one chunk and return the unconsumed VT prefix for the next chunk. */
export function parseStdinEvents(buf, { flushEsc = false } = {}) {
  const text = Buffer.isBuffer(buf) ? buf.toString('latin1') : String(buf);
  const events = [];
  const key = (name) => events.push({ type: 'key', key: name });
  let i = 0;
  while (i < text.length) {
    const ch = text[i++];
    if (ch !== '\x1b') {
      if (ch === '\x03') key('ctrl+c');
      else if (ch === '\t') key('tab');
      else if (ch === '\r' || ch === '\n') key('enter');
      else if (/^[a-z1-9?\[\]]$/.test(ch)) key(ch);
      continue;
    }
    if (i === text.length) {
      if (!flushEsc) return { events, rest: '\x1b' };
      key('esc');
    } else if (text[i] === '[' || text[i] === 'O') {
      const sequence = /^[0-?]*[ -/]*[@-~]/.exec(text.slice(i + 1))?.[0];
      if (!sequence) {
        if (/^[0-?]*[ -/]*$/.test(text.slice(i + 1)) && text.length - i < 64) {
          return { events, rest: flushEsc ? '' : text.slice(i - 1) };
        }
        i++;
        while (/[ -?]/.test(text[i] ?? '')) i++;
        continue;
      }
      i += sequence.length + 1;
      const cellSize = /^6;(\d+);(\d+)t$/.exec(sequence);
      if (cellSize) {
        const cellH = Number(cellSize[1]);
        const cellW = Number(cellSize[2]);
        if (cellW > 0 && cellW < 200 && cellH > 0 && cellH < 200) {
          events.push({ type: 'cell_size', cellW, cellH });
        }
        continue;
      }
      const mouse = /^<(\d+);(\d+);(\d+)([Mm])$/.exec(sequence);
      if (mouse) {
        const [, b, x, y, end] = mouse;
        const [button, col, row] = [Number(b), Number(x), Number(y)];
        if (end !== 'M' || ![button, col, row].every(Number.isSafeInteger) || col < 1 || row < 1) continue;
        const base = button & ~28; // Ignore shift, alt and control modifier bits.
        if (button > 127) continue;
        if (base === 64 || base === 65) events.push({ type: 'wheel', delta: base === 64 ? -1 : 1, col, row });
        else if (base === 0) events.push({ type: 'click', col, row });
      } else if (Object.hasOwn(directions, sequence)) key(directions[sequence]);
    } else key('esc');
  }
  return { events, rest: '' };
}

export function createInitialUiState(panels = []) {
  // Start at the session that needs attention, independently of the Stage sort.
  const candidates = panels.filter((panel) => !panel.stale);
  const initial = candidates.find((panel) => ['blocked', 'error', 'unattended'].includes(panel.display_state)) ??
    candidates.find((panel) => panel.plan?.active);
  const tab = initial?.plan ? 'plan' : 'inspect';
  return {
    focus: 'stage', tab, lastTab: tab, zen: null, selected: initial?.panel_key ?? null, scroll: {},
    grouping: 'persona', host: null, shells: false, locked: true, help: false, helpScroll: 0, tick: 0,
  };
}

export function layoutFor({ cols, rows }, ui) {
  const wide = cols >= 112 && rows >= 24;
  const dual = wide && !ui.zen;
  return {
    wide, dual, splitCol: dual ? Math.floor(cols * 0.56) + 1 : null,
    surface: ui.zen ?? ui.focus,
  };
}

export function selectPanel(ui, panel) {
  const selected = panel?.panel_key ?? null;
  return selected === ui.selected ? ui : { ...ui, selected, scroll: {} };
}

function show(ui, tab) {
  const focus = tab === 'stage' ? 'stage' : 'workbench';
  return { ...ui, focus, ...(focus === 'workbench' && { tab }), ...(ui.zen && { zen: focus }),
    ...(tab === 'cito' && ui.tab !== 'cito' && { lastTab: ui.tab }) };
}

function position(ui, delta, view, surface) {
  if (ui.help) return { ...ui, helpScroll: Math.max(0, Math.min(view.maxScroll, view.scroll + delta)) };
  if (surface === 'stage') {
    const cursor = view.panels.findIndex((panel) => panel.panel_key === ui.selected);
    return selectPanel(ui, view.panels[Math.max(0, Math.min(view.panels.length - 1, cursor + delta))]);
  }
  const { tab } = ui;
  return { ...ui, scroll: { ...ui.scroll, [tab]: Math.max(0, Math.min(view.maxScroll, view.scroll + delta)) } };
}

const cycle = (values, value, step = 1) => values[(values.indexOf(value) + step + values.length) % values.length];
const result = (state, effect = null) => ({ state, effect });
const selectedPanel = (ui, view) => view.panels.find((panel) => panel.panel_key === ui.selected);
const target = (ui, panel, type) => result(ui, panel ? { type, panel } : null);

export function applyKeyEvent(ui, { key }, view) {
  if (key === 'ctrl+c') return result(ui, { type: 'exit' });
  if (key === '?' || (ui.help && ['esc', 'q', 'enter'].includes(key))) return result({ ...ui, help: !ui.help, helpScroll: 0 });
  const surface = view.layout.dual ? ui.focus : view.layout.surface;
  if (['up', 'down', 'k', 'j', 'pageup', 'pagedown'].includes(key)) {
    const up = ['up', 'k', 'pageup'].includes(key);
    const page = key.startsWith('page') ? (surface === 'stage' && !ui.help ? Math.max(1, view.visible.length) : view.pageSize) : 1;
    return result(position(ui, (up ? -1 : 1) * page, view, surface));
  }
  if (ui.help) return result(ui);
  if (/^[1-9]$/.test(key)) {
    if (surface === 'workbench') return result(TAB_KEYS[key - 1] ? show(ui, TAB_KEYS[key - 1]) : ui);
    const panel = view.visible[key - 1];
    return panel ? target(selectPanel(ui, panel), panel, 'jump') : result(ui);
  }
  switch (key) {
    case 'enter': return target(ui, selectedPanel(ui, view), 'jump');
    case 'v': return target(ui, selectedPanel(ui, view), 'vectl');
    case 'right': case 'd': return result(show(ui, 'inspect'));
    case 'p': return result(show(ui, 'plan'));
    case 'left': return result(show(ui, 'stage'));
    case 'tab': case '[': case ']':
      return result(show(ui, cycle(TAB_KEYS, ui.tab, key === '[' ? -1 : 1)));
    case 'z': return result(ui.zen ? { ...ui, zen: null } : view.layout.wide ? { ...ui, zen: ui.focus } : ui);
    case 's': return result({ ...ui, grouping: cycle(GROUPS, ui.grouping) });
    case 'h': return result({ ...ui, host: cycle([null, ...view.hosts], ui.host) });
    case 'a': return result({ ...ui, shells: !ui.shells });
    case 'c': return result(show(ui, surface === 'workbench' && ui.tab === 'cito' ? ui.lastTab : 'cito'));
    case 'l': return result(ui.tab === 'plan' && (surface === 'workbench' || view.layout.dual)
      ? { ...ui, locked: !ui.locked, scroll: { ...ui.scroll, plan: 0 } } : ui);
    case 'w': return result(ui, { type: 'window' });
    case 'r': return result(ui, { type: 'refresh' });
    case 'esc':
      if (ui.zen) return result({ ...ui, zen: null });
      if (ui.focus === 'workbench') return result(show(ui, 'stage'));
      return result(ui, { type: 'return' });
    case 'q': return result(ui, { type: 'return' });
    default: return result(ui);
  }
}

/** Coordinates and region endpoints are 1-based and inclusive (SGR). Specific buttons beat card hitboxes. */
export function resolveHit(regions, row, col, tolerance = 1) {
  const best = (list) => {
    let hit = null, distance = tolerance + 1;
    for (const region of list) {
      const d = Math.max(region.row - row, row - (region.bottom ?? region.row), region.col - col, col - region.end, 0);
      if (d < distance) { distance = d; hit = region; }
    }
    return hit;
  };
  return best(regions.filter((r) => r.type !== 'panel')) ?? best(regions.filter((r) => r.type === 'panel'));
}

export function applyMouseEvent(ui, event, view) {
  if (ui.help && event.type === 'click') return result({ ...ui, help: false, helpScroll: 0 });
  if (event.type === 'wheel') {
    const surface = view.layout.dual ? event.col < view.layout.splitCol ? 'stage' : 'workbench' : view.layout.surface;
    return result(position(ui, event.delta, view, surface));
  }
  const hit = resolveHit(view.regions, event.row, event.col, 0);
  if (!hit) return result(ui);
  const byKey = (key) => view.panels.find((panel) => panel.panel_key === key);
  switch (hit.type) {
    case 'move': return result(position(ui, hit.value, view, 'stage'));
    case 'panel': return result(selectPanel(show(ui, 'stage'), byKey(hit.value)));
    case 'open_panel': {
      const p = byKey(hit.value) ?? selectedPanel(ui, view);
      return p ? target(selectPanel(ui, p), p, 'jump') : result(ui);
    }
    case 'inspect_panel': {
      const p = byKey(hit.value);
      return result(p ? show(selectPanel(ui, p), 'inspect') : ui);
    }
    case 'vectl_panel': {
      const p = byKey(hit.value) ?? selectedPanel(ui, view);
      return p ? target(selectPanel(ui, p), p, 'vectl') : result(ui);
    }
    case 'host_pick': return result({ ...ui, host: ui.host === hit.value ? null : hit.value });
    case 'host_clear': return result({ ...ui, host: null });
    case 'group': return result({ ...ui, grouping: hit.value });
    case 'tab': return result(show(ui, hit.value));
    case 'scroll': return result(position(ui, hit.value * view.pageSize, view, 'workbench'));
    default: {
      const key = { sort: 's', host: 'h', open: 'enter', vectl: 'v', locked: 'l', back: 'esc', return: 'q',
        window: 'w', refresh: 'r', cito: 'c', help: '?', zen: 'z', shells: 'a', views: 'tab' }[hit.type];
      return key ? applyKeyEvent(ui, { key }, view) : result(ui);
    }
  }
}
