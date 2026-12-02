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

test('inline Markdown builds a fragment with nested code, strong, emphasis and separate literal text', (t) => {
  setupDom(t);
  const source = '### **Read `src/*.mjs`** - *review* [`guide`](https://example.com/a(b)) and `x - y`';
  const projected = renderMarkdownInline(source);
  assert.deepEqual(shape(projected), ['#fragment', '', [
    ['strong', '', ['Read ', ['code', 'md-code', ['src/*.mjs']]]], ' ',
    ['em', '', ['review']], ' ', '`guide`', ' and ', ['code', 'md-code', ['x - y']],
  ]]);
  assert.equal(stripMarkdown(source), 'Read src/*.mjs review `guide` and x - y');
  assert.equal(textContent(projected), stripMarkdown(source));
});

test('leading block markers and flattened list joins disappear without stripping interior hashes', (t) => {
  setupDom(t);
  for (const marker of ['#', '##', '###', '####', '#####', '######', '>', '-', '*', '1.', '23.']) {
    const source = `${marker} One - Two\r\n${marker} Three`;
    assert.equal(textContent(renderMarkdownInline(source)), 'One Two Three');
    assert.equal(stripMarkdown(source), 'One Two Three');
  }
  const literal = 'issue #123, foo # bar, C#, F#, #tag, ####### literal';
  for (const [source, plain] of [
    [`请看：**重要更新**，以及*次要说明*！\n### Check the **signed release** - ${literal} \`### literal\``,
      `请看：重要更新，以及次要说明！ Check the signed release ${literal} ### literal`],
    ['请看：**重要更新**！\n# Check', '请看：重要更新！ Check'],
    ['build ## 2', 'build ## 2'],
    ...[2, 3, 4, 5, 6].map((size) => [`Intro\t${'#'.repeat(size)}\tHeading`, `Intro\t${'#'.repeat(size)}\tHeading`]),
  ]) {
    assert.equal(textContent(renderMarkdownInline(source)), plain);
    assert.equal(stripMarkdown(source), plain);
  }
  assert.equal(stripMarkdown('> ### **Title**'), 'Title');
  assert.equal(stripMarkdown(null), '');
  assert.deepEqual(renderMarkdownInline('').children, []);
});

test('inline LaTeX projects named symbols and wrappers without altering currency or code', (t) => {
  setupDom(t);
  const formula = String.raw`$x \le y \neq z \to 2 \times 3 \ge \dots \text{on }\mathcal{S}$`;
  const mathText = 'x ≤ y ≠ z → 2 × 3 ≥ … on 𝒮';
  const source = `Price $5.00–$10 and $20; **${formula}**; code \`${formula}\`.`;
  const projected = renderMarkdownInline(source);
  assert.deepEqual(shape(projected), ['#fragment', '', [
    'Price $5.00–$10 and $20; ', ['strong', '', [mathText]], '; code ', ['code', 'md-code', [formula]], '.',
  ]]);
  assert.equal(stripMarkdown(source), `Price $5.00–$10 and $20; ${mathText}; code ${formula}.`);
  for (const [input, expected] of [
    [String.raw`结果：$2 \times 3$，$\le$。`, '结果：2 × 3，≤。'],
    [String.raw`$5, then $x \to 2$; literal \$100 / $USD / $x$ / $\unknown$`,
      String.raw`$5, then x → 2; literal \$100 / $USD / $x$ / $\unknown$`],
    [String.raw`$5 and $10; src\text{logs}\*.mjs; build ## 2`, String.raw`$5 and $10; src\text{logs}\*.mjs; build ## 2`],
  ]) {
    assert.equal(stripMarkdown(input), expected);
    assert.equal(textContent(renderMarkdownInline(input)), expected);
  }
});

test('inline prose retains leading emoji and their modifiers, including next to CJK', (t) => {
  setupDom(t);
  const input = '### 📖查看：**更新**，src/**/*.mjs\n- ✍️ Editing *worker.[ch] – keep 🔧 inside';
  const expected = '📖查看：更新，src/**/*.mjs ✍️ Editing *worker.[ch] – keep 🔧 inside';
  assert.equal(stripMarkdown(input), expected);
  const rendered = renderMarkdownInline(input);
  assert.equal(textContent(rendered), expected);
  assert.deepEqual(emphasisNodes(rendered), [['strong', '更新']]);
  assert.equal(stripMarkdown('📖 **/src `🔧`'), '📖 **/src 🔧');
  assert.equal(stripMarkdown('✅'), '✅');
  assert.equal(stripMarkdown('✍🏽 Nunc summary updated'), '✍🏽 Nunc summary updated');
  assert.equal(stripMarkdown('🔧tools/**/*.mjs'), '🔧tools/**/*.mjs');
  assert.equal(stripMarkdown('🧑‍🔧 New tool'), '🧑‍🔧 New tool');
});

test('clipped edge markers disappear without modifying opaque interior bytes or path globs', (t) => {
  setupDom(t);
  const opaque = 'build_123*opaque node**id run`id foo/bar_baz src/*.mjs';
  for (const [source, plain] of [
    [opaque, opaque], ['**Clipped ' + opaque, 'Clipped ' + opaque], [`${opaque} tail*`, `${opaque} tail`],
    ['*Clipped', 'Clipped'], ['Clipped**', 'Clipped'], ['`Clipped', 'Clipped'], ['Clipped`', 'Clipped'],
    ['Clipped*…', 'Clipped…'], ['src/foo*…', 'src/foo*…'],
    ['Please **review … and che…', 'Please review … and che…'],
    ['Please *review … and che…', 'Please review … and che…'],
    ['Please `src/…', 'Please src/…'],
    ['Please `src/tools/hel…', 'Please src/tools/hel…'],
    ['Check **worker.mjs before deploying…', 'Check worker.mjs before deploying…'],
    ['**build.mjs…', 'build.mjs…'], ['**worker.mjs', 'worker.mjs'], ['**build.mjs', 'build.mjs'],
    ['*review', 'review'], ['`src/', 'src/'],
    ['Match *test.mjs then *review … and che…', 'Match *test.mjs then review … and che…'],
    [`Please **review ${opaque}…`, `Please review ${opaque}…`],
    ['Keep **bold** and `src/*.mjs` but *sk…', 'Keep bold and src/*.mjs but sk…'],
    ['### **Clipped', 'Clipped'], ['*.mjs **/src README.* src/**/foo*', '*.mjs **/src README.* src/**/foo*'],
    ['Use *this* then src/*.mjs.', 'Use this then src/*.mjs.'],
    ['**See *this* and `a*b`**', 'See this and a*b'],
  ]) {
    assert.equal(stripMarkdown(source), plain, source);
    assert.equal(textContent(renderMarkdownInline(source)), plain, source);
  }
});

test('literal filename globs survive at the start of previews and inside prose', (t) => {
  setupDom(t);
  for (const glob of ['*test.mjs', '*worker_*.log', '*worker_[ab].log', '*worker_{a,b}.log', '*worker.[ch]',
    '*worker_{build*,test*}.log', '*.mjs', 'src/**/foo*', 'foo/*.mjs']) {
    for (const prefix of ['', 'Match ']) {
      for (const suffix of [' before review.', ' before rev…', '…', '']) {
        const source = `${prefix}${glob}${suffix}`;
        const rendered = renderMarkdownInline(source);
        assert.equal(textContent(rendered), source, source);
        assert.ok(rendered.children.every((node) => typeof node.text === 'string'), source);
        assert.equal(stripMarkdown(source), source, source);
      }
    }
  }
  for (const [marker, tag, filename] of [
    ['*', 'em', 'test.mjs'], ['*', 'em', 'worker_[ab].log'], ['*', 'em', 'worker.[ch]'],
    ['*', 'em', 'worker_{build*,test*}.log'], ['**', 'strong', 'worker.mjs'],
  ]) {
    const source = `${marker}${filename} and logs${marker}…`;
    assert.deepEqual(shape(renderMarkdownInline(source)), ['#fragment', '', [
      [tag, '', [`${filename} and logs`]], '…',
    ]]);
    assert.equal(stripMarkdown(source), `${filename} and logs…`);
  }
});

const globEmphasisCases = [
  ['Upgrade to [v1.2]*…', 'Upgrade to [v1.2]…'],
  ['Upgrade to [v1.2]*', 'Upgrade to [v1.2]'],
  ['Upgrade to {v1.2}*…', 'Upgrade to {v1.2}…'],
  ['*[v1.2]*', '[v1.2]', 'em', '[v1.2]'],
  ['**worker.mjs', 'worker.mjs'],
  ['Artifacts: worker[12].mjs*', 'Artifacts: worker[12].mjs*'],
  ['Artifacts: worker[12].mjs*…', 'Artifacts: worker[12].mjs*…'],
  ['Artifacts: worker{dev,prod}.mjs*', 'Artifacts: worker{dev,prod}.mjs*'],
  ['Artifacts: worker{dev,prod}.mjs*…', 'Artifacts: worker{dev,prod}.mjs*…'],
  ['Artifacts: [v1.2].txt*', 'Artifacts: [v1.2].txt*'],
  ['Artifacts: *.tar.gz*…', 'Artifacts: *.tar.gz*…'],
  ['Artifacts: *.tar.gz*', 'Artifacts: *.tar.gz*'],
  ['Artifacts: release*.tar.gz*…', 'Artifacts: release*.tar.gz*…'],
  ['Artifacts: release*.tar.gz*', 'Artifacts: release*.tar.gz*'],
  ['Artifacts: *.[ch]*…', 'Artifacts: *.[ch]*…'],
  ['Artifacts: worker.[ch]*…', 'Artifacts: worker.[ch]*…'],
  ['Artifacts: worker.[ch]*', 'Artifacts: worker.[ch]*'],
  ['Artifacts: worker.{js,mjs}*…', 'Artifacts: worker.{js,mjs}*…'],
  ['Artifacts: foo.bar[12]*…', 'Artifacts: foo.bar[12]*…'],
  ['*worker.[ch]', '*worker.[ch]'],
  ['*worker_{build*,test*}.log', '*worker_{build*,test*}.log'],
  ['Artifacts: release**.tar.gz*…', 'Artifacts: release**.tar.gz…'],
  ['test.mjs*…', 'test.mjs…'],
  ['src/*.tar.gz*', 'src/*.tar.gz*'],
  [String.raw`Artifacts: src\foo.tar.gz*…`, String.raw`Artifacts: src\foo.tar.gz*…`],
  ['Clipped*…', 'Clipped…'],
  ['Clipped*', 'Clipped'],
  ['*test.mjs and logs*…', 'test.mjs and logs…', 'em', 'test.mjs and logs'],
  ['*Review src/**/foo.mjs* and src/*.mjs* now', 'Review src/**/foo.mjs* and src/*.mjs now', 'em', 'Review src/**/foo.mjs* and src/*.mjs'],
  ['*Review src/*.mjs* and *other src/*.mjs* now', 'Review src/*.mjs and other src/*.mjs now', 'em', 'Review src/*.mjs', 'other src/*.mjs'],
  ['*Review src/**/foo.mjs* and tests* now', 'Review src/**/foo.mjs* and tests now', 'em', 'Review src/**/foo.mjs* and tests'],
  ['*Review src/**/foo.mjs* now', 'Review src/**/foo.mjs now', 'em', 'Review src/**/foo.mjs'],
  ['*Review src/*.mjs* and *other*', 'Review src/*.mjs and other', 'em', 'Review src/*.mjs', 'other'],
  ['*Review src/*.mjs* and `logs*`', 'Review src/*.mjs and logs*', 'em', 'Review src/*.mjs'],
  ['**Review src/*.mjs** now', 'Review src/*.mjs now', 'strong', 'Review src/*.mjs'],
  ['**Review src/*.mjs**?', 'Review src/*.mjs?', 'strong', 'Review src/*.mjs'],
  ['**Review src/*.mjs**?!', 'Review src/*.mjs?!', 'strong', 'Review src/*.mjs'],
  ['*Review src/*.mjs*?', 'Review src/*.mjs?', 'em', 'Review src/*.mjs'],
  ['*Review src/**/foo* and tests* now', 'Review src/**/foo* and tests now', 'em', 'Review src/**/foo* and tests'],
  ['*Review src/**/foo*…', 'Review src/**/foo*…'],
  ['*Check src/*.mjs and src/**/foo*…', 'Check src/*.mjs and src/**/foo*…'],
  ['*Review src/**/.env*…', 'Review src/**/.env*…'],
  ['*Review src/**/README.*…', 'Review src/**/README.*…'],
  ['**Review src/**/foo**?', 'Review src/**/foo?', 'strong', 'Review src/**/foo'],
  ['*Check *worker.mjs* now', 'Check *worker.mjs now', 'em', 'Check *worker.mjs'],
  ['*Check *worker.mjs*?', 'Check *worker.mjs?', 'em', 'Check *worker.mjs'],
].map(([source, plain, tag, ...texts]) => [source, plain, texts.map((text) => [tag, text])]).concat([
  ['*Review src/*.mjs* and **scan src/*.mjs* for tests**', 'Review src/*.mjs and scan src/*.mjs* for tests',
    [['em', 'Review src/*.mjs'], ['strong', 'scan src/*.mjs* for tests']]],
  ['*Review src/*.mjs* and **bold** and tests* now', 'Review src/*.mjs* and bold and tests now',
    [['em', 'Review src/*.mjs* and bold and tests', [['strong', 'bold']]]]],
  ['*Review src/*.mjs* and **scan src/*.mjs** and src/*.mjs* now', 'Review src/*.mjs* and scan src/*.mjs and src/*.mjs now',
    [['em', 'Review src/*.mjs* and scan src/*.mjs and src/*.mjs', [['strong', 'scan src/*.mjs']]]]],
]);

const emphasisNodes = (fragment) => fragment.children.filter((node) => node.tag === 'em' || node.tag === 'strong')
  .map((node) => {
    const nested = emphasisNodes(node);
    return nested.length ? [node.tag, node.textContent, nested] : [node.tag, node.textContent];
  });

test('CJK punctuation delimits paired emphasis and clipped markers', (t) => {
  setupDom(t);
  const cases = [
    ['请看：**重要更新**，以及*次要说明*！', '请看：重要更新，以及次要说明！',
      [['strong', '重要更新'], ['em', '次要说明']]],
    ...Array.from('：，。、；！？', (mark) => [`甲${mark}**更新**${mark}乙`, `甲${mark}更新${mark}乙`, [['strong', '更新']]]),
    ...['（）', '【】', '「」', '《》'].map(([open, close]) =>
      [`${open}**测试**${close}`, `${open}测试${close}`, [['strong', '测试']]]),
    ...['が', 'か\u3099'].map((letter) => [`${letter}*${letter}*！`, `${letter}${letter}！`, [['em', letter]]]),
    ['请看：**未闭合…', '请看：未闭合…', []],
    ['「*未闭合…', '「未闭合…', []],
    ['…未闭合**', '…未闭合', []],
    ['…未闭合*', '…未闭合', []],
  ];
  for (const [source, plain, emphasized] of cases) {
    const rendered = renderMarkdownInline(source);
    assert.deepEqual(emphasisNodes(rendered), emphasized, source);
    assert.equal(textContent(rendered), plain, source);
    assert.equal(stripMarkdown(source), plain, source);
  }
});

test('path globs preserve interior wildcards but allow matching emphasis at the path end', (t) => {
  setupDom(t);
  for (const [marker, tag] of [['**', 'strong'], ['*', 'em']]) {
    for (const path of ['src/*.mjs', 'src/**/foo.mjs', String.raw`src\*.mjs`, 'src/*worker_{build*,test*}.log',
      'src/*.[ch]', 'src/*worker.{build*,test*}']) {
      for (const suffix of [' now', '', '…', '.']) {
        const body = `Review ${path}`;
        const source = `${marker}${body}${marker}${suffix}`;
        const fragment = renderMarkdownInline(source);
        const [styled, ...rest] = fragment.children;
        assert.equal(styled.tag, tag, source);
        assert.equal(styled.textContent, body, source);
        assert.equal(rest.map(textContent).join(''), suffix, source);
        assert.equal(stripMarkdown(source), body + suffix, source);
      }
    }
  }
  for (const [source, plain, emphasized] of [
    ...globEmphasisCases,
    ['查看 *worker.[ch] 或 src/*.mjs', '查看 *worker.[ch] 或 src/*.mjs', []],
    ['构建：*worker.[ch]，src/*.mjs', '构建：*worker.[ch]，src/*.mjs', []],
    ['备注：*测试*.js…', '备注：*测试*.js…', []],
    ...['*が*.js', '*か\u3099*.js', '*café*.txt', '*cafe\u0301*.txt', 'src/*か\u3099*.js', 'src/*cafe\u0301*.txt'].map((glob) =>
      [`备注：${glob}…`, `备注：${glob}…`, []]),
    ['*Review src/*か\u3099*.js*。', 'Review src/*か\u3099*.js。', [['em', 'Review src/*か\u3099*.js']]],
    ['备注：**worker?.mjs…', '备注：**worker?.mjs…', []],
    ['备注：**测试*.js…', '备注：**测试*.js…', []],
    ['备注：**worker[１２].mjs…', '备注：**worker[１２].mjs…', []],
    ['备注：**worker{开发,生产}.mjs…', '备注：**worker{开发,生产}.mjs…', []],
    ['备注：*版Ⅳ*.脚本…', '备注：*版Ⅳ*.脚本…', []],
    ['*查看 src/*.脚本*。', '查看 src/*.脚本。', [['em', '查看 src/*.脚本']]],
    ['构建：**release*.tar.gz*…', '构建：**release*.tar.gz*…', []],
    ['Check **release*.tar.gz*…', 'Check release*.tar.gz*…', []],
    ['构建：**worker.mjs…', '构建：worker.mjs…', []],
    ['请看：**重要.js', '请看：重要.js', []],
    ['请看：**重要.js**！', '请看：重要.js！', [['strong', '重要.js']]],
    ['构建：**release*.tar.gz**。', '构建：release*.tar.gz。', [['strong', 'release*.tar.gz']]],
    ['查看：*Review src/*.mjs*，以及测试*。', '查看：Review src/*.mjs*，以及测试。',
      [['em', 'Review src/*.mjs*，以及测试']]],
    ['查看：*Review src/*.mjs*。', '查看：Review src/*.mjs。', [['em', 'Review src/*.mjs']]],
    ['**See src/**/foo*', 'See src/**/foo*', []],
    ['**See src/*.{build*,test*}', 'See src/*.{build*,test*}', []],
    ['*Review src/*.mjs**', 'Review src/*.mjs**', []],
    ['**Review src/*.mjs***', 'Review src/*.mjs***', []],
    ['*Review src/*.mjs*.log', 'Review src/*.mjs*.log', []],
  ]) {
    const rendered = renderMarkdownInline(source);
    assert.deepEqual(emphasisNodes(rendered), emphasized, source);
    assert.equal(textContent(rendered), plain, source);
    assert.equal(stripMarkdown(source), plain, source);
  }
});

test('Cito rows and tooltips agree on emoji, path emphasis, literal globs, and clipped markers', (t) => {
  setupDom(t);
  const globs = 'src/**/foo*, src/*.mjs, *worker_[ab].log, *worker.[ch], *worker_{build*,test*}.log';
  for (const [source, plain, emphasized] of [
    ...globEmphasisCases,
    ['✅', '✅', []],
    ['> ✍️ **Nunc** summary updated', '✍️ Nunc summary updated', [['strong', 'Nunc']]],
    ['*Review src/*.mjs* now', 'Review src/*.mjs now', [['em', 'Review src/*.mjs']]],
    ['**See src/**/foo*', 'See src/**/foo*', []],
    [`Match ${globs}. Check **worker.mjs before deploying…`, `Match ${globs}. Check worker.mjs before deploying…`, []],
  ]) {
    const target = new Element('section');
    renderCito(target, { lifecycle: 'running', now_ms: 1000,
      signals: [{ from_label: 'Alice', to_label: 'Bob', unread: true, ts: 0, text: source }],
    }, false, true, { markdown, createStatusIcon });
    const [row] = target.children[0].children[1].children;
    const [age, route, body] = row.children;
    assert.deepEqual([age.textContent, route.textContent, body.textContent], ['1s ago', 'AliceBob', `● ${plain}`], source);
    const arrow = route.children[1];
    assert.equal(arrow.className, 'ico cito-arrow');
    assert.equal(arrow.children[0].attributes.viewBox, '0 0 12 8');
    assert.deepEqual(emphasisNodes(body.children[1]), emphasized, source);
    assert.equal(row.title, `1s ago · Alice → Bob · Unread · ${plain}`, source);
  }
});

test('inline projection never creates raw HTML elements or navigable links', (t) => {
  setupDom(t);
  const label = '<img src=x>';
  const source = `[${label}](javascript:void(0)) **<b>Text</b>**`;
  assert.deepEqual(shape(renderMarkdownInline(source)), ['#fragment', '', [label, ' ', ['strong', '', ['<b>Text</b>']]]]);
  assert.equal(stripMarkdown(source), `${label} <b>Text</b>`);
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
