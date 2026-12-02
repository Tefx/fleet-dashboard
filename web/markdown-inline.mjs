// This is a prose projection, not a Markdown document renderer. Links lose their destination.
// Each variable-length branch consumes a run or stops at its next delimiter.
// In particular, an invalid link cannot retry its destination from a nested '['.
const closeBoundary = /[\s.,!?;:)\]>}"'”’…—：，。、；！？）】」》]/;
const token = new RegExp([
  /(?<prefix>^(?:[\t ]*(?:#{1,6}|>|[-*]|\d+\.)[\t ]+)+)/.source,
  /(?<!`)`(?<code>[^`\r\n]+)`(?!`)/.source,
  /\[(?<label>[^\[\]\r\n]+)\]\((?:[^()[\]\s]|\([^()[\]\s]*\))*\)/.source,
  // Require an operator after a number or coefficient term so prices don't swallow later tokens.
  /(?<![\\$])(?:\$\$[^$\r\n]+\$\$|\$(?:(?![\s\d$])|(?=\d+(?:[.,]\d+)*(?:[\p{L}\p{N}_^\\{}])*[\t ]*[=+*/^<>\\-]))(?:[^$\r\n]*[^\s$])?\$)/u.source +
    `(?=(?:\\*{1,2})?(?:$|${closeBoundary.source}))`,
  /(?<line>[\r\n]+)|(?<space>[^\S\r\n]+(?:-[\t ]+)*)/.source,
  /(?<marker>\*+)|(?<path>[/\\[\]{}])/.source,
].join('|'), 'gmu');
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

  for (const { 0: raw, index: at, groups } of text.matchAll(token)) {
    const { prefix, code, label, line, space, marker, path } = groups;
    const end = at + raw.length;
    if (prefix || line) {
      openers.length = 0;
      pathWord = false;
      emit(at, end, line ? { text: ' ' } : null);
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
      if (!pathWord && opener >= 0 && before && !/\s/.test(before) &&
          (!after || closeBoundary.test(after)) &&
          (after !== '.' || !text[end + 1] || closeBoundary.test(text[end + 1]))) {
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
    // Dollar spans need no projection: leaving them in the pending text keeps them literal.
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
