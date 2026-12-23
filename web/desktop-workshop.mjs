export const layouts = {
  auto: 'Auto',
  workshop: 'Workshop',
  split: 'Workshop & list',
  compact: 'Compact',
};

export function desktopCapacity(width, height) {
  // Match the inspector and gutters in the desktop stylesheet. Every painted
  // seat needs room for a callsign, a phase title and two progress rows.
  const inspector = Math.min(510, Math.max(322, width * .285));
  const gutter = Math.min(25, Math.max(12, width * .013));
  const seats = Math.min(5, Math.max(3, Math.floor((width - inspector - 2 * gutter) / 196)));
  const split = height >= 820 ? 12 : height >= 690 ? 9 : 7;
  return { seats, workshop: height >= 640 ? seats : 0, split };
}

export function createDesktopLayout(now = () => performance.now()) {
  let current, scope, waiting, at = Infinity;
  let readyOnce = false;
  const density = ['workshop', 'split', 'compact'];

  function choose(count, capacity, choice, reliable) {
    const desired = choice !== 'auto' ? choice
      : count <= capacity.workshop ? 'workshop' : count <= capacity.split ? 'split' : 'compact';
    const nextScope = [choice, capacity.workshop, capacity.split].join('/');
    if (!current || scope !== nextScope || choice !== 'auto' || reliable && !readyOnce) {
      current = desired;
      scope = nextScope;
      waiting = undefined;
      at = Infinity;
    } else if (!reliable || desired === current) {
      waiting = undefined;
      at = Infinity;
    } else {
      if (waiting !== desired) {
        waiting = desired;
        at = now() + (density.indexOf(desired) > density.indexOf(current) ? 4000 : 12000);
      }
      if (now() >= at) {
        current = desired;
        waiting = undefined;
        at = Infinity;
      }
    }
    // An empty bootstrap must not delay sizing the first complete frame.
    if (reliable) readyOnce = true;
    return current;
  }

  return { choose, deadline: () => at };
}

export function createDesktopArtwork(root, cast, personas, original, query) {
  cast.mountArtwork(root, query);
  const poses = new WeakMap();
  const avatar = (panel, kind, pose) => cast.illustratedAvatar(panel, kind, pose, personas, original);

  function pose(figure, panel, seat, count) {
    const id = cast.framePortrait(panel);
    const agent = !panel.human && panel.kind !== 'human' && panel.kind !== 'shell' &&
      !['human', 'shell'].includes(personas.portraitId(panel));
    const key = [agent, id, seat, count].join('/');
    if (poses.get(figure) === key) return;
    poses.set(figure, key);
    delete figure.dataset.artist;
    figure.classList.remove('turned');
    if (agent && !cast.placeArtisan(figure, id, seat, count))
      figure.classList.toggle('turned', cast.facingInward(id, seat, count));
  }

  function vignette(panel) {
    if (panel.human || panel.kind === 'human' || panel.kind === 'shell') return null;
    const painting = document.createElement('div');
    painting.className = 'ov-vignette';
    painting.setAttribute('aria-hidden', 'true');
    const figure = document.createElement('span');
    figure.className = 'ov-vignette-figure';
    figure.append(avatar(panel, 'hero', 'portrait'));
    pose(figure, panel, 1, 2);
    painting.append(figure);
    return painting;
  }

  return { avatar, pose, vignette };
}

export function createDesktopStage({ roster, ui, network, artwork, syncChildren, sort }) {
  const { div, sp, b, ico } = ui;
  const register = div('ov-register');
  const listCount = sp('muted');
  const benches = [];
  const fields = [
    ['name', 'Agent'], ['', 'Persona'], ['project', 'Project'], ['', 'Status'],
    ['', 'Task & progress'], ['host', 'Host'], ['', 'Larva and reminders', 'Workflow'],
    ['', 'Context', 'Gauge'], ['', 'Nunc', 'NotebookText'], ['', 'Age', 'Clock3'],
  ];
  const columns = div('ov-columns', fields.map(([key, label, icon]) => {
    if (icon) {
      const heading = sp('flex', ico(icon, 14));
      heading.title = label;
      heading.setAttribute('aria-label', label);
      return heading;
    }
    if (!key) return sp('', label);
    const heading = b('flex ov-sort', () => sort(key), label, key === 'name' ? listCount : null, ico('ChevronDown', 12));
    heading.dataset.sort = key;
    heading.title = 'Sort by ' + label.toLowerCase() + ' within groups';
    heading.setAttribute('aria-pressed', 'false');
    return heading;
  }));
  let current = [], layout = '', group = '', animating = [], paint;

  function bench(index) {
    if (!benches[index]) {
      const landscape = div('ov-landscape');
      const paths = div('ov-threads');
      const node = div('ov-ensemble', landscape, paths);
      paths.setAttribute('aria-hidden', 'true');
      benches[index] = { node, landscape, paths, signature: '' };
    }
    return benches[index];
  }

  function link(group, selected, graph, target) {
    const positions = new Map(group.map(({ panel }, index) => [panel.panel_key, (index + 0.5) * 120 / group.length]));
    const lanes = network.workshopLinks(graph, positions, selected);
    const signature = JSON.stringify([Array.from(positions), lanes, graph.stale]);
    if (signature === target.signature) return;
    target.signature = signature;
    target.paths.textContent = '';
    target.node.classList.toggle('has-routes', lanes.length > 0);
    if (!lanes.length) return;
    const svg = (tag, attrs) => {
      const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
      return node;
    };
    const lines = svg('svg', { class: 'workshop-lines', viewBox: '0 0 120 20', preserveAspectRatio: 'none' });
    for (const [i, lane] of lanes.entries()) {
      const start = positions.get(lane.a), end = positions.get(lane.b);
      const direction = Math.sign(end - start);
      const mid = 7 + (i % 4) * 3;
      const corner = 1.6 * direction;
      const group = svg('g', { class: 'workshop-link' + (lane.focused ? ' linked' : '') +
        (lane.unread && !graph.stale ? ' incoming' : '') + (!lane.recent && !lane.unread || graph.stale ? ' past' : '') });
      const curve = 'M' + start + ' 2 V' + (mid - 2) + ' Q' + start + ' ' + mid + ' ' + (start + corner) + ' ' + mid +
        ' H' + (end - corner) + ' Q' + end + ' ' + mid + ' ' + end + ' ' + (mid - 2) + ' V2';
      group.append(svg('path', { d: curve, 'vector-effect': 'non-scaling-stroke' }));
      for (const x of lane.both ? [start, end] : [end]) {
        group.append(svg('path', { class: 'workshop-arrow', d: 'M' + (x - .35) + ' 6 L' + x + ' 2 L' +
          (x + .35) + ' 6', 'vector-effect': 'non-scaling-stroke' }));
      }
      lines.append(group);
    }
    target.paths.append(lines);
  }

  function mount(entries, { mode, seats, automatic, grouping, selected, graph, reduced, empty, sorting }) {
    // Each article and its focusable children have a single owner across all
    // layouts. Only the parent changes when a session moves on or off the bench.
    let featured = [];
    // During the automatic dwell extra sessions arrive below the existing
    // painting. A brief spike must not create and tear down several benches.
    if (mode === 'workshop') {
      featured = entries;
      if (automatic && entries.length > seats) {
        const retained = mode === layout && grouping === group
          ? new Set(current.filter(([, parent]) => parent === benches[0]?.node).map(([node]) => node))
          : new Set();
        const occupying = entries.filter(({ node }) => retained.has(node));
        const waiting = entries.filter(({ node }) => !retained.has(node));
        const visible = new Set([...occupying, ...waiting].slice(0, seats));
        featured = entries.filter((entry) => visible.has(entry));
      }
    }
    if (mode === 'split' && ['persona', 'priority'].includes(grouping)) {
      const owners = entries.filter(({ node }) => node.classList.contains('ov-owner'));
      const chosen = new Set();
      for (const entry of [...owners, ...entries]) {
        if (chosen.size >= seats) break;
        chosen.add(entry);
      }
      featured = entries.filter((entry) => chosen.has(entry));
    } else if (mode === 'split') {
      // Other groupings read in sequence from the painting into the register.
      // An owner cannot be promoted across the boundary of an explicit group.
      featured = entries.slice(0, seats);
    }
    const onBench = new Set(featured);
    const rows = entries.filter((entry) => !onBench.has(entry));
    const mounts = [];
    for (let i = 0; i < featured.length; i += seats) {
      const record = bench(mounts.length);
      const group = featured.slice(i, i + seats);
      mounts.push({ parent: record.node, list: group, record });
    }
    if (rows.length) mounts.push({ parent: register, list: rows });

    const next = mounts.flatMap(({ parent, list }) => list.map(({ node }) => [node, parent]));
    const changed = mode !== layout || next.length !== current.length || next.some(([node, parent], i) =>
      current[i]?.[0] !== node || current[i]?.[1] !== parent || node.parentElement !== parent);
    const scroll = roster.scrollTop;
    const viewport = changed && (scroll || !reduced && entries.length <= 12) ? roster.getBoundingClientRect() : null;
    const before = new Map();
    let anchor;
    if (viewport) {
      const existing = new Set(next.map(([node]) => node));
      for (const [node] of current) {
        if (!node.isConnected || !existing.has(node)) continue;
        const rect = node.getBoundingClientRect();
        if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue;
        before.set(node, rect);
        if (!anchor) anchor = node;
      }
    }
    if (changed) {
      for (const animation of animating) animation.cancel();
      animating = [];
      current = next;
      layout = mode;
      roster.dataset.layout = mode;
    }
    group = grouping;
    const selectedKey = selected?.panel_key;
    const keys = new Set(entries.filter(({ panel }) => panel).map(({ panel }) => panel.panel_key));
    const peers = new Set();
    if (selectedKey) for (const lane of network.workshopLinks(graph, keys, selectedKey)) {
      if (lane.focused) peers.add(lane.a === selectedKey ? lane.b : lane.a);
    }
    for (const { panel, node } of entries) if (panel) node.classList.toggle('ov-peer', peers.has(panel.panel_key));
    for (const { parent, list, record } of mounts) {
      if (record) {
        if (record.size !== list.length) {
          parent.dataset.seats = String(list.length);
          parent.style.setProperty('--seats', parent.dataset.seats);
        }
        record.size = list.length;
        for (const [seat, { panel, node }] of list.entries()) {
          const pilot = node.querySelector('.station-pilot');
          artwork.pose(pilot, panel, seat, list.length);
        }
        syncChildren(parent, [record.landscape, ...list.map(({ node }) => node), record.paths]);
        link(list, selectedKey, graph, record);
      } else {
        const count = featured.length ? '· ' + list.length : '';
        if (listCount.textContent !== count) listCount.textContent = count;
        listCount.hidden = !count;
        for (const heading of columns.querySelectorAll('.ov-sort')) {
          const active = heading.dataset.sort === sorting?.key;
          heading.setAttribute('aria-pressed', String(active));
          heading.dataset.direction = active ? String(sorting.direction) : '';
        }
        syncChildren(parent, [columns, ...list.map(({ node }) => node)]);
      }
    }
    syncChildren(roster, mounts.length ? mounts.map(({ parent }) => parent) : [empty].filter(Boolean));
    if (anchor && scroll && anchor.isConnected) {
      roster.scrollTop += anchor.getBoundingClientRect().top - before.get(anchor).top;
    }
    if (!changed) return;
    paint = !reduced && entries.length <= 12 && before.size ? before : null;
  }

  function draw() {
    if (!paint) return;
    const before = paint;
    paint = null;
    // The scene and the route endpoints stay fixed while a station settles.
    for (const [node, old] of before) {
      if (!node.isConnected || !node.animate) continue;
      const rect = node.getBoundingClientRect();
      const x = old.left - rect.left, y = old.top - rect.top;
      if (Math.abs(x) + Math.abs(y) < 1) continue;
      animating.push(node.animate([{ transform: `translate(${x}px,${y}px)` }, { transform: 'none' }], {
        duration: 245, easing: 'cubic-bezier(.22,.61,.36,1)',
      }));
    }
  }

  return { mount, draw };
}
