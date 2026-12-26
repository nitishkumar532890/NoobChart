// A small JSX reader and fake element tree for tests that check rendered markup without bundling
// TSX. Shared by p0-preserve.test.mjs (Property 16 markup) and symbol-icons.test.mjs (task 16.5).
// It reads opening tags and direct element children from the source text; `{…}` children are
// opaque, components render as the root tag given in `componentRoots` (else `x-<name>`).

// Index just past the `}` matching the `{` at `i`; strings and template literals (with `${}`) skipped.
export function jsxSkipExpr(src, i) {
  let depth = 0;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (ch === "'" || ch === '"') {
      for (i++; i < src.length && src[i] !== ch; i++) if (src[i] === '\\') i++;
      continue;
    }
    if (ch === '`') {
      for (i++; i < src.length && src[i] !== '`'; i++) {
        if (src[i] === '\\') i++;
        else if (src[i] === '$' && src[i + 1] === '{') i = jsxSkipExpr(src, i + 1) - 1;
      }
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return i + 1;
  }
  throw new Error(`unbalanced { at ${i}`);
}
// One JSX opening tag at `start`: { start, end, name, attrs: Map(name -> raw value), selfClosing }.
export function jsxReadTag(src, start) {
  const m = /^<([A-Za-z][\w.]*)/.exec(src.slice(start, start + 80));
  if (!m) throw new Error(`no JSX tag at ${start}`);
  const attrs = new Map();
  let i = start + m[0].length;
  for (;;) {
    while (/\s/.test(src[i])) i++;
    if (src.startsWith('/>', i)) return { start, end: i + 2, name: m[1], attrs, selfClosing: true };
    if (src[i] === '>') return { start, end: i + 1, name: m[1], attrs, selfClosing: false };
    if (src[i] === '{') { i = jsxSkipExpr(src, i); continue; } // spread props
    const a = /^[\w:.-]+/.exec(src.slice(i, i + 80));
    if (!a) throw new Error(`bad JSX attribute at ${i}: ${src.slice(i, i + 30)}`);
    i += a[0].length;
    let value = true;
    if (src[i] === '=') {
      i++;
      const v0 = i;
      if (src[i] === '{') i = jsxSkipExpr(src, i);
      else {
        const q = src[i];
        for (i++; src[i] !== q; i++);
        i++;
      }
      value = src.slice(v0, i);
    }
    attrs.set(a[0], value);
  }
}
// Direct element children of the element opened at `start`. `{…}` children are opaque.
export function jsxChildren(src, start) {
  const open = jsxReadTag(src, start);
  if (open.selfClosing) return [];
  const kids = [];
  let depth = 0;
  for (let i = open.end; i < src.length;) {
    if (src[i] === '{') { i = jsxSkipExpr(src, i); continue; }
    if (src.startsWith('</', i)) {
      if (depth === 0) return kids;
      depth--;
      i = src.indexOf('>', i) + 1;
      continue;
    }
    if (src[i] === '<' && /[A-Za-z]/.test(src[i + 1] || '')) {
      const t = jsxReadTag(src, i);
      if (depth === 0) kids.push(t);
      if (!t.selfClosing) depth++;
      i = t.end;
      continue;
    }
    i++;
  }
  throw new Error(`unclosed <${open.name}> at ${start}`);
}
// The DOM element a JSX tag renders at its root: intrinsic tags as written, components listed in
// `componentRoots` as their verified root tag, any other component as an opaque custom element.
export function fakeElement(src, tag, componentRoots, parent = null) {
  const intrinsic = /^[a-z]/.test(tag.name);
  const el = {
    tagName: intrinsic ? tag.name : componentRoots[tag.name] ?? `x-${tag.name.toLowerCase()}`,
    component: intrinsic ? null : tag.name,
    attrs: tag.attrs,
    parent,
    children: [],
  };
  if (intrinsic) el.children = jsxChildren(src, tag.start).map(k => fakeElement(src, k, componentRoots, el));
  return el;
}
export const fakePrevSibling = el => {
  const sibs = el.parent?.children ?? [];
  return sibs[sibs.indexOf(el) - 1] ?? null;
};
// querySelector for the one selector shape symbol-icons.js uses: `tag[attr] + tag`.
export function fakeQuerySelector(root, selector) {
  const m = /^\s*([a-z]+)\[([\w-]+)\]\s*\+\s*([a-z]+)\s*$/.exec(selector);
  if (!m) throw new Error(`fakeQuerySelector: unsupported selector ${JSON.stringify(selector)}`);
  const [, prevTag, prevAttr, tagName] = m;
  const walk = el => {
    for (const k of el.children) {
      const prev = fakePrevSibling(k);
      if (k.tagName === tagName && prev?.tagName === prevTag && prev.attrs.has(prevAttr)) return k;
      const hit = walk(k);
      if (hit) return hit;
    }
    return null;
  };
  return walk(root);
}
