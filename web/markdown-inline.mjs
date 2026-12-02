// This is a prose projection, not a Markdown document renderer. Links lose their destination.
// Each variable-length branch consumes a run or stops at its next delimiter.
// In particular, an invalid link cannot retry its destination from a nested '['.
const closeBoundary = /[\s.,!?;:)\]>}"'”’…—：，。、；！？）】」》]/;
const token = new RegExp([
  /(?<prefix>^(?:[\t ]*(?:#{1,6}|>|[-*]|\d+\.)[\t ]+)+)/.source,
  /(?<!`)`(?<code>[^`\r\n]+)`(?!`)/.source,
  /\[(?<label>[^\[\]\r\n]+)\]\((?:[^()[\]\s]|\([^()[\]\s]*\))*\)/.source,
  /(?<dollar>\$+)/.source,
  /(?<line>[\r\n]+)|(?<space>[^\S\r\n]+(?:-[\t ]+)*)/.source,
  /(?<marker>\*+)|(?<path>[/\\[\]{}])/.source,
].join('|'), 'gmu');
// A numeric head needs an operator. Digits and the start of a coefficient are disjoint.
const numMathHead = /\d+(?:[.,]\d+)*(?:[\p{L}\p{No}_^\\{}][\p{L}\p{N}_^\\{}]*)?[\t ]*[=+*/^<>\\-]/uy;
const mathBody = /[^$\r\n]*/uy;
const mathClosePrefix = /[([{“‘（【「《]/;
const openBoundary = /[\s(<"'“‘—：，。、；！？（【「《]/;
const pathStart = /[./\\[\]{}]/;
const cjkLetter = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]`;
const cjkJoin = new RegExp(`(?<=${cjkLetter}\\p{M}*)\\*{1,2}(?=${cjkLetter})`, 'uy');

function inlineParts(input) {
  const text = String(input ?? '').trim();
  const parts = [];
  const openers = []; // At most one opener per marker width.
  let cursor = 0;
  let pathWord = false;
  const emit = (at, end, part) => {
    if (at > cursor) parts.push({ text: text.slice(cursor, at) });
    if (part) parts.push(part);
    cursor = end;
  };

  const markerCloseBoundary = (at) => {
    const after = text[at];
    return !after || (closeBoundary.test(after) &&
      (after !== '.' || !text[at + 1] || closeBoundary.test(text[at + 1])));
  };
  const findMathEnd = (at, width) => {
    if (width > 2 || text[at - 1] === '\\') return -1;
    const start = at + width;
    const first = text[start];
    if (!first || (width === 1 && /\s/.test(first))) return -1;
    if (width === 1 && /\d/.test(first)) {
      numMathHead.lastIndex = start;
      if (!numMathHead.test(text)) return -1;
    }

    // Only the next dollar run on this line can close. Even on failure,
    // neither sticky scan crosses the gap to the next candidate opener.
    mathBody.lastIndex = start;
    mathBody.test(text);
    const close = mathBody.lastIndex;
    const end = close + width;
    const before = text[close - 1];
    if (close === start || text[close] !== '$' || (width === 2 && text[close + 1] !== '$') ||
        text[end] === '$' || /\s/.test(before) || before === '\\') return -1;

    // A sole punctuation operand (e.g. $[$) is not an opening context.
    if (close > start + 1) {
      if (mathClosePrefix.test(before)) return -1;
      if (before === '"' || before === "'") {
        const beforeQuote = text[close - 2];
        if (!beforeQuote || openBoundary.test(beforeQuote) || mathClosePrefix.test(beforeQuote)) {
          // Scan only this dollar gap. Consuming escape pairs leaves quotes after even backslash runs visible.
          let odd = false;
          for (let i = start; i < close; i++) {
            const char = text[i];
            if (char === '\\') i++;
            else if (char === before) odd = !odd;
          }
          if (odd) return -1;
        }
      }
    }

    const after = text[end];
    if (!after || closeBoundary.test(after)) return end;
    if (after !== '*' || pathWord) return -1;
    const stars = text[end + 1] === '*' ? 2 : 1;
    return markerCloseBoundary(end + stars) && openers.some((opener) => opener.width === stars) ? end : -1;
  };

  token.lastIndex = 0;
  let match;
  while ((match = token.exec(text)) !== null) {
    const { 0: raw, index: at, groups } = match;
    const { prefix, code, label, dollar, line, space, marker, path } = groups;
    const end = at + raw.length;
    if (prefix || line) {
      openers.length = 0;
      pathWord = false;
      emit(at, end, line ? { text: ' ' } : null);
    } else if (dollar) {
      // Keep the span in pending literal text and skip all its interior tokens.
      const mathEnd = findMathEnd(at, raw.length);
      if (mathEnd !== -1) token.lastIndex = mathEnd;
    } else if (space) {
      pathWord = false;
      if (space.includes('-')) emit(at, end, { text: ' ' });
    } else if (code !== undefined) emit(at, end, { tag: 'code', text: code });
    else if (label !== undefined && !pathWord) emit(at, end, { text: label });
    else if (path || label !== undefined) {
      // Don't style a path/glob, or use any of its stars to close earlier prose.
      openers.length = 0;
      pathWord = true;
    } else if (marker) {
      const before = text[at - 1];
      const after = text[end];
      const opener = openers.findIndex(({ width }) => width === marker.length);
      if (!pathWord && opener >= 0 && before && !/\s/.test(before) && markerCloseBoundary(end)) {
        const [{ part }] = openers.splice(opener);
        part.tag = marker === '**' ? 'strong' : 'em';
        part.text = '';
        emit(at, end, { close: true, text: '' });
      } else {
        cjkJoin.lastIndex = at;
        if (!pathWord && marker.length <= 2 && after && !/\s/.test(after) && !pathStart.test(after) &&
            (!before || openBoundary.test(before) || cjkJoin.test(text))) {
          if (opener >= 0) openers.splice(opener);
          const part = { text: marker };
          openers.push({ width: marker.length, part });
          emit(at, end, part);
        } else if (before && !/\s/.test(before)) openers.length = 0;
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
        node.textContent = part.text;
      } else parents.push(node);
      parent.append(node);
    } else if (part.text) parent.append(document.createTextNode(part.text));
  }
  return fragment;
}
