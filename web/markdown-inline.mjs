// This is a prose projection, not a Markdown document renderer. Links lose their destination.
// Strip block markers and the status bridge's decorative tool prefixes only at line starts.
const linePrefix = /^(?:[\t ]*(?:(?:#{1,6}|>|[-*]|\d+\.)[\t ]+|(?:🧪|🐚|📖|✍|🔎|🔍|🧭|🚀|📡|📋|✅|📐|🔧|🛠)[\uFE0E\uFE0F]?[\u{1F3FB}-\u{1F3FF}]?(?![\u200D\uFE0E\uFE0F\u{1F3FB}-\u{1F3FF}])(?=$|[\t ]|[^\x00-\x7F])[\t ]*))+/gmu;
const mathSymbols = new Map([['le', '≤'], ['ge', '≥'], ['times', '×'], ['dots', '…'], ['to', '→'], ['neq', '≠']]);
const scriptLetters = Array.from('𝒜ℬ𝒞𝒟ℰℱ𝒢ℋℐ𝒥𝒦ℒℳ𝒩𝒪𝒫𝒬ℛ𝒮𝒯𝒰𝒱𝒲𝒳𝒴𝒵');
const mathCommand = String.raw`\\(?:(${[...mathSymbols.keys()].join('|')})(?![A-Za-z])|(text|mathcal)\{([^{}$\r\n]*)\})`;
const projectMath = new RegExp(mathCommand, 'g');
// Require a recognized LaTeX command. A number immediately after the opener
// must be followed by a math operator or command, not ordinary price prose.
const mathBody = '[^$`\\r\\n]';
const inlineMath = String.raw`(?<![\\$])\$(?!\s)(?:(?!\d)|(?=\d+(?:[.,]\d+)*[\t ]*(?:[=+*/^<>-]|\\)))` +
  String.raw`(?=${mathBody}*?${mathCommand})(?<math>${mathBody}+)(?<!\s)\$(?![\d$])`;
const syntax = new RegExp(/`([^`\r\n]+)`|\[([^\[\]\r\n]+)\]\((?:[^()\s]|\([^()\s]*\))*\)|([\t ]+(?:-[\t ]+)+|[\r\n]+)/.source +
  '|' + inlineMath + '|\\*+|`+', 'g');
const openBoundary = /[\s([{<"'“‘—]/;
const cjkOpenBoundary = /[：，。、；！？（【「《]/;
const closeBoundary = /[\s.,!?;:)\]}>"'”’…—：，。、；！？）】」》]/;
const cjkScript = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]`;
const cjkJoin = new RegExp(`(?<=${cjkScript}\\p{M}*)\\*{1,2}(?=${cjkScript})`, 'uy');
// Bracket classes and brace alternatives are opaque parts of a glob token.
const globPart = String.raw`(?:[\w\p{L}\p{N}\p{M}?-]|\[[^\]\s]+\]|\{[^{}\s]+\})`;
const filenameTail = new RegExp(`(?:${globPart}|[.*])*\\.${globPart}+`, 'uy');
const pathTail = new RegExp(`(?:${globPart}|[.*\\/\\\\])*`, 'uy');
const leafExtension = new RegExp(`[^/\\\\]\\.${globPart}+$`, 'u');
const extensionStart = new RegExp(`\\.${globPart}`, 'u');
const terminalMarker = /(\*{1,2})[.?]*$/;
const pathSeparator = /[/\\]/;
const pathStart = /[./\\]/;

function globTailEnd(pattern, text, start) {
  pattern.lastIndex = start;
  return pattern.test(text) ? pattern.lastIndex : start;
}

function canClose(text, at, stop) {
  const after = text[stop];
  return at > 0 && !/[\s*/\\]/.test(text[at - 1]) && (!after || closeBoundary.test(after)) &&
    !/^\.\w/.test(text.slice(stop, stop + 2));
}

function canOpen(text, at, stop) {
  const before = text[at - 1];
  const after = text[stop];
  if (!after || /\s/.test(after)) return false;
  if (!before || openBoundary.test(before) || cjkOpenBoundary.test(before)) return true;
  // A decomposed CJK letter still delimits emphasis without spaces.
  cjkJoin.lastIndex = at;
  return cjkJoin.test(text);
}

function filenameGlobEnd(text, before, marker, start) {
  if (marker === '*') return globTailEnd(filenameTail, text, start);
  // CJK punctuation can introduce a bare glob. Require another wildcard
  // in the name so a clipped strong marker before a plain filename still disappears.
  if (marker === '**' && cjkOpenBoundary.test(before)) {
    const end = globTailEnd(filenameTail, text, start);
    if (/[*?]|\[[^\]\s]+\]|\{[^{}\s]+\}/.test(text.slice(start, end))) return end;
  }
  return start;
}

function hasUnpairedCloser(text, start) {
  const suffix = new RegExp(syntax);
  suffix.lastIndex = start;
  let globEnd = start;
  const stack = ['*'];
  for (const { 0: raw, index: at } of text.matchAll(suffix)) {
    if (at < globEnd || !/^\*+$/.test(raw)) continue;
    const stop = at + raw.length;
    const before = text[at - 1] ?? '';
    let marker = raw;
    let pos = at;
    const path = pathSeparator.test(before);
    if (path) {
      globEnd = globTailEnd(pathTail, text, stop);
      const terminal = terminalMarker.exec(text.slice(stop, globEnd));
      if (!terminal) continue;
      marker = terminal[1];
      pos = stop + terminal.index;
      // A single path-end star inside strong emphasis stays literal.
      if (marker === '*' && (stack[stack.length - 1] !== '*' || !leafExtension.test(text.slice(at, pos)))) continue;
    } else if (raw !== '*' && raw !== '**') continue;

    const idx = stack.lastIndexOf(marker);
    if (idx >= 0 && canClose(text, pos, pos + marker.length)) {
      if (idx === 0) return true;
      stack.splice(idx);
    } else if (!path && !pathStart.test(text[stop]) && canOpen(text, at, stop)) {
      const filenameEnd = filenameGlobEnd(text, before, raw, stop);
      if (filenameEnd > stop) {
        globEnd = filenameEnd;
        if (idx > 0) continue; // A literal filename glob does not replace a local opener.
      }
      if (idx > 0) stack.splice(idx, 1);
      stack.push(raw);
    }
  }
  return false;
}

function inlineParts(input) {
  const text = String(input ?? '').trim().replace(linePrefix, '');
  const parts = [];
  const openers = [];
  let globEnd = 0;
  const truncated = text.endsWith('…');
  const end = text.length - Number(truncated);
  let cursor = 0;
  const closingOpener = (at, marker) => canClose(text, at, at + marker.length)
    ? openers.findIndex((entry) => entry.marker === marker) : -1;
  for (const match of text.matchAll(syntax)) {
    const [raw, code, label, separator] = match;
    const at = match.index;
    if (at < globEnd) continue;
    if (at > cursor) parts.push({ text: text.slice(cursor, at) });
    cursor = at + raw.length;
    if (code !== undefined) parts.push({ tag: 'code', text: code });
    else if (label !== undefined) parts.push({ text: label });
    else if (separator) parts.push({ text: ' ' });
    else if (match.groups.math !== undefined) {
      const projected = match.groups.math.replace(projectMath, (_, operator, wrapper, body) => {
        if (operator) return mathSymbols.get(operator);
        return wrapper === 'mathcal' ? body.replace(/[A-Z]/g, (letter) => scriptLetters[letter.charCodeAt(0) - 65]) : body;
      });
      parts.push({ text: projected });
    } else if (/^[*`]+$/.test(raw)) {
      const before = text[at - 1] ?? '';
      const after = text[cursor] ?? '';
      const em = raw === '*' || raw === '**';
      if (raw[0] === '*' && pathSeparator.test(before)) {
        globEnd = globTailEnd(pathTail, text, cursor);
        // Preserve terminal single-star wildcards on leaves without an extension.
        if (openers.length) {
          const terminal = terminalMarker.exec(text.slice(cursor, globEnd));
          if (terminal) {
            const pos = cursor + terminal.index;
            const marker = terminal[1];
            if (closingOpener(pos, marker) >= 0 && (marker === '**' ||
              (leafExtension.test(text.slice(at, pos)) && !hasUnpairedCloser(text, globEnd)))) globEnd = pos;
          }
        }
        parts.push({ text: raw });
        continue;
      }
      const i = em ? closingOpener(at, raw) : -1;
      if (i >= 0) {
        const [{ part }] = openers.splice(i); // Do not cross an unclosed inner marker.
        part.tag = raw === '**' ? 'strong' : 'em';
        part.text = '';
        parts.push({ close: true, text: '' });
      } else {
        const opensPath = em && pathStart.test(after);
        const leading = !parts.length && !opensPath;
        const token = cursor >= end && em ? /\S+$/.exec(text.slice(0, cursor))?.[0] ?? '' : '';
        const stem = token.slice(0, -1);
        const plainStem = stem.replace(/\[[^\]\s]+\]|\{[^{}\s]+\}/g, 'x');
        const trailing = cursor >= end && !(em && (before === '.' || pathSeparator.test(token) ||
          (raw === '*' && (/(?:^|[^*])\*(?!\*)/.test(plainStem) || stem !== plainStem) && extensionStart.test(plainStem))));
        const opening = !opensPath && canOpen(text, at, cursor);
        // Only the initial marker can open emphasis; stars inside the filename
        // are literal. A later closing marker can still pair with the opener.
        const filenameEnd = opening || !before ? filenameGlobEnd(text, before, raw, cursor) : cursor;
        const preserveGlob = filenameEnd > cursor;
        if (preserveGlob) globEnd = filenameEnd;
        // A plain filename can be clipped at the preview edge without an ellipsis.
        const clipped = leading || trailing || (opening && (truncated ||
          (!preserveGlob && raw === '**' && cjkOpenBoundary.test(before) && globTailEnd(filenameTail, text, cursor) === end)));
        const part = { text: (em || raw === '`') && clipped && !preserveGlob ? '' : raw };
        parts.push(part);
        if (em && opening) {
          const previous = openers.findIndex((entry) => entry.marker === raw);
          // A literal filename glob must not replace an outer emphasis opener.
          if (previous < 0 || !preserveGlob) {
            if (previous >= 0) openers.splice(previous, 1);
            openers.push({ marker: raw, part });
          }
        }
      }
    }
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor) });
  return parts;
}

export function stripMarkdown(text) {
  return inlineParts(text).map((part) => part.text).join('').trim();
}

export function renderMarkdownInline(text) {
  const fragment = document.createDocumentFragment();
  const parents = [fragment];
  for (const part of inlineParts(text)) {
    const parent = parents[parents.length - 1];
    if (part.close) parents.pop();
    else if (part.tag) {
      const node = document.createElement(part.tag);
      if (part.tag === 'code') {
        node.className = 'md-code';
        node.append(document.createTextNode(part.text));
      } else parents.push(node);
      parent.append(node);
    } else if (part.text) parent.append(document.createTextNode(part.text));
  }
  return fragment;
}
