import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { Script } from 'node:vm';

const decodeJs = (value) => value.replace(/\\(?:u\{([\da-f]+)\}|u([\da-f]{4})|x([\da-f]{2}))/gi,
  (match, a, b, c) => {
    const code = Number.parseInt(a ?? b ?? c, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });

// Tokenize only what the policy needs. In particular, a slash in a string,
// comment, regular expression or template's raw text does not start a comment.
function jsTokens(source) {
  const tokens = [];
  const trivia = /(?:\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)+/y;
  const string = /'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*"/y;
  const identifier = /(?:[$\w]|\\u(?:\{[\da-f]+\}|[\da-f]{4}))+/iy;
  const regexp = /\/(?:\\[^\r\n]|\[(?:\\[^\r\n]|[^\]\\\r\n])*\]|[^/\\[\r\n])+\/([a-z]*)/iy;
  const punct = /\?\?=|&&=|\|\|=|\?\.|=>|\+\+|--|[^]/y;
  let i = 0;
  function read(pattern) {
    pattern.lastIndex = i;
    const match = pattern.exec(source);
    if (match) i = pattern.lastIndex;
    return match;
  }
  function scan(inTemplate = false) {
    const parens = [];
    const braces = [];
    let regexAllowed = true;
    let previous = '';
    while (i < source.length) {
      if (read(trivia)) continue;
      if (source[i] === '`') {
        tokens.push({ kind: 'template-open', value: '`' });
        i++;
        while (i < source.length) {
          if (source[i] === '\\') i += 2;
          else if (source[i] === '`') { i++; break; }
          else if (source[i] === '$' && source[i + 1] === '{') { i += 2; scan(true); }
          else i++;
        }
        tokens.push({ kind: 'template-close', value: '`' });
        regexAllowed = false;
        previous = '`';
        continue;
      }
      const literal = read(string);
      const regex = !literal && regexAllowed && read(regexp);
      const word = !literal && !regex && read(identifier);
      const kind = literal ? 'string' : regex ? 'regex' : word ? 'word' : 'punct';
      const value = literal ? decodeJs(literal[0].slice(1, -1)) : regex ? regex[1] : word ? decodeJs(word[0]) : read(punct)[0];
      if (kind === 'punct' && value === '}' && inTemplate && !braces.length) return;
      tokens.push({ kind, value });
      if (kind === 'word') regexAllowed = previous !== '.' && previous !== '?.' &&
        /^(return|throw|case|delete|typeof|void|yield|await|in|of|else|do|instanceof)$/.test(value);
      else if (kind !== 'punct') regexAllowed = false;
      else if (value === '(') {
        parens.push(/^(if|while|for|with|switch|catch)$/.test(previous));
        regexAllowed = true;
      } else if (value === ')') regexAllowed = parens.pop() === true;
      else if (value === '{') {
        braces.push(/^(?:\)|=>|else|try|finally|do|;|\{|)$/.test(previous));
        regexAllowed = true;
      } else if (value === '}') regexAllowed = braces.pop() === true;
      else regexAllowed = !['.', '?.', ']', '++', '--'].includes(value);
      previous = value;
    }
  }
  scan();
  return tokens;
}

// Find the flags argument without mistaking commas inside the pattern expression
// (array, call, object or template substitution) for argument separators.
function regexpFlags(tokens, start) {
  let depth = 0;
  for (let i = start; i < tokens.length; i++) {
    const { kind, value } = tokens[i];
    if (kind === 'template-open' || (kind === 'punct' && ['(', '[', '{'].includes(value))) depth++;
    else if (kind === 'template-close' || (kind === 'punct' && [')', ']', '}'].includes(value))) {
      if (!depth) return '';
      depth--;
    } else if (!depth && kind === 'punct' && value === ',') {
      const flags = tokens[i + 1], end = tokens[i + 2];
      return flags?.kind === 'string' && end?.kind === 'punct' && [')', ','].includes(end.value) ? flags.value : '';
    }
  }
  return '';
}

function jsViolations(source, classic = false) {
  const tokens = jsTokens(source);
  const sinks = new Set(['innerHTML', 'outerHTML', 'insertAdjacentHTML']);
  const modern = new Set(['at', 'toSorted', 'toReversed', 'toSpliced', 'findLast', 'findLastIndex', 'replaceAll']);
  const qualified = new Map([['Object', 'hasOwn'], ['Intl', 'Segmenter']]);
  const violations = new Set();
  for (const [i, { kind, value }] of tokens.entries()) {
    const dot = tokens[i - 1]?.value;
    const bracket = dot === '[' && tokens[i + 1]?.value === ']' && kind === 'string';
    const receiver = tokens[i - (bracket && tokens[i - 2]?.value === '?.' ? 3 : 2)];
    const member = ((dot === '.' || dot === '?.') && kind === 'word') ||
      (bracket && (receiver?.kind === 'word' || [')', ']'].includes(receiver?.value)));
    if ((member && sinks.has(value)) || ((kind === 'word' || member) && value === 'structuredClone')) violations.add(value);
    if (member && modern.has(value)) violations.add(`.${value}()`);
    if (member && qualified.get(receiver?.value) === value) violations.add(`${receiver.value}.${value}`);
    if (member && receiver?.kind === 'word' && receiver.value === 'document' && value === 'write') {
      const next = i + (bracket ? 2 : 1);
      const call = tokens[tokens[next]?.value === '?.' ? next + 1 : next];
      if (call?.kind === 'punct' && call.value === '(') violations.add('document.write');
    }
    let flags = kind === 'regex' ? value : '';
    if (value === 'RegExp' && ((kind === 'word' && !member) ||
      (member && ['globalThis', 'window', 'self'].includes(receiver?.value)))) {
      const next = i + (bracket ? 2 : 1);
      const open = tokens[next]?.value === '?.' ? next + 1 : next;
      if (tokens[open]?.kind === 'punct' && tokens[open].value === '(') flags = regexpFlags(tokens, open + 1);
    }
    for (const flag of ['d', 'v']) if (flags.includes(flag)) violations.add(`RegExp ${flag} flag`);
    if (kind === 'word' && value === 'static' && !member && tokens[i + 1]?.kind === 'punct' && tokens[i + 1].value === '{') {
      violations.add('Class static initialization block');
    }
    if (kind === 'punct' && value === '#') violations.add('Private class member');
    if (kind === 'word' && /^\d[\da-fbox]*_[\da-f]/i.test(value)) violations.add('Numeric separator');
    if (kind === 'string' && value.toLowerCase() === 'fegaussianblur' &&
      ((dot === '(' && tokens[i - 2]?.value === 'createElement') ||
       (dot === ',' && tokens[i - 4]?.value === 'createElementNS'))) violations.add('SVG feGaussianBlur');
    if (kind === 'punct' && ['??=', '||=', '&&='].includes(value)) violations.add(value);
    if (classic && kind === 'word') {
      const next = tokens[i + 1]?.value === '?.' ? i + 2 : i + 1;
      if (tokens[next]?.value === '(') {
        if (value === 'import' && !member) violations.add('dynamic import');
        const url = tokens[next + 1];
        if (value === 'fetch' && url?.kind === 'string' && !/^[a-z][a-z\d+.-]*:/i.test(url.value.trim())) {
          violations.add('relative fetch URL');
        }
      }
    }
  }
  if (classic) {
    try { new Script(source); } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      violations.add('classic script syntax');
    }
  }
  return [...violations];
}

function cssViolations(source) {
  const css = source.replace(/\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g,
    (token) => token.startsWith('/*') ? '' : '""').replace(/\\([\da-f]{1,6})\s?|\\([^\r\n])/gi,
    (_match, hex, escaped) => hex ? String.fromCodePoint(Math.min(0x10ffff, Number.parseInt(hex, 16))) : escaped);
  const violations = [];
  for (const [pattern, label] of [[/:has\s*\(/i, ':has()'], [/\bcolor-mix\s*\(/i, 'color-mix()'],
    [/\bbackdrop-filter\s*:\s*[^;{}]*\bblur\s*\(/i, 'backdrop-filter blur'],
    [/(?:^|[;{])\s*(?:box|text)-shadow\s*:/i, 'CSS shadow']]) {
    if (pattern.test(css)) violations.push(label);
  }
  const rules = [];
  let nested = false;
  for (const match of `${css};`.matchAll(/([^{};]*)([{};])/g)) {
    if (match[2] === '{') {
      if (rules[rules.length - 1] === 'style' || match[1].includes('&')) nested = true;
      rules.push(match[1].trim().startsWith('@') ? 'at' : 'style');
    } else {
      const property = /^\s*(inset|(?:inset|padding)-(?:block|inline)(?:-start|-end)?)\s*:/i.exec(match[1]);
      if (property) violations.push(property[1].toLowerCase());
      if (match[2] === '}') rules.pop();
    }
  }
  if (nested) violations.push('CSS nesting');
  return violations;
}

function htmlViolations(source, classic = false) {
  const violations = [];
  const tags = /<!--[\s\S]*?-->|<(script|style)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/\1\s*>|<([a-z][\w:-]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
  const attributes = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  for (const [, raw, rawAttrs, value, tag, attrs] of source.matchAll(tags)) {
    const element = (raw ?? tag)?.toLowerCase();
    let type = '';
    const parsed = [...(rawAttrs ?? attrs ?? '').matchAll(attributes)];
    if (element === 'script') {
      const attr = parsed.find(([, name]) => name.toLowerCase() === 'type');
      if (attr) type = (attr[2] ?? attr[3] ?? attr[4]).trim().toLowerCase();
      if (classic && type === 'module') violations.push('module script');
      if (raw && (!classic || !type || /^(?:text|application)\/(?:x-)?(?:java|ecma)script(?:\s*;|$)/.test(type))) {
        violations.push(...jsViolations(value, classic));
      }
    }
    if (raw && element === 'style') violations.push(...cssViolations(value));
    if (element === 'fegaussianblur') violations.push('SVG feGaussianBlur');
    for (const [, attr, double, single, bare] of parsed) {
      const name = attr.toLowerCase();
      const content = double ?? single ?? bare;
      if (name === 'style') violations.push(...cssViolations(content));
      // Event handlers are function bodies (e.g. they can return false).
      if (name.startsWith('on')) violations.push(...jsViolations(classic ? `function handler(event) {\n${content}\n}` : content, classic));
    }
  }
  return violations;
}

function assetViolations(name, source, classic = false) {
  if (name.endsWith('.css')) return cssViolations(source);
  if (name.endsWith('.html')) return htmlViolations(source, classic);
  return jsViolations(source, classic);
}

test('every zero-build web asset passes the ES2020 / TV compatibility policy', async () => {
  const web = new URL('../web/', import.meta.url);
  const names = (await readdir(web)).sort();
  const required = ['app.mjs', 'canvas-widgets.mjs', 'cito-graph.mjs', 'focus-controller.mjs', 'index.html',
    'roster.mjs', 'styles.css', 'workbench.mjs',
    'board.mjs', 'network.mjs', 'network.css', 'overview.mjs', 'overview.css', 'desktop-workshop.mjs', 'desktop-workshop.css',
    'classic.html', 'fleet.css', 'fleet.mjs', 'feed.mjs', 'dashboard.mjs', 'insights.mjs', 'host-history.mjs', 'plan-view.mjs', 'ui.mjs',
    'frame-cast.mjs', 'frame-layout.mjs', 'frame.css', 'frame-rail.css', 'stage-stability.mjs', 'workshop-scroll.mjs',
    'model.mjs', 'wall.mjs', 'tv-trends.mjs', 'trends-overview.mjs', 'trends-data.mjs', 'trends.css', 'host-investigation.mjs',
    'investigation.css', 'wall.css', 'personas.mjs', 'personas.css', 'guide.mjs', 'guide.css'];
  const pngSizes = new Map([['apple-touch-icon.png', 180], ['favicon.png', 64],
    ['app-icon-192.png', 192], ['app-icon-512.png', 512]]);
  const sheets = [
    'frame-mini.webp',
    'frame-tools.webp',
    'frame-atelier-day.webp',
    'frame-atelier-night.webp',
    'frame-makers.webp',
    'frame-builders.webp',
    'frame-companions.webp',
    'frame-day.webp',
    'frame-guild-day.webp',
    'frame-guild-night.webp',
    'frame-bench.webp',
    'frame-landscape.webp',
    'frame-night.webp',
    'frame-party-a.webp',
    'frame-party-b.webp',
    'frame-party-c.webp',
    'frame-party-d.webp',
  ];
  const canonical = [...required, ...sheets, 'icons.mjs', 'markdown-inline.mjs', 'favicon.ico', ...pngSizes.keys()].sort();
  assert.deepEqual(names, canonical, 'unexpected or missing web assets');
  for (const name of names) {
    const url = new URL(name, web);
    if (sheets.includes(name)) {
      const sheet = await readFile(url);
      assert.equal(sheet.toString('ascii', 0, 4), 'RIFF');
      assert.equal(sheet.toString('ascii', 8, 12), 'WEBP');
      assert.equal(sheet.readUInt32LE(4), sheet.length - 8);
      continue;
    }
    if (name === 'favicon.ico') {
      const ico = await readFile(url);
      const sizes = [16, 24, 32, 48, 64, 128, 256];
      assert.deepEqual([...ico.subarray(0, 6)], [0, 0, 1, 0, sizes.length, 0]);
      let start = 6 + sizes.length * 16;
      for (const [i, size] of sizes.entries()) {
        const pos = 6 + 16 * i;
        assert.deepEqual([ico[pos] || 256, ico[pos + 1] || 256, ico.readUInt16LE(pos + 6)], [size, size, 32]);
        assert.equal(ico.readUInt32LE(pos + 12), start);
        const end = start + ico.readUInt32LE(pos + 8);
        const png = ico.subarray(start, end);
        assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
        assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[24], png[25]], [size, size, 8, 6]);
        assert.equal(png.subarray(-12).toString('hex'), '0000000049454e44ae426082');
        if (size === 64) assert.deepEqual(png, await readFile(new URL('favicon.png', web)));
        start = end;
      }
      assert.equal(start, ico.length);
      continue;
    }
    if (pngSizes.has(name)) {
      const size = pngSizes.get(name);
      const png = await readFile(url);
      assert.ok(png.length > 45, name);
      assert.equal(png.subarray(0, 16).toString('hex'), '89504e470d0a1a0a0000000d49484452', name);
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[24], png[25]], [size, size, 8, 6], name);
      assert.equal(png.subarray(-12).toString('hex'), '0000000049454e44ae426082', name);
      continue;
    }
    const source = await readFile(url, 'utf8');
    assert.deepEqual(assetViolations(name, source), [], name);
    if (name === 'styles.css') {
      for (const property of ['height', 'min-height']) {
        assert.match(source, new RegExp(`(?:^|[;{])\\s*${property}:\\s*100vh;\\s*${property}:\\s*100dvh;`));
      }
      const dim = /:root\.gallery-dim\s*\{([^{}]+)\}/.exec(source);
      assert.ok(dim, 'gallery dimming swaps palette tokens');
      assert.doesNotMatch(dim[1], /(?:^|;)\s*opacity\s*:/i);
    }
  }
  const history = '../src/core/plan-history.mjs';
  assert.deepEqual(jsViolations(await readFile(new URL(history, import.meta.url), 'utf8')), [], history);
  const persona = '../src/core/persona.mjs'; // Served as /api/persona.mjs.
  assert.deepEqual(jsViolations(await readFile(new URL(persona, import.meta.url), 'utf8')), [], persona);
});

test('Tizen assets pass the ES2020 / TV compatibility and classic-script policy', async () => {
  const tizen = new URL('../deploy/tizen/', import.meta.url);
  let names;
  try { names = await readdir(tizen); } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  for (const name of names.sort().filter((name) => /\.(?:html|css|js)$/.test(name))) {
    const source = await readFile(new URL(name, tizen), 'utf8');
    assert.deepEqual(assetViolations(name, source, true), [], `deploy/tizen/${name}`);
  }
});

test('Tizen policy rejects modules, relative fetches and incompatible assets', () => {
  const cases = [
    ['index.html', '<SCRIPT src="shell.js" TYPE=module></SCRIPT>', ['module script']],
    ['index.html', '<script>import "./shell.js";</script>', ['classic script syntax']],
    ['shell.js', 'export const ready = true;', ['classic script syntax']],
    ['shell.js', 'import("./shell.js");', ['dynamic import']],
    ['shell.js', 'fetch(/* fixture */ "./seed.json");', ['relative fetch URL']],
    ['index.html', '<script>node.innerHTML = xs.at(0);</script>', ['innerHTML', '.at()']],
    ['index.html', '<button onclick="return fetch(\'./seed.json\')">', ['relative fetch URL']],
    ['style.css', '.x:has(.y) { color: color-mix(in srgb, red, blue); & .y {} }',
      [':has()', 'color-mix()', 'CSS nesting']],
    ['index.html', '<style>.x { inset: 0; box-shadow: 0 0 8px red; }</style>', ['CSS shadow', 'inset']],
  ];
  for (const [name, source, expected] of cases) assert.deepEqual(assetViolations(name, source, true), expected, source);
  assert.deepEqual(assetViolations('index.html', '<!-- <script type="module"></script> -->' +
    '<script type="application/json">{"url":"./seed.json"}</script><script src="shell.js" defer></script>' +
    '<button onclick="return false">Setup</button>', true), []);
  assert.deepEqual(assetViolations('shell.js', `const operators = { import: true, export: true };
    const example = "fetch('./seed.json')"; fetch('https://hub.example.com/api/snapshot');`, true), []);
});

test('await admits a regex literal but division and comments stay non-regex', () => {
  assert.deepEqual(jsViolations('async function f(x) { await /a/v.test(x); }'), ['RegExp v flag']);
  assert.deepEqual(jsViolations('/* await /a/v */ const n = a / b / v; const m = obj.await / b / v;'), []);
});

test('DOM sinks are detected at the member or call, not at local identifiers', () => {
  assert.deepEqual(jsViolations('node.innerHTML = x;'), ['innerHTML']);
  assert.deepEqual(jsViolations('document["write"]?.(x);'), ['document.write']);
  assert.deepEqual(jsViolations('const innerHTML = 1; const reference = document.write;'), []);
});

test('M85 CSS policy rejects inset and unsupported logical padding shorthands', () => {
  assert.deepEqual(cssViolations('#views { position: fixed; inset: auto 0 0 }'), ['inset']);
  assert.deepEqual(cssViolations('.x { padding-inline: 6px; padding-block: 2px; }'), ['padding-inline', 'padding-block']);
  assert.deepEqual(cssViolations('#views { /* inset: 0; */ padding-bottom: env(safe-area-inset-bottom); }'), []);
  assert.deepEqual(htmlViolations('<div style="padding-block-start: 2px; inset: 0">'), ['padding-block-start', 'inset']);
});

test('compatibility policy catches forbidden executable tokens across trivia and inline assets', () => {
  assert.deepEqual(jsViolations(`xs./* doc */at(0); Object?.hasOwn(x, y); structuredClone(x);
    xs.toSorted(); xs.toReversed(); xs['toSpliced'](1); new Intl.Segmenter();
    if (ok) /[a-z]/v.test(x); node.innerHTML = x; node["outerHTML"] = x;
    node.insertAdjacentHTML('beforeend', x); window.document /* doc */ .write(x);`),
  ['.at()', 'Object.hasOwn', 'structuredClone', '.toSorted()', '.toReversed()', '.toSpliced()', 'Intl.Segmenter',
    'RegExp v flag', 'innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write']);
  assert.deepEqual(jsViolations('const text = `raw ${node.innerHTML} raw`; const val = amount / divisor / units;'), ['innerHTML']);
  assert.deepEqual(jsViolations('x ??= 1_000; document.createElementNS(NS, "feGaussianBlur");'),
    ['??=', 'Numeric separator', 'SVG feGaussianBlur']);
  assert.deepEqual(cssViolations('.a:h/**/as(.b) { color: color-mix(in srgb, red, blue); backdrop-filter: blur(2px); & .b {} }'),
    [':has()', 'color-mix()', 'backdrop-filter blur', 'CSS nesting']);
  assert.deepEqual(htmlViolations('<style>.a { color: color-mix(in srgb, red, blue); }</style><feGaussianBlur />' +
    '<script type="module">x.innerHTML=1;</script><button onclick="document.write(1)">'),
  ['color-mix()', 'SVG feGaussianBlur', 'innerHTML', 'document.write']);
});

test('TV policy rejects forbidden CSS even with case, comments, escaped names, or none values', () => {
  for (const [css, reading] of [
    ['.a { BOX-SHADOW: none }', 'CSS shadow'], ['.a { text-/**/shadow: none }', 'CSS shadow'],
    ['.a { Inset: 0 }', 'inset'], ['.a { PADding-inline: 4px }', 'padding-inline'],
    ['.a { padding-block: 4px }', 'padding-block'], ['.a:HAs(.b) {}', ':has()'],
    [String.raw`.a { color: color\2d mix(in srgb, red, blue); }`, 'color-mix()'],
  ]) assert.deepEqual(cssViolations(css), [reading], css);
});

test('TV policy rejects post-ES2020 array and regex features', () => {
  assert.deepEqual(jsViolations('xs.findLast(Boolean); xs.findLastIndex(Boolean); "a".replaceAll("a", "b"); /a/d.test(x);'),
    ['.findLast()', '.findLastIndex()', '.replaceAll()', 'RegExp d flag']);
});

test('TV policy rejects class static blocks, private members and RegExp constructor flags', () => {
  for (const [source, violation] of [
    ['class A { static /* setup */ { this.ready = true; } }', 'Class static initialization block'],
    ['const A = class extends base() { static\n{ this.ready = true; } };', 'Class static initialization block'],
    ['class A { #state = 0; get() { return this.#state; } }', 'Private class member'],
    ['new RegExp(/* pattern */ "a", "guv");', 'RegExp v flag'],
    ['RegExp(pattern("a", "v"), "gd");', 'RegExp d flag'],
    [String.raw`window["RegExp"]?.(pattern, "\u0076");`, 'RegExp v flag'],
    ['new RegExp(`pattern-${join(a,b)}`, "d");', 'RegExp d flag'],
  ]) assert.deepEqual(jsViolations(source), [violation], source);
  assert.deepEqual(jsViolations(`class A { static setup() {} static get value() { return '#state'; } }
    const example = 'static { RegExp("a", "v"); }'; const pattern = /[#]/;
    RegExp(patternFactory('d', 'v'), 'gu'); RegExp('v'); custom.RegExp('a', 'v');`), []);
});

test('comments and quoted comment lookalikes do not hide code or cause false positives', () => {
  assert.deepEqual(jsViolations(`// Object.hasOwn; document.write
    /* node.insertAdjacentHTML(); xs.at(0); /a/v */
    const url = 'https://example.com/document.write'; const text = \`outerHTML // .at()\`;
    const re = /https?:\\/\\/example.com\\/innerHTML/; const p = '/*'; x.at(1);`), ['.at()']);
  assert.deepEqual(cssViolations('/* :has(.x) & color-mix() backdrop-filter: blur() */ .x::after { content: "/* & :has(.y) */"; }'), []);
  assert.deepEqual(htmlViolations('<!-- <feGaussianBlur/><script>document.write(x)</script> -->' +
    '<p title="<feGaussianBlur/>">Demo</p>'), []);
});
