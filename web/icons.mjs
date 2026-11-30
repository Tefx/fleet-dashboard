const SVG_NS = 'http://www.w3.org/2000/svg';
const circle = 'M14 8a6 6 0 1 1-12 0 6 6 0 0 1 12 0Z';
const paths = new Map(Object.entries({
  blocked: 'M5 1.5h6l3.5 3.5v6L11 14.5H5L1.5 11V5Z M8 4.5v4.25 M8 11.5h.01',
  error: `${circle} M5.75 5.75l4.5 4.5m0-4.5-4.5 4.5`,
  unattended: 'M8 1.75 14.75 14H1.25Z M8 6v3.25 M8 11.5h.01',
  working: 'M9.25 1 3 9h4.5L6.75 15 13 7H8.5Z',
  sub_wait: 'M8 8h.01 M5.5 5.5a3.5 3.5 0 0 1 0 5m5-5a3.5 3.5 0 0 0 0 5 M3.4 3.4a6.5 6.5 0 0 1 0 9.2m9.2-9.2a6.5 6.5 0 0 0 0 9.2',
  rem_wait: 'M13.5 9a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0Z M6 1h4 M8 1v2.5 M8 6v3l2 1.25',
  done: `${circle} M4.75 8l2.15 2.25 4.35-4.5`,
  idle: 'M9 1.75a6.3 6.3 0 1 0 5.25 8.6A5.65 5.65 0 0 1 9 1.75Z',
  subagents: 'M6.5 1.5h3v3h-3Z M8 4.5v3m-4.5 4v-4h9v4 M2 11.5h3v3H2Z M11 11.5h3v3h-3Z',
  unread: 'M2 4h12m-2.5-2.5L14 4l-2.5 2.5 M14 12H2m2.5-2.5L2 12l2.5 2.5 M8.65 8a.65 .65 0 1 1-1.3 0 .65 .65 0 0 1 1.3 0Z',
  cache: 'M8 2 14.5 5.5 8 9 1.5 5.5Z M1.5 8.5 8 12l6.5-3.5 M1.5 11.5 8 15l3.25-1.75',
  git: 'M4 5v6 M4 9.25c0-2.5 7-1.25 7-5.25 M5.5 3.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Z M5.5 12.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Z M12.5 2.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Z',
  think: 'M8 1.5Q9.25 6.75 14.5 8 9.25 9.25 8 14.5 6.75 9.25 1.5 8 6.75 6.75 8 1.5Z',
  stale: 'M5.5 5H4a3 3 0 0 0 0 6h1.5 M10.5 5H12a3 3 0 0 1 0 6h-1.5 M6 10l4-4',
  arrow_right: 'M0 3h8V0l4 4-4 4V5H0Z',
  arrow_both: 'M0 4 4 0v3h4V0l4 4-4 4V5H4v3Z',
  overloaded: `${circle} M11 8a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z M8 8h.01`,
  locked: `${circle} M3.75 12.25l8.5-8.5`,
}));
const aliases = new Map([['reminders', 'rem_wait'], ['vectl_progress', 'done'], ['unread_count', 'unread']]);

export function createStatusIcon(kind, className) {
  const wrapper = document.createElement('span');
  wrapper.className = className ? `ico ${className}` : 'ico';
  const canonical = aliases.get(kind) ?? kind;
  const data = paths.get(canonical);
  if (!data) return wrapper;
  const svg = document.createElementNS(SVG_NS, 'svg');
  const route = canonical === 'arrow_right' || canonical === 'arrow_both';
  const width = route ? 12 : 16;
  const height = route ? 8 : 16;
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const solid = route || canonical === 'working';
  svg.setAttribute('fill', solid ? 'currentColor' : 'none');
  svg.setAttribute('stroke', solid ? 'none' : 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', data);
  svg.append(path);
  wrapper.append(svg);
  return wrapper;
}

// Follow core persona strategy precedence. Keep this projection standalone:
// a static import of /api/persona.mjs would drop the hub's token query.
const roles = [
  [/orchestrator|^commander$/, '◈', 'orch'],
  [/forgemaster/, '❖', 'forge'],
  [/planner/, '△', 'plan'], [/architect|-arc$/, '△', 'arch'],
  [/executor/, '⬡', 'exec'], [/rust|^crab$/, '⬡', 'rust'],
  // The display gives this advisor a UI/UX monogram rather than the audit monogram.
  [/^uiux-auditor$/, '△', 'uiux'],
  [/reviewer/, '⌖', 'rev'], [/verifier/, '⌖', 'verif'], [/auditor|tester|arbiter|scorer|^detective$/, '⌖', 'audit'],
  [/uiux/, '△', 'uiux'],
  [/^software-engineer$/, 'λ', 'eng'], [/python|archimedes/, 'λ', 'py'],
  [/node|typescript|frontend/, '◇', 'fe'],
  [/embedded/, '≡', 'emb'], [/golang|devops|ios|homeassistant|^infra$/, '≡', 'ops'],
  [/principal/, '❖', 'prin'], [/senior/, '❖', 'sr-eng'],
  [/advisor|advisory|turing|cofounder|se-expert|guide|^arch$/, '△', 'arch'],
];
const fallback = [null, 'λ', 'eng'];
const roleName = (persona) => typeof persona === 'string' ? persona.trim() : '';

function roleStyle(name) {
  const id = name.toLowerCase();
  return roles.find(([pattern]) => pattern.test(id)) ?? fallback;
}

export function personaMonogram(persona) {
  return roleStyle(roleName(persona))[1];
}

export function formatRoleLabel(persona, callsign, short = true) {
  const name = roleName(persona);
  const [, monogram, abbreviation] = roleStyle(name);
  const role = short || !name ? abbreviation : name;
  const suffix = callsign?.trim();
  return `${monogram} ${role}${suffix ? ` · ${suffix}` : ''}`;
}
