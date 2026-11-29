const SVG_NS = 'http://www.w3.org/2000/svg';
const circle = 'M14 8a6 6 0 1 1-12 0 6 6 0 0 1 12 0Z';
const paths = new Map(Object.entries({
  blocked: 'M5 1.5h6l3.5 3.5v6L11 14.5H5L1.5 11V5Z M8 4.5v4.25 M8 11.5h.01',
  error: `${circle} M5.75 5.75l4.5 4.5m0-4.5-4.5 4.5`,
  unattended: 'M8 1.75 14.75 14H1.25Z M8 6v3.25 M8 11.5h.01',
  working: 'M9.25 1 3 9h4.5L6.75 15 13 7H8.5Z',
  sub_wait: 'M8 8h.01 M5.5 5.5a3.5 3.5 0 0 1 0 5m5-5a3.5 3.5 0 0 0 0 5 M3.4 3.4a6.5 6.5 0 0 1 0 9.2m9.2-9.2a6.5 6.5 0 0 0 0 9.2',
  rem_wait: `${circle} M8 4.5V8l2.5 1.75`,
  done: `${circle} M4.75 8l2.15 2.25 4.35-4.5`,
  idle: 'M9 1.75a6.3 6.3 0 1 0 5.25 8.6A5.65 5.65 0 0 1 9 1.75Z',
  subagents: 'M2.5 2.5h4v4h-4Z M9.5 2.5h4v4h-4Z M2.5 9.5h4v4h-4Z M9.5 9.5h4v4h-4Z',
  unread: 'M2 5h12m-3-3 3 3-3 3 M14 11H2m3-3-3 3 3 3',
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
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const solid = canonical === 'working';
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

// Web chrome uses a different role vocabulary from the shared sprite badges.
const roles = [
  [/orchestrator|^commander$/, '◈', 'orch'],
  [/planner/, '△', 'plan'], [/uiux/, '△', 'uiux'],
  [/architect|\barch\b|advisor|advisory/, '△', 'arch'],
  [/principal/, '❖', 'prin'], [/senior/, '❖', 'sr-eng'], [/forgemaster/, '❖', 'forge'],
  [/executor/, '⬡', 'exec'], [/rust|^crab$/, '⬡', 'rust'],
  [/reviewer/, '⌖', 'rev'], [/verifier/, '⌖', 'verif'], [/auditor|^detective$/, '⌖', 'audit'],
  [/frontend|typescript/, '◇', 'fe'],
  [/embedded/, '≡', 'emb'], [/infra|devops/, '≡', 'ops'],
  [/python|^archimedes$/, 'λ', 'py'],
];
const fallback = [null, 'λ', 'eng'];

function roleStyle(persona) {
  const id = persona.toLowerCase();
  return roles.find(([pattern]) => pattern.test(id)) ?? fallback;
}

export function personaMonogram(persona) {
  return roleStyle(persona?.trim() ?? '')[1];
}

export function formatRoleLabel(persona, callsign, short = true) {
  const name = persona?.trim() ?? '';
  const [, monogram, abbreviation] = roleStyle(name);
  const role = short || !name ? abbreviation : name;
  const suffix = callsign?.trim();
  return `${monogram} ${role}${suffix ? ` · ${suffix}` : ''}`;
}
