import assert from 'node:assert/strict';
import test from 'node:test';
import { renderCito } from '../web/cito-graph.mjs';
import { formatRoleLabel, personaMonogram } from '../src/core/persona.mjs';
import { createStatusIcon } from '../web/icons.mjs';
import * as markdown from '../web/markdown-inline.mjs';

const { renderMarkdownInline, stripMarkdown } = markdown;

const svgNs = 'http://www.w3.org/2000/svg';

class Element {
  constructor(tag, ns) {
    this.tag = tag;
    this.ns = ns;
    this.className = '';
    this.attributes = {};
    this.children = [];
  }
  get textContent() { return this.children.map(textContent).join(''); }
  set textContent(text) { this.children = text ? [{ text }] : []; }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(name, value) { this.attributes[name] = value; }
}

function setupDom(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    createDocumentFragment: () => new Element('#fragment'),
    createElement: (tag) => new Element(tag),
    createElementNS: (ns, tag) => new Element(tag, ns),
    createTextNode: (text) => ({ text }),
  } });
  t.after(() => previous ? Object.defineProperty(globalThis, 'document', previous) : delete globalThis.document);
}

const textContent = (node) => node.text ?? node.children.map(textContent).join('');
const shape = (node) => node.text ?? [node.tag, node.className, node.children.map(shape)];

function assertLiteral(source) {
  assert.equal(stripMarkdown(source), source);
  const fragment = renderMarkdownInline(source);
  assert.equal(fragment.textContent, source);
  assert.ok(fragment.children.every((node) => typeof node.text === 'string'), source);
}

test('inline Markdown builds a fragment with nested code, strong, emphasis and text-only links', (t) => {
  setupDom(t);
  const source = '### **Read `src/*.mjs`, then *review* [`guide`](https://example.com/a(b))** - `x - y`';
  const projected = renderMarkdownInline(source);
  assert.deepEqual(shape(projected), ['#fragment', '', [
    ['strong', '', ['Read ', ['code', 'md-code', ['src/*.mjs']], ', then ', ['em', '', ['review']], ' ', '`guide`']],
    ' ', ['code', 'md-code', ['x - y']],
  ]]);
  assert.equal(stripMarkdown(source), 'Read src/*.mjs, then review `guide` x - y');
  assert.equal(projected.textContent, stripMarkdown(source));
});

test('leading block markers and spaced hyphens flatten without stripping interior hashes', (t) => {
  setupDom(t);
  for (const marker of ['#', '######', '>', '-', '*', '1.', '23.']) {
    const source = `${marker} One - - Two\r\n  ${marker} Three`;
    assert.equal(renderMarkdownInline(source).textContent, 'One Two Three');
    assert.equal(stripMarkdown(source), 'One Two Three');
  }
  assertLiteral('issue #123, foo # bar, C#, F#, #tag, ####### literal');
  assert.equal(stripMarkdown('> ### **Title**'), 'Title');
  assert.equal(stripMarkdown(null), '');
  assert.deepEqual(renderMarkdownInline('').children, []);
});

test('leading emoji survive block marker stripping, with adjacent CJK emphasis', (t) => {
  setupDom(t);
  const input = '### 📖查看：**更新**，以及*说明*！\n- ✍🏽 Keep 🧑‍🔧 inside';
  const projected = renderMarkdownInline(input);
  assert.deepEqual(shape(projected), ['#fragment', '', [
    '📖查看：', ['strong', '', ['更新']], '，以及', ['em', '', ['说明']], '！', ' ', '✍🏽 Keep 🧑‍🔧 inside',
  ]]);
  assert.equal(stripMarkdown(input), '📖查看：更新，以及说明！ ✍🏽 Keep 🧑‍🔧 inside');
  assert.equal(projected.textContent, stripMarkdown(input));
  assertLiteral('✅');
});

test('bare paths, globs and unmatched delimiters stay literal', (t) => {
  setupDom(t);
  for (const source of [
    '*.mjs **/src README.* src/**/foo*',
    'Match *worker.mjs and *worker_[ab].log or *worker_{build*,test*}.log',
    '备注：*测试*.脚本…', '*file*.*', 'Artifacts: release*.tar.gz*…',
    'Match *file*.[ch] now.', '*test*.[a-z]', '*test*.[0-9]', '*file*.{c,h}', '*file*.[12345]',
    String.raw`*Review src\*.mjs*`, '**Review src/*.mjs**', '*see [ab]*', '**see {a,b}**',
    'src/[abc](pattern)', '*Clipped', '**unfinished…', 'end*', 'Clipped`', '`src/…',
    'build_123*opaque node**id run`id foo/bar_baz',
  ]) assertLiteral(source);
  const source = '*Unpaired then **clean**; *next* and src/**/foo*';
  const fragment = renderMarkdownInline(source);
  assert.equal(fragment.textContent, '*Unpaired then clean; next and src/**/foo*');
  assert.deepEqual(fragment.children.filter((node) => node.tag).map(shape), [
    ['strong', '', ['clean']], ['em', '', ['next']],
  ]);
  assert.equal(stripMarkdown(source), fragment.textContent);
});

test('dollar formulas retain delimiters and inline syntax, and currency remains readable', (t) => {
  setupDom(t);
  assertLiteral(String.raw`$x * y \le \mathcal{S}$ and $$a - b * c$$`);
  assertLiteral('$*a* + `b` + [c](d)$ and $2 - *a*$');
  const source = 'Price $5.00–$10; **total** $20; code `$x * y$`';
  const projected = renderMarkdownInline(source);
  assert.deepEqual(shape(projected), ['#fragment', '', [
    'Price $5.00–$10; ', ['strong', '', ['total']], ' $20; code ', ['code', 'md-code', ['$x * y$']],
  ]]);
  assert.equal(stripMarkdown(source), 'Price $5.00–$10; total $20; code $x * y$');
  assert.equal(projected.textContent, stripMarkdown(source));
});

test('numeric coefficients preserve formula operators without consuming currency or emphasis', (t) => {
  setupDom(t);
  for (const formula of ['$2x - y$', '$2θ - y$', '$2x_1 - y$', '$2² - y$', '$2₁ - y$', '$x$']) {
    assertLiteral(formula);
  }
  const source = 'Price $5 - **total**: $2x - y$ - *estimate* $20';
  const projected = renderMarkdownInline(source);
  assert.deepEqual(shape(projected), ['#fragment', '', [
    'Price $5', ' ', ['strong', '', ['total']], ': $2x - y$', ' ', ['em', '', ['estimate']], ' $20',
  ]]);
  assert.equal(stripMarkdown(source), 'Price $5 total: $2x - y$ estimate $20');
  assert.equal(projected.textContent, stripMarkdown(source));
});

test('dollar formula closers cannot consume the opening dollar of a word or price', (t) => {
  setupDom(t);
  for (const [source, before, strong, after] of [
    ['Budget $5k - **estimate**; compare ($x - y$).', 'Budget $5k', 'estimate', '; compare ($x - y$).'],
    ['Budget $5k - **estimate**; compare ($* - b$).', 'Budget $5k', 'estimate', '; compare ($* - b$).'],
    ['Budget $5k - **estimate**; compare "$x - y$".', 'Budget $5k', 'estimate', '; compare "$x - y$".'],
    ["Budget $5k - don't **compare** '$.5 - x$'.", "Budget $5k don't", 'compare', " '$.5 - x$'."],
    ['Cost $5k - refund $10k - **net** $0', 'Cost $5k refund $10k', 'net', ' $0'],
    ['Cost $$5k - **estimate** $$pending', 'Cost $$5k', 'estimate', ' $$pending'],
  ]) {
    const fragment = renderMarkdownInline(source);
    assert.equal(stripMarkdown(source), `${before} ${strong}${after}`);
    assert.equal(fragment.textContent, `${before} ${strong}${after}`);
    assert.deepEqual(fragment.children.filter((node) => node.tag).map(shape), [['strong', '', [strong]]]);
  }
  assertLiteral('Compare ($$x - y$$).');
  for (const [source, children] of [
    ['Budget $5k - "$x - y$"', ['Budget $5k', ' ', '"$x - y$"']],
    [String.raw`\$x - y$`, [String.raw`\$x`, ' ', 'y$']],
    [String.raw`$x - y\$`, ['$x', ' ', String.raw`y\$`]],
    ['$x - y$$', ['$x', ' ', 'y$$']],
    ['$$x - y$', ['$$x', ' ', 'y$']],
    ['$x - y\r\n$', ['$x', ' ', 'y', ' ', '$']],
  ]) {
    assert.deepEqual(shape(renderMarkdownInline(source)), ['#fragment', '', children], source);
    assert.equal(stripMarkdown(source), children.join(''), source);
  }
});

test('ASCII closing quotes and primes stay literal inside dollar formulas', (t) => {
  setupDom(t);
  for (const source of [
    '$s = "A - B"$', "$s = 'A - B'$", "$f' - g'$", "$f' - g''$", "$f'' - g'$",
    "Compare ($f'' - g''$).", '$s = "A - B "$',
    "Compare ($$f'' - g''$$).", '$$s = "A - B "$$',
    String.raw`$s = "A - B \" "$`, String.raw`$s = "A - B \\\" "$`,
  ]) {
    assert.deepEqual(shape(renderMarkdownInline(source)), ['#fragment', '', [source]], source);
    assert.equal(stripMarkdown(source), source);
  }
});

test('dollar formulas stay literal inside strong and emphasis delimiters', (t) => {
  setupDom(t);
  for (const [source, children, plain] of [
    ['**$x - y$**', [['strong', '', ['$x - y$']]], '$x - y$'],
    ['**$x - y$** and *$2θ - y$*', [['strong', '', ['$x - y$']], ' and ', ['em', '', ['$2θ - y$']]], '$x - y$ and $2θ - y$'],
    ['*Budget $5k - compare ($* - b$)*', [['em', '', ['Budget $5k', ' ', 'compare ($* - b$)']]], 'Budget $5k compare ($* - b$)'],
    ['$x - y$*', ['$x', ' ', 'y$*'], '$x y$*'],
    ['**$x - y$* next**', ['**', '$x', ' ', 'y$* next**'], '**$x y$* next**'],
    ['*$x - y$*', [['em', '', ['$x - y$']]], '$x - y$'],
    ['**$$x - y$$**', [['strong', '', ['$$x - y$$']]], '$$x - y$$'],
    ['**$2x - y$**', [['strong', '', ['$2x - y$']]], '$2x - y$'],
    ['**$2θ - y$**', [['strong', '', ['$2θ - y$']]], '$2θ - y$'],
    ['**$2² - y$**', [['strong', '', ['$2² - y$']]], '$2² - y$'],
    ['*$2₁ - y$*', [['em', '', ['$2₁ - y$']]], '$2₁ - y$'],
    ['**$s = "A - B"$**', [['strong', '', ['$s = "A - B"$']]], '$s = "A - B"$'],
    ["**$f' - g''$**", [['strong', '', ["$f' - g''$"]]], "$f' - g''$"],
    ["**$f'' - g'$**", [['strong', '', ["$f'' - g'$"]]], "$f'' - g'$"],
    ["**Compare ($f'' - g''$).**", [['strong', '', ["Compare ($f'' - g''$)."]]], "Compare ($f'' - g''$)."],
    ['**$s = "A - B "$**', [['strong', '', ['$s = "A - B "$']]], '$s = "A - B "$'],
    ['**compare $[$ now**', [['strong', '', ['compare $[$ now']]], 'compare $[$ now'],
    ['（**$x - y$**）', ['（', ['strong', '', ['$x - y$']], '）'], '（$x - y$）'],
    ['请看：**$x - y$**！', ['请看：', ['strong', '', ['$x - y$']], '！'], '请看：$x - y$！'],
    ['**see *$x - y$* here**', [['strong', '', ['see ', ['em', '', ['$x - y$']], ' here']]], 'see $x - y$ here'],
    ['*see $x$*', [['em', '', ['see $x$']]], 'see $x$'],
    ['**$x - y$**\nnext', [['strong', '', ['$x - y$']], ' ', 'next'], '$x - y$ next'],
    ['**$5k - estimate**', [['strong', '', ['$5k', ' ', 'estimate']]], '$5k estimate'],
    ['Budget $5k - **$estimate**', ['Budget $5k', ' ', ['strong', '', ['$estimate']]], 'Budget $5k $estimate'],
    ['*$5k* - ($*a* - b$)', [['em', '', ['$5k']], ' ', '($*a* - b$)'], '$5k ($*a* - b$)'],
  ]) {
    assert.deepEqual(shape(renderMarkdownInline(source)), ['#fragment', '', children], source);
    assert.equal(stripMarkdown(source), plain, source);
  }
});

test('periods before citations close formulas and emphasis without consuming the citation', (t) => {
  setupDom(t);
  for (const source of ['Use $x - y$.[1]', 'Use $$x - y$$.[1]', 'Use $x - y$.[^1]']) {
    assertLiteral(source);
  }
  for (const [source, children, plain] of [
    ['Use **$x - y$**.[1]', ['Use ', ['strong', '', ['$x - y$']], '.[1]'], 'Use $x - y$.[1]'],
    ['*Use $x - y$.*', [['em', '', ['Use $x - y$.']]], 'Use $x - y$.'],
    ['Use **note**.[1]', ['Use ', ['strong', '', ['note']], '.[1]'], 'Use note.[1]'],
    ['Use **note**.[^12]', ['Use ', ['strong', '', ['note']], '.[^12]'], 'Use note.[^12]'],
    ['Use **note**.[1234]', ['Use ', ['strong', '', ['note']], '.[1234]'], 'Use note.[1234]'],
  ]) {
    const fragment = renderMarkdownInline(source);
    assert.deepEqual(shape(fragment), ['#fragment', '', children], source);
    assert.equal(fragment.textContent, plain, source);
    assert.equal(stripMarkdown(source), plain, source);
  }
});

function measureProjection(source) {
  // Warm both projections briefly, then use the best sample to limit scheduler and JIT noise.
  const prefix = source.slice(0, 1024);
  renderMarkdownInline(prefix);
  stripMarkdown(prefix);
  let fragment;
  let stripped;
  let elapsed = Infinity;
  for (let run = 0; run < 3; run++) {
    const start = performance.now();
    fragment = renderMarkdownInline(source);
    stripped = stripMarkdown(source);
    elapsed = Math.min(elapsed, performance.now() - start);
  }
  return { fragment, stripped, elapsed };
}

test('large dollar runs preserve projection within the runtime budget', (t) => {
  setupDom(t);
  const formulas = '**$x - y$** '.repeat(4167); // At least 50 KB.
  const currency = '$1k - **'.repeat(5000);
  for (const [source, plain, last] of [
    [formulas, '$x - y$ '.repeat(4167).trimEnd(), ['strong', '', ['$x - y$']]],
    [currency + ' **clean**', '$1k **'.repeat(5000) + ' clean', ['strong', '', ['clean']]],
  ]) {
    const { fragment, stripped, elapsed } = measureProjection(source);
    assert.equal(stripped, plain);
    assert.equal(fragment.textContent, plain);
    assert.deepEqual(shape(fragment.children[fragment.children.length - 1]), last);
    const timing = `Projection of ${source.length} bytes took ${elapsed.toFixed(2)} ms`;
    assert.ok(elapsed <= 250, timing);
    t.diagnostic(timing);
  }
});

test('50 KB dollar and citation inputs preserve plain text and DOM within the linear runtime budget', (t) => {
  setupDom(t);
  const unclosedCitation = '*a*.[' + '1'.repeat(50_000);
  for (const [label, source, budgetMs = 250, children] of [
    ['ASCII digit run', '$' + '1'.repeat(50_000), 50],
    ['ASCII quote run', '$5 - ' + '"'.repeat(50_000) + '$', 50],
    ['unclosed citation bracket', unclosedCitation, 50, ['*', unclosedCitation.slice(1)]],
    ['long numeric head without an operator', '$' + '1'.repeat(50_000) + 'x$'],
    ['repeated prices', '$1 '.repeat(17_000)],
    ['repeated numeric heads with operators', '$1 + '.repeat(17_000)],
  ]) {
    const plain = source.trimEnd();
    const { fragment, stripped, elapsed } = measureProjection(source);
    assert.equal(stripped, plain);
    assert.deepEqual(shape(fragment), ['#fragment', '', children ?? [plain]]);
    const timing = `${label} (${source.length} bytes): ${elapsed.toFixed(2)} ms`;
    assert.ok(elapsed <= budgetMs, timing);
    t.diagnostic(timing);
  }
});

test('long runs of incomplete tokens stay literal without hiding later clean spans', (t) => {
  setupDom(t);
  const prefix = `[link](unfinished`.repeat(10000) + ' '.repeat(10000) + '***'.repeat(10000);
  const source = `${prefix}\n*clean*`;
  const fragment = renderMarkdownInline(source);
  assert.equal(fragment.textContent, `${prefix} clean`);
  assert.deepEqual(shape(fragment.children[fragment.children.length - 1]), ['em', '', ['clean']]);
  assert.equal(stripMarkdown(source), fragment.textContent);
});

test('Cito rows and tooltips agree on emoji, clean emphasis, literal paths and formulas', (t) => {
  setupDom(t);
  const source = '> ✍️ **Review** src/**/*.mjs and $x*y$';
  const plain = '✍️ Review src/**/*.mjs and $x*y$';
  const target = new Element('section');
  renderCito(target, { lifecycle: 'running', now_ms: 1000,
    signals: [{ from_label: 'Alice', to_label: 'Bob', unread: true, ts: 0, text: source }],
  }, false, true, { markdown, createStatusIcon });
  const [row] = target.children[0].children[1].children;
  const [age, route, body] = row.children;
  assert.deepEqual([age.textContent, route.textContent, body.textContent], ['1s ago', 'AliceBob', `● ${plain}`]);
  const arrow = route.children[1];
  assert.equal(arrow.className, 'ico cito-arrow');
  assert.equal(arrow.children[0].attributes.viewBox, '0 0 12 8');
  assert.deepEqual(shape(body.children[1]), ['#fragment', '', ['✍️ ', ['strong', '', ['Review']], ' src/**/*.mjs and $x*y$']]);
  assert.equal(row.title, `1s ago · Alice → Bob · Unread · ${plain}`);
});

test('inline projection never creates raw HTML elements or navigable links', (t) => {
  setupDom(t);
  const label = '<img src=x onerror=alert(1)>';
  const source = `[${label}](javascript:void(0)) **<input autofocus>** \`<script>alert(1)</script>\``;
  assert.deepEqual(shape(renderMarkdownInline(source)), ['#fragment', '', [
    label, ' ', ['strong', '', ['<input autofocus>']], ' ', ['code', 'md-code', ['<script>alert(1)</script>']],
  ]]);
  assert.equal(stripMarkdown(source), `${label} <input autofocus> <script>alert(1)</script>`);
  assertLiteral('<script>alert(1)</script>');
});

test('all 12 status icons have distinct monochrome 16×16 geometry and consistent aliases', (t) => {
  setupDom(t);
  const kinds = ['blocked', 'error', 'unattended', 'working', 'sub_wait', 'rem_wait', 'done', 'idle',
    'subagents', 'unread', 'overloaded', 'locked'];
  const paths = new Set();
  for (const kind of kinds) {
    const wrapper = createStatusIcon(kind, 'meter-state');
    assert.deepEqual([wrapper.tag, wrapper.className, wrapper.children.length], ['span', 'ico meter-state', 1]);
    const [svg] = wrapper.children;
    assert.deepEqual([svg.tag, svg.ns, svg.children.length], ['svg', svgNs, 1]);
    const { viewBox, width, height, fill, stroke, focusable, 'aria-hidden': hidden } = svg.attributes;
    assert.deepEqual([viewBox, width, height, hidden, focusable], ['0 0 16 16', '16', '16', 'true', 'false']);
    assert.deepEqual([fill, stroke], kind === 'working' ? ['currentColor', 'none'] : ['none', 'currentColor']);
    const [path] = svg.children;
    assert.deepEqual([path.tag, path.ns], ['path', svgNs]);
    assert.match(path.attributes.d, /^M\d/);
    paths.add(path.attributes.d);
  }
  assert.equal(paths.size, 12);
  for (const [alias, kind] of [['reminders', 'rem_wait'], ['vectl_progress', 'done'], ['unread_count', 'unread']]) {
    const icon = createStatusIcon(alias);
    assert.equal(icon.className, 'ico');
    assert.deepEqual(icon, createStatusIcon(kind));
  }
  assert.deepEqual(createStatusIcon('constructor').children, []);
});

test('route icons are explicit and two-way geometry is distinct from the one-way arrow', (t) => {
  setupDom(t);
  assert.equal(Object.prototype.hasOwnProperty.call(globalThis, Symbol.for('fleet.createStatusIcon')), false);
  const [right, both] = ['arrow_right', 'arrow_both'].map((name) => {
    const wrapper = createStatusIcon(name, 'cito-arrow');
    assert.equal(wrapper.className, 'ico cito-arrow');
    const [svg] = wrapper.children;
    const { viewBox, width, height, fill, 'aria-hidden': hidden } = svg.attributes;
    assert.deepEqual([viewBox, width, height, fill, hidden], ['0 0 12 8', '12', '8', 'currentColor', 'true']);
    return svg.children[0].attributes.d;
  });
  assert.notEqual(both, right);
  assert.match(both, /^M0 4 4 0.*l4 4-4 4/); // Arrowheads at both tips of the telegraph bar.
});

test('persona monograms cover core role families and keep one ASCII separator in each label', () => {
  const examples = [
    ['orchestrator', '◈', 'orch'], ['architect', '△', 'arch'], ['vectl-planner', '△', 'plan'],
    ['uiux-auditor', '△', 'uiux'], ['advisory', '△', 'arch'],
    ['forgemaster', '❖', 'forge'], ['senior-engineer', '❖', 'sr-eng'], ['principal-engineer', '❖', 'prin'],
    ['executor', '⬡', 'exec'], ['rust-engineer', '⬡', 'rust'], ['gate-reviewer', '⌖', 'rev'],
    ['verifier', '⌖', 'verif'], ['pathway-auditor', '⌖', 'audit'],
    ['software-engineer', 'λ', 'eng'], ['python-engineer', 'λ', 'py'], ['unknown', 'λ', 'eng'],
    ['frontend-engineer', '◇', 'fe'], ['typescript', '◇', 'fe'],
    ['devops-engineer', '≡', 'ops'], ['infra', '≡', 'ops'], ['embedded-firmware-engineer', '≡', 'emb'],
    ['golang', '≡', 'ops'], ['ios-engineer', '≡', 'ops'], ['homeassistant', '≡', 'ops'],
    ['blind-tester', '⌖', 'audit'], ['arbiter', '⌖', 'audit'], ['scorer', '⌖', 'audit'],
    ['turing', '△', 'arch'], ['cofounder', '△', 'arch'], ['system-arc', '△', 'arch'],
    ['node-engineer', '◇', 'fe'], ['archimedes', 'λ', 'py'],
    ['senior-python-engineer', 'λ', 'py'], ['advisor-reviewer', '⌖', 'rev'],
  ];
  for (const [persona, glyph, role] of examples) {
    assert.equal(personaMonogram(persona), glyph);
    assert.doesNotMatch(glyph, /\p{Emoji_Presentation}/u);
    assert.equal(formatRoleLabel(persona, 'Alice', true), `${glyph} ${role} · Alice`);
    assert.equal(formatRoleLabel(persona, '', false), `${glyph} ${persona}`);
  }
  assert.equal(formatRoleLabel(' Orchestrator ', ' Cyrus '), '◈ orch · Cyrus');
  assert.equal(formatRoleLabel('orchestrator'), '◈ orch');
  assert.equal(formatRoleLabel(null, null, false), 'λ eng');
});
