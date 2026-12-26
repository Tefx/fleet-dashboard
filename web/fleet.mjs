// Every protected asset must carry the same token as the entry document.
// Import only the presentation selected by the user.
const query = new URL(import.meta.url).search;
const load = (name) => import('./' + name + '.mjs' + query);
const params = new URLSearchParams(location.search);
const tv = params.get('mode') === 'tv';
const guide = !tv && params.get('view') === 'crew';
const trends = params.get('view') === 'trends' || (params.get('view') === 'hosts' && params.get('history') === '1');
export const ready = boot();

function mountDesktopTrends(root, ui, mount) {
  const { div, el, ico, sp, viewLink } = ui;
  function nav(small) {
    const links = ui.navViews(small).map(id => {
      const [name, icon] = ui.views[id];
      const link = viewLink(id, 'navitem flex', [ico(icon, small ? 19 : 17), sp('', small && id === 'overview' ? 'Home' : name)]);
      if (id === 'trends') {
        link.href = location.href;
        link.setAttribute('aria-current', 'page');
      }
      return link;
    });
    const menu = el('nav', small ? 'bottom' : 'topnav', links);
    menu.setAttribute('aria-label', 'Views');
    return menu;
  }
  const wall = el('a', 'icon-btn', ico('Monitor', 18));
  function shareWithTv(href) {
    const url = new URL(href, location.href);
    url.searchParams.set('mode', 'tv');
    wall.href = url.href;
  }
  shareWithTv(location.href);
  wall.title = 'TV Trends';
  wall.setAttribute('aria-label', wall.title);
  const brand = viewLink('overview', 'brand', [ico('Send', 30), 'Fleet']);
  const header = el('header', 'appbar', brand, nav(false), wall);
  const body = div('host-history');
  root.dataset.view = 'trends';
  ui.fill(root, header, el('main', 'trends-scroll', div('trends-page', el('h1', 'title', 'Trends'), body)), nav(true));
  return mount(body, ui, query, params, shareWithTv);
}

async function boot() {
  // Historical browsing has no live transport, including on visibility and BFCache restores.
  if (trends) {
    const [ui, history, api, board, overview, wall] = await Promise.all([load('ui'), load('host-history'),
      load('trends-data'), load('host-investigation'), load('trends-overview'), tv && load('tv-trends')]);
    const root = document.getElementById('app');
    document.title = 'Trends · Fleet Dashboard';
    const mount = (body, ui, query, params, onWindow) => history.mountTrends(body, ui, query, params, { api, board, overview, onWindow });
    if (tv) wall.mountTvTrends(root, ui, query, params, mount);
    else mountDesktopTrends(root, ui, mount);
    return;
  }
  const [
    ui,
    model,
    transport,
    focus,
    widgets,
    graph,
    markdown,
    persona,
    personas,
    planTools,
    board,
    network,
    overview,
    view,
    insights,
    plans,
    workbench,
    layout,
    cast,
    stability,
    workshopScroll,
    desktop,
  ] = await Promise.all([
    load('ui'),
    load('model'),
    load('feed'),
    load('focus-controller'),
    load('canvas-widgets'),
    load('cito-graph'),
    load('markdown-inline'),
    import('/api/persona.mjs' + query),
    load('personas'),
    import('/api/plan-history.mjs' + query),
    !guide && load('board'),
    !guide && load('network'),
    !tv && !guide && load('overview'),
    load(tv ? 'wall' : guide ? 'guide' : 'dashboard'),
    !tv && !guide && load('insights'),
    !tv && !guide && load('plan-view'),
    !tv && !guide && load('workbench'),
    tv && load('frame-layout'),
    !guide && load('frame-cast'),
    !guide && load('stage-stability'),
    tv && load('workshop-scroll'),
    !tv && !guide && load('desktop-workshop'),
  ]);
  const root = document.getElementById('app');
  const history = planTools.createPlanHistory();
  const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light';
  const { avatar, roleName } = personas;
  let lastFrame,
    snapshot,
    sampledAt = 0,
    elapsedAtPause = 0,
    online = false;
  const elapsed = () => Math.floor((online ? performance.now() - sampledAt : elapsedAtPause) / 1000);
  const recentFor = (panel, minutes) =>
    history.recent(panel, snapshot?.generated_at_ms + elapsed() * 1000, minutes);

  function navigate(destination, group) {
    const url = new URL(location.href);
    for (const key of ['mode', 'view', 'theme', 'layout', 'light', 'camera', 'embed', 'mount', 'group', 'pose', 'portrait']) url.searchParams.delete(key);
    if (destination === 'tv') url.searchParams.set('mode', 'tv');
    if (destination === 'crew') url.searchParams.set('view', 'crew');

    if (group) url.searchParams.set('group', group);
    location.assign(url.href);
  }

  let surface;
  const feed = transport.createFeed({
    query,
    validSnapshot: model.validSnapshot,
    onUpdate(raw, connection) {
      if (raw && lastFrame !== raw) {
        if (raw.generated_at_ms !== lastFrame?.generated_at_ms) {
          sampledAt = performance.now();
          elapsedAtPause = 0;
        }
        lastFrame = raw;
        history.observe(raw);
        snapshot = model.projectSnapshot(raw, { persona, personas });
        for (const panel of snapshot.panels) panel.projectKey = planTools.planKey(panel);
      }
      if (online && !connection.connected) elapsedAtPause = performance.now() - sampledAt;
      if (!online && connection.connected) sampledAt = performance.now() - elapsedAtPause;
      if (connection.lost || connection.paused) history.clear();
      online = connection.connected;
      if (!document.hidden) surface.update(snapshot, connection);
    },
  });
  root.textContent = '';
  const common = {
    board,
    network,
    root,
    params,
    ui,
    focus,
    widgets,
    graph,
    markdown,
    persona,
    personas,
    planTools,
    model,
    stability,
    theme,
    avatar,
    roleName,
    ico: ui.ico,
    planFor: (p) => p?.plan || null,
    recentFor,
    elapsed,
    paused: false,
    group: params.get('group') || 'persona',
    setGroup(group) {
      const url = new URL(location.href);
      if (group === 'persona') url.searchParams.delete('group');
      else url.searchParams.set('group', group);
      if (group === 'persona') params.delete('group');
      else params.set('group', group);
      if (location.href !== url.href) window.history.replaceState(window.history.state, '', url.href);
    },
    exit: () => navigate('dashboard', params.get('group')),
  };
  if (tv) surface = view.createWall({ ...common, layout, cast, workshopScroll, query });
  else if (guide) {
    const cleanup = view.mountGuide({ ...common, panels: () => snapshot?.panels || [] });
    surface = { update: cleanup.update, destroy: cleanup };
  } else {
    const artwork = desktop.createDesktopArtwork(root, cast, personas, avatar, query);
    surface = view.createDashboard({ ...common, avatar: artwork.avatar, artwork, desktop,
      feed, navigate, overview, insights, plans, workbench });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) history.clear();
    feed.connect();
  });
  window.addEventListener('pagehide', feed.disconnect);
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) feed.connect();
  });
  feed.connect();
}
