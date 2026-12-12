// One identity per responsibility. The hub assigns callsigns to individual sessions.
export const portraits = Object.freeze(
  [
    [
      'vectl-orchestrator',
      'Orchestrator',
      'vectl',
      'blocked',
      'Signal marshal',
      'Coordinates active steps, delegates work and follows the evidence through to completion.',
      'The three points of the gold signal crown represent the lead and two delegated runs.',
    ],
    [
      'vectl-planner',
      'Planner',
      'vectl',
      'working',
      'Route maker',
      'Shapes a Vectl plan around outcomes, dependencies and acceptance gates.',
      'A folded map shows the steps that branch and join before execution.',
    ],
    [
      'forgemaster',
      'Forgemaster',
      'general',
      'sub_wait',
      'Core smith',
      'Builds and tunes agents, skills, prompts and the routes between them.',
      'The smith fits a glowing agent core into its setting.',
    ],
    [
      'software-architect',
      'Architect',
      'design',
      'working',
      'Vault builder',
      'Defines system boundaries, module contracts and the smallest testable design.',
      'Three faces of one floating block meet at a shared edge.',
    ],
    [
      'archimedes',
      'Archimedes',
      'design',
      'thinking',
      'Astronomer',
      'Models scientific problems and checks numerical assumptions against first principles.',
      'A tilted orbit carries a single point around the scholar.',
    ],
    [
      'uiux-designer',
      'UI/UX designer',
      'design',
      'working',
      'Light painter',
      'Shapes product flows, visual language and interactive prototypes.',
      'Three pigment crystals release different colors from a single brush.',
    ],
    [
      'general',
      'General',
      'general',
      'done',
      'Pathfinder',
      'Handles broad research, coordination and work that spans several domains.',
      'A travel hood and compass mark the adaptable guide.',
    ],
    [
      'executor',
      'Executor',
      'engineering',
      'working',
      'Quick hand',
      'Implements a bounded change and runs its direct checks.',
      'One bright wrench and a short red scarf signal a single, focused task.',
    ],
    [
      'software-engineer',
      'Software engineer',
      'engineering',
      'working',
      'Rune weaver',
      'Builds software across services, systems, libraries and data pipelines.',
      'A pair of angled brackets encloses a working module.',
    ],
    [
      'frontend-engineer',
      'Frontend',
      'engineering',
      'thinking',
      'Glass worker',
      'Brings interactive interfaces to life across web, terminal and native clients.',
      'A pointer moves across a pane of luminous glass.',
    ],
    [
      'devops-engineer',
      'DevOps',
      'engineering',
      'working',
      'Air courier',
      'Delivers releases, checks the live target and keeps a path back.',
      'An airship pilot carries a sealed delivery with a return mark.',
    ],
    [
      'embedded-firmware-engineer',
      'Firmware engineer',
      'engineering',
      'working',
      'Clockmaker',
      'Works at the boundary between software, device timing and physical hardware.',
      'The pinned chip and clockwork eyepiece are calibrated together.',
    ],
    [
      'senior-engineer',
      'Senior engineer',
      'engineering',
      'working',
      'Knot keeper',
      'Protects shared invariants across memory, concurrency and subsystem boundaries.',
      'Two interlocking rings have to move together.',
    ],
    [
      'principal-engineer',
      'Principal engineer',
      'engineering',
      'sub_wait',
      'Storm breaker',
      'Resolves architectural deadlocks and escalations across systems.',
      'A split crest frames a single lightning bolt breaking the impasse.',
    ],
    [
      'pathway-auditor',
      'Pathway auditor',
      'verification',
      'working',
      'Trail seeker',
      'Traces a complete route from entry to final effect and the test that proves it.',
      'A lens follows one vertical line through its checkpoints.',
    ],
    [
      'structural-auditor',
      'Structural auditor',
      'verification',
      'thinking',
      'Surveyor',
      'Compares modules side by side for duplicated work and inconsistent interfaces.',
      'A wide level spans matching columns across the whole structure.',
    ],
    [
      'doc-reviewer',
      'Doc reviewer',
      'verification',
      'done',
      'Archivist',
      'Checks specifications, documentation and translations against the contract.',
      'The open codex pairs two passages for comparison.',
    ],
    [
      'uiux-auditor',
      'UI/UX auditor',
      'verification',
      'working',
      'Prism judge',
      'Checks rendered states, interactions and accessibility against the design.',
      'A rectangular viewfinder brackets the exact surface under review.',
    ],
    [
      'integration-verifier',
      'Integration verifier',
      'verification',
      'working',
      'Pulse reader',
      'Exercises running systems across real clients, services and data boundaries.',
      'A pulse passes between two contact points on a live instrument.',
    ],
    [
      'blind-tester',
      'Blind tester',
      'verification',
      'working',
      'Veiled witness',
      'Tests public behavior using only the specification and external interfaces.',
      'The veil shields the implementation. Input and output remain visible.',
    ],
    [
      'gate-reviewer',
      'Gate reviewer',
      'verification',
      'sleep',
      'Seal keeper',
      'Weighs scoped evidence for final acceptance at a phase or milestone gate.',
      'A ceremonial seal belongs only to the final review.',
    ],
  ].map(([id, title, group, pose, character, description, insignia]) =>
    Object.freeze({ id, title, group, pose, character, description, insignia })
  )
);

const byId = new Map(portraits.map((role) => [role.id, role]));

const aliases = new Map(
  Object.entries({
    commander: 'vectl-orchestrator',
    orchestrator: 'vectl-orchestrator',
    arch: 'software-architect',
    architect: 'software-architect',
    planner: 'vectl-planner',
    engineer: 'software-engineer',
    python: 'software-engineer',
    'python-engineer': 'software-engineer',
    'rust-engineer': 'executor',
    rust: 'executor',
    crab: 'executor',
    detective: 'pathway-auditor',
    reviewer: 'pathway-auditor',
    auditor: 'pathway-auditor',
    tester: 'blind-tester',
    verifier: 'integration-verifier',
    devops: 'devops-engineer',
    frontend: 'frontend-engineer',
    uiux: 'uiux-designer',
  })
);

const text = (value) => (typeof value === 'string' ? value.trim() : '');
function resolveRole(value) {
  // Match the active role in delegated runs and persona file paths.
  const id = text(value).toLowerCase().split('->').pop().trim().split(/[\\/]/).pop().replace(/\.md$/, '');
  return byId.get(aliases.get(id) || id);
}

export function roleName(personaId) {
  return resolveRole(personaId)?.title || text(personaId) || 'Agent';
}

export function portraitId(panel) {
  if (panel?.human || panel?.kind === 'human') return 'human';
  if (panel?.kind === 'shell') return 'shell';
  const persona =
    text(panel?.meta?.persona) || text(panel?.persona) || text(panel?.avatar) || text(panel?.archetype);
  return resolveRole(persona)?.id || 'unassigned';
}

// Rank the entire snapshot, before filtering by state, project or host.
// This keeps a given session consistent across the roster, mesh and inspector.
export function assignPortraitVariants(panels) {
  const groups = new Map();
  for (const panel of panels) {
    const id = portraitId(panel);
    if (id === 'human' || id === 'shell' || !panel) continue;
    if (!groups.has(id)) groups.set(id, []);
    const key = JSON.stringify([
      panel.block_id,
      panel.host_id,
      panel.session_id,
      panel.panel_key,
      panel.id,
      panel.callsign,
    ]);
    groups.get(id).push({ key, panel });
  }
  for (const members of groups.values()) {
    members.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    members.forEach(({ panel }, index) => {
      panel.portraitVariant = index;
    });
  }
  return panels;
}

// A pose controls the body. The cue preserves the reason for that pose.
function activity(panel, pose) {
  const raw = pose || (panel?.stale ? 'stale' :
    panel?.display_state || panel?.effective_state || panel?.status || panel?.state);
  switch (raw) {
    case 'stale':
    case 'offline':
      return ['sleep', 'stale'];
    case 'sleep':
    case 'standby':
      return ['sleep', 'idle'];
    case 'error':
    case 'failed':
      return ['alert', 'error'];
    case 'unattended':
      return ['alert', 'unattended'];
    case 'blocked':
    case 'alert':
      return ['alert', 'input'];
    case 'rem_wait':
      return ['listen', 'reminder'];
    case 'sub_wait':
    case 'waiting':
    case 'wait':
    case 'listen':
      return ['listen', 'wait'];
    case 'done':
    case 'complete':
    case 'completed':
    case 'succeeded':
      return ['done', 'done'];
    case 'idle':
      return ['idle', 'idle'];
    case 'think':
    case 'thinking':
      return ['think', 'think'];
    case 'portrait':
      return ['portrait', 'none'];
    default:
      return !pose && panel?.thinking === true ? ['think', 'think'] : ['work', 'work'];
  }
}

// The first duplicate executor carries the alternate blue scarf. Other pairs
// keep their identifying equipment and vary only the outer garment or trim.
const executorBlue = new Map([
  ['#f44136', '#229ed0'],
  ['#ff4d36', '#229ed0'],
  ['#ff9959', '#7aedff'],
  ['#e6492c', '#9a4736'],
  ['#ff9841', '#ffd595'],
]);

const artCache = new Map();
const artLimit = 128;
export function avatar(panel, kind = 'large', pose) {
  const id = portraitId(panel);
  const [state, cue] = activity(panel, pose);
  const variant =
    Number.isSafeInteger(panel?.portraitVariant) && panel.portraitVariant > 0 ? panel.portraitVariant : 0;
  const key = [id, kind, state, cue, variant].join('/');
  // Detached templates contain only artwork, never session data or handlers.
  let art = artCache.get(key);
  if (!art || art.ownerDocument !== document) {
    art = draw(id, kind, state, cue, variant);
    if (artCache.size >= artLimit) artCache.delete(artCache.keys().next().value);
    artCache.set(key, art);
  }
  const copy = art.cloneNode(true);
  // Sample the clock on insertion. Caching this offset restarts the same
  // fragment of an action every time a fresh snapshot replaces the station.
  if (kind !== 'child' && kind !== 'tiny') {
    const seed = String(panel?.panel_key || id);
    let phase = variant;
    for (let i = 0; i < seed.length; i++) phase = (phase * 31 + seed.charCodeAt(i)) % 4093;
    copy.style.setProperty('--portrait-beat', -(performance.now() + phase) / 1000 + 's');
  }
  return copy;
}

function draw(id, kind, state, cue, variant) {
  const tiny = kind === 'tiny' || kind === 'child',
    N = 'none',
    K = '#192035',
    W = '#fffdf4',
    Y = '#ffcc50',
    O = '#dc7929',
    M = '#a3ffed',
    S = '#daefff',
    L = '#90aace';
  const blue = id === 'executor' && variant === 1;
  const palette = blue ? executorBlue : null;
  const hue = (variant * 137 + 48) % 360;
  const node = (tag, attrs, pr) => {
    const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, value] of Object.entries(attrs)) {
      if (value !== '') e.setAttribute(k, palette?.get(value) || value);
    }
    if (pr) pr.append(e);
    return e;
  };
  const root = node('svg', {
    viewBox: tiny ? '2 2 96 96' : '0 0 100 100',
    'data-variant': variant,
    'aria-hidden': true,
    focusable: false,
    class: 'pilot ' + kind + ' cast-' + id,
    'data-pose': state,
    'data-cue': cue,
    'stroke-linejoin': 'round',
    'stroke-linecap': 'round',
  });
  const g = (pr, cls = '', t = '') => node('g', { class: cls, transform: t }, pr);
  // Leave out subpixel highlights before allocating DOM for the 16–24 px art.
  const width = (stroke, w) => (tiny && stroke === K && w <= 3.2 ? w * 0.74 : w);
  const path = (pr, d, fill, stroke = K, w = 3.2) =>
    tiny && fill === N && w < 2.4 ? null : node('path', { d, fill, stroke, 'stroke-width': width(stroke, w) }, pr);
  const cut = (pr, d, c) => path(pr, d, c, N);
  const line = (pr, d, c = K, w = 2.4) => path(pr, d, N, c, w);
  const oval = (pr, x, y, rx, ry, c, stroke = N, w = 2.7) =>
    tiny && stroke === N && rx < 2.1
      ? null
      : node('ellipse', { cx: x, cy: y, rx, ry, fill: c, stroke, 'stroke-width': width(stroke, w) }, pr);
  const dot = (pr, x, y, r, c, stroke = N, w) => oval(pr, x, y, r, r, c, stroke, w);
  const mirror = (pr, f) => {
    f(pr);
    f(g(pr, '', 'translate(100 0) scale(-1 1)'));
  };
  const star = (pr, x, y, r, c = Y) =>
    cut(
      g(pr, '', 'translate(' + x + ' ' + y + ') scale(' + r / 10 + ')'),
      'M0 -10 Q1 -1 9 0 Q1 1 0 10 Q-1 1 -9 0 Q-1 -1 0 -10Z',
      c
    );
  const gem = (pr, x, y, r, c, edge = K) => {
    let q = g(pr, '', 'translate(' + x + ' ' + y + ') scale(' + r / 10 + ')');
    path(q, 'M0 -12 L9 0 0 12 -9 0Z', c, edge, 3);
    cut(q, 'M0 -9 L0 2 -6 0Z', W);
  };
  const mirrored = id === 'executor' && variant % 2 === 1;
  const frame = mirrored ? g(root, '', 'translate(100 0) scale(-1 1)') : root;
  const rest = cue === 'idle' || cue === 'stale';
  const look = state === 'listen' ? 'rotate(7 50 70)' :
    state === 'think' ? 'rotate(-7 50 65)' :
    cue === 'idle' ? 'translate(0 6) rotate(-8 50 70)' :
    cue === 'error' ? 'rotate(-4 50 70)' :
    cue === 'work' ? 'translate(0 2)' : '';
  const a = g(frame, 'agent-body'),
    left = g(a, 'behind'),
    body = g(a, 'bust'),
    head = g(look ? g(a, '', look) : a, 'agent-face'),
    gear = g(id === 'uiux-auditor' ? null : a, 'tool');
  // Eyewear follows the head. Set held tools down when looking away.
  if (id !== 'uiux-auditor' && state !== 'work' && state !== 'portrait' && !tiny)
    gear.setAttribute('transform', rest ? 'translate(13 26) scale(.74)' : 'translate(9 18) scale(.82)');
  const skins = [
    ['#ffce9e', '#dc865d', '#f49974'],
    ['#eba56e', '#b55747', '#d87252'],
    ['#a75a41', '#70343a', '#ce6f55'],
    ['#ffe3c8', '#e99d87', '#ffb19e'],
    ['#c4825a', '#82413d', '#df785a'],
    ['#815051', '#522c3a', '#b75b61'],
  ];
  if (id === 'shell') {
    path(a, 'M9 19 H91 V81 H9Z', '#34425c', K, 4);
    line(a, 'M25 36 L39 50 25 64 M51 64 H72', M, 6);
    return root;
  }
  if (id === 'human') {
    dot(a, 50, 50, 45, '#8090aa', K, 4);
    dot(a, 50, 39, 17, W);
    cut(a, 'M19 76 Q24 57 50 59 Q76 57 81 76 Q50 104 19 76', W);
    return root;
  }
  function coat(c, d, trim = Y, style = 0) {
    if (variant && !blue) {
      c = 'hsl(' + hue + ',65%,53%)';
      d = 'hsl(' + hue + ',53%,30%)';
      trim = 'hsl(' + ((hue + 45) % 360) + ',90%,76%)';
    }
    path(
      body,
      style === 1
        ? 'M26 61 Q9 64 7 85 L23 90 27 87 34 94 66 94 73 87 77 90 93 85 Q91 64 74 61Z'
        : style === 2
          ? 'M29 72 L11 48 Q50 57 89 48 L71 72 86 89 Q51 103 14 89Z'
          : 'M31 63 Q16 68 13 87 Q50 104 87 87 Q84 68 69 63Z',
      c
    );
    cut(body, 'M23 75 Q50 93 77 75 L67 92 Q50 96 33 92Z', d);
    mirror(body, (q) => {
      if (style === 1) {
        path(q, 'M32 65 L25 87 7 83 Q9 63 32 65Z', trim);
        cut(q, 'M12 76 Q17 68 26 69 L23 74Z', W);
      } else line(q, 'M21 76 Q28 87 45 90', trim, 2.8);
    });
    path(body, 'M26 63 Q50 80 74 63 Q71 84 50 87 Q29 84 26 63Z', d);
    gem(body, 50, 85, 6, trim);
  }
  function face(n, hair, eye, style = 0, ears = 0) {
    const [skin, shade, blush] = skins[n];
    const q = g(head, 'head-shape');
    if (ears === 1)
      mirror(q, (t) => {
        path(t, 'M29 45 Q13 42 3 34 Q8 59 30 61Z', skin);
        cut(t, 'M22 49 L11 44 Q16 53 24 55Z', shade);
        dot(t, 17, 57, 3.6, Y, K, 2);
      });
    else if (!ears) mirror(q, (t) => oval(t, 24, 52, 6, 8, shade, K, 2.8));
    path(
      q,
      style === 2
        ? 'M21 44 Q20 17 50 17 Q80 17 79 44 L78 57 Q75 76 50 77 Q25 76 22 57Z'
        : 'M24 44 Q23 17 50 17 Q77 17 76 44 L75 54 Q74 68 54 75 Q50 76 46 75 Q26 68 25 54Z',
      shade
    );
    cut(q, 'M27 43 Q31 28 50 28 Q69 28 73 43 L72 53 Q71 66 51 71 Q34 67 30 58Z', skin);
    if (style === 2) cut(q, 'M24 44 H76 V54 Q73 72 50 72 Q27 72 24 54Z', skin);
    const sleepy = state === 'sleep' || state === 'idle',
      happy = state === 'done',
      alert = state === 'alert';
    const stare = state === 'think' ? -2.4 : state === 'listen' ? 2.6 : 0;
    const gaze = state === 'think' ? -2 : state === 'listen' || state === 'work' ? 1.8 : 0;
    if (ears !== 3) {
      if (!tiny)
        mirror(q, (t) => {
          oval(t, 32, 57, 4.7, 2.4, blush);
        });
      for (let k of [-1, 1]) {
        const cx = 50 + k * 11.6,
          y = 50 + (alert ? 1 : 0);
        const t = g(q, 'eye-socket', 'translate(' + cx + ' ' + y + ') scale(' + -k + ' 1)');
        if (happy || sleepy) line(t, happy ? 'M-5 1 Q0 -6 5 1' : 'M-5 0 Q0 5 5 0', K, 3);
        else {
          const eyeG = g(gaze ? g(t, '', 'translate(0 ' + gaze + ')') : t, 'blink');
          oval(eyeG, -k * stare, 0, tiny ? 6 : style === 2 ? 4.2 : 4.9, alert ? 7 : 6.2, K);
          if (!tiny) oval(eyeG, -k * stare, 2.2, 3.1, 2.4, eye);
          dot(eyeG, -k * stare + 1.3 * k, -2.1, tiny ? 2.25 : 1.65, W);
          if (!tiny && style === 1) cut(eyeG, 'M-8 -6 L0 -4 -3 1Z', K);
        }
        const brow = style === 2 ? 4.5 : 3;
        if (!tiny)
          line(
            t,
            alert
              ? 'M-6 -9 L4 -13'
              : happy
                ? 'M-5 -9 Q-1 -13 4 -10'
                : style === 1
                  ? 'M-5 -9 Q0 -12 5 -9'
                  : 'M-6 -11 L5 -8',
            hair,
            brow
          );
      }
    }
    if (cue === 'error' || cue === 'unattended') line(q, 'M45 64 Q50 58 55 64', K, 2.6);
    else if (alert) oval(q, 50, 62, 2.6, 3.2, K);
    else if (happy) path(q, 'M45 60 Q50 62 55 60 Q51 70 45 60Z', '#e67a81', K, 1.9);
    else
      line(
        q,
        sleepy ? 'M48 62 H52' : style === 2 || state === 'think' || state === 'work'
          ? 'M47 62 L53 62' : 'M46 61 Q50 65 54 61',
        K,
        2.2
      );
    if (n === 2 || n === 5) line(q, 'M49 55 L48 57 51 57', shade, 1.6);
  }
  function locks(c, d, h, style = 0) {
    if (style === 1) {
      path(head, 'M23 60 Q13 43 21 27 Q27 10 52 13 Q83 11 81 39 L75 60 68 40 63 26 Q53 41 25 42Z', c);
      cut(head, 'M23 38 Q30 15 62 16 Q49 21 44 29 L53 26 Q44 34 23 38', h);
      cut(head, 'M64 19 Q81 25 75 47 L70 31Z', d);
    } else {
      path(
        head,
        'M21 53 L18 31 Q20 12 47 12 Q78 9 82 32 L76 56 68 35 56 30 62 40 Q40 36 35 28 L32 42 28 40 25 55Z',
        c
      );
      cut(head, 'M22 38 Q20 18 49 15 Q37 19 33 22 L39 22 Q25 25 22 38', h);
      cut(head, 'M45 25 Q54 31 58 31 L54 26 70 32 76 46 74 30 63 19 69 27Z', d);
    }
  }
  function book(c) {
    path(gear, 'M20 68 Q38 64 50 74 Q62 64 80 68 L77 90 50 96 23 90Z', c);
    path(gear, 'M25 64 Q41 63 50 71 Q59 63 75 64 L73 85 Q60 85 50 91 Q40 85 27 85Z', '#ffedbd', K, 2.4);
    line(gear, 'M50 72 V90', K, 2.3);
    mirror(gear, (t) => {
      line(t, 'M32 71 L43 74 M33 77 L42 79', '#b58257', 2.2);
    });
  }
  function glasses(c) {
    line(head, 'M24 48 H28 M48 49 H52 M72 48 H76', K, 3);
    mirror(head, (t) => {
      dot(t, 38, 51, 10, '#ffffff14', K, 3);
      line(t, 'M31 49 Q32 44 37 44', c, 2);
    });
  }
  switch (id) {
    case 'unassigned': {
      coat('#79869c', '#34425c', S);
      face(0, '#3b4d65', '#577590');
      locks('#36445a', '#212941', '#728398', 1);
      if (state === 'work' && !tiny) {
        path(gear, 'M20 70 H80 L76 94 H24Z', '#293751', K, 3);
        line(gear, 'M33 77 L39 82 33 87 M47 87 H54', M, 3.5);
        line(g(gear, 'point'), 'M69 77 V87', W, 3.5);
      }
      break;
    }
    case 'vectl-orchestrator': {
      path(left, 'M15 83 Q25 66 17 37 Q12 11 50 12 Q87 11 83 37 Q75 64 90 81 L68 74 38 76Z', '#8abebc');
      coat('#16ba90', '#036260', Y, 1);
      face(0, '#684337', '#2bceb1', 0, 1);
      mirror(head, (t) => {
        path(t, 'M25 72 Q12 55 18 32 Q31 7 51 17 L50 27 Q45 34 31 38 L27 53 27 64Z', '#fff8db');
        cut(t, 'M24 63 Q16 44 26 28 Q26 33 45 25 L31 35 25 40Z', '#a6d5ce');
      });
      const sig = g(head, 'signal');
      path(sig, 'M22 34 L11 10 36 21 50 3 64 21 89 10 78 34 60 31 50 40 40 31Z', Y);
      cut(sig, 'M25 30 L17 17 36 25 50 8 62 25 82 17 76 30 63 26 50 35 38 26Z', '#ffed95');
      mirror(sig, (t) => cut(t, 'M21 23 L31 28 25 29Z', O));
      gem(sig, 50, 26, 9, '#00ba91');
      if (state === 'work' && !tiny) {
        // A command table, with the staff moving between two route markers.
        path(gear, 'M20 71 L43 75 60 70 81 73 88 92 62 89 44 96 12 91Z', '#0c525e');
        cut(gear, 'M43 77 L59 72 61 87 44 93Z', '#218584');
        line(gear, 'M25 85 L36 81 44 86 53 79 66 84', M, 2.8);
        dot(gear, 30, 83, 3.5, W);
        dot(gear, 53, 79, 4, Y, K, 1.8);
        dot(gear, 66, 84, 4, Y, K, 1.8);
        path(gear, 'M12 74 Q7 75 9 83 L15 89 Q21 92 24 86 L21 79 Q27 72 21 71 L16 74Z', W, K, 2.6);
        const staff = g(gear, 'act-command');
        line(staff, 'M53 79 L86 56', K, 7);
        line(staff, 'M53 79 L86 56', Y, 3.6);
        gem(staff, 86, 56, 5.4, M);
        path(staff, 'M77 79 L69 70 Q65 64 72 62 L75 60 Q79 58 83 63 L88 70 Q89 76 77 79Z', W, K, 2.7);
        cut(staff, 'M73 70 Q79 72 84 67 L86 71 78 77Z', L);
        line(staff, 'M71 64 L76 68', K, 2);
      }
      break;
    }
    case 'vectl-planner': {
      path(left, 'M23 76 Q9 29 27 22 Q29 4 49 5 Q66 6 67 20 Q98 15 89 37 L75 77Z', '#272f52');
      dot(left, 47, 13, 11, '#424475', K);
      path(left, 'M21 22 L83 8 84 13 22 27Z', Y);
      dot(left, 83, 10, 5, '#ea6068', K, 2);
      line(left, 'M84 15 L88 42', Y, 3);
      path(left, 'M88 34 L95 53 83 56Z', '#ef6161', K, 2.4);
      coat('#ff7e62', '#a33544', '#ffdb83');
      face(3, '#24263d', '#aa6380', 1);
      path(head, 'M24 62 Q10 37 25 23 Q46 9 65 24 Q82 26 73 62 L68 45 58 30 Q39 42 28 36Z', '#303352');
      cut(head, 'M23 34 Q30 16 57 23 Q43 24 34 32 L38 28Z', '#5f6592');
      const map = g(gear, 'plan');
      path(map, 'M10 70 L32 65 52 74 72 65 89 71 84 92 72 88 52 96 32 87 17 93Z', '#fff0c5');
      cut(map, 'M32 67 L52 76 52 94 32 85Z', '#ffc271');
      cut(map, 'M72 67 L87 72 83 90 72 86Z', '#fcb36b');
      line(map, 'M23 80 L36 75 51 85 65 80 74 77 M51 85 L65 87', '#a5434e', 2.1);
      for (let [x, y] of [
        [23, 80],
        [51, 85],
        [74, 77],
      ])
        dot(map, x, y, 3.2, '#fa5b52', K, 1.6);
      if (state === 'work' && !tiny) {
        path(map, 'M11 73 Q5 74 8 83 L13 90 Q23 92 21 82 L19 75 Q17 70 11 73Z', skins[3][0], K, 2.6);
        line(map, 'M10 80 L16 78', skins[3][1], 2.4);
        const pen = g(map, 'act-draft');
        path(pen, 'M51 85 L55 72 75 48 Q79 44 84 51 L65 77Z', '#3272b9', K, 2.9);
        path(pen, 'M51 85 L55 72 65 77Z', Y, K, 2.3);
        line(pen, 'M70 55 L77 60', S, 3);
        path(pen, 'M72 84 L63 75 Q59 70 64 68 Q71 60 76 67 L84 75 Q85 81 72 84Z', skins[3][0], K, 2.8);
        line(pen, 'M64 69 L70 73', skins[3][1], 2.5);
      }
      break;
    }
    case 'forgemaster': {
      coat('#96403e', '#73312e', '#edaa44', 1);
      face(1, '#712c29', '#f6af3a', 2);
      path(
        head,
        'M21 50 Q26 66 50 64 Q74 66 79 50 L78 74 71 71 69 85 62 81 50 97 37 82 31 86 29 74 22 78Z',
        '#da4c20'
      );
      cut(head, 'M29 69 L38 78 37 71 51 90 58 75 62 78 68 67Z', '#ff8e24');
      mirror(head, (t) => path(t, 'M51 60 Q42 50 32 61 Q26 67 17 62 Q25 80 45 68Z', '#ff9936', K, 2.7));
      oval(head, 50, 57, 7.5, 5.3, '#ffba7d', K, 2.4);
      path(head, 'M18 38 L17 23 Q19 10 38 10 L42 6 58 6 62 10 Q80 10 83 23 L82 38Z', '#8c5252');
      path(head, 'M15 27 Q50 20 85 27 L85 39 58 36 50 41 42 36 15 39Z', '#f9ab39');
      line(head, 'M24 30 Q48 26 77 30', '#ffe899', 3);
      path(head, 'M39 10 L61 10 59 33 50 40 41 33Z', '#ffbd46');
      gem(head, 50, 26, 7, '#2ec7e9');
      for (let x of [23, 33, 67, 77]) dot(head, x, 33, 2.3, '#853d2c');
      const working = state === 'work' && !tiny;
      if (working) {
        path(gear, 'M24 83 H57 L52 91 42 94 H29Z', '#4c6084');
        gem(gear, 34, 81, 7.4, '#ff9a27');
      }
      const smith = g(g(gear, '', 'translate(-3 5) scale(.93 .96)'), working ? 'act-strike' : 'smith');
      path(smith, 'M14 91 L28 68 22 64 6 86Z', '#c27d49');
      path(smith, 'M6 59 L10 47 34 57 38 64 33 78 7 69Z', '#7991ae');
      cut(smith, 'M10 57 L13 51 33 59 30 64Z', '#c4e6ff');
      gem(smith, 23, 64, 6, M);
      if (working) {
        path(smith, 'M8 75 Q9 70 15 72 L22 77 Q24 84 16 89 L10 86 Q5 83 8 75Z', '#ea9a47', K, 2.7);
        line(smith, 'M10 77 L16 81', '#8f4734', 2.3);
        const sparks = g(gear, 'act-sparks');
        star(sparks, 40, 76, 9, '#ffed62');
        line(sparks, 'M46 72 L51 66 M50 78 L57 77', '#ffbc2d', 3.6);
      } else star(g(smith, 'flash'), 7, 41, 7, '#ffad28');
      break;
    }
    case 'software-architect': {
      coat('#4e76dd', '#233580', '#7ce9ff', 2);
      face(2, '#492d3a', '#57d7fa', 0);
      path(head, 'M25 46 L18 43 16 67 29 74Z', S);
      path(head, 'M76 44 L83 39 88 71 73 62Z', S);
      path(head, 'M18 36 L40 10 77 4 63 20 76 38Z', '#507bff');
      cut(head, 'M47 12 L71 7 55 17 63 30 43 26Z', '#3049ac');
      line(head, 'M29 27 L37 18', S, 3);
      path(head, 'M5 36 L31 27 63 23 94 35 Q81 41 54 37 Q28 42 5 36Z', '#638dff');
      cut(head, 'M14 36 L61 26 86 34 Q62 31 54 35Z', '#9ddaff');
      gem(head, 50, 31, 7, '#42e4ff');
      const working = state === 'work' && !tiny;
      const cube = g(gear, working ? 'act-build' : 'float');
      path(cube, 'M58 65 L76 56 94 65 94 83 76 93 58 83Z', '#3cb7f5');
      cut(cube, 'M61 65 L76 58 91 65 76 73Z', '#b2fcff');
      cut(cube, 'M76 74 L92 66 92 82 76 91Z', '#3163d5');
      line(cube, 'M61 66 L76 74 91 66 M76 74 V89', W, 2.1);
      star(cube, 88, 50, 6, '#4ed5ff');
      if (working) {
        path(gear, 'M88 82 Q97 81 96 88 L89 94 77 96 Q69 95 72 89 L82 86Z', S, K, 2.7);
        const wand = g(gear, 'act-survey');
        line(wand, 'M20 88 L50 68', K, 8);
        line(wand, 'M20 88 L50 68', Y, 3.8);
        path(wand, 'M14 81 L21 75 Q29 71 33 79 L35 85 Q33 94 23 94 L16 91Z', W, K, 2.8);
        gem(wand, 50, 68, 6, '#6bf8ff');
      }
      break;
    }
    case 'archimedes': {
      path(
        left,
        'M23 72 L10 67 16 55 Q-2 47 14 34 Q8 17 26 19 Q33 5 47 15 Q60 1 72 19 Q91 16 86 35 Q102 49 83 57 L91 67 68 76Z',
        W
      );
      coat('#f2aa43', '#863749', '#ffcf64');
      face(4, '#5f3841', '#64c0a2', 2);
      path(head, 'M14 39 Q12 19 30 24 Q32 8 48 18 Q67 0 74 26 Q86 22 84 38 L68 32 63 23 Q53 39 34 31 L25 44Z', W);
      path(
        head,
        'M23 56 Q40 63 50 69 Q60 63 77 56 Q78 75 68 78 L70 85 59 84 50 94 41 84 29 85 32 77 Q22 73 23 56Z',
        S
      );
      path(head, 'M27 65 Q30 56 50 57 Q70 56 73 65 Q57 65 50 62 Q43 68 27 65Z', W, K, 2);
      glasses(Y);
      const arc = g(gear, 'orbit5');
      line(arc, 'M11 54 Q-6 80 27 77 Q65 74 90 38 Q103 18 77 22', '#2860a6', 4.6);
      line(arc, 'M11 54 Q-6 80 27 77 Q65 74 90 38 Q103 18 77 22', '#73dbfc', 2);
      dot(arc, 81, 49, 6.5, Y, K, 2.5);
      dot(arc, 79, 47, 2, W);
      if (state === 'work' && !tiny) {
        const satellite = g(arc, 'act-orbit');
        dot(satellite, 23, 77, 7, '#46d4ff', K, 2.7);
        line(satellite, 'M20 75 L23 73', S, 2);
      }
      break;
    }
    case 'uiux-designer': {
      path(left, 'M23 65 Q7 52 23 35 Q28 8 52 11 Q86 10 77 62 L87 73 28 83Z', '#b73570');
      coat('#ef4d88', '#942d5e', '#ffc0bf');
      face(3, '#833055', '#d344a3', 1);
      path(head, 'M24 60 Q9 41 28 25 Q62 6 75 29 Q85 41 72 60 Q76 36 56 32 Q47 42 35 37 L29 34Z', '#ff97a6');
      cut(head, 'M26 36 Q31 19 62 23 Q49 24 44 32 L45 28Z', '#ffe0c2');
      path(
        head,
        'M10 31 Q6 16 28 13 Q45 11 62 6 L66 3 72 6 72 10 Q94 16 79 26 Q54 24 35 34 Q15 42 10 31Z',
        '#fa4382'
      );
      cut(head, 'M14 29 Q12 18 31 16 L67 9 50 18 59 17Z', '#ff8c9a');
      star(head, 67, 16, 7, '#ffea86');
      const brush = g(gear, 'quill');
      path(brush, 'M64 93 L79 58 87 62 70 93Z', Y);
      path(brush, 'M79 59 Q72 51 87 42 L92 34 Q101 62 85 63Z', '#72e9ec');
      cut(brush, 'M81 58 Q79 49 92 41 L88 53 92 51 86 60Z', '#ab72fa');
      for (let [x, y, c] of [
        [15, 55, '#ff707e'],
        [7, 67, '#52e6e1'],
        [19, 77, '#ffd645'],
      ])
        gem(gear, x, y, 5, c);
      if (state === 'work' && !tiny) {
        path(brush, 'M68 86 Q57 82 65 75 L71 70 Q79 69 83 77 L78 88Z', skins[3][0], K, 2.9);
        line(brush, 'M67 76 L75 80', skins[3][1], 2.4);
        line(g(gear, 'act-paint'), 'M62 35 Q76 31 90 40', '#61f9df', 5);
      }
      break;
    }
    case 'general': {
      path(left, 'M14 70 L6 45 Q12 14 50 5 Q88 14 94 45 L86 70 50 88Z', '#17986f');
      cut(left, 'M13 45 Q23 15 50 10 L35 25 27 32 18 55Z', '#61de91');
      coat('#47c178', '#216450', '#faf59d');
      path(head, 'M16 56 Q12 32 50 18 Q88 32 84 56 L69 75 31 75Z', '#134c4c');
      face(1, '#643037', '#5dca8d', 0, 2);
      path(head, 'M22 53 L20 38 Q37 21 53 22 Q75 24 79 45 L75 52 64 33 55 31 59 39 40 32 28 43Z', '#763f39');
      gem(head, 50, 17, 7, Y);
      const dial = g(gear, 'dial');
      dot(dial, 74, 75, 18, Y, K, 3);
      dot(dial, 74, 75, 13, '#19435d', K, 2);
      const needle = state === 'work' && !tiny ? g(dial, 'act-compass') : dial;
      path(needle, 'M65 85 L70 71 83 65 78 79Z', W, K, 1.5);
      cut(needle, 'M70 71 L83 65 78 79Z', '#ff6558');
      dot(dial, 74, 75, 2, Y);
      if (state === 'work' && !tiny)
        path(gear, 'M54 81 Q60 78 65 85 L70 90 Q73 97 60 95 L50 89Z', '#f5dfac', K, 2.6);
      break;
    }
    case 'executor': {
      path(left, 'M37 66 Q25 72 3 51 L8 66 3 70 30 82Z', '#ff4d36');
      coat('#434966', '#293044', '#ffbc52');
      face(0, '#793137', '#2bd3df');
      path(
        head,
        'M21 52 L9 34 19 33 9 14 33 21 30 4 47 16 59 3 61 16 83 9 78 25 90 25 75 54 69 32 30 30 26 48Z',
        '#e6492c'
      );
      cut(head, 'M18 21 L39 28 35 12 50 25 56 12 59 25 76 16 70 30 26 36Z', '#ff9841');
      path(head, 'M17 30 L83 26 82 36 20 40Z', '#60333b');
      mirror(head, (t) => {
        dot(t, 36, 30, 13, '#fdab40', K, 3);
        dot(t, 36, 30, 9, '#365577', K, 2);
        cut(t, 'M29 29 Q32 21 40 24 L32 33Z', '#95e7ff');
      });
      path(gear, 'M24 65 Q42 74 74 67 L73 77 Q64 84 47 86 L26 78Z', '#f44136');
      line(gear, 'M32 71 Q50 77 65 73', '#ff9959', 3);
      const working = state === 'work' && !tiny;
      if (working) {
        path(gear, 'M81 45 L90 43 97 49 95 58 86 61 79 55Z', Y, K, 2.8);
        dot(gear, 88, 52, 3.4, O);
      }
      const wrench = g(gear, working ? 'act-ratchet' : 'turn');
      path(wrench, 'M58 88 L76 65 Q68 51 83 45 L80 56 87 59 95 50 Q101 67 85 71 L68 94Z', S);
      line(wrench, 'M65 87 L81 68', L, 4);
      dot(wrench, 65, 87, 2, K);
      if (working) {
        path(wrench, 'M68 90 L61 83 Q59 79 65 77 L69 73 Q72 71 76 75 L82 82 Q81 92 68 90Z', '#f39e41', K, 3);
        line(wrench, 'M65 78 L72 84 M70 75 L76 80', '#a44634', 2.2);
      }
      break;
    }
    case 'software-engineer': {
      path(left, 'M15 86 L20 66 Q0 35 25 17 L39 5 55 10 81 4 77 18 86 31 Q94 48 78 68 L86 86Z', '#593baf');
      cut(left, 'M13 42 Q17 26 41 9 L53 14 34 23Z', '#bc97ff');
      coat('#8761ec', '#452486', '#76ffe9');
      face(5, '#e5deff', '#53ffdc', 0, 2);
      path(head, 'M24 58 L18 40 Q41 4 68 22 L83 42 75 55 70 38 Q63 36 64 28 L48 42 46 33 31 39Z', '#20243c');
      cut(head, 'M30 32 Q43 16 65 21 L47 25 52 26Z', '#6053a7');
      path(head, 'M16 40 Q22 25 45 13 L53 11 67 17 84 38 Q67 26 51 24 Q35 28 16 40Z', '#a988ff');
      gem(head, 51, 20, 7, M);
      if (state === 'work' && !tiny) {
        // The screen stays fixed as each hand depresses its own bank of keys.
        path(gear, 'M26 67 H74 V84 L83 92 80 96 H20 L17 92 26 84Z', '#302061', K, 3);
        line(gear, 'M41 71 L35 75 41 79 M59 71 L65 75 59 79 M53 70 L47 80', M, 3.2);
        cut(gear, 'M28 84 H72 L79 92 H21Z', '#9177d1');
        line(gear, 'M30 87 H34 M40 87 H44 M48 87 H52 M56 87 H60 M66 87 H70 M43 91 H57', S, 2.5);
        for (const side of ['left', 'right']) {
          const wrist = g(gear, '', side === 'left' ? '' : 'translate(100 0) scale(-1 1)');
          const hand = g(wrist, 'act-key-' + side);
          path(hand, 'M10 76 Q14 68 25 72 L35 77 Q44 76 44 84 L41 87 31 86 26 90 15 89Z', W, K, 2.8);
          cut(hand, 'M15 78 Q24 87 32 81 L40 85 30 84 24 88 16 86Z', L);
          line(hand, 'M25 73 L19 86', '#8062d5', 5.6);
          line(hand, 'M34 79 L35 83', K, 2.1);
        }
      } else {
        const runes = g(gear, 'plan');
        path(runes, 'M27 71 L72 71 77 92 23 92Z', '#302061');
        line(runes, 'M41 77 L34 82 41 87 M59 77 L66 82 59 87 M53 76 L47 88', M, 3);
      }
      mirror(gear, (t) => {
        path(t, 'M6 29 L20 52 18 71 5 87 10 61Z', '#7950d3');
        line(t, 'M12 53 L13 67', M, 3);
      });
      break;
    }
    case 'frontend-engineer': {
      path(left, 'M56 28 C57 -4 91 -4 94 16 Q98 33 88 48 L83 38 80 46 71 27Z', '#ba45d9');
      cut(left, 'M63 22 Q70 -3 90 11 L79 10 87 18 Q77 12 69 24Z', '#ff9de3');
      line(left, 'M56 15 L76 27', '#241b3e', 10);
      line(left, 'M56 15 L76 27', '#33edff', 5);
      coat('#37c8f9', '#31356f', '#ee97ff');
      face(4, '#412654', '#4adbf8', 1);
      path(
        head,
        'M26 12 Q50 4 70 26 Q84 37 76 64 L69 55 70 40 53 29 Q46 44 29 45 L25 70 11 63 Q19 53 16 32 Q15 21 26 12Z',
        '#8633be'
      );
      cut(head, 'M20 39 Q17 8 46 14 Q30 19 27 32 L39 23Z', '#da72ff');
      cut(head, 'M45 16 Q65 20 73 40 L54 25 45 35 53 23Z', '#fb9df3');
      line(head, 'M21 49 L20 60 M26 48 L24 54', '#5becff', 3);
      const working = state === 'work' && !tiny;
      const pane = g(gear, working ? 'act-window' : 'float');
      path(pane, 'M46 64 L89 59 93 85 50 91Z', '#3ec1f6');
      cut(pane, 'M48 66 L86 62 84 65 49 70Z', '#d6ffff');
      line(pane, 'M54 76 L64 75 M55 81 L60 80', W, 2.7);
      const pointer = g(pane, working ? 'act-cursor' : 'point');
      path(pointer, 'M68 68 L87 78 79 81 84 90 77 94 73 84 67 89Z', W, K, 2.7);
      if (working) {
        path(gear, 'M6 92 L13 84 H39 L47 92 42 95 H11Z', '#69459f', K, 2.5);
        const mouse = g(gear, 'act-mouse');
        oval(mouse, 25, 84, 13, 6, W, K, 2.5);
        path(mouse, 'M9 76 L16 68 Q19 66 25 69 L34 74 Q42 83 34 83 L27 79 21 85 12 84Z', skins[4][0], K, 2.7);
        line(mouse, 'M25 73 L34 80', skins[4][1], 2);
      }
      break;
    }
    case 'devops-engineer': {
      path(left, 'M67 64 Q84 61 96 44 L95 62 86 68 94 71 62 80Z', '#f35541');
      coat('#2f8ac8', '#1d436f', Y);
      face(1, '#4b3342', '#1fbfef', 0, 2);
      path(head, 'M18 55 L17 35 Q16 9 50 9 Q84 9 83 35 L82 57 72 63 67 39 52 33 33 39 29 63Z', '#3794dd');
      cut(head, 'M24 32 Q24 13 50 13 Q34 17 33 30Z', '#86deff');
      path(head, 'M43 11 Q50 9 57 11 L54 29 46 29Z', W, K, 2);
      mirror(head, (t) => {
        path(t, 'M31 39 Q15 36 4 15 Q2 30 9 38 L5 39 Q9 50 26 52Z', W);
        cut(t, 'M9 30 Q16 39 27 42 L22 45Z', '#96c7f3');
        dot(t, 24, 52, 9, Y, K);
        dot(t, 24, 52, 4, '#307dd6', K, 1.8);
      });
      path(head, 'M22 34 Q50 17 78 34 L68 40 Q50 33 32 40Z', W);
      gem(head, 50, 31, 7, Y);
      path(gear, 'M26 65 Q47 77 72 67 L70 77 40 84 27 78Z', '#ef5043');
      const box = g(gear, 'carry');
      path(box, 'M54 73 L69 65 91 68 91 87 74 94 54 90Z', '#ffb259');
      cut(box, 'M58 74 L70 67 86 69 73 76Z', '#ffe5a5');
      line(box, 'M56 75 L74 78 89 71 M74 78 V92', K, 2);
      line(box, 'M59 82 L63 79 M59 82 L62 85 M59 82 Q69 80 68 87', W, 2);
      if (state === 'work' && !tiny) {
        path(box, 'M44 83 L55 80 61 85 57 91 48 94 41 91Z M90 79 Q99 80 94 88 L84 94 80 88Z', W, K, 2.6);
        const streaks = g(gear, 'act-dispatch');
        line(streaks, 'M14 76 H34 M9 83 H27 M18 90 H34', K, 5);
        line(streaks, 'M14 76 H34 M9 83 H27 M18 90 H34', W, 2.6);
      }
      break;
    }
    case 'embedded-firmware-engineer': {
      path(left, 'M13 65 L9 19 13 18 20 62 M71 42 L87 14 90 16 81 55Z', '#7f7186');
      dot(left, 11, 15, 5, '#59dfdd', K);
      dot(left, 90, 11, 5, '#f8b940', K);
      coat('#995b46', '#5a3340', Y, 1);
      face(2, '#4e2631', '#ffcf50', 2);
      path(head, 'M19 54 L14 49 14 26 21 22 21 12 67 12 82 25 84 38 70 35 70 31 29 34 29 48Z', '#ac663b');
      path(head, 'M16 34 L16 25 25 25 25 16 65 16 75 27 64 26 60 30 32 29 28 34Z', '#fba737', K, 2.5);
      line(head, 'M32 21 L55 21', '#ffeb97', 3);
      const cog = g(head, 'dial');
      path(
        cog,
        'M55 32 L64 32 67 37 74 36 81 43 79 49 83 54 78 63 70 62 67 68 57 68 54 62 48 62 43 54 47 48 45 42 51 36 55 37Z M51 50 A12 12 0 1 0 75 50 A12 12 0 1 0 51 50Z',
        '#eba13f'
      );
      dot(cog, 63, 50, 12, '#2bebe524', K, 2.6);
      dot(cog, 63, 50, 9, N, M, 1.8);
      dot(cog, 68, 46, 1.6, W);
      const chip = g(gear, 'signal');
      for (let i = 0; i < 4; i++) {
        const q = g(chip, '', 'rotate(' + i * 90 + ' 25 76)');
        line(q, 'M18 63 V58 M25 63 V58 M32 63 V58', K, 4);
      }
      path(chip, 'M12 63 H38 V89 H12Z', '#086f79');
      path(chip, 'M18 69 H32 V83 H18Z', M, K, 2);
      gem(chip, 25, 76, 4, '#04bdbc');
      if (state === 'work' && !tiny) {
        const probe = g(gear, 'act-probe');
        line(probe, 'M40 76 L57 81', K, 5);
        line(probe, 'M40 76 L57 81', W, 2.4);
        path(probe, 'M52 84 L55 73 90 80 86 93Z', '#ee6d30');
        path(probe, 'M66 88 L64 80 68 73 Q78 68 83 78 L81 90 Q72 96 66 88Z', Y, K, 2.8);
        line(probe, 'M71 76 L69 82 M76 76 L75 84', O, 2.1);
        star(g(gear, 'act-solder'), 39, 76, 9, W);
      }
      break;
    }
    case 'senior-engineer': {
      mirror(left, (t) => {
        dot(t, 20, 23, 17, '#184656', K, 3.3);
        line(t, 'M10 22 Q11 13 20 12', '#408589', 4);
        line(t, 'M16 36 L32 15', Y, 4);
      });
      coat('#35c5bc', '#15626d', '#ffda81', 2);
      face(4, '#153343', '#58e7bb', 1, 2);
      path(head, 'M19 57 Q7 33 31 16 Q51 3 69 16 Q93 33 80 60 L70 53 67 36 50 23 Q47 34 30 37 L29 51Z', '#17374b');
      cut(head, 'M21 44 Q12 27 42 15 Q27 27 35 30 L29 32 26 28Z', '#3d7a8d');
      cut(head, 'M53 16 Q62 12 72 30 Q59 20 57 22 L70 34 63 31Z', '#c3ffe3');
      mirror(head, (t) => {
        path(t, 'M22 54 L27 54 30 70 24 76 19 69Z', Y, K, 2.2);
        dot(t, 24, 60, 2, '#16b69d');
      });
      const chain = g(g(gear, '', 'translate(0 3)'), 'links');
      for (let [x, rot, c] of [
        [41, -28, Y],
        [59, 28, M],
      ]) {
        const q = g(chain, '', 'rotate(' + rot + ' ' + x + ' 79)');
        oval(q, x, 79, 15, 9, N, K, 8);
        oval(q, x, 79, 15, 9, N, c, 3.7);
      }
      line(chain, 'M50 68 Q59 66 55 76', K, 7);
      line(chain, 'M50 68 Q59 66 55 76', Y, 3.7);
      if (state === 'work' && !tiny) mirror(chain, (t) => {
        const grip = g(t, 'act-tug');
        path(grip, 'M15 78 Q21 70 29 75 L34 82 Q37 90 27 91 L17 89Z', skins[4][0], K, 2.8);
        line(grip, 'M25 77 L28 82', skins[4][1], 2.2);
      });
      break;
    }
    case 'principal-engineer': {
      path(left, 'M24 73 L4 24 35 45 67 45 96 24 74 74Z', '#46345d');
      mirror(left, (t) => cut(t, 'M10 32 L29 46 22 60Z', '#d95469'));
      coat('#453760', '#231f40', '#ee6651', 1);
      face(5, '#ffeccc', '#ff9b46', 2);
      path(
        head,
        'M24 50 Q11 23 35 18 Q50 18 66 3 L64 12 77 7 Q77 17 72 23 Q88 27 77 54 L68 33 Q54 38 46 32 L50 27 31 36Z',
        '#f7eee3'
      );
      cut(head, 'M29 23 L44 28 36 27 25 38Z', L);
      cut(head, 'M57 27 L72 13 65 27 76 29 72 38Z', L);
      path(head, 'M24 54 L35 65 44 61 50 64 56 61 65 65 76 54 70 75 62 71 50 86 38 71 30 75Z', S);
      const bolt = g(gear, 'flash');
      path(bolt, 'M78 54 L95 52 83 70 92 69 65 97 72 77 61 78Z', Y, K, 2.9);
      cut(bolt, 'M79 57 L88 56 68 74Z', W);
      if (state === 'work' && !tiny) {
        const charge = g(gear, 'act-charge');
        path(charge, 'M39 88 L54 76 58 82 68 80 58 91 54 87Z', '#ff794b', K, 2);
        path(charge, 'M14 79 L23 76 26 68 Q31 65 33 75 L44 76 Q50 84 39 90 L21 90Z', S, K, 2.7);
      }
      break;
    }
    case 'pathway-auditor': {
      path(left, 'M16 79 Q11 42 30 28 L70 30 Q86 50 83 77Z', '#59384b');
      coat('#479272', '#1d423e', '#ffc657', 2);
      face(0, '#603139', '#5bdabe', 0, 2);
      path(head, 'M26 59 Q16 47 19 31 L73 23 79 33 74 60 65 32 45 36 50 31 31 40Z', '#653947');
      path(head, 'M19 36 L28 10 50 16 68 7 82 31Z', '#21866b');
      cut(head, 'M34 15 L48 20 32 24Z', '#6dd693');
      path(head, 'M22 25 Q54 28 77 20 L79 28 21 34Z', '#de8b43', K, 2);
      path(head, 'M4 33 Q43 30 78 25 L96 30 Q68 37 13 41Z', '#40c28e');
      line(head, 'M22 35 L62 30', '#aff5a8', 2.7);
      path(gear, 'M42 74 L29 62 43 76 51 74 58 88 49 95Z', '#efa344', K, 2.5);
      const lens = g(gear, state === 'work' && !tiny ? 'act-inspect' : 'trace');
      path(lens, 'M71 65 L77 60 96 79 89 86Z', '#bc7037');
      dot(lens, 64, 51, 17, N, K, 7);
      dot(lens, 64, 51, 17, '#83f0ff30', Y, 3.6);
      line(lens, 'M52 47 Q54 42 59 41', W, 3.4);
      line(lens, 'M73 45 V57', '#145369', 2);
      for (let y of [45, 51, 57]) dot(lens, 73, y, 1.6, M, '#145369', 1);
      if (state === 'work' && !tiny)
        path(lens, 'M76 77 L84 69 Q89 65 94 72 L96 79 88 88 Q80 90 76 77Z', skins[0][0], K, 2.7);
      break;
    }
    case 'structural-auditor': {
      path(left, 'M15 62 L8 54 8 28 19 20 80 20 91 28 91 54 82 63Z', '#596487');
      coat('#305b94', '#203557', '#ffa742', 1);
      face(2, '#351f38', '#ffb643', 2, 2);
      path(head, 'M18 32 L18 23 Q18 9 33 9 H67 Q82 9 82 23 L82 32Z', '#f5a133');
      path(head, 'M41 25 L41 6 59 6 59 25Z', Y);
      path(head, 'M3 24 L97 24 97 37 3 37Z', '#ffbf39');
      line(head, 'M9 28 L91 28', '#fff189', 2.5);
      line(head, 'M18 36 V32 M30 36 V33 M70 36 V33 M82 36 V32', K, 2.3);
      mirror(head, (t) => path(t, 'M13 41 H23 L24 57 13 55Z', Y, K, 2.5));
      path(gear, 'M5 69 L95 69 95 88 5 88Z', '#516999');
      mirror(gear, (t) => {
        path(t, 'M13 74 H39 V83 H13Z', '#98dfff', K, 2);
        line(t, 'M26 74 V83', K, 2);
      });
      const level = g(gear, 'point');
      dot(level, 50, 78, 7, '#a9fc89', K, 2);
      dot(level, 48, 76, 2, W);
      if (state === 'work' && !tiny) mirror(gear, (t) => {
        path(t, 'M7 80 Q11 76 17 81 L23 86 21 93 11 93 Q6 90 7 80Z', Y, K, 2.6);
        line(t, 'M11 84 L16 87', O, 2.4);
      });
      break;
    }
    case 'doc-reviewer': {
      path(left, 'M20 66 Q12 41 25 26 Q10 9 34 6 Q55 1 57 18 L72 37 85 68Z', '#9e4536');
      coat('#bc5943', '#82364a', '#e9c578');
      face(3, '#843a34', '#518353', 1);
      locks('#ad543d', '#752940', '#ffc179', 1);
      path(head, 'M58 16 Q83 23 77 42 L72 51 Q70 28 58 16Z', '#d57345', K, 2.5);
      const quill = g(head, 'quill');
      path(quill, 'M70 39 Q63 11 94 3 L88 19 82 21 86 24Z', W);
      line(quill, 'M67 42 L84 16', O, 2);
      glasses('#fff9b7');
      book('#e4753b');
      path(gear, 'M60 83 L68 82 68 96 64 93 60 96Z', '#dc3f46', K, 1.8);
      if (state === 'work' && !tiny) {
        const read = g(gear, 'act-read');
        path(read, 'M12 84 L33 74 Q41 72 39 79 L29 83 Q27 91 19 92 L12 90Z', skins[3][0], K, 2.6);
        path(gear, 'M73 82 Q72 73 78 72 Q86 70 86 83 L80 91 74 89Z', skins[3][0], K, 2.6);
      }
      break;
    }
    case 'uiux-auditor': {
      path(left, 'M18 69 L11 34 30 6 67 6 89 32 82 69Z', '#ac599e');
      coat('#e966a2', '#87347c', '#87ebfd');
      face(5, '#352242', '#63e7fa', 1, 2);
      path(
        head,
        'M14 65 L12 37 27 13 46 6 72 10 88 33 91 67 72 67 68 34 56 34 53 26 49 35 31 35 27 67Z',
        '#ff86c5'
      );
      cut(head, 'M15 42 L29 16 46 10 33 26 37 22 28 31 23 56Z', '#ffe2d6');
      cut(head, 'M69 16 L81 35 85 64 78 61 74 35Z', '#c04d9b');
      const frame = g(gear, 'scan');
      path(frame, 'M13 40 H87 V60 H59 L54 55 46 55 41 60 H13Z', '#342454');
      cut(frame, 'M16 43 H48 L40 57 H16Z', '#4ddaff');
      cut(frame, 'M52 43 H84 V57 H60Z', '#ca78fc');
      line(frame, 'M19 45 L19 54 M81 45 V54 M22 45 H29 M69 54 H76', W, 2);
      mirror(frame, (t) => oval(g(t, 'visor-eye'), 37, 50, 3.3, 5, K));
      const mark = g(frame, 'point');
      line(mark, 'M72 48 H80 M76 44 V52', W, 2);
      mirror(gear, (t) => {
        line(t, 'M18 14 H5 V28 M5 61 V75 H18', K, 6);
        line(t, 'M18 14 H5 V28 M5 61 V75 H18', '#ff78aa', 2.6);
      });
      if (state === 'work' && !tiny) {
        const adjust = g(gear, 'act-adjust');
        path(adjust, 'M75 81 L72 70 78 54 Q82 51 85 56 L83 66 91 72 86 84Z', S, K, 2.6);
        line(adjust, 'M78 69 L83 66', L, 2);
      }
      break;
    }
    case 'integration-verifier': {
      path(left, 'M28 77 C-2 68 0 21 29 19 L71 19 C100 21 102 68 72 77Z', '#14787e');
      cut(left, 'M16 64 Q-3 25 34 24 L66 24 Q103 25 84 64Z', '#a1fcf7');
      coat('#3eabac', '#185775', '#8dffde');
      face(0, '#173351', '#16a8b7', 1);
      path(
        head,
        'M24 50 Q10 24 34 17 Q34 2 61 4 Q49 9 47 15 Q78 6 80 35 L73 56 65 32 40 38 46 28 29 40Z',
        '#11bfbc'
      );
      cut(head, 'M20 34 Q28 19 43 18 L35 24 40 23Z', '#a1ffec');
      mirror(head, (t) => {
        path(t, 'M22 33 H14 L8 42 V58 L15 64 H24Z', '#325483');
        line(t, 'M15 44 V55', M, 4);
      });
      path(gear, 'M12 69 H88 V89 H12Z', '#183353');
      const pulse = g(gear, 'pulse');
      line(pulse, 'M21 80 H34 L41 74 48 87 56 71 64 80 H79', '#42ffbd', 3);
      for (let x of [20, 80]) dot(gear, x, 80, 4, W, K, 1.6);
      if (state === 'work' && !tiny) {
        const test = g(gear, 'act-test');
        dot(test, 34, 80, 5, Y, K, 2);
        mirror(gear, (t) => path(t, 'M7 73 Q9 70 14 74 L19 86 Q17 94 10 89 L5 82Z', S, K, 2.6));
      }
      break;
    }
    case 'blind-tester': {
      path(left, 'M22 53 L4 43 13 39 3 25 31 37 M74 46 L95 29 91 43 98 44 77 58Z', '#9146c9');
      path(left, 'M9 83 Q23 66 18 37 Q28 13 50 12 Q75 11 83 39 Q78 66 93 83 L50 80Z', '#bfcce6');
      dot(left, 50, 14, 12, W, K, 3);
      line(left, 'M38 20 H62', '#a055c4', 7);
      coat('#7855aa', '#3c3168', '#d08dff');
      face(1, '#464059', '#db78e3', 1, 3);
      locks('#f9faff', '#9cadd6', '#ffffff', 0);
      path(head, 'M17 39 L83 39 80 57 20 57Z', '#432968');
      cut(head, 'M21 42 L76 42 62 45 24 47Z', '#9862cc');
      cut(head, 'M78 48 L77 54 30 54Z', '#6c4cae');
      gem(head, 50, 48, 6, '#e9b1ff');
      mirror(head, (t) => line(g(t, 'eye-socket'), 'M33 48 L41 49', M, 3));
      path(gear, 'M38 70 L62 70 62 92 38 92Z', '#232137');
      const io = g(gear, 'point');
      mirror(io, (t) => {
        line(t, 'M11 81 H30 M24 75 L30 81 24 87', K, 6);
        line(t, 'M11 81 H30 M24 75 L30 81 24 87', M, 2.8);
      });
      // One input and one output.
      cut(io, 'M63 74 H75 V88 H63Z', '#7855aa');
      line(io, 'M68 81 H89 M84 75 L90 81 84 87', K, 6);
      line(io, 'M68 81 H89 M84 75 L90 81 84 87', Y, 2.8);
      if (state === 'work' && !tiny) {
        const tap = g(gear, 'act-tap');
        path(tap, 'M21 92 L27 85 44 78 Q51 78 48 84 L38 89 Q35 96 27 96Z', skins[1][0], K, 2.6);
      }
      break;
    }
    case 'gate-reviewer': {
      path(left, 'M13 69 L9 21 27 36 23 8 50 22 77 8 73 36 91 21 87 69Z', '#952f53');
      mirror(left, (t) => cut(t, 'M14 30 L21 39 20 56Z', '#ef6783'));
      coat('#a9294e', '#571d42', Y, 1);
      face(4, '#331e38', '#ffc64d', 2);
      path(head, 'M20 53 L17 28 33 28 28 61Z M80 53 L83 28 67 28 72 61Z', '#402541');
      path(head, 'M24 33 L29 16 50 4 71 16 76 33 60 32 50 39 40 32Z', Y);
      path(head, 'M33 28 L34 19 50 10 66 19 67 28Z', '#bb3451', K, 2);
      gem(head, 50, 27, 8, '#ffdb6f');
      path(head, 'M26 56 L38 65 50 67 62 65 74 56 68 74 50 86 32 74Z', '#39223e');
      const seal = g(gear, 'seal');
      path(seal, 'M40 80 L35 96 49 91 64 96 59 80Z', '#ec4459');
      dot(seal, 50, 78, 16, Y, K, 3);
      dot(seal, 50, 78, 11, '#b02a48', K, 2);
      line(seal, 'M44 78 L49 83 57 73', '#fff4bd', 3.4);
      if (state === 'work' && !tiny) {
        mirror(seal, (t) => path(t, 'M16 79 L29 72 Q38 67 41 74 L37 86 26 91 18 88Z', Y, K, 2.8));
      }
      break;
    }
  }
  if (id === 'uiux-auditor') head.append(gear);

  // Leave the upper right for Cito and the lower right for companions.
  // Keep these gestures in screen coordinates even on mirrored portraits.
  if (cue === 'work' || cue === 'none') return root;
  if (tiny && !['error', 'input', 'unattended', 'stale'].includes(cue)) return root;
  const cueLayer = g(root, 'expression');
  const sign = g(cueLayer, 'cue-mark');
  const violet = '#7253c7';
  if (cue === 'input') {
    path(sign, 'M2 16 Q2 2 17 2 Q32 2 32 16 Q32 25 25 28 L26 36 15 30 Q2 30 2 16Z', Y, K, 2.8);
    line(sign, 'M12 13 C12 6 23 6 22 13 Q22 16 17 18 V19', K, 3.9);
    dot(sign, 17, 24, 2.1, K);
    if (!tiny) {
      const hand = g(cueLayer, 'raise-hand');
      path(hand, 'M12 70 L26 65 34 80 Q26 92 15 83Z', '#4b617d');
      path(hand,
        'M11 69 Q5 65 4 59 L2 52 Q2 48 6 49 L9 55 6 44 Q6 39 11 42 L14 51 14 41 Q16 36 19 41 L20 52 23 46 Q27 44 27 49 L25 58 Q30 53 32 57 Q33 61 24 69Z',
        W, K, 2.6);
      line(hand, 'M16 63 Q18 58 23 58', L, 2.1);
      path(hand, 'M9 68 L26 64 29 71 11 75Z', Y, K, 2.6);
    }
  } else if (cue === 'error') {
    path(sign, 'M1 12 L10 2 H24 L33 11 V24 L24 33 H10 L1 24Z', '#e43650', K, 2.8);
    line(sign, 'M17 9 V19', W, 5);
    dot(sign, 17, 26, 2.7, W);
    if (!tiny) {
      line(cueLayer, 'M81 52 L91 46 M84 59 L96 58 M83 66 L91 71', K, 5.4);
      line(cueLayer, 'M81 52 L91 46 M84 59 L96 58 M83 66 L91 71', '#ff725e', 2.5);
    }
  } else if (cue === 'unattended') {
    line(sign, 'M6 4 V40', K, 5.5);
    path(sign, 'M6 6 Q14 1 23 6 L35 5 28 14 35 22 Q24 26 18 21 Q12 19 6 23Z', '#ff922d', K, 2.8);
    line(sign, 'M13 10 V16 M20 11 V17', W, 3.5);
  } else if (cue === 'wait') {
    path(sign, 'M5 5 H28 C28 13 24 15 20 18 C24 21 28 23 28 31 H5 Q5 23 13 18 Q5 13 5 5Z', '#eee8ff', K, 2.8);
    cut(sign, 'M10 11 H23 L16.5 17Z M9 29 L16.5 22 24 29Z', violet);
    line(sign, 'M4 5 H29 M4 31 H29', K, 7);
    line(sign, 'M4 5 H29 M4 31 H29', '#b19bff', 2.7);
    dot(g(sign, 'sand'), 16.5, 20, 1.55, violet);
  } else if (cue === 'reminder') {
    dot(sign, 17, 17, 15, violet, K, 2.9);
    line(sign, 'M17 8 V18 L24 21', W, 3.6);
  } else if (cue === 'think') {
    path(sign, 'M10 23 C-4 23 -1 4 10 5 Q17 -2 25 5 C39 2 41 23 29 23Z', W, K, 2.6);
    for (const x of [11, 19, 27]) dot(sign, x, 14, 2.4, K);
    dot(sign, 20, 29, 3.8, W, K, 2);
    dot(sign, 25, 36, 2, W, K, 1.5);
    const hand = g(cueLayer, 'ponder-hand');
    path(hand, 'M18 84 L32 71 44 82 34 94Z', '#44567b');
    path(hand, 'M29 73 Q27 67 33 66 L41 68 52 65 Q58 64 56 70 L49 74 Q52 81 40 84Z', W, K, 2.8);
    path(hand, 'M24 74 L30 69 44 82 39 88Z', Y, K, 2.6);
  } else if (cue === 'done') {
    dot(sign, 17, 17, 15, '#14815f', K, 2.8);
    line(sign, 'M9 17 L15 23 25 11', W, 4.7);
    star(sign, 8, 41, 7, Y);
    star(sign, 87, 59, 10, Y);
  } else if (cue === 'idle') {
    path(sign, 'M20 4 A15 15 0 1 0 31 26 A17 17 0 0 1 20 4Z', '#ffe294', K, 2.6);
    star(sign, 28, 11, 6, Y);
  } else if (cue === 'stale') {
    dot(sign, 17, 17, 15, '#64748b', K, 2.7);
    line(sign, 'M6 13 Q17 3 28 13 M10 18 Q17 12 24 18 M17 24 V25', W, 3.2);
    line(sign, 'M6 5 L28 28', '#64748b', 7);
    line(sign, 'M6 5 L28 28', W, 3.4);
  }
  return root;
}
