// A board row is one reported project. Never merge different working trees by display name.
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const running = (plan) =>
  !plan.complete &&
  plan.active &&
  (plan.active.claimed > 0 ||
    !plan.active.status ||
    ['active', 'in_progress', 'claimed'].includes(plan.active.status));

function reporterOrder(a, b) {
  return (
    Number(Boolean(a.stale)) - Number(Boolean(b.stale)) ||
    (b.plan.done_steps ?? -1) - (a.plan.done_steps ?? -1) ||
    Number(Boolean(running(b.plan))) - Number(Boolean(running(a.plan))) ||
    Number(b.roleClass === 'orchestrator') - Number(a.roleClass === 'orchestrator') ||
    Number(b.focused === true) - Number(a.focused === true) ||
    compare(a.panel_key, b.panel_key)
  );
}

const rank = (row) => (running(row.plan) ? 0 : row.recent.length ? 1 : row.plan.complete ? 3 : 2);
const latest = (row) => row.recent[0]?.ts ?? 0;
const folder = (panel, depth) => panel.cwd?.split(/[\\/]/).filter(Boolean).slice(-depth).join('/');

// Only repeated titles need a subtitle. Keep directory labels short, even for deep checkouts.
function distinguish(rows) {
  if (rows.length < 2) return;
  const hosts = new Map();
  for (const row of rows) {
    const host = row.panel.host_id;
    if (!hosts.has(host)) hosts.set(host, []);
    hosts.get(host).push(row);
  }
  for (const [host, peers] of hosts) {
    const choices = [
      (p) => p.repo_name,
      (p) => folder(p, 1),
      (p) => folder(p, 2),
      (p) => p.session_label,
      (p) => p.callsign,
      (p) => p.session_id,
    ];
    const identify =
      peers.length > 1 &&
      choices.find((label) => {
        const values = peers.map(({ panel }) => label(panel));
        return values.every(Boolean) && new Set(values).size === peers.length;
      });
    peers
      .sort((a, b) => compare(a.key, b.key))
      .forEach((row, index) => {
        const suffix = identify ? identify(row.panel) : peers.length > 1 ? '#' + (index + 1) : '';
        row.scope = [hosts.size > 1 && host, suffix].filter(Boolean).join(' · ');
      });
  }
}

export function projects(panels, planTools, recentFor) {
  const byKey = new Map(),
    byName = new Map(),
    rows = [];
  for (const panel of panels) {
    if (!panel?.plan) continue;
    const key = planTools.planKey(panel);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(panel);
  }
  for (const [key, observers] of byKey) {
    const panel = observers.sort(reporterOrder)[0];
    const plan = panel.plan,
      name = plan.project || panel.repo_name || panel.session_label || 'Vectl';
    const row = {
      panel,
      observers,
      plan,
      key,
      name,
      scope: '',
      recent: recentFor(panel),
      ...planTools.phaseHorizon(plan),
    };
    rows.push(row);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(row);
  }
  for (const siblings of byName.values()) distinguish(siblings);
  return rows.sort(
    (a, b) =>
      Number(Boolean(a.panel.stale)) - Number(Boolean(b.panel.stale)) ||
      rank(a) - rank(b) ||
      latest(b) - latest(a) ||
      compare(a.name, b.name) ||
      compare(a.key, b.key),
  );
}
