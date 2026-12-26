// Shared apply step for the vela-patches/*.mjs modules.
// For each named [from, to, expectedCount] pair, in order: count every match of `from` in the
// current text, throw on a count mismatch, then replace. A count of 1 uses
// String.prototype.replace and a count above 1 uses replaceAll, so `$` patterns in `to`
// behave exactly as they did in the inline build.mjs chain.
export function applyPairs(module, pairs, names, src) {
  let out = src;
  for (const name of names) {
    const pair = pairs[name];
    if (!pair) throw new Error(`vela-patches/${module}: unknown pair ${name}`);
    const [from, to, expected] = pair;
    if (typeof from !== 'string' || from.length === 0) throw new Error(`vela-patches/${module}: ${name} has an empty from`);
    if (!Number.isInteger(expected) || expected < 1) throw new Error(`vela-patches/${module}: ${name} has an invalid expected count`);
    const matched = out.split(from).length - 1;
    if (matched !== expected) throw new Error(`vela-patches/${module}: ${name} matched ${matched}, expected ${expected}`);
    out = expected === 1 ? out.replace(from, to) : out.replaceAll(from, to);
  }
  return out;
}
