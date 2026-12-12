export function createPlanView({
  ui,
  state,
  planKey,
  phaseHorizon,
  phaseInProgress,
  tracked,
  reportedPlans,
  projectOf,
  samePlan,
  observers,
  goProject,
  progressPulse,
  increment,
  recentFor,
  renderMain,
  detail,
  side,
  ageTag,
  roleName,
  avatar,
  pick,
  forward,
}) {
  const {
    el,
    sp,
    div,
    b,
    iconBtn,
    ico,
    steps,
    stepStyle,
    phaseTotals,
    status,
    press,
    branch,
    time,
    readable,
    restoreFocusIn,
    countWord,
    auxFocus,
  } = ui;

  function projectHead(p) {
    const plan = p.plan,
      list = reportedPlans(),
      name = plan.project || p.repo_name;
    const picker = el('select', '');
    picker.setAttribute('aria-label', 'Vectl project');
    list.forEach((t) => {
      const a = t.plan.active;
      const title = t.plan.project || t.repo_name;
      const duplicate = list.some(
        (q) => q !== t && q.host_id === t.host_id && (q.plan.project || q.repo_name) === title,
      );
      const { owner, parallel = [], parallelExtra = 0, otherClaims } = projectOf(t) || {};
      const source = [owner?.callsign || 'Unassigned', duplicate && (t.cwd || t.block_id)]
        .filter(Boolean)
        .join(' · ');
      const phase = a
        ? [a.id, a.name].filter(Boolean).join(' ')
        : t.plan.complete
          ? 'Complete'
          : parallel.length || parallelExtra ? '' : 'No phase detail';
      const linked = parallel.map((item) => item.id);
      if (parallelExtra) linked.push('+' + parallelExtra);
      const alongside = linked.length
        ? (a ? 'In parallel ' : 'In progress ') + linked.join(', ')
        : otherClaims && countWord(otherClaims, 'claim') + ' elsewhere';
      const opt = el('option', '', [title, t.host_id, source, phase, alongside].filter(Boolean).join(' · '));
      opt.value = planKey(t);
      opt.selected = planKey(p) === opt.value;
      picker.append(opt);
    });
    picker.onchange = () => {
      const next = list.find((x) => planKey(x) === picker.value);
      goProject(next);
      restoreFocusIn(detail, '.project-switch select');
    };
    const heading = el('label', 'project-switch flex', sp('truncate', name), ico('ChevronDown', 18), picker);
    const pin = press(
      iconBtn(
        state.lockedProject ? 'PinOff' : 'Pin',
        state.lockedProject ? 'Unpin project' : 'Pin project while inspecting agents',
        () => {
          state.lockedProject = !state.lockedProject;
          renderMain();
          restoreFocusIn(detail, '.pin');
        },
        'pin',
      ),
      state.lockedProject,
    );
    const rise = increment(p);
    const trend = rise
      ? b(
          'link trend flex',
          progressPulse,
          ico('TrendingUp', 16),
          sp('', '+' + rise, sp('trend-window', ' in ' + state.windowMinutes + 'm')),
        )
      : null;
    if (trend) {
      const label = 'View ' + rise + ' completed steps in the last ' + state.windowMinutes + ' minutes';
      trend.title = label;
      trend.setAttribute('aria-label', label);
    }
    const more = press(
      iconBtn(
        'Info',
        'Plan totals and source',
        () => {
          state.totals = !state.totals;
          renderMain();
          restoreFocusIn(detail, '.info-btn');
        },
        'info-btn',
      ),
      state.totals,
    );
    const top = div(
      'line project-top',
      sp('flex project-menu', heading, branch(p)),
      div('flex head-actions', trend, pin, more),
    );
    const about = state.totals
      ? div(
          'plan-source',
          div(
            'flex gap',
            ico('FolderGit2', 16),
            sp('mono', [p.host_id, p.cwd, p.meta.branch].filter(Boolean).join(' · ')),
          ),
          div(
            'flex total-info',
            sp('', (plan.done_steps ?? '—') + '/' + (plan.total_steps ?? '—') + ' steps'),
            sp('', (plan.done_phases ?? '—') + '/' + (plan.total_phases ?? '—') + ' phases'),
            !plan.complete
              ? sp(
                  '',
                  (plan.rem_done_steps ?? '—') +
                    '/' +
                    (plan.rem_total_steps ?? '—') +
                    ' steps in open phases',
                )
              : null,
          ),
          sp(
            'small muted',
            'Completed counts include skipped steps. Phase times show when Fleet observed completion.',
          ),
        )
      : null;
    const match = samePlan(p, state.selected);
    const scope =
      !match || state.lockedProject
        ? div(
            'project-scope line',
            sp(
              'flex gap',
              ico(state.lockedProject ? 'Pin' : 'ListTree', 14),
              state.lockedProject
                ? 'Pinned to ' + name
                : projectOf(p)?.owner
                  ? 'Following ' + p.callsign + ' on ' + name
                  : 'Unassigned · ' + name,
            ),
            !match && state.selected?.plan
              ? b(
                  'link',
                  () => goProject(state.selected),
                  'Follow ' + (projectOf(state.selected)?.owner?.callsign || projectOf(state.selected)?.name),
                )
              : !match
                ? sp(
                    'muted',
                    state.selected ? state.selected.callsign + ' has no plan' : 'No session selected',
                  )
                : b('link', () => pin.click(), 'Unpin'),
          )
        : null;
    return div('project-bar', top, scope, about);
  }
  function recentBlock(p) {
    const rows = recentFor(p, state.windowMinutes),
      m = state.windowMinutes;
    const toggle = b(
      'quiet flex',
      () => {
        state.windowMinutes = m === 15 ? 5 : 15;
        renderMain();
        restoreFocusIn(detail, '.before .quiet');
      },
      ico('Clock3', 13),
      'Last ' + m + 'm',
      ico('ChevronsUpDown', 13),
    );
    toggle.title = 'Switch to the last ' + (m === 15 ? 5 : 15) + ' minutes';
    const head = div('line moment-title', sp('flex', ico('CircleCheck', 17), 'Recently completed'), toggle);
    const expanded = state.historyProject === planKey(p);
    const records = (expanded ? rows : rows.slice(0, 2)).map((t) => {
      const since = Math.floor((state.snapshot.generated_at_ms - t.ts) / 1000);
      const text = sp('meta-age', ageTag(since, 'small muted'), ' ago');
      text.title = 'First observed complete at ' + time(t.ts);
      return div(
        'line recent-row',
        sp('flex phase-name', sp('id mono', t.id), sp('', t.name || 'Phase complete')),
        sp('flex recent-counts', sp('small', phaseTotals(t) + ' done'), text),
      );
    });
    if (rows.length > 2) {
      const toggleHistory = b(
        'more-history link small',
        () => {
          state.historyProject = expanded ? '' : planKey(p);
          renderMain();
          restoreFocusIn(detail, '.more-history');
        },
        expanded ? 'Show fewer' : 'Show ' + (rows.length - 2) + ' more',
      );
      toggleHistory.setAttribute('aria-expanded', String(expanded));
      records.push(toggleHistory);
    }
    if (!rows.length)
      records.push(
        div(
          'muted small no-recent',
          state.snapshot.omitted_sections?.includes('inventory')
            ? 'Phase history unavailable in this update.'
            : 'No phase completions observed in this window.',
        ),
      );
    return div('moment before', head, records);
  }
  function parallelBlock({ parallel = [], parallelExtra = 0, otherClaims }, active) {
    if (!parallel.length && !parallelExtra)
      return otherClaims
        ? div('phase-claims flex gap small accent', ico('Workflow', 15),
            countWord(otherClaims, 'step') + ' claimed in other phases')
        : null;
    return div(
      'parallel-phases',
      el('h2', 'flex gap', ico('Workflow', 15), active ? 'In parallel' : 'In progress'),
      parallel.map((t) => div(
        'parallel-row',
        div(
          'line',
          sp('phase-name flex', sp('id mono', t.id), t.name ? sp('', t.name) : null),
          sp(
            'parallel-count',
            t.claimed > 0 ? sp('muted small', t.claimed + ' claimed') : null,
            sp('accent', phaseTotals(t)),
          ),
        ),
        steps(t),
      )),
      parallelExtra
        ? div('muted small cut-info', '+' + parallelExtra + ' in progress · Details omitted from this snapshot')
        : null,
    );
  }
  function taskList(p, alongside) {
    const a = p.plan.active,
      rows = a.steps || [];
    const locked = rows.filter((r) => r.locked).length,
      ready = rows.filter((r) => !r.locked && r.status === 'pending').length;
    const counts = sp(
      'flex step-counts',
      sp('flex', sp('key-done'), (a.done ?? '—') + ' done'),
      sp('flex', sp('key-claimed'), (a.claimed ?? '—') + ' claimed'),
      ready ? sp('flex', sp('key-open'), ready + ' ready') : null,
      locked ? sp('flex', ico('LockKeyhole', 12), locked + ' locked') : null,
    );
    const toggle = locked
      ? b(
          'plain-link flex',
          toggleLocked,
          ico(state.openedSteps ? 'EyeOff' : 'Eye', 14),
          state.openedSteps ? 'Hide locked' : 'Show locked',
        )
      : null;
    if (toggle) {
      toggle.setAttribute('aria-expanded', String(state.openedSteps));
      toggle.setAttribute('aria-controls', 'step-list');
    }
    const progress = div('measure', steps(a));
    const list = div('step-list');
    list.id = 'step-list';
    const highlighted = rows.find((x) => x.id === state.focusedStep);
    rows.forEach((x) => {
      if (x.locked && !state.openedSteps) return;
      const [text, ic, tone] = stepStyle(x);
      const expanded = state.focusedStep === x.id,
        deps = x.depends_on || [],
        dependents = rows.filter((s) => s.depends_on?.includes(x.id));
      const near = highlighted && (highlighted.depends_on?.includes(x.id) || deps.includes(highlighted.id));
      const statusText = sp('step-status flex ' + tone, ico(ic, 14), text);
      const name = sp('step-title', x.name || x.id);
      const info = sp(
        'step-props flex',
        sp('mono', x.id),
        x.agent ? sp('step-owner', roleName(x.agent)) : null,
        deps.length ? sp('prerequisite flex', ico('CornerDownRight', 13), 'After ' + deps.join(' + ')) : null,
      );
      const chain = expanded
        ? sp(
            'dep-detail',
            sp('flex gap', sp('small', 'Prerequisites'), sp('mono', deps.join(' + ') || 'None reported')),
            sp(
              'flex gap',
              sp('small', 'Direct dependents'),
              sp('mono', dependents.map((s) => s.id).join(' · ') || 'None reported'),
            ),
          )
        : null;
      const item = b(
        'task-line' +
          (expanded ? ' selected' : '') +
          (near ? ' neighbor' : '') +
          (x.locked ? ' locked-step' : ' eligible'),
        () => {
          const top = detail.scrollTop;
          state.focusedStep = expanded ? '' : x.id;
          renderMain();
          detail.scrollTop = top;
          const el = Array.from(detail.querySelectorAll('.task-line')).find((n) => n.dataset.id === x.id);
          el?.focus({ preventScroll: true });
          el?.scrollIntoView({ block: 'nearest' });
        },
        sp('task-dot ' + tone, ico(ic, 16)),
        sp('task-content', name, info),
        statusText,
        ico('ChevronDown', 15, 'caret muted'),
        chain,
      );
      item.dataset.id = x.id;
      item.setAttribute('aria-expanded', String(expanded));
      list.append(item);
      if (expanded) {
        const neighbours = rows.filter((y) => deps.includes(y.id) || y.depends_on?.includes(x.id));
        const other = observers(p).find((o) => o.meta.persona === x.agent);
        const links = div(
          'dep-actions flex',
          neighbours.map((y) =>
            b(
              'flex link',
              () => {
                if (y.locked) state.openedSteps = true;
                state.focusedStep = y.id;
                renderMain();
                auxFocus(Array.from(detail.querySelectorAll('[data-id]')).find((n) => n.dataset.id === y.id));
              },
              ico('CornerDownRight', 13),
              y.id,
            ),
          ),
          other
            ? b(
                'flex link',
                () => {
                  pick(other);
                  auxFocus(side);
                },
                ico('UserRound', 13),
                'Inspect ' + other.callsign,
              )
            : null,
        );
        if (links.children.length) list.append(links);
      }
    });
    if (!list.children.length && !a.omitted_steps)
      list.append(
        div('small muted cut-info', rows.length ? 'Locked steps hidden.' : 'No open steps reported.'),
      );
    if (a.omitted_steps)
      list.append(
        div(
          'cut-info muted small flex gap',
          ico('Info', 15),
          countWord(a.omitted_steps, 'step') + ' omitted from the snapshot',
        ),
      );
    return div(
      'activity-list',
      progress,
      alongside,
      alongside ? el('h2', 'step-heading', 'Steps · ' + (a.id || a.name || 'Current phase')) : null,
      div('line key-line', counts, toggle),
      list,
    );
  }
  function toggleLocked() {
    const prev = detail.scrollTop;
    if (tracked()?.plan?.active?.steps.some((t) => t.locked && t.id === state.focusedStep))
      state.focusedStep = '';
    state.openedSteps = !state.openedSteps;
    renderMain();
    detail.scrollTop = prev;
    detail.querySelector('.plain-link')?.focus({ preventScroll: true });
  }
  function currentBlock(p, horizon) {
    const a = p.plan.active;
    const alongside = parallelBlock(horizon, a);
    if (!a && alongside) return div('moment now', alongside);
    if (!a)
      return div(
        'moment now',
        div(
          'moment-title flex',
          ico(p.plan.complete ? 'CircleCheckBig' : 'CircleDashed', 18),
          p.plan.complete ? 'Plan complete' : 'Current phase unavailable',
        ),
        div('phase-title', p.plan.complete ? 'All phases closed' : 'Waiting for phase details'),
        div(
          'small muted complete-note',
          p.plan.complete
            ? 'No open steps remain in this plan.'
            : 'The latest snapshot has no active phase details.',
        ),
      );
    const isRunning = phaseInProgress(a);
    const next = horizon.future[0];
    const jump = next
      ? b(
          'phase-jump flex',
          () => auxFocus(detail.querySelector('.moment.next')),
          ico('ArrowRight', 13),
          sp('truncate', 'Next ' + (next.name || next.id)),
        )
      : null;
    if (jump) jump.title = 'Show upcoming phases';
    const heading = div(
      'line moment-title',
      sp(
        'flex',
        sp('now-mark', ico(isRunning ? 'LoaderCircle' : 'CircleDashed', 18)),
        isRunning ? 'In progress' : readable(a.status),
      ),
      sp('flex gap phase-links', sp('phase-chip mono truncate', a.id), jump),
    );
    const title = div(
      'line phase-title',
      el('h1', '', a.name || a.id),
      sp('ratio', sp('', a.done ?? '—'), sp('faint', ' / ' + (a.total ?? '—'))),
    );
    return div('moment now', heading, title, taskList(p, alongside));
  }
  function nextBlock({ future, other, extra }) {
    const others = future.concat(other);
    if (!others.length && !extra) return null;
    const group = div(
      'moment next',
      div(
        'line moment-title',
        sp('flex', ico('CircleDashed', 17), future.length && !other.length ? 'Up next' : 'Other open phases'),
      ),
    );
    group.tabIndex = -1;
    for (const t of others) {
      const row = div(
        'line next-row',
        sp('phase-name flex', sp('id mono', t.id), t.name ? sp('', t.name) : null),
        sp(
          'next-tag flex',
          Number.isFinite(t.total) ? sp('small muted', countWord(t.total, 'step')) : null,
          sp('faint-dot'),
          sp('small muted', readable(t.status)),
        ),
      );
      if (t.status !== 'pending') row.append(sp('mono', phaseTotals(t)));
      group.append(row);
    }
    if (extra)
      group.append(
        div('muted small cut-info', countWord(extra, 'unfinished phase') + ' outside the reported pipeline'),
      );
    return group;
  }
  function reporterLine(p) {
    const peers = observers(p);
    const caption = sp('muted small', 'Reporting sessions');
    const peersList = div(
      'flex peer-list',
      peers.map((t) =>
        press(
          b(
            'peer flex',
            () => pick(t),
            avatar(t, 'tiny'),
            sp('', t.callsign),
            sp('signal-dot ' + status[t.display_state][2]),
          ),
          t === state.selected,
        ),
      ),
    );
    return div('reporters', caption, peersList);
  }
  function home() {
    const p = tracked();
    if (!p)
      return div(
        'no-plan',
        ico('ListTree', 30),
        el('h2', '', 'No Vectl plan reported'),
        sp(
          'muted',
          state.snapshot.omitted_sections?.includes('inventory')
            ? 'Inventory omitted from this update.'
            : 'There is no plan in the current snapshot.',
        ),
        b('link flex gap', () => forward('stage'), 'View agents', ico('ArrowRight', 15)),
      );
    const horizon = projectOf(p) || phaseHorizon(p.plan);
    return div(
      'sheet',
      projectHead(p),
      p.stale ? div('note stale-note', 'Last known plan · Session is stale') : null,
      div('flow', recentBlock(p), currentBlock(p, horizon), nextBlock(horizon)),
      reporterLine(p),
    );
  }

  return { home, toggleLocked };
}
