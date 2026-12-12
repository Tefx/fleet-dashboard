// This guide is local to the page. Preview settings never change live session state.
const tabs = { cast: 'Characters', sizes: 'Size check', test: 'Recognition test' };
const poses = {
  mixed: 'All states',
  working: 'Working',
  thinking: 'Thinking',
  waiting: 'Waiting',
  blocked: 'Needs input',
  error: 'Error',
  unattended: 'Unattended',
  done: 'Done',
  idle: 'Idle',
  stale: 'Stale',
};
const tones = {
  working: 'good',
  thinking: 'accent',
  waiting: 'violet',
  blocked: 'amber',
  error: 'red',
  unattended: 'amber',
  done: 'blue',
  idle: 'muted',
  stale: 'muted',
};
const states = Object.keys(tones);
function poseName(key) {
  if (key === 'offline') return 'stale';
  if (key === 'sleep') return 'idle';
  if (key === 'sub_wait' || key === 'rem_wait') return 'waiting';
  return states.includes(key) ? key : 'mixed';
}
const groups = {
  all: 'All personas',
  vectl: 'Vectl',
  general: 'General & meta',
  design: 'Architecture & design',
  engineering: 'Engineering',
  verification: 'Verification',
};
const sizes = [
  [64, 'TV'],
  [40, 'Roster'],
  [24, 'Mesh'],
  [16, 'Larva'],
];

function node(tag, className, ...children) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  for (const child of children) {
    if (typeof child === 'string') item.append(document.createTextNode(child));
    else if (child) item.append(child);
  }
  return item;
}
const div = (cls, ...items) => node('div', cls, ...items);
const span = (cls, ...items) => node('span', cls, ...items);
function button(cls, action, ...items) {
  const control = node('button', cls, ...items);
  control.type = 'button';
  control.onclick = action;
  return control;
}
function pressed(control, value) {
  control.setAttribute('aria-pressed', String(value));
  return control;
}
function group(label, ...controls) {
  const container = div('flex choices', ...controls);
  container.setAttribute('role', 'group');
  container.setAttribute('aria-label', label);
  return container;
}
function shuffled(team) {
  const items = team.slice();
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

// Inject the same portraits module loaded by the app, including on token-authenticated hubs.
export function mountGuide({ root, ico, theme, paused, exit, panels = [], personas }) {
  const { avatar, portraits, portraitId } = personas;
  const browser = document.defaultView;
  const params = new URLSearchParams(browser?.location.search);
  const html = document.documentElement;
  const classes = ['studio-mode', 'dark', 'paused', 'mono-cast', 'still-cast', 'dialog5'];
  const saved = classes.map((name) => [name, html.classList.contains(name)]);
  const heading = node('h1', '', 'Persona guide');
  heading.tabIndex = -1;
  const nav = group('Guide view');
  nav.classList.add('guide-nav');
  const top = node('header', 'studio-top line');
  const sheet = div('cast5');
  const main = node('main', 'studio-content', div('line studio-heading', heading, nav), sheet);
  const live = div('guide-announcement');
  live.setAttribute('role', 'status');
  live.setAttribute('aria-atomic', 'true');
  const cover = div('role-cover5');
  cover.hidden = true;
  let dark = theme === 'dark',
    mono = false;
  let selected = 'all',
    team = portraits,
    mode = 'cast',
    chosen = poseName(params.get('pose')),
    profile = null,
    sessionList = null,
    alternates = [];
  let quizSize = 32,
    order,
    queue,
    step,
    misses;
  const wrong = new Set();
  const stateFor = (role) => (chosen === 'mixed' ? poseName(role.pose) : chosen);
  function updateLink() {
    if (!browser) return;
    const url = new URL(browser.location.href);
    if (chosen === 'mixed') url.searchParams.delete('pose');
    else url.searchParams.set('pose', chosen);
    if (profile) url.searchParams.set('portrait', profile.id);
    else url.searchParams.delete('portrait');
    browser.history.replaceState(browser.history.state, '', url.href);
  }
  function stateLabel(key) {
    return span('flex motion-state ' + tones[key], span('signal-dot'), poses[key]);
  }
  function iconButton(icon, label, action) {
    const result = button('icon-btn', action, ico(icon, 18));
    result.title = label;
    result.setAttribute('aria-label', label);
    return result;
  }
  function menuSettings() {
    html.classList.add('studio-mode');
    html.classList.toggle('dark', dark);
    html.classList.toggle('paused', Boolean(paused));
    html.classList.toggle('mono-cast', mono);
    html.classList.toggle('still-cast', mode !== 'cast');
    top.textContent = '';
    const motion = iconButton(paused ? 'Play' : 'Pause', paused ? 'Resume animation' : 'Pause animation', () => {
      paused = !paused;
      menuSettings();
      top.querySelector('.guide-motion').focus();
    });
    motion.classList.add('guide-motion');
    motion.hidden = mode !== 'cast' || mono;
    const themeControl = iconButton(dark ? 'Sun' : 'Moon', dark ? 'Light theme' : 'Dark theme', () => {
      dark = !dark;
      menuSettings();
      top.querySelector('.guide-theme').focus();
    });
    themeControl.classList.add('guide-theme');
    top.append(
      span('brand', ico('Fleet', 30), 'Fleet'),
      div(
        'flex gap',
        motion,
        themeControl,
        button('return flex', () => exit(), ico('ArrowLeft', 16), 'Open Fleet')
      )
    );
  }
  function pickGroup() {
    const pick = node('select', 'team5');
    pick.setAttribute('aria-label', 'Role group');
    for (const [key, title] of Object.entries(groups)) {
      const count = key === 'all' ? portraits.length : portraits.filter((role) => role.group === key).length;
      const option = node('option', '', title + '  ·  ' + count);
      option.value = key;
      pick.append(option);
    }
    pick.value = selected;
    pick.onchange = () => {
      selected = pick.value;
      team = selected === 'all' ? portraits : portraits.filter((role) => role.group === selected);
      resetQuiz();
      renderSheet();
      sheet.querySelector('.team5').focus({ preventScroll: true });
    };
    return pick;
  }
  function chooseState() {
    const picker = group(
      'Preview state',
      ...Object.entries(poses).map(([key, label]) => {
        const option = pressed(
          button(
            'state-choice',
            () => {
              chosen = key;
              updateLink();
              renderSheet();
              sheet.querySelector('[data-pose-choice="' + key + '"]').focus({ preventScroll: true });
            },
            label
          ),
          key === chosen
        );
        option.dataset.poseChoice = key;
        return option;
      })
    );
    picker.classList.add('pose-picker');
    return picker;
  }
  function openProfile(role) {
    profile = role;
    alternates = states.filter((key) => key !== stateFor(role));
    updateLink();
    renderProfile();
    cover.querySelector('button').focus({ preventScroll: true });
    // Hide the rest of the guide only after focus has entered the dialog.
    top.setAttribute('aria-hidden', 'true');
    main.setAttribute('aria-hidden', 'true');
  }
  function characters() {
    const cards = div('line-up');
    for (const role of team) {
      const card = button(
        'lineup-item',
        () => openProfile(role),
        span('portrait', avatar({ persona: role.id }, 'hero', stateFor(role))),
        span('role-title', role.title),
        stateLabel(stateFor(role))
      );
      card.title = role.id + ' · ' + role.character;
      card.dataset.portrait = role.id;
      card.setAttribute('aria-haspopup', 'dialog');
      cards.append(card);
    }
    return cards;
  }
  function closeProfile() {
    const id = profile.id;
    profile = null;
    sessionList = null;
    updateLink();
    cover.hidden = true;
    cover.textContent = '';
    html.classList.remove('dialog5');
    top.removeAttribute('aria-hidden');
    main.removeAttribute('aria-hidden');
    renderSheet();
    sheet.querySelector('[data-portrait="' + id + '"]').focus();
  }
  function moveProfile(offset) {
    const cursor = Array.from(cover.querySelectorAll('button')).indexOf(document.activeElement);
    profile = team[(team.indexOf(profile) + team.length + offset) % team.length];
    if (chosen === 'mixed') alternates = states.filter((key) => key !== stateFor(profile));
    updateLink();
    renderProfile();
    cover.querySelectorAll('button')[Math.max(0, cursor)].focus();
    live.textContent = profile.title;
  }
  function compareStates(role, portrait, caption) {
    // Replace just the two chosen poses. Keep focus and the other animations intact.
    function sampleButton(key, i) {
      const option = button('pose-sample', () => {
        const previous = stateFor(role);
        chosen = alternates[i];
        alternates[i] = previous;
        updateLink();
        portrait.textContent = caption.textContent = '';
        portrait.append(avatar({ persona: role.id }, 'hero', chosen));
        caption.append(stateLabel(chosen));
        show(previous);
        live.textContent = role.title + ' · ' + poses[chosen];
      });
      function show(pose) {
        option.dataset.poseChoice = pose;
        option.textContent = '';
        option.append(avatar({ persona: role.id }, 'large', pose), stateLabel(pose));
      }
      show(key);
      return option;
    }
    const options = group('Compare states', ...alternates.map(sampleButton));
    options.classList.add('pose-samples');
    return options;
  }
  function updateSessions() {
    if (!sessionList) return;
    const names = (typeof panels === 'function' ? panels() : panels)
      .filter((panel) => panel.callsign && portraitId(panel) === profile.id)
      .map((panel) => panel.callsign)
      .sort();
    const text = names.length ? 'Fleet sessions · ' + names.join(', ') : '';
    if (sessionList.textContent !== text) sessionList.textContent = text;
  }
  function renderProfile() {
    const role = profile;
    const portrait = div('role-pic5', avatar({ persona: role.id }, 'hero', stateFor(role)));
    const caption = span('role-state', stateLabel(stateFor(role)));
    // Keep the controls in place when the initial snapshot or a rename arrives.
    sessionList = div('guide-sessions muted small');
    sessionList.style.lineHeight = '1.35';
    sessionList.style.height = '2.7em';
    sessionList.style.overflowY = 'auto';
    updateSessions();
    const content = div(
      'role-note5',
      node('h2', '', role.title),
      node('code', '', role.id),
      node('p', '', role.description),
      node('p', 'muted', role.insignia),
      sessionList
    );
    const dialog = div(
      'role-sheet5',
      div(
        'line',
        span('flex gap', role.character, caption),
        iconButton('X', 'Close profile', closeProfile)
      ),
      div('profile5', portrait, content),
      compareStates(role, portrait, caption),
      div(
        'line role-nav5',
        button('link flex', () => moveProfile(-1), ico('ChevronLeft', 16), 'Previous'),
        span('small muted', team.indexOf(role) + 1 + ' / ' + team.length),
        button('link flex', () => moveProfile(1), 'Next', ico('ChevronRight', 16))
      )
    );
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', role.title);
    html.classList.add('dialog5');
    cover.hidden = false;
    cover.textContent = '';
    cover.append(dialog);
  }
  cover.onclick = (event) => {
    if (event.target === cover) closeProfile();
  };

  function sample(role, size) {
    const pose = mode === 'test' ? 'portrait' : chosen === 'mixed' ? 'working' : chosen;
    const svg = avatar({ persona: role.id }, size <= 24 ? 'tiny' : 'large', pose);
    svg.style.width = svg.style.height = size + 'px';
    return svg;
  }
  function comparison() {
    const tables = div('size-tables');
    for (let start = 0; start < team.length; start += 7) {
      const row = team.slice(start, start + 7);
      const grid = div('size-grid');
      grid.style.setProperty('--columns', String(row.length));
      // Place the same cells by row on desktop and by column on mobile.
      function cell(element, x, y) {
        element.style.setProperty('--x', String(x));
        element.style.setProperty('--y', String(y));
        grid.append(element);
      }
      sizes.forEach(([size, label], i) => {
        cell(div('size-label', node('strong', '', size + ' px'), span('muted', label)), 1, i + 2);
        row.forEach((role, j) => cell(div('size-cell', sample(role, size)), j + 2, i + 2));
      });
      row.forEach((role, j) => cell(span('size-name', role.title), j + 2, 1));
      tables.append(div('size-wrap', grid));
    }
    return tables;
  }
  function resetQuiz() {
    order = shuffled(team);
    queue = shuffled(team);
    step = misses = 0;
    wrong.clear();
  }
  function quizSizes() {
    return group(
      'Test size',
      ...[20, 32, 60].map((size) =>
        pressed(
          button(
            'state-choice',
            () => {
              quizSize = size;
              resetQuiz();
              renderSheet();
              sheet.querySelector('.choices [aria-pressed="true"]').focus();
            },
            size + ' px'
          ),
          size === quizSize
        )
      )
    );
  }
  function quiz() {
    function restart() {
      resetQuiz();
      renderSheet();
      sheet.querySelector('.study-btn').focus();
    }
    const target = queue[step];
    const counter = span('muted', Math.min(step + 1, team.length) + ' of ' + team.length);
    const caption = target ? 'Find the ' + target.title : 'All ' + team.length + ' identified';
    const study = div('study4', div('line', counter, button('link', restart, 'Restart')), node('h2', '', caption));
    if (!target) {
      const score = misses
        ? misses + (misses === 1 ? ' extra choice' : ' extra choices') + ' needed.'
        : 'All correct on the first try.';
      live.textContent = caption + '. ' + score;
      study.append(span('muted', score), button('link try-again', restart, 'Try again'));
      return study;
    }
    const hint = span('muted', 'Choose by shape. Positions change after each match.');
    const boxes = div('study-choices');
    order.forEach((role, i) => {
      const choice = button(
        'study-btn',
        () => {
          if (role === target) {
            step++;
            wrong.clear();
            order = shuffled(team);
            renderSheet();
            if (queue[step]) live.textContent = 'Correct. Find the ' + queue[step].title + '.';
            sheet.querySelector('.study-btn, .try-again').focus();
          } else {
            misses++;
            wrong.add(role);
            choice.classList.add('wrong');
            choice.disabled = true;
            hint.textContent = 'Try another shape.';
            live.textContent = 'Choice ' + (i + 1) + ' was incorrect. Find the ' + target.title + '.';
            const choices = Array.from(boxes.children);
            choices
              .slice(i + 1)
              .concat(choices.slice(0, i))
              .find((item) => !item.disabled)
              .focus();
          }
        },
        sample(role, quizSize)
      );
      choice.setAttribute('aria-label', 'Choice ' + (i + 1) + '. ' + role.insignia);
      if (wrong.has(role)) {
        choice.classList.add('wrong');
        choice.disabled = true;
      }
      boxes.append(choice);
    });
    study.append(boxes, hint);
    return study;
  }
  function renderSheet() {
    menuSettings();
    for (const option of nav.children) pressed(option, option.dataset.view === mode);
    const silhouettes = pressed(
      button(
        'state-choice flex cast-tone',
        () => {
          mono = !mono;
          resetQuiz();
          renderSheet();
          sheet.querySelector('.cast-tone').focus({ preventScroll: true });
        },
        ico('Contrast', 16),
        'Silhouettes'
      ),
      mono
    );
    const controls =
      mode === 'cast'
        ? chooseState()
        : mode === 'test'
          ? quizSizes()
          : span('muted', 'Compare portraits at their display sizes with motion off.');
    sheet.textContent = '';
    sheet.append(
      div('line cast4-controls', pickGroup(), controls, silhouettes),
      mode === 'cast' ? characters() : mode === 'sizes' ? comparison() : quiz()
    );
  }
  for (const [key, title] of Object.entries(tabs)) {
    const option = button(
      'state-choice',
      () => {
        mode = key;
        renderSheet();
      },
      title
    );
    option.dataset.view = key;
    nav.append(option);
  }
  function onKey(event) {
    if (event.defaultPrevented || event.metaKey || event.altKey || event.ctrlKey) return;
    if (event.key === 'Escape' || event.key === 'Backspace' || event.keyCode === 10009) {
      if (profile) closeProfile();
      else exit();
    } else if (profile) {
      if (event.key === 'ArrowLeft') moveProfile(-1);
      else if (event.key === 'ArrowRight') moveProfile(1);
      else if (event.key === 'Tab') {
        const controls = Array.from(cover.querySelectorAll('button'));
        const index = controls.indexOf(document.activeElement);
        controls[(index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length].focus();
      } else return;
    } else {
      const current = document.activeElement;
      if (!current?.matches('.lineup-item, .study-btn')) return;
      const grid = current.parentElement;
      const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
      const delta = new Map([
        ['ArrowLeft', -1],
        ['ArrowRight', 1],
        ['ArrowUp', -columns],
        ['ArrowDown', columns],
      ]).get(event.key);
      if (!delta) return;
      const cells = Array.from(grid.children);
      let next = cells.indexOf(current) + delta;
      while (cells[next]?.disabled) next += delta;
      if (!cells[next]) return;
      cells[next].focus();
    }
    event.preventDefault();
    event.stopPropagation();
  }
  resetQuiz();
  root.textContent = '';
  root.append(top, main, cover, live);
  root.addEventListener('keydown', onKey);
  renderSheet();
  const linkedId = portraitId({ persona: params.get('portrait') });
  const linked = portraits.find((role) => role.id === linkedId);
  if (linked) openProfile(linked);
  else heading.focus({ preventScroll: true });
  function cleanup() {
    sessionList = null;
    root.removeEventListener('keydown', onKey);
    for (const [key, enabled] of saved) html.classList.toggle(key, enabled);
    top.remove();
    main.remove();
    cover.remove();
    live.remove();
  }
  return Object.assign(cleanup, { update: updateSessions });
}
