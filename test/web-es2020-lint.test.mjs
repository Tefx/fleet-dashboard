import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';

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
        tokens.push({ kind: 'punct', value: '`' });
        i++;
        while (i < source.length) {
          if (source[i] === '\\') i += 2;
          else if (source[i] === '`') { i++; break; }
          else if (source[i] === '$' && source[i + 1] === '{') { i += 2; scan(true); }
          else i++;
        }
        tokens.push({ kind: 'punct', value: '`' });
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

function jsViolations(source) {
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
    if (kind === 'regex') {
      for (const flag of ['d', 'v']) if (value.includes(flag)) violations.add(`RegExp ${flag} flag`);
    }
    if (kind === 'word' && /^\d[\da-fbox]*_[\da-f]/i.test(value)) violations.add('Numeric separator');
    if (kind === 'string' && value.toLowerCase() === 'fegaussianblur' &&
      ((dot === '(' && tokens[i - 2]?.value === 'createElement') ||
       (dot === ',' && tokens[i - 4]?.value === 'createElementNS'))) violations.add('SVG feGaussianBlur');
    if (kind === 'punct' && ['??=', '||=', '&&='].includes(value)) violations.add(value);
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

function htmlViolations(source) {
  const violations = [];
  const tags = /<!--[\s\S]*?-->|<(script|style)\b(?:"[^"]*"|'[^']*'|[^'">])*?>([\s\S]*?)<\/\1\s*>|<([a-z][\w:-]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
  const attributes = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  for (const [, raw, value, tag, attrs] of source.matchAll(tags)) {
    if (raw) violations.push(...(raw.toLowerCase() === 'style' ? cssViolations(value) : jsViolations(value)));
    if (tag?.toLowerCase() === 'fegaussianblur') violations.push('SVG feGaussianBlur');
    for (const [, attr, double, single, bare] of (attrs ?? '').matchAll(attributes)) {
      const name = attr.toLowerCase();
      const content = double ?? single ?? bare;
      if (name === 'style') violations.push(...cssViolations(content));
      if (name.startsWith('on')) violations.push(...jsViolations(content));
    }
  }
  return violations;
}

test('every zero-build web asset passes the ES2020 / TV compatibility policy', async () => {
  const web = new URL('../web/', import.meta.url);
  const names = (await readdir(web)).sort();
  const required = ['app.mjs', 'canvas-widgets.mjs', 'cito-graph.mjs', 'focus-controller.mjs', 'index.html', 'styles.css'];
  const canonical = new Set([...required, 'icons.mjs', 'markdown-inline.mjs']);
  assert.deepEqual(required.filter((name) => !names.includes(name)), [], 'missing baseline web assets');
  assert.deepEqual(names.filter((name) => !canonical.has(name)), [], 'unexpected web assets');
  for (const name of names) {
    const source = await readFile(new URL(name, web), 'utf8');
    const check = name.endsWith('.mjs') ? jsViolations : name.endsWith('.css') ? cssViolations : htmlViolations;
    assert.deepEqual(check(source), [], name);
    if (name === 'styles.css') {
      for (const property of ['height', 'min-height']) {
        assert.match(source, new RegExp(`(?:^|[;{])\\s*${property}:\\s*100vh;\\s*${property}:\\s*100dvh;`));
      }
      const dim = /:root\.gallery-dim\s*\{([^{}]+)\}/.exec(source);
      assert.ok(dim, 'gallery dimming swaps palette tokens');
      assert.doesNotMatch(dim[1], /(?:^|;)\s*opacity\s*:/i);
    }
  }
  const persona = '../src/core/persona.mjs'; // Served as /api/persona.mjs.
  assert.deepEqual(jsViolations(await readFile(new URL(persona, import.meta.url), 'utf8')), [], persona);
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

test('TV policy rejects shadows and post-ES2020 array and regex features', () => {
  assert.deepEqual(cssViolations('.meter { box-shadow: 0 0 8px red; }'), ['CSS shadow']);
  assert.deepEqual(cssViolations('.headline { text-shadow: 0 0 2px red; }'), ['CSS shadow']);
  assert.deepEqual(jsViolations('xs.findLast(Boolean); xs.findLastIndex(Boolean); "a".replaceAll("a", "b"); /a/d.test(x);'),
    ['.findLast()', '.findLastIndex()', '.replaceAll()', 'RegExp d flag']);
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
