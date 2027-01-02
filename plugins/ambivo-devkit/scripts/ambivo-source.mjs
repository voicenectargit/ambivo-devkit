// Copyright (c) 2026 Ambivo, Inc. Licensed under the Ambivo Developer Kit License. See LICENSE.
// Where the comments and strings are in an app's source, for the fixed checks. No parser: the checks run
// before any package is installed. ambivo-check.mjs and devstudio/web/about.mjs carry the same scan.

// A "/" after one of these starts a regular expression, not a division.
const BEFORE_REGEX = /(?:^|[(,=:[!&|?{};+\-*%<>~^}]|\b(?:return|typeof|case|in|of|delete|void|throw|new|yield|await))\s*$/;

/**
 * [{start, end, type}] of the comments ('comment') and string literals ('string') in a file.
 * kind: 'code' (TypeScript, JavaScript), 'html' (also svg), 'css' or 'scss'.
 */
export function spans(text, kind = 'code') {
  const out = [];
  const add = (start, end, type) => out.push({ start, end, type });
  if (kind === 'html') {
    for (const m of text.matchAll(/<!--[\s\S]*?(?:-->|$)/g)) add(m.index, m.index + m[0].length, 'comment');
    return out;
  }
  const templates = [];   // open braces inside each ${ } of a template literal
  let i = 0, code = '';
  const template = (from) => {
    let j = from;
    for (; j < text.length; j++) {
      if (text[j] === '\\') j++;
      else if (text[j] === '`') { add(from, j, 'string'); return j + 1; }
      else if (text[j] === '$' && text[j + 1] === '{') { add(from, j, 'string'); templates.push(0); return j + 2; }
    }
    add(from, text.length, 'string');
    return text.length;
  };
  while (i < text.length) {
    const c = text[i], d = text[i + 1];
    if (c === '/' && d === '*') {
      const e = text.indexOf('*/', i + 2);
      const end = e < 0 ? text.length : e + 2;
      add(i, end, 'comment'); i = end; code += ' ';
    } else if (c === '/' && d === '/' && kind !== 'css' && !(kind === 'scss' && /[(:]\s*$/.test(code))) {
      const e = text.indexOf('\n', i);
      const end = e < 0 ? text.length : e;
      add(i, end, 'comment'); i = end;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      add(i + 1, Math.min(j, text.length), 'string'); i = j + 1; code = 'x';
    } else if (c === '`' && kind === 'code') {
      i = template(i + 1); code = templates.length ? '(' : 'x';
    } else if (c === '/' && kind === 'code' && BEFORE_REGEX.test(code) && !/(\+\+|--)\s*$/.test(code)) {
      let j = i + 1, set = false;
      for (; j < text.length && text[j] !== '\n'; j++) {
        if (text[j] === '\\') j++;
        else if (text[j] === '[') set = true;
        else if (text[j] === ']') set = false;
        else if (text[j] === '/' && !set) break;
      }
      if (text[j] === '/') { add(i + 1, j, 'string'); i = j + 1; code = 'x'; } else { code += c; i++; }
    } else {
      if (templates.length && c === '{') templates[templates.length - 1]++;
      if (templates.length && c === '}') {
        if (templates[templates.length - 1] === 0) { templates.pop(); i = template(i + 1); code = templates.length ? '(' : 'x'; continue; }
        templates[templates.length - 1]--;
      }
      code = (code + c).slice(-40); i++;
    }
  }
  return out;
}

export const kindOf = (path) => (/\.(html?|svg)$/i.test(path) ? 'html' : /\.(scss|sass|less)$/i.test(path) ? 'scss' : /\.css$/i.test(path) ? 'css' : 'code');

/** The text with each span of these types turned into spaces. Positions and line numbers stay. */
export function blank(text, kind = 'code', types = ['comment']) {
  const chars = text.split('');
  for (const s of spans(text, kind)) {
    if (!types.includes(s.type)) continue;
    for (let i = s.start; i < s.end; i++) if (chars[i] !== '\n') chars[i] = ' ';
  }
  return chars.join('');
}
