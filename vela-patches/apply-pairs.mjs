// Shared apply step for the vela-patches/*.mjs modules (replay.mjs, series-guard.mjs,
// sync-source.mjs all route their apply(src) through here, so their guards behave the same).
// For each named [from, to, expectedCount] pair, in order: count every match of `from` in the
// current text, throw on a count mismatch, then replace. A count of 1 uses
// String.prototype.replace and a count above 1 uses replaceAll, so `$` patterns in `to`
// behave exactly as they did in the inline build.mjs chain.
// Every error reads `vela-patches/<module>: <pair> ...` and names the expected and actual counts.
// Errors never include the chunk text or the pair's from/to text.
export function applyPairs(module, pairs, names, src) {
  if (typeof src !== 'string') throw new Error(`vela-patches/${module}: source is ${src === null ? 'null' : typeof src}, expected a string`);
  let out = src;
  for (const name of names) {
    const pair = Object.prototype.hasOwnProperty.call(pairs, name) ? pairs[name] : undefined;
    if (!pair) throw new Error(`vela-patches/${module}: unknown pair ${name}`);
    const [from, to, expected] = pair;
    if (typeof from !== 'string' || from.length === 0) throw new Error(`vela-patches/${module}: ${name} has an empty from`);
    if (typeof to !== 'string') throw new Error(`vela-patches/${module}: ${name} has a non-string to`);
    if (!Number.isInteger(expected) || expected < 1) throw new Error(`vela-patches/${module}: ${name} has an invalid expected count ${String(expected)}`);
    const matched = out.split(from).length - 1;
    if (matched !== expected) throw new Error(`vela-patches/${module}: ${name} matched ${matched}, expected ${expected}`);
    out = expected === 1 ? out.replace(from, to) : out.replaceAll(from, to);
  }
  return out;
}
