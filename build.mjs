import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';

const LOCKED_SCROLL_PHYSICS_SHA256 = '309c350cc994d87a3fe600c8e83a76e496a9f705b5a8802024b7b8c31aff80e6';
const actualScrollHash = createHash('sha256').update(await readFile('chart/scroll-physics.js')).digest('hex');
if (actualScrollHash !== LOCKED_SCROLL_PHYSICS_SHA256) {
  throw new Error(`LOCKED: chart/scroll-physics.js was modified (${actualScrollHash}). Restore the locked scroll & zoom physics before building.`);
}

await rm('public', { recursive: true, force: true });
await mkdir('public', { recursive: true });

const stamp = Date.now();
const patchHtml = (html) => html
  .replace(/\/(home|market-chart|workspace-ui|markets-page|auth-page|auth-callback|home-ui|chart-ui|markets-ui|auth-ui)\.js(\?[^"']*)?/g, `/$1.js?v=${stamp}`)
  .replace(/\/(account-menu|account-page|chart-polish|google-popup|signup-otp|workspace-cloud)\.mjs(\?[^"']*)?/g, `/$1.mjs?v=${stamp}`)
  .replace(/\/(home|chart-workspace|workspace-ui|design-tokens|brand-motion|account-menu|chart-polish|auth-layout|shadcn)\.css(\?[^"']*)?/g, `/$1.css?v=${stamp}`);

const patchMjs = (code) => code
  .replace(/(['"])(?:\.\.?\/|\/)?(account-menu|account-page|chart-polish|google-popup|signup-otp|workspace-cloud)\.mjs(\?[^'"]*)?\1/g, `$1/$2.mjs?v=${stamp}$1`)
  .replace(/(['"])(?:\.\.?\/|\/)?(auth-page)\.js(\?[^'"]*)?\1/g, `$1/$2.js?v=${stamp}$1`);

const sharedMjsPlugin = {
  name: 'shared-mjs-external',
  setup(buildApi) {
    buildApi.onResolve({ filter: /^(?:\.\.?\/|\/)?(workspace-cloud|account-menu|chart-polish|google-popup|signup-otp)\.mjs(\?.*)?$/ }, (args) => {
      const name = args.path.split('/').pop().split('?')[0];
      return { path: `/${name}?v=${stamp}`, external: true };
    });
    buildApi.onLoad({ filter: /@luxalgo\/vela\/dist\/chunk-HOHWIPZ6\.js$/ }, async (args) => {
      let src = await readFile(args.path, 'utf8');
      const tvVisCode = `
var TV_VISIBILITY_UNITS = [
  { key: "seconds", label: "Seconds", minBound: 1, maxBound: 59 },
  { key: "minutes", label: "Minutes", minBound: 1, maxBound: 59 },
  { key: "hours", label: "Hours", minBound: 1, maxBound: 24 },
  { key: "days", label: "Days", minBound: 1, maxBound: 366 },
  { key: "weeks", label: "Weeks", minBound: 1, maxBound: 52 },
  { key: "months", label: "Months", minBound: 1, maxBound: 12 }
];
function defaultTvVisibility() {
  return {
    ticks: true,
    seconds: { enabled: true, min: 1, max: 59 },
    minutes: { enabled: true, min: 1, max: 59 },
    hours: { enabled: true, min: 1, max: 24 },
    days: { enabled: true, min: 1, max: 366 },
    weeks: { enabled: true, min: 1, max: 52 },
    months: { enabled: true, min: 1, max: 12 },
    ranges: true
  };
}
function sanitizeTvVisibility(v) {
  if (!v || typeof v !== "object") return void 0;
  const out = defaultTvVisibility();
  if (typeof v.ticks === "boolean") out.ticks = v.ticks;
  if (typeof v.ranges === "boolean") out.ranges = v.ranges;
  for (const u of TV_VISIBILITY_UNITS) {
    const raw = v[u.key];
    if (raw && typeof raw === "object") {
      const en = typeof raw.enabled === "boolean" ? raw.enabled : true;
      const rMin = Number.isFinite(Number(raw.min)) ? Math.max(u.minBound, Math.min(u.maxBound, Math.round(Number(raw.min)))) : u.minBound;
      const rMax = Number.isFinite(Number(raw.max)) ? Math.max(u.minBound, Math.min(u.maxBound, Math.round(Number(raw.max)))) : u.maxBound;
      out[u.key] = { enabled: en, min: Math.min(rMin, rMax), max: Math.max(rMin, rMax) };
    }
  }
  return out;
}
function isFullTvVisibility(v) {
  if (!v || typeof v !== "object") return true;
  if (v.ticks === false || v.ranges === false) return false;
  for (const u of TV_VISIBILITY_UNITS) {
    const cur = v[u.key];
    if (!cur || !cur.enabled || cur.min !== u.minBound || cur.max !== u.maxBound) return false;
  }
  return true;
}
function tvVisibilityFromShowOn(showOn) {
  if (!Array.isArray(showOn)) return defaultTvVisibility();
  const s = new Set(showOn);
  const out = defaultTvVisibility();
  out.ticks = s.has("s");
  out.seconds = { enabled: s.has("s"), min: 1, max: 59 };
  const has1 = s.has("1"), has5 = s.has("5"), has15 = s.has("15");
  if (has1 || has5 || has15) {
    const min = has1 ? 1 : has5 ? 5 : 15;
    const max = has15 ? 59 : has5 ? 14 : 4;
    out.minutes = { enabled: true, min, max };
  } else {
    out.minutes = { enabled: false, min: 1, max: 59 };
  }
  const has60 = s.has("60"), has240 = s.has("240");
  if (has60 || has240) {
    out.hours = { enabled: true, min: has60 ? 1 : 4, max: has240 ? 24 : 3 };
  } else {
    out.hours = { enabled: false, min: 1, max: 24 };
  }
  out.days = { enabled: s.has("D"), min: 1, max: 366 };
  out.weeks = { enabled: s.has("W"), min: 1, max: 52 };
  out.months = { enabled: s.has("M"), min: 1, max: 12 };
  out.ranges = showOn.length > 0;
  return out;
}
function shownOnTimeframe(showOn, barMs, visibility = void 0) {
  if (visibility && typeof visibility === "object") {
    const v = sanitizeTvVisibility(visibility);
    if (!v) return true;
    if (!(barMs > 0)) return v.ticks !== false;
    if (barMs < 6e4) {
      const sec = Math.max(1, Math.min(59, Math.round(barMs / 1e3)));
      return Boolean(v.seconds.enabled && sec >= v.seconds.min && sec <= v.seconds.max);
    }
    if (barMs < 36e5) {
      const mins = Math.max(1, Math.min(59, Math.round(barMs / 6e4)));
      return Boolean(v.minutes.enabled && mins >= v.minutes.min && mins <= v.minutes.max);
    }
    if (barMs < 864e5) {
      const hrs = barMs / 36e5;
      return Boolean(v.hours.enabled && hrs >= v.hours.min && hrs <= v.hours.max);
    }
    if (barMs < 7 * 864e5) {
      const days = Math.max(1, Math.min(366, Math.round(barMs / 864e5)));
      return Boolean(v.days.enabled && days >= v.days.min && days <= v.days.max);
    }
    if (barMs < 28 * 864e5) {
      const weeks = Math.max(1, Math.min(52, Math.round(barMs / (7 * 864e5))));
      return Boolean(v.weeks.enabled && weeks >= v.weeks.min && weeks <= v.weeks.max);
    }
    const months = Math.max(1, Math.min(12, Math.round(barMs / (30 * 864e5))));
    return Boolean(v.months.enabled && months >= v.months.min && months <= v.months.max);
  }
  if (!showOn) return true;
  const band = timeframeBandOf(barMs);
  return band === null || showOn.includes(band);
}`;
      src = src
        .replace('this.id = init.id ?? `dw-${_Drawing.seq += 1}`;',
          'this.id = init.id ?? (globalThis.__ncSyncGuardInstalled && globalThis.crypto?.randomUUID ? `dw-${crypto.randomUUID()}` : `dw-${_Drawing.seq += 1}`);')
        .replace('if (init.props) this.readProps(init.props);', `if (init.props) this.readProps(init.props);
    if (globalThis.__ncSyncGuardInstalled) {
      this.props = {};
      for (const key of ["ncSymbol","ncCellId","ncCreatedAt","ncUpdatedAt"])
        if (init.props?.[key] != null) this.props[key] = init.props[key];
    }`)
        .replace('props: this.writeProps(),', 'props: globalThis.__ncSyncGuardInstalled ? { ...this.writeProps(), ...this.props } : this.writeProps(),')
        .replace(
          `function shownOnTimeframe(showOn, barMs) {\n  if (!showOn) return true;\n  const band = timeframeBandOf(barMs);\n  return band === null || showOn.includes(band);\n}`,
          tvVisCode
        )
        .replace(
          `    this.showOn = sanitizeShowOn(init.showOn);`,
          `    this.showOn = sanitizeShowOn(init.showOn);\n    this.visibility = sanitizeTvVisibility(init.visibility);`
        )
        .replace(
          `      showOn: this.showOn ? [...this.showOn] : void 0`,
          `      showOn: this.showOn ? [...this.showOn] : void 0,\n      visibility: this.visibility ? JSON.parse(JSON.stringify(this.visibility)) : void 0`
        )
        .replace(
          `  const props = fresh.serialize().props;\n  if (props !== void 0) drawing.applyProps(props);\n}`,
          `  drawing.showOn = void 0;\n  drawing.visibility = void 0;\n  const props = fresh.serialize().props;\n  if (props !== void 0) drawing.applyProps(props);\n}`
        )
        .replace(
          `export { AnchoredVwap,`,
          `export { TV_VISIBILITY_UNITS, defaultTvVisibility, sanitizeTvVisibility, isFullTvVisibility, tvVisibilityFromShowOn, AnchoredVwap,`
        )
        .replace(
          `var CIRCLE_LEVELS = fibLevels([0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618]);
var FibCircles = class extends RadialFib {
  constructor() {
    super(...arguments);
    this.type = "fibcircles";
  }
  defaultLevels() {
    return CIRCLE_LEVELS;
  }
  radial(proj) {
    const c = this.anchors[0];
    const e = this.anchors[1];
    if (!c || !e) return null;
    const cy = proj.yOf(c.price, this.paneId);
    const ey = proj.yOf(e.price, this.paneId);
    if (cy == null || ey == null) return null;
    const cx = proj.xOf(c.time);
    const ex = proj.xOf(e.time);
    return { cx, cy, R0: Math.hypot(ex - cx, ey - cy), a0: 0, a1: Math.PI * 2 };
  }
};`,
          `var CIRCLE_LEVELS = fibLevels([0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236]);
var FibCircles = class extends RadialFib {
  constructor(init) {
    super(init);
    this.type = "fibcircles";
    if (this.showTrendline === void 0) this.showTrendline = true;
    if (this.fillBackground === void 0) this.fillBackground = true;
    if (this.coeffsAsPercents === void 0) this.coeffsAsPercents = false;
  }
  defaultLevels() {
    return CIRCLE_LEVELS;
  }
  pts(proj) {
    const c = this.anchors[0];
    const e = this.anchors[1];
    if (!c || !e) return null;
    const cy = proj.yOf(c.price, this.paneId);
    const ey = proj.yOf(e.price, this.paneId);
    if (cy == null || ey == null) return null;
    return { cx: proj.xOf(c.time), cy, ex: proj.xOf(e.time), ey };
  }
  radial(proj) {
    const p = this.pts(proj);
    if (!p) return null;
    return { cx: p.cx, cy: p.cy, ex: p.ex, ey: p.ey, R0: Math.hypot(p.ex - p.cx, p.ey - p.cy), a0: 0, a1: Math.PI * 2 };
  }
  boundingLines(proj) {
    if (this.showTrendline === false) return [];
    const p = this.pts(proj);
    return p ? [[p.cx, p.cy, p.ex, p.ey]] : [];
  }
  schema() {
    const base = super.schema();
    return {
      fields: [
        ...base.fields,
        { path: "showTrendline", label: "Trend line", kind: "bool", group: "line" },
        { path: "fillBackground", label: "Background", kind: "bool", group: "fill" },
        { path: "coeffsAsPercents", label: "Coeffs as percents", kind: "bool", group: "line" }
      ]
    };
  }
  writeProps() {
    return {
      ...super.writeProps(),
      ...(this.showTrendline === false ? { showTrendline: false } : {}),
      ...(this.fillBackground === false ? { fillBackground: false } : {}),
      ...(this.coeffsAsPercents === true ? { coeffsAsPercents: true } : {})
    };
  }
  readProps(props) {
    super.readProps(props);
    if (typeof props.showTrendline === "boolean") this.showTrendline = props.showTrendline;
    if (typeof props.fillBackground === "boolean") this.fillBackground = props.fillBackground;
    if (typeof props.coeffsAsPercents === "boolean") this.coeffsAsPercents = props.coeffsAsPercents;
  }
};`
        )
        .replace(
          `// src/core/drawings/types/ElliottImpulse.ts
var ElliottImpulse = class extends PatternDrawing {
  constructor() {
    super(...arguments);
    this.type = "elliottimpulse";
  }
  vertexLabels() {
    return ["1", "2", "3", "4", "5"];
  }
};

// src/core/drawings/types/ElliottCorrection.ts
var ElliottCorrection = class extends PatternDrawing {
  constructor() {
    super(...arguments);
    this.type = "elliottcorrection";
  }
  vertexLabels() {
    return ["A", "B", "C"];
  }
};`,
          `var ELLIOTT_DEGREE_OPTIONS = [
  { value: "grand_supercycle", label: "Grand Supercycle" },
  { value: "supercycle", label: "Supercycle" },
  { value: "cycle", label: "Cycle" },
  { value: "primary", label: "Primary" },
  { value: "intermediate", label: "Intermediate" },
  { value: "minor", label: "Minor" },
  { value: "minute", label: "Minute" },
  { value: "minuette", label: "Minuette" },
  { value: "subminuette", label: "Subminuette" },
  { value: "micro", label: "Micro" },
  { value: "submicro", label: "Submicro" }
];
var ELLIOTT_ROMAN_UP = { "1": "I", "2": "II", "3": "III", "4": "IV", "5": "V" };
var ELLIOTT_ROMAN_LO = { "1": "i", "2": "ii", "3": "iii", "4": "iv", "5": "v" };
function formatElliottWaveToken(raw, degree = "minor") {
  let tok = raw;
  const isNum = tok === "1" || tok === "2" || tok === "3" || tok === "4" || tok === "5";
  switch (degree) {
    case "grand_supercycle":
      tok = isNum ? ELLIOTT_ROMAN_UP[tok] : tok.toUpperCase();
      return \`[[\${tok}]]\`;
    case "supercycle":
      tok = isNum ? ELLIOTT_ROMAN_UP[tok] : tok.toUpperCase();
      return \`(\${tok})\`;
    case "cycle":
      return isNum ? ELLIOTT_ROMAN_UP[tok] : tok.toUpperCase();
    case "primary":
      return \`[\${tok.toUpperCase()}]\`;
    case "intermediate":
      return \`(\${tok.toUpperCase()})\`;
    case "minor":
      return tok.toUpperCase();
    case "minute":
      tok = isNum ? ELLIOTT_ROMAN_LO[tok] : tok.toLowerCase();
      return \`((\${tok}))\`;
    case "minuette":
      tok = isNum ? ELLIOTT_ROMAN_LO[tok] : tok.toLowerCase();
      return \`(\${tok})\`;
    case "subminuette":
      return isNum ? ELLIOTT_ROMAN_LO[tok] : tok.toLowerCase();
    case "micro":
      return \`(\${tok.toLowerCase()})\`;
    case "submicro":
      return tok.toLowerCase();
    default:
      return tok;
  }
}
var ElliottBase = class extends PatternDrawing {
  constructor(init) {
    super(init);
    if (!this.degree) this.degree = "minor";
  }
  rawTokens() {
    return ["0", "1", "2", "3", "4", "5"];
  }
  vertexLabels() {
    const tokens = this.rawTokens();
    const list = !this.degree_legacy && this.anchors.length === tokens.length - 1 ? tokens.slice(1) : tokens;
    return list.map((t9) => formatElliottWaveToken(t9, this.degree));
  }
  schema() {
    const base = super.schema();
    return {
      fields: [
        ...base.fields,
        { path: "degree", label: "Degree", kind: "select", options: ELLIOTT_DEGREE_OPTIONS, group: "line" }
      ]
    };
  }
  writeProps() {
    return { degree: this.degree ?? "minor" };
  }
  readProps(props) {
    if (typeof props.degree === "string") this.degree = props.degree;
  }
};
var ElliottImpulse = class extends ElliottBase {
  constructor(init) {
    super(init);
    this.type = "elliottimpulse";
  }
  rawTokens() {
    return ["0", "1", "2", "3", "4", "5"];
  }
};
var ElliottCorrection = class extends ElliottBase {
  constructor(init) {
    super(init);
    this.type = "elliottcorrection";
  }
  rawTokens() {
    return ["0", "A", "B", "C"];
  }
};
var ElliottTriangle = class extends ElliottBase {
  constructor(init) {
    super(init);
    this.type = "elliotttriangle";
  }
  rawTokens() {
    return ["0", "A", "B", "C", "D", "E"];
  }
};
var ElliottDoubleCombo = class extends ElliottBase {
  constructor(init) {
    super(init);
    this.type = "elliottdouble";
  }
  rawTokens() {
    return ["0", "W", "X", "Y"];
  }
};
var ElliottTripleCombo = class extends ElliottBase {
  constructor(init) {
    super(init);
    this.type = "elliotttriple";
  }
  rawTokens() {
    return ["0", "W", "X", "Y", "X", "Z"];
  }
};`
        )
        .replace(
          `var ELLIOTT_IMPULSE_ICON = svg24('<path d="M3 19 8 9 12 13 17 5 21 9"/>');
var ELLIOTT_CORRECTION_ICON = svg24('<path d="M4 7 11 16 20 9"/>');`,
          `var ELLIOTT_IMPULSE_ICON = svg24('<path d="M2 19 6 11 9.5 14.5 14.5 5 17.5 10.5 22 4"/>');
var ELLIOTT_CORRECTION_ICON = svg24('<path d="M3 16 8.5 7 14 13 21 5"/>');
var ELLIOTT_TRIANGLE_ICON = svg24('<path d="M3 17 7 6 11 15 15 8 19 13 22 10"/><path d="M7 6 22 10M3 17 19 13" opacity="0.45"/>');
var ELLIOTT_DOUBLE_ICON = svg24('<path d="M3 16 8 7 13 13 21 6"/><circle cx="21" cy="6" r="1.2" fill="currentColor" stroke="none"/>');
var ELLIOTT_TRIPLE_ICON = svg24('<path d="M2 17 6 8 10 13 14 6 18 12 22 5"/>');`
        )
        .replace(
          `registerDrawingType({
  type: "elliottcorrection",
  group: "patterns",
  label: msg("drawing.elliottcorrection.label", "Elliott Correction Wave (ABC)"),
  icon: ELLIOTT_CORRECTION_ICON,
  defaultStyle: { lineColor: DEFAULT_DRAWING_COLOR, lineWidth: 1, lineStyle: "solid" },
  create: (init) => new ElliottCorrection(init)
});`,
          `registerDrawingType({
  type: "elliottcorrection",
  group: "patterns",
  label: msg("drawing.elliottcorrection.label", "Elliott Correction Wave (ABC)"),
  icon: ELLIOTT_CORRECTION_ICON,
  defaultStyle: { lineColor: DEFAULT_DRAWING_COLOR, lineWidth: 1, lineStyle: "solid" },
  create: (init) => new ElliottCorrection(init)
});
registerDrawingType({
  type: "elliotttriangle",
  group: "patterns",
  label: "Elliott Triangle Wave (ABCDE)",
  icon: ELLIOTT_TRIANGLE_ICON,
  defaultStyle: { lineColor: DEFAULT_DRAWING_COLOR, lineWidth: 1, lineStyle: "solid" },
  create: (init) => new ElliottTriangle(init)
});
registerDrawingType({
  type: "elliottdouble",
  group: "patterns",
  label: "Elliott Double Combo Wave (WXY)",
  icon: ELLIOTT_DOUBLE_ICON,
  defaultStyle: { lineColor: DEFAULT_DRAWING_COLOR, lineWidth: 1, lineStyle: "solid" },
  create: (init) => new ElliottDoubleCombo(init)
});
registerDrawingType({
  type: "elliotttriple",
  group: "patterns",
  label: "Elliott Triple Combo Wave (WXYXZ)",
  icon: ELLIOTT_TRIPLE_ICON,
  defaultStyle: { lineColor: DEFAULT_DRAWING_COLOR, lineWidth: 1, lineStyle: "solid" },
  create: (init) => new ElliottTripleCombo(init)
});`
        )
        .replace(
          `function timeAxisItems(timezone, i18n) {\n  return [\n    {\n      id: "timezone",\n      label: textOf(i18n, TEXT.timezone),\n      submenu: timezoneMenuRows(timezone, i18n).map((r) => ({ id: \`tz:\${r.value}\`, label: r.label, checked: r.checked }))\n    },\n    settingsItem("time-axis", textOf(i18n, TEXT.moreSettings))\n  ];\n}`,
          `function timeAxisItems(timezone, i18n) {\n  const sbOn = Boolean(globalThis.__ncSessionBreaks?.isEnabled?.());\n  return [\n    { id: "reset-time-scale", label: "Reset time scale", icon: "reset" },\n    {\n      id: "timezone",\n      label: textOf(i18n, TEXT.timezone),\n      separatorBefore: true,\n      submenu: timezoneMenuRows(timezone, i18n).map((r) => ({ id: \`tz:\${r.value}\`, label: r.label, checked: r.checked }))\n    },\n    { id: "session-breaks", label: "Session breaks", checked: sbOn },\n    settingsItem("time-axis", textOf(i18n, TEXT.moreSettings), "gear")\n  ];\n}`
        )
        .replace(
          `  "time-axis": { timezone: -10, settings: 1e3 }`,
          `  "time-axis": { "reset-time-scale": -20, timezone: -10, "session-breaks": 0, settings: 1e3 }`
        )
        .replace(
          `var DEFAULT_DRAWING_COLOR = ACCENT_BRIGHT;\nfunction defaultStyle() {\n  return { lineColor: DEFAULT_DRAWING_COLOR, lineWidth: 2, lineStyle: "solid" };\n}`,
          `var DEFAULT_DRAWING_COLOR = "#000000";\nfunction defaultStyle() {\n  return { lineColor: "#000000", lineWidth: 1, lineStyle: "solid" };\n}`
        )
        .replace(
          `  { path: "style.lineWidth", label: msg("drawing.highlighter.lineWidth", "Width"), kind: "number", min: 4, max: 60, step: 1, group: "line" }`,
          `  { path: "style.lineWidth", label: msg("drawing.highlighter.lineWidth", "Width"), kind: "number", min: 1, max: 60, step: 1, group: "line" }`
        )
        .replace(
          `function registerDrawingType(meta) {\n  REGISTRY2.set(meta.type, meta);\n}`,
          `function registerDrawingType(meta) {\n  if (meta && meta.defaultStyle && typeof meta.defaultStyle === "object") {\n    meta.defaultStyle = {\n      ...meta.defaultStyle,\n      lineColor: meta.type === "highlighter" ? "#00000059" : "#000000",\n      lineWidth: 1\n    };\n  }\n  REGISTRY2.set(meta.type, meta);\n}`
        );
      if (!src.includes('reset-time-scale') || !src.includes('session-breaks') || !src.includes('sanitizeTvVisibility(init.visibility)') || !src.includes('ElliottTripleCombo') || !src.includes('coeffsAsPercents') || !src.includes('var DEFAULT_DRAWING_COLOR = "#000000"')) {
        throw new Error('Time axis / TV visibility patch failed to match chunk-HOHWIPZ6.js');
      }
      return { contents: src, loader: 'js' };
    });
    buildApi.onLoad({ filter: /@luxalgo\/vela\/dist\/chunk-4RHDE7YW\.js$/ }, async (args) => {
      let src = await readFile(args.path, 'utf8');
      src = `import { groupChartStyles, renderStyleControls, setChartStyleFavorite } from './chart-polish.mjs';\n` + src;
      const tvLayoutPickerCss = `.vela-lp-layout { width: 196px; display: flex; flex-direction: column; align-items: stretch; }
.vela-lp-tabs {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 2px;
    padding: 2px;
    border-radius: 7px;
    background: \${t.hover};
    border: 1px solid \${t.border.faint};
    margin-bottom: 10px;
}
.vela-lp-tab {
    all: unset;
    box-sizing: border-box;
    text-align: center;
    font-size: 12px;
    font-weight: 500;
    padding: 5px 8px;
    border-radius: 5px;
    color: \${t.fg.muted};
    cursor: pointer;
    transition: background \${t.dur.fast} \${t.ease}, color \${t.dur.fast} \${t.ease}, box-shadow \${t.dur.fast} \${t.ease};
}
.vela-lp-tab:hover { color: \${t.fg.bright}; }
.vela-lp-tab[data-active='1'] {
    background: \${t.surface};
    color: \${t.fg.bright};
    font-weight: 600;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.14);
}
.vela-lp-freeform { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 4px 0 2px; }
.vela-lp-size-lbl { font-size: 11px; font-weight: 600; color: \${t.fg.muted}; font-variant-numeric: tabular-nums; }
.vela-lp-grid { display: grid; grid-template-columns: repeat(4, 28px); grid-auto-rows: 28px; gap: 5px; }
.vela-lp-sq {
    all: unset;
    box-sizing: border-box;
    border-radius: \${t.radius.sm};
    background: \${t.hover};
    border: 1px solid \${t.border.faint};
    cursor: pointer;
    transition: background \${t.dur.fast} \${t.ease}, border-color \${t.dur.fast} \${t.ease};
}
.vela-lp-sq:hover { background: \${t.hover.strong}; border-color: \${t.border.strong}; }
/* Selected/previewed squares — the shared monochrome selection chip. */
.vela-lp-sq[data-on='1'] {
    background: \${t.selected.bg};
    border-color: \${t.selected.bg};
}
.vela-lp-presets {
    display: flex;
    flex-direction: column;
    max-height: 360px;
    overflow-y: auto;
    padding-right: 4px;
    margin-top: 0;
}
.vela-lp-presets::-webkit-scrollbar { width: 5px; }
.vela-lp-presets::-webkit-scrollbar-thumb { background: \${t.border.strong}; border-radius: 999px; }
.vela-lp-group {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 6px 0;
    border-bottom: 1px solid \${t.border.faint};
}
.vela-lp-group:last-child { border-bottom: 0; }
.vela-lp-group-num {
    width: 14px;
    flex: none;
    padding-top: 7px;
    font-size: 11px;
    font-weight: 500;
    color: \${t.fg.muted};
    text-align: left;
    font-variant-numeric: tabular-nums;
}
.vela-lp-group-items {
    display: grid;
    grid-template-columns: repeat(4, 30px);
    gap: 5px;
    flex: 1 1 auto;
}
.vela-lp-preset-btn {
    all: unset;
    box-sizing: border-box;
    width: 30px;
    height: 28px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 6px;
    cursor: pointer;
    color: \${t.fg.muted};
    transition: background \${t.dur.fast} \${t.ease}, color \${t.dur.fast} \${t.ease}, transform \${t.dur.fast} \${t.ease};
}
.vela-lp-preset-btn:hover { background: \${t.hover}; color: \${t.fg.bright}; }
.vela-lp-preset-btn:active { transform: scale(0.96); }
.vela-lp-preset-btn[data-checked='1'] { background: \${t.selected.bg}; color: \${t.selected.fg}; }
.vela-lp-preset-btn > svg { width: 20px; height: 20px; stroke-width: 1.45; }`;

      const tvLayoutPickerBody = `var LayoutPicker = class {
  constructor(opts) {
    this.squares = [];
    this.fixedText = [];
    this.isOpen = false;
    this.exit = null;
    this.hover = null;
    this.activeTab = "presets";
    this.onDocPointerDown = (e) => {
      const t24 = e.target;
      if (t24 && (this.layer.contains(t24) || this.opts.trigger.contains(t24))) return;
      this.close();
    };
    this.onDocKeydown = (e) => {
      if (e.key === "Escape") this.close();
    };
    this.opts = opts;
    this.doc = opts.host.ownerDocument;
    injectChromeStyles("vela-widget-layout-picker-v16", CSS, this.doc);
    const doc = this.doc;
    this.layer = doc.createElement("div");
    this.layer.className = "vela-ui-layer vela-lp-layer";
    this.layer.style.display = "none";
    const panel = doc.createElement("div");
    panel.className = "vela-lp";
    this.layer.appendChild(panel);
    this.panel = panel;
    const cols = doc.createElement("div");
    cols.className = "vela-lp-cols";
    panel.appendChild(cols);
    const layoutCol = doc.createElement("div");
    layoutCol.className = "vela-lp-layout";
    const layoutHeading = doc.createElement("div");
    layoutHeading.className = "vela-lp-heading";
    const headingText = doc.createElement("span");
    headingText.textContent = textOf(opts.i18n, TEXT.layout);
    this.fixedText.push({ el: headingText, text: TEXT.layout });
    const badge = doc.createElement("span");
    badge.className = "vela-lp-badge";
    badge.textContent = "?";
    layoutHeading.append(headingText, badge);
    layoutCol.appendChild(layoutHeading);
    this.infoTip = new Tooltip(badge, {
      host: opts.host,
      side: "bottom",
      content: () => this.tipNode()
    });
    const tabs = doc.createElement("div");
    tabs.className = "vela-lp-tabs";
    this.freeTabBtn = doc.createElement("button");
    this.freeTabBtn.type = "button";
    this.freeTabBtn.className = "vela-lp-tab";
    this.freeTabBtn.textContent = "Free-form";
    this.presetsTabBtn = doc.createElement("button");
    this.presetsTabBtn.type = "button";
    this.presetsTabBtn.className = "vela-lp-tab";
    this.presetsTabBtn.textContent = "Presets";
    tabs.append(this.freeTabBtn, this.presetsTabBtn);
    layoutCol.appendChild(tabs);

    this.freeformWrap = doc.createElement("div");
    this.freeformWrap.className = "vela-lp-freeform";
    const { el: grid, squares } = layoutGridCanvas(doc, opts.i18n);
    this.squares.push(...squares);
    this.sizeLabel = doc.createElement("div");
    this.sizeLabel.className = "vela-lp-size-lbl";
    this.freeformWrap.append(grid, this.sizeLabel);
    layoutCol.appendChild(this.freeformWrap);

    this.presetsEl = doc.createElement("div");
    this.presetsEl.className = "vela-lp-presets";
    layoutCol.appendChild(this.presetsEl);
    cols.appendChild(layoutCol);
    const vsep = doc.createElement("div");
    vsep.className = "vela-lp-vsep";
    cols.appendChild(vsep);
    const syncCol = doc.createElement("div");
    const syncHeading = doc.createElement("div");
    syncHeading.className = "vela-lp-heading";
    syncHeading.textContent = textOf(opts.i18n, TEXT.sync);
    this.fixedText.push({ el: syncHeading, text: TEXT.sync });
    syncCol.appendChild(syncHeading);
    this.syncEl = doc.createElement("div");
    this.syncEl.className = "vela-lp-sync";
    syncCol.appendChild(this.syncEl);
    cols.appendChild(syncCol);

    this.freeTabBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.setTab("freeform");
    });
    this.presetsTabBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.setTab("presets");
    });
    grid.addEventListener("pointerdown", (e) => {
      const sq = this.squareAt(e);
      if (!sq) return;
      e.preventDefault();
      const { r, c } = this.squarePos(sq);
      this.close();
      this.opts.onSelectGrid(r + 1, c + 1);
    });
    grid.addEventListener("pointermove", (e) => {
      const sq = this.squareAt(e);
      if (!sq) return;
      const { r, c } = this.squarePos(sq);
      if (this.hover?.rows !== r + 1 || this.hover?.cols !== c + 1) {
        this.hover = { rows: r + 1, cols: c + 1 };
        this.render();
      }
    });
    grid.addEventListener("pointerleave", () => {
      if (this.hover) {
        this.hover = null;
        this.render();
      }
    });
    opts.trigger.addEventListener("click", () => this.toggle());
    opts.trigger.setAttribute("aria-haspopup", "true");
    opts.trigger.setAttribute("aria-expanded", "false");
    opts.host.appendChild(this.layer);
    this.setTab("presets");
  }
  setTab(tab) {
    this.activeTab = tab === "freeform" ? "freeform" : "presets";
    this.freeTabBtn.dataset.active = this.activeTab === "freeform" ? "1" : "0";
    this.presetsTabBtn.dataset.active = this.activeTab === "presets" ? "1" : "0";
    this.freeformWrap.style.display = this.activeTab === "freeform" ? "" : "none";
    this.presetsEl.style.display = this.activeTab === "presets" ? "" : "none";
    if (this.isOpen) this.position();
  }
  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }
  open() {
    if (this.isOpen) return;
    this.isOpen = true;
    this.exit?.cancel();
    this.exit = null;
    this.hover = null;
    this.relabel();
    this.refresh();
    this.layer.style.display = "";
    this.position();
    this.opts.trigger.setAttribute("aria-expanded", "true");
    this.doc.addEventListener("pointerdown", this.onDocPointerDown, true);
    this.doc.addEventListener("keydown", this.onDocKeydown, true);
    this.opts.onOpenChange?.(true);
    if (this.isOpen) announceSurface(this.panel, true, "popover", this.opts.trigger);
  }
  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    announceSurface(this.panel, false, "popover", this.opts.trigger);
    this.exit = holdForExit(this.panel, () => {
      this.exit = null;
      if (!this.isOpen) this.layer.style.display = "none";
    });
    this.opts.trigger.setAttribute("aria-expanded", "false");
    this.doc.removeEventListener("pointerdown", this.onDocPointerDown, true);
    this.doc.removeEventListener("keydown", this.onDocKeydown, true);
    this.opts.onOpenChange?.(false);
  }
  refresh() {
    if (!this.isOpen) return;
    this.renderPresets();
    this.renderSyncs();
    this.render();
  }
  destroy() {
    this.close();
    this.exit?.finish();
    this.infoTip.destroy();
    this.layer.remove();
  }
  relabel() {
    const i18n = this.opts.i18n;
    for (const { el, text } of this.fixedText) el.textContent = textOf(i18n, text);
    this.infoTip.setContent(() => this.tipNode());
    for (const sq of this.squares) {
      const { r, c } = this.squarePos(sq);
      sq.setAttribute("aria-label", textOf(i18n, TEXT.gridSize, { cols: c + 1, rows: r + 1 }));
    }
  }
  squareAt(e) {
    const sq = e.target?.closest?.(".vela-lp-sq");
    return sq instanceof HTMLButtonElement ? sq : null;
  }
  squarePos(sq) {
    return { r: Number(sq.dataset.r), c: Number(sq.dataset.c) };
  }
  tipNode() {
    const tip = this.doc.createElement("div");
    tip.className = "vela-lp-tip";
    tip.textContent = textOf(this.opts.i18n, TEXT.gridHint);
    return tip;
  }
  render() {
    const active = this.hover ?? this.opts.shape();
    paintLayoutGrid(this.squares, active);
    if (this.sizeLabel) {
      this.sizeLabel.textContent = active ? layoutGridLabel(active.cols, active.rows, this.opts.i18n) : "Select grid";
    }
  }
  renderPresets() {
    const doc = this.doc;
    this.presetsEl.replaceChildren();
    const presets = this.opts.presets();
    const byCount = /* @__PURE__ */ new Map();
    for (const p of presets) {
      const n = Number(p.count) || 1;
      let arr = byCount.get(n);
      if (!arr) byCount.set(n, arr = []);
      arr.push(p);
    }
    const counts = [...byCount.keys()].sort((a, b) => a - b);
    for (const count of counts) {
      const group = doc.createElement("div");
      group.className = "vela-lp-group";
      const num = doc.createElement("div");
      num.className = "vela-lp-group-num";
      num.textContent = String(count);
      const itemsWrap = doc.createElement("div");
      itemsWrap.className = "vela-lp-group-items";
      for (const p of byCount.get(count)) {
        const b = doc.createElement("button");
        b.type = "button";
        b.className = "vela-lp-preset-btn";
        b.title = p.label;
        b.setAttribute("aria-label", p.label);
        if (p.glyph) b.innerHTML = p.glyph;
        else b.textContent = p.label;
        if (p.checked) b.dataset.checked = "1";
        b.addEventListener("click", () => {
          this.close();
          this.opts.onSelectPreset(p.id);
        });
        itemsWrap.appendChild(b);
      }
      group.append(num, itemsWrap);
      this.presetsEl.appendChild(group);
    }
  }
  renderSyncs() {`;

      const tvBuiltinLayouts = `function areaSlots(n) {
  return Array.from({ length: n }, (_, i) => ({ id: \`c\${i + 1}\`, area: \`c\${i + 1}\` }));
}
function registerBuiltinLayouts() {
  registerLayout({ id: "1", label: msg("workspace.layout.single", "Single"), cols: [1], rows: [1], cells: slots(1) });
  registerLayout({ id: "2h", label: msg("workspace.layout.sideBySide", "2 side by side"), cols: [1, 1], rows: [1], cells: slots(2) });
  registerLayout({ id: "2v", label: msg("workspace.layout.stacked", "2 stacked"), cols: [1], rows: [1, 1], cells: slots(2) });
  registerLayout({ id: "3c", label: "3 columns", cols: [1, 1, 1], rows: [1], cells: slots(3) });
  registerLayout({ id: "3r", label: "3 rows", cols: [1], rows: [1, 1, 1], cells: slots(3) });
  registerLayout({ id: "3_1l_2r", label: "3 (1 left, 2 right)", cols: [1, 1], rows: [1, 1], areas: ["c1 c2", "c1 c3"], cells: areaSlots(3) });
  registerLayout({ id: "3_2l_1r", label: "3 (2 left, 1 right)", cols: [1, 1], rows: [1, 1], areas: ["c1 c3", "c2 c3"], cells: areaSlots(3) });
  registerLayout({ id: "3_1t_2b", label: "3 (1 top, 2 bottom)", cols: [1, 1], rows: [1, 1], areas: ["c1 c1", "c2 c3"], cells: areaSlots(3) });
  registerLayout({ id: "3_2t_1b", label: "3 (2 top, 1 bottom)", cols: [1, 1], rows: [1, 1], areas: ["c1 c2", "c3 c3"], cells: areaSlots(3) });
  registerLayout({ id: "4", label: msg("workspace.layout.grid4", "4 grid"), cols: [1, 1], rows: [1, 1], cells: slots(4) });
  registerLayout({ id: "4r", label: "4 rows", cols: [1], rows: [1, 1, 1, 1], cells: slots(4) });
  registerLayout({ id: "4c", label: "4 columns", cols: [1, 1, 1, 1], rows: [1], cells: slots(4) });
  registerLayout({ id: "4_1l_3r", label: "4 (1 left, 3 right)", cols: [1, 1], rows: [1, 1, 1], areas: ["c1 c2", "c1 c3", "c1 c4"], cells: areaSlots(4) });
  registerLayout({ id: "4_3l_1r", label: "4 (3 left, 1 right)", cols: [1, 1], rows: [1, 1, 1], areas: ["c1 c4", "c2 c4", "c3 c4"], cells: areaSlots(4) });
  registerLayout({ id: "4_1t_3b", label: "4 (1 top, 3 bottom)", cols: [1, 1, 1], rows: [1, 1], areas: ["c1 c1 c1", "c2 c3 c4"], cells: areaSlots(4) });
  registerLayout({ id: "4_3t_1b", label: "4 (3 top, 1 bottom)", cols: [1, 1, 1], rows: [1, 1], areas: ["c1 c2 c3", "c4 c4 c4"], cells: areaSlots(4) });
  registerLayout({ id: "4_1l_2m_1r", label: "4 (1 left, 2 middle, 1 right)", cols: [1, 1, 1], rows: [1, 1], areas: ["c1 c2 c4", "c1 c3 c4"], cells: areaSlots(4) });
  registerLayout({ id: "4_2l_1m_1r", label: "4 (2 left, 1 middle, 1 right)", cols: [1, 1, 1], rows: [1, 1], areas: ["c1 c3 c4", "c2 c3 c4"], cells: areaSlots(4) });
  registerLayout({ id: "4_1l_1m_2r", label: "4 (1 left, 1 middle, 2 right)", cols: [1, 1, 1], rows: [1, 1], areas: ["c1 c2 c3", "c1 c2 c4"], cells: areaSlots(4) });
  registerLayout({ id: "5c", label: "5 columns", cols: [1, 1, 1, 1, 1], rows: [1], cells: slots(5) });
  registerLayout({ id: "5r", label: "5 rows", cols: [1], rows: [1, 1, 1, 1, 1], cells: slots(5) });
  registerLayout({ id: "5_1l_4r", label: "5 (1 left, 4 right)", cols: [1, 1], rows: [1, 1, 1, 1], areas: ["c1 c2", "c1 c3", "c1 c4", "c1 c5"], cells: areaSlots(5) });
  registerLayout({ id: "5_4l_1r", label: "5 (4 left, 1 right)", cols: [1, 1], rows: [1, 1, 1, 1], areas: ["c1 c5", "c2 c5", "c3 c5", "c4 c5"], cells: areaSlots(5) });
  registerLayout({ id: "5_1t_4b", label: "5 (1 top, 4 bottom)", cols: [1, 1, 1, 1], rows: [1, 1], areas: ["c1 c1 c1 c1", "c2 c3 c4 c5"], cells: areaSlots(5) });
  registerLayout({ id: "5_4t_1b", label: "5 (4 top, 1 bottom)", cols: [1, 1, 1, 1], rows: [1, 1], areas: ["c1 c2 c3 c4", "c5 c5 c5 c5"], cells: areaSlots(5) });
  registerLayout({ id: "5_2l_3r", label: "5 (2 left, 3 right)", cols: [1, 1], rows: [1, 1, 1, 1, 1, 1], areas: ["c1 c3", "c1 c3", "c1 c4", "c2 c4", "c2 c5", "c2 c5"], cells: areaSlots(5) });
  registerLayout({ id: "5_2t_3b", label: "5 (2 top, 3 bottom)", cols: [1, 1, 1, 1, 1, 1], rows: [1, 1], areas: ["c1 c1 c1 c2 c2 c2", "c3 c3 c4 c4 c5 c5"], cells: areaSlots(5) });
  registerLayout({ id: "5_2x2_1r", label: "5 (2x2 + 1 right)", cols: [1, 1, 1], rows: [1, 1], areas: ["c1 c2 c5", "c3 c4 c5"], cells: areaSlots(5) });
  registerLayout({ id: "5_1l_2x2", label: "5 (1 left + 2x2)", cols: [1, 1, 1], rows: [1, 1], areas: ["c1 c2 c3", "c1 c4 c5"], cells: areaSlots(5) });
  registerLayout({ id: "6", label: "6 grid (3x2)", cols: [1, 1, 1], rows: [1, 1], cells: slots(6) });
  registerLayout({ id: "6_2x3", label: "6 grid (2x3)", cols: [1, 1], rows: [1, 1, 1], cells: slots(6) });
  registerLayout({ id: "6c", label: "6 columns", cols: [1, 1, 1, 1, 1, 1], rows: [1], cells: slots(6) });
  registerLayout({ id: "6r", label: "6 rows", cols: [1], rows: [1, 1, 1, 1, 1, 1], cells: slots(6) });
  registerLayout({ id: "6_1l_5r", label: "6 (1 left, 5 right)", cols: [1, 1], rows: [1, 1, 1, 1, 1], areas: ["c1 c2", "c1 c3", "c1 c4", "c1 c5", "c1 c6"], cells: areaSlots(6) });
  registerLayout({ id: "6_2t_4b", label: "6 (2 top, 4 bottom)", cols: [1, 1, 1, 1], rows: [1, 1], areas: ["c1 c1 c2 c2", "c3 c4 c5 c6"], cells: areaSlots(6) });
  registerLayout({ id: "7_3t_4b", label: "7 (3 top, 4 bottom)", cols: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], rows: [1, 1], areas: ["c1 c1 c1 c1 c2 c2 c2 c2 c3 c3 c3 c3", "c4 c4 c4 c5 c5 c5 c6 c6 c6 c7 c7 c7"], cells: areaSlots(7) });
  registerLayout({ id: "7c", label: "7 columns", cols: [1, 1, 1, 1, 1, 1, 1], rows: [1], cells: slots(7) });
  registerLayout({ id: "7_1l_6r", label: "7 (1 left, 6 right)", cols: [1, 1], rows: [1, 1, 1, 1, 1, 1], areas: ["c1 c2", "c1 c3", "c1 c4", "c1 c5", "c1 c6", "c1 c7"], cells: areaSlots(7) });
  registerLayout({ id: "8", label: msg("workspace.layout.grid8", "8 grid"), cols: [1, 1, 1, 1], rows: [1, 1], cells: slots(8) });
  registerLayout({ id: "8_2x4", label: "8 grid (2x4)", cols: [1, 1], rows: [1, 1, 1, 1], cells: slots(8) });
  registerLayout({ id: "8c", label: "8 columns", cols: [1, 1, 1, 1, 1, 1, 1, 1], rows: [1], cells: slots(8) });
  registerLayout({ id: "8r", label: "8 rows", cols: [1], rows: [1, 1, 1, 1, 1, 1, 1, 1], cells: slots(8) });
  registerLayout({ id: "9", label: "9 grid (3x3)", cols: [1, 1, 1], rows: [1, 1, 1], cells: slots(9) });
  registerLayout({ id: "9_2_3_4", label: "9 (2 + 3 + 4)", cols: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], rows: [1, 1, 1], areas: ["c1 c1 c1 c1 c1 c1 c2 c2 c2 c2 c2 c2", "c3 c3 c3 c3 c4 c4 c4 c4 c5 c5 c5 c5", "c6 c6 c6 c7 c7 c7 c8 c8 c8 c9 c9 c9"], cells: areaSlots(9) });
  registerLayout({ id: "9c", label: "9 columns", cols: [1, 1, 1, 1, 1, 1, 1, 1, 1], rows: [1], cells: slots(9) });
  registerLayout({ id: "9r", label: "9 rows", cols: [1], rows: [1, 1, 1, 1, 1, 1, 1, 1, 1], cells: slots(9) });
}
var GRID_PICKER_MAX = 4;
var GRID_BUILTIN_IDS = {
  "1x1": "1",
  "1x2": "2h",
  "2x1": "2v",
  "1x3": "3c",
  "3x1": "3r",
  "2x2": "4",
  "1x4": "4c",
  "4x1": "4r",
  "2x3": "6",
  "3x2": "6_2x3",
  "2x4": "8",
  "4x2": "8_2x4",
  "3x3": "9"
};`;

      src = src
        .replace(
          `.vela-lp-layout { width: 132px; display: flex; flex-direction: column; align-items: center; }
.vela-lp-layout > .vela-lp-heading,
.vela-lp-layout > .vela-lp-presets { align-self: stretch; }
.vela-lp-grid { display: grid; grid-template-columns: repeat(4, 24px); grid-auto-rows: 24px; gap: 4px; }
.vela-lp-sq {
    all: unset;
    box-sizing: border-box;
    border-radius: \${t.radius.sm};
    background: \${t.hover};
    border: 1px solid \${t.border.faint};
    cursor: pointer;
    transition: background \${t.dur.fast} \${t.ease}, border-color \${t.dur.fast} \${t.ease};
}
.vela-lp-sq:hover { background: \${t.hover.strong}; border-color: \${t.border.strong}; }
/* Selected/previewed squares — the shared monochrome selection chip. */
.vela-lp-sq[data-on='1'] {
    background: \${t.selected.bg};
    border-color: \${t.selected.bg};
}
.vela-lp-presets { display: flex; flex-direction: column; gap: 2px; margin-top: 8px; }
.vela-lp-preset { all: unset; box-sizing: border-box; padding: 5px 8px; border-radius: \${t.radius.sm}; cursor: pointer; color: \${t.fg.muted}; font-size: 12px; white-space: nowrap; transition: transform \${t.dur.fast} \${t.ease}; }
.vela-lp-preset:hover { background: \${t.hover}; }
.vela-lp-preset:active { transform: scale(0.98); }
.vela-lp-preset[data-checked='1'] { background: \${t.hover.strong}; color: \${t.fg.bright}; }`,
          tvLayoutPickerCss
        )
        .replace(
          `var LayoutPicker = class {
  constructor(opts) {
    this.squares = [];
    /** Fixed text re-read in the current language on every open. */
    this.fixedText = [];
    this.isOpen = false;
    /** The card's exit animation after a close; a reopen cancels it. */
    this.exit = null;
    /** Hover preview (1-based rows/cols), null = show current shape. */
    this.hover = null;
    this.onDocPointerDown = (e) => {
      const t24 = e.target;
      if (t24 && (this.layer.contains(t24) || this.opts.trigger.contains(t24))) return;
      this.close();
    };
    this.onDocKeydown = (e) => {
      if (e.key === "Escape") this.close();
    };
    this.opts = opts;
    this.doc = opts.host.ownerDocument;
    injectChromeStyles(STYLE_ID, CSS, this.doc);
    const doc = this.doc;
    this.layer = doc.createElement("div");
    this.layer.className = "vela-ui-layer vela-lp-layer";
    this.layer.style.display = "none";
    const panel = doc.createElement("div");
    panel.className = "vela-lp";
    this.layer.appendChild(panel);
    this.panel = panel;
    const cols = doc.createElement("div");
    cols.className = "vela-lp-cols";
    panel.appendChild(cols);
    const layoutCol = doc.createElement("div");
    layoutCol.className = "vela-lp-layout";
    const layoutHeading = doc.createElement("div");
    layoutHeading.className = "vela-lp-heading";
    const headingText = doc.createElement("span");
    headingText.textContent = textOf(opts.i18n, TEXT.layout);
    this.fixedText.push({ el: headingText, text: TEXT.layout });
    const badge = doc.createElement("span");
    badge.className = "vela-lp-badge";
    badge.textContent = "?";
    layoutHeading.append(headingText, badge);
    layoutCol.appendChild(layoutHeading);
    this.infoTip = new Tooltip(badge, {
      host: opts.host,
      side: "bottom",
      content: () => this.tipNode()
    });
    const { el: grid, squares } = layoutGridCanvas(doc, opts.i18n);
    this.squares.push(...squares);
    layoutCol.appendChild(grid);
    this.presetsEl = doc.createElement("div");
    this.presetsEl.className = "vela-lp-presets";
    layoutCol.appendChild(this.presetsEl);
    cols.appendChild(layoutCol);
    const vsep = doc.createElement("div");
    vsep.className = "vela-lp-vsep";
    cols.appendChild(vsep);
    const syncCol = doc.createElement("div");
    const syncHeading = doc.createElement("div");
    syncHeading.className = "vela-lp-heading";
    syncHeading.textContent = textOf(opts.i18n, TEXT.sync);
    this.fixedText.push({ el: syncHeading, text: TEXT.sync });
    syncCol.appendChild(syncHeading);
    this.syncEl = doc.createElement("div");
    this.syncEl.className = "vela-lp-sync";
    syncCol.appendChild(this.syncEl);
    cols.appendChild(syncCol);
    grid.addEventListener("pointerdown", (e) => {
      const sq = this.squareAt(e);
      if (!sq) return;
      e.preventDefault();
      const { r, c } = this.squarePos(sq);
      this.close();
      this.opts.onSelectGrid(r + 1, c + 1);
    });
    grid.addEventListener("pointermove", (e) => {
      const sq = this.squareAt(e);
      if (!sq) return;
      const { r, c } = this.squarePos(sq);
      if (this.hover?.rows !== r + 1 || this.hover?.cols !== c + 1) {
        this.hover = { rows: r + 1, cols: c + 1 };
        this.render();
      }
    });
    grid.addEventListener("pointerleave", () => {
      if (this.hover) {
        this.hover = null;
        this.render();
      }
    });
    opts.trigger.addEventListener("click", () => this.toggle());
    opts.trigger.setAttribute("aria-haspopup", "true");
    opts.trigger.setAttribute("aria-expanded", "false");
    opts.host.appendChild(this.layer);
  }
  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }
  open() {
    if (this.isOpen) return;
    this.isOpen = true;
    this.exit?.cancel();
    this.exit = null;
    this.hover = null;
    this.relabel();
    this.refresh();
    this.layer.style.display = "";
    this.position();
    this.opts.trigger.setAttribute("aria-expanded", "true");
    this.doc.addEventListener("pointerdown", this.onDocPointerDown, true);
    this.doc.addEventListener("keydown", this.onDocKeydown, true);
    this.opts.onOpenChange?.(true);
    if (this.isOpen) announceSurface(this.panel, true, "popover", this.opts.trigger);
  }
  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    announceSurface(this.panel, false, "popover", this.opts.trigger);
    this.exit = holdForExit(this.panel, () => {
      this.exit = null;
      if (!this.isOpen) this.layer.style.display = "none";
    });
    this.opts.trigger.setAttribute("aria-expanded", "false");
    this.doc.removeEventListener("pointerdown", this.onDocPointerDown, true);
    this.doc.removeEventListener("keydown", this.onDocKeydown, true);
    this.opts.onOpenChange?.(false);
  }
  /** Re-read shape/presets/syncs and re-render (no-op while closed — \`open\` re-reads). */
  refresh() {
    if (!this.isOpen) return;
    this.renderPresets();
    this.renderSyncs();
    this.render();
  }
  destroy() {
    this.close();
    this.exit?.finish();
    this.infoTip.destroy();
    this.layer.remove();
  }
  /** Fixed text and square names in the current language. */
  relabel() {
    const i18n = this.opts.i18n;
    for (const { el, text } of this.fixedText) el.textContent = textOf(i18n, text);
    this.infoTip.setContent(() => this.tipNode());
    for (const sq of this.squares) {
      const { r, c } = this.squarePos(sq);
      sq.setAttribute("aria-label", textOf(i18n, TEXT.gridSize, { cols: c + 1, rows: r + 1 }));
    }
  }
  // ── internals ──
  squareAt(e) {
    const sq = e.target?.closest?.(".vela-lp-sq");
    return sq instanceof HTMLButtonElement ? sq : null;
  }
  squarePos(sq) {
    return { r: Number(sq.dataset.r), c: Number(sq.dataset.c) };
  }
  /** Help copy for the LAYOUT "?" badge. */
  tipNode() {
    const tip = this.doc.createElement("div");
    tip.className = "vela-lp-tip";
    tip.textContent = textOf(this.opts.i18n, TEXT.gridHint);
    return tip;
  }
  /** Project the interaction state onto the DOM (the hover/current rectangle). */
  render() {
    paintLayoutGrid(this.squares, this.hover ?? this.opts.shape());
  }
  renderPresets() {
    const doc = this.doc;
    this.presetsEl.replaceChildren();
    const presets = this.opts.presets();
    this.presetsEl.style.display = presets.length > 0 ? "" : "none";
    for (const p of presets) {
      const b = doc.createElement("button");
      b.className = "vela-lp-preset";
      b.textContent = p.label;
      if (p.checked) b.dataset.checked = "1";
      b.addEventListener("click", () => {
        this.close();
        this.opts.onSelectPreset(p.id);
      });
      this.presetsEl.appendChild(b);
    }
  }
  renderSyncs() {`,
          tvLayoutPickerBody
        )
        .replace(
          `function registerBuiltinLayouts() {
  registerLayout({ id: "1", label: msg("workspace.layout.single", "Single"), cols: [1], rows: [1], cells: slots(1) });
  registerLayout({ id: "2h", label: msg("workspace.layout.sideBySide", "2 side by side"), cols: [1, 1], rows: [1], cells: slots(2) });
  registerLayout({ id: "2v", label: msg("workspace.layout.stacked", "2 stacked"), cols: [1], rows: [1, 1], cells: slots(2) });
  registerLayout({ id: "4", label: msg("workspace.layout.grid4", "4 grid"), cols: [1, 1], rows: [1, 1], cells: slots(4) });
  registerLayout({ id: "8", label: msg("workspace.layout.grid8", "8 grid"), cols: [1, 1, 1, 1], rows: [1, 1], cells: slots(8) });
}
var GRID_PICKER_MAX = 4;
var GRID_BUILTIN_IDS = {
  "1x1": "1",
  "1x2": "2h",
  "2x1": "2v",
  "2x2": "4",
  "2x4": "8"
};`,
          tvBuiltinLayouts
        )
        .replace(
          `presets: () => layouts(this.localeState).filter((l) => layoutShape(l) === null).map((l) => ({ id: l.id, label: l.label })),`,
          `presets: () => layouts(this.localeState).map((l) => ({ id: l.id, label: l.label, count: l.cells.length, glyph: layoutGlyph(l) })),`
        )
        .replace(
          `presets: () => layouts(this.localeState).filter((l) => layoutShape(l) === null).map((l) => ({ id: l.id, label: l.label, checked: l.id === this.def.id })),`,
          `presets: () => layouts(this.localeState).map((l) => ({ id: l.id, label: l.label, count: l.cells.length, glyph: layoutGlyph(l), checked: l.id === this.def.id })),`
        )
        .replace(
          `  show(message, type = "info", ms = 3e3) {\n    this.el.textContent = message;`,
          `  show(message, type = "info", ms = 3e3) {\n    if (type !== "error") return;\n    this.el.textContent = message;`
        )
        .replace(
          `        volume: this.opts.volume ?? true,`,
          `        volume: this.opts.volume ?? false,`
        )
        .replace(
          `.vela-cell { background: \${t.bg}; position: relative; }`,
          `.vela-cell { background: \${t.bg}; position: relative; border-radius: 10px; overflow: hidden; contain: layout style paint; }`
        )
        .replace(
          `    border: 2px solid \${t.fg.bright};\n    pointer-events: none;`,
          `    border: 2px solid \${t.fg.bright};\n    border-radius: 10px;\n    box-sizing: border-box;\n    pointer-events: none;`
        )
        .replace(
          `    this.root.ownerDocument.defaultView?.addEventListener("keydown", this.onFullscreenEscape, true);`,
          `    this.root.ownerDocument.defaultView?.addEventListener("keydown", this.onFullscreenEscape, true);\n    this._onCloudHydrated = () => {\n      const loaded = globalThis.__ncCloudState?.toolTemplates?.load();\n      if (loaded && typeof loaded === "object") {\n        this.toolTemplates = { ...this.toolTemplates, ...loaded };\n        this.pushToolDefaults(null, [...this.cellsById.values()]);\n      }\n    };\n    globalThis.addEventListener("noobchart:cloud-hydrated", this._onCloudHydrated);`
        )
        .replace(
          `    this.root.ownerDocument.defaultView?.removeEventListener("keydown", this.onFullscreenEscape, true);`,
          `    this.root.ownerDocument.defaultView?.removeEventListener("keydown", this.onFullscreenEscape, true);\n    if (this._onCloudHydrated) globalThis.removeEventListener("noobchart:cloud-hydrated", this._onCloudHydrated);`
        )
        .replace(
          `    this.styleMenu = new DropdownMenu({\n      trigger: this.styleButton,\n      triggerId: "vela-topbar-style",\n      host,\n      items: this.styleItems(),\n      onSelect: (id) => opts.onPriceStyle(id),\n      iconBadges: true\n    });`,
          `    this.styleMenu = new DropdownMenu({\n      trigger: this.styleButton,\n      triggerId: "vela-topbar-style",\n      host,\n      items: this.styleItems(),\n      onSelect: (id) => opts.onPriceStyle(id),\n      onFavorite: (id, fav) => {\n        setChartStyleFavorite(id, fav);\n        this.styleMenu.setItems(this.styleItems());\n        this.renderStyleButton(this.styleButton.ownerDocument);\n      },\n      onOpenChange: (open) => {\n        this.styleButton.setAttribute("aria-expanded", String(Boolean(open)));\n      },\n      minWidth: "216px"\n    });\n    renderStyleControls(this, iconEl);`
        )
        .replace(
          `    this.renderStyleButton(this.styleButton.ownerDocument);\n    this.styleMenu.setItems(this.styleItems());`,
          `    this.renderStyleButton(this.styleButton.ownerDocument);\n    this.styleMenu.setItems(this.styleItems());\n    renderStyleControls(this, iconEl);`
        )
        .replace(
          `    this.styleButton.setAttribute("aria-label", this.t(TEXT2.currentStyle, { style: priceStyleLabel(this.priceStyle, this.i18n) }));\n  }`,
          `    this.styleButton.setAttribute("aria-label", this.t(TEXT2.currentStyle, { style: priceStyleLabel(this.priceStyle, this.i18n) }));\n    renderStyleControls(this, iconEl);\n  }`
        )
        .replace(
          `  styleItems() {\n    return priceStyleIds().map((id, i) => ({\n      id,\n      label: priceStyleLabel(id, this.i18n),\n      icon: priceStyleIcon(id),\n      checked: id === this.priceStyle,\n      separatorBefore: i === BUILTIN_PRICE_STYLES.length,\n      ...this.unavailableStyles.has(id) ? { disabled: true, title: this.t(PRICE_STYLE_UNAVAILABLE) } : {}\n    }));\n  }`,
          `  styleItems() {\n    return groupChartStyles(priceStyleIds().map((id) => ({\n      id,\n      label: priceStyleLabel(id, this.i18n),\n      icon: priceStyleIcon(id),\n      checked: id === this.priceStyle,\n      ...this.unavailableStyles.has(id) ? { disabled: true, title: this.t(PRICE_STYLE_UNAVAILABLE) } : {}\n    })));\n  }`
        )
        .replace(
          `    this.toolTemplates = {};`,
          `    this.toolTemplates = globalThis.__ncCloudState?.toolTemplates?.load() ?? {};`
        )
        .replace(
          `    if (tools.templates) this.toolTemplates = { ...tools.templates };`,
          `    if (tools.templates || globalThis.__ncCloudState?.toolTemplates) {\n      this.toolTemplates = { ...(tools.templates || {}), ...(globalThis.__ncCloudState?.toolTemplates?.load() ?? {}) };\n    }`
        )
        .replace(
          `    chart.on("drawing:templates", () => {\n      if (this.toolDefsBusy) return;\n      this.toolTemplates = chart.drawings.toolTemplates();`,
          `    chart.on("drawing:templates", () => {\n      if (this.toolDefsBusy) return;\n      this.toolTemplates = chart.drawings.toolTemplates();\n      globalThis.__ncCloudState?.toolTemplates?.save(this.toolTemplates);`
        )
        .replace(
          `    chart.renderer.onConfigChanged(() => this.propagateStylePrefs(cell.id));`,
          `    chart.renderer.onConfigChanged(() => {\n      this.propagateStylePrefs(cell.id);\n      if (!this.styleSyncBusy && this.booted) this.markStateDirty();\n    });`
        )
        .replace(
          `    this.stateTimer = setTimeout(() => {\n      this.stateTimer = null;\n      this.events.emit("state:changed", void 0);\n      this.persistNow();\n    }, 500);`,
          `    this.stateTimer = setTimeout(() => {\n      this.stateTimer = null;\n      this.events.emit("state:changed", void 0);\n      this.persistNow();\n    }, 200);`
        )
        .replace(
          `    this.inner.on("indicator:added", () => {\n      this.syncPresentNatives();\n      this.refreshNativeCatalog();\n    });`,
          `    this.inner.on("indicator:added", () => {\n      this.syncPresentNatives();\n      this.refreshNativeCatalog();\n      this.deps.onStateDirty();\n    });`
        )
        .replace(
          `      this.syncPresentNatives();\n      this.refreshNativeCatalog();\n    });\n    this.syncPresentNatives();`,
          `      this.syncPresentNatives();\n      this.refreshNativeCatalog();\n      this.deps.onStateDirty();\n    });\n    this.syncPresentNatives();`
        )
        .replace(
          `    } else if (id === "reset-view") {\n      this.cbs.resetView();`,
          `    } else if (id === "reset-time-scale") {\n      if (typeof globalThis.__ncResetTimeScale === "function") globalThis.__ncResetTimeScale(chart);\n      else this.cbs.resetView();\n    } else if (id === "session-breaks") {\n      globalThis.__ncSessionBreaks?.toggle?.();\n    } else if (id === "reset-view") {\n      this.cbs.resetView();`
        )
        .replace(
          `      if (item.id === "auto") {`,
          `      if (item.id === "reset-time-scale") {\n        row(item.label, {\n          onClick: () => {\n            if (typeof globalThis.__ncResetTimeScale === "function") globalThis.__ncResetTimeScale(chart);\n            else this.cbs.resetView();\n            this.drawer.hide();\n          }\n        });\n        continue;\n      }\n      if (item.id === "session-breaks") {\n        row(item.label, {\n          checked: item.checked,\n          onClick: () => {\n            globalThis.__ncSessionBreaks?.toggle?.();\n            this.render();\n          }\n        });\n        continue;\n      }\n      if (item.id === "auto") {`
        )
        .replace(
          `    await ref.chart.replay.start({ from: opts.from });`,
          `    await ref.chart.replay.start({ from: opts.from, preserveView: opts.preserveView, anchorX: opts.anchorX });`
        )
        .replace(
          `  if (Array.isArray(d.timeframeFavorites)) {\n    const favs = d.timeframeFavorites.filter((f) => typeof f === "string");\n    if (favs.length > 0) out.timeframeFavorites = favs;\n  }`,
          `  if (Array.isArray(d.timeframeFavorites)) {\n    out.timeframeFavorites = d.timeframeFavorites.filter((f) => typeof f === "string");\n  }`
        )
        .replace(
          `    if (this.tfFavs.length > 0) state.timeframeFavorites = [...this.tfFavs];`,
          `    state.timeframeFavorites = [...this.tfFavs];`
        )
        .replace(
          `function drawingLinkContent(d) {\n  return canonicalJson({ type: d.type, paneId: d.paneId, anchors: d.anchors, style: d.style, text: d.text, props: d.props });\n}`,
          `function cleanLinkProps(props) {\n  if (!props || typeof props !== "object") return props;\n  const out = { ...props };\n  delete out.ncCreatedAt; delete out.ncUpdatedAt; delete out.ncCellId;\n  delete out.ncSymbol;\n  return Object.keys(out).length ? out : void 0;\n}\nfunction drawingLinkContent(d) {\n  return canonicalJson({ type: d.type, paneId: d.paneId, anchors: d.anchors, style: d.style, text: d.text, locked: !!d.locked, visible: d.visible !== false, showOn: d.showOn, props: cleanLinkProps(d.props) });\n}`
        )
        .replace(
          `          const peerId = group.get(id);\n          if (peerId != null && held.has(peerId)) {\n            const mine = this.drawingEditOf(group, id);\n            const later = mine > this.drawingEditOf(group, sourceId) ? own.find((d) => d.id === peerId) : void 0;\n            if (later) {\n              const followers = peers.filter((p) => group.has(p));\n              for (const p of followers) {\n                this.cellsById.get(p)?.chart.drawings.update(group.get(p), { anchors: later.anchors, style: later.style, text: later.text, props: later.props });\n              }\n              this.markDrawingEdit(group, followers, mine);\n            } else {\n              drawings.update(peerId, { anchors: doc.anchors, style: doc.style, text: doc.text, props: doc.props });\n              this.markDrawingEdit(group, [id], this.drawingEditOf(group, sourceId));\n            }\n            continue;\n          }`,
          `          const peerId = group.get(id);\n          if (peerId != null && held.has(peerId)) {\n            const mine = this.drawingEditOf(group, id);\n            const ownDoc = own.find((d) => d.id === peerId);\n            const later = mine > this.drawingEditOf(group, sourceId) ? ownDoc : void 0;\n            if (later) {\n              const followers = peers.filter((p) => group.has(p));\n              for (const p of followers) {\n                this.cellsById.get(p)?.chart.drawings.update(group.get(p), { anchors: later.anchors, style: later.style, text: later.text, locked: later.locked, visible: later.visible, zIndex: later.zIndex, showOn: later.showOn, props: cleanLinkProps(later.props) });\n              }\n              this.markDrawingEdit(group, followers, mine);\n            } else {\n              if (!ownDoc || drawingLinkContent(ownDoc) !== drawingLinkContent(doc)) {\n                drawings.update(peerId, { anchors: doc.anchors, style: doc.style, text: doc.text, locked: doc.locked, visible: doc.visible, zIndex: doc.zIndex, showOn: doc.showOn, props: cleanLinkProps(doc.props) });\n              }\n              this.markDrawingEdit(group, [id], this.drawingEditOf(group, sourceId));\n            }\n            continue;\n          }`
        )
        .replace(
          `          const copy = drawings.add(doc.type, {\n            paneId: doc.paneId,\n            anchors: doc.anchors,\n            style: doc.style,\n            text: doc.text,\n            props: doc.props,\n            zIndex: doc.zIndex\n          });`,
          `          const copy = drawings.add(doc.type, {\n            paneId: doc.paneId,\n            anchors: doc.anchors,\n            style: doc.style,\n            text: doc.text,\n            locked: doc.locked,\n            visible: doc.visible,\n            showOn: doc.showOn,\n            props: cleanLinkProps(doc.props),\n            zIndex: doc.zIndex\n          });`
        )
        .replace(
          `        const copy = this.cellsById.get(id)?.chart.drawings.add(doc.type, {\n          paneId: doc.paneId,\n          anchors: doc.anchors,\n          style: doc.style,\n          text: doc.text,\n          props: doc.props\n        });`,
          `        const copy = this.cellsById.get(id)?.chart.drawings.add(doc.type, {\n          paneId: doc.paneId,\n          anchors: doc.anchors,\n          style: doc.style,\n          text: doc.text,\n          locked: doc.locked,\n          visible: doc.visible,\n          showOn: doc.showOn,\n          zIndex: doc.zIndex,\n          props: cleanLinkProps(doc.props)\n        });`
        )
        .replace(
          `        this.cellsById.get(id)?.chart.drawings.update(peerId, {\n          anchors: doc.anchors,\n          style: doc.style,\n          text: doc.text,\n          props: doc.props\n        });`,
          `        this.cellsById.get(id)?.chart.drawings.update(peerId, {\n          anchors: doc.anchors,\n          style: doc.style,\n          text: doc.text,\n          locked: doc.locked,\n          visible: doc.visible,\n          zIndex: doc.zIndex,\n          showOn: doc.showOn,\n          props: cleanLinkProps(doc.props)\n        });`
        )
        .replace(
          `  applySyncSetting(kind, setting, align = false) {\n    if (setting == null || setting === false) delete this.syncOpts[kind];\n    else this.syncOpts[kind] = setting;\n    if (kind === "drawings") {\n      for (const cell of this.cellsById.values()) cell.chart.drawings.setExternalGhost(null);\n      if (!this.syncOpts.drawings) this.drawingRemovalsOwed.clear();\n      this.relinkIdenticalDrawings();\n      this.drawToolbar?.setDrawingsSyncMode(!!setting);\n      this.markStateDirty();\n      return;\n    }\n    if (kind === "crosshair") {\n      for (const cell of this.cellsById.values()) cell.chart.renderer.setExternalCrosshair(null);\n      if (setting && ![...this.cellsById.values()].some((c) => c.chart.renderer.supportsExternalCrosshair)) {\n        console.warn("[vela] crosshair sync: no cell renderer supports an external crosshair — nothing will show.");\n      }\n      if (this.topbar && this.def) this.topbar.setLayout(this.def.id);\n      this.markStateDirty();\n      return;\n    }`,
          `  applySyncSetting(kind, setting, align = false) {\n    if (setting == null || setting === false) delete this.syncOpts[kind];\n    else this.syncOpts[kind] = setting;\n    if (kind === "drawings") {\n      for (const cell of this.cellsById.values()) cell.chart.drawings.setExternalGhost(null);\n      if (!this.syncOpts.drawings) this.drawingRemovalsOwed.clear();\n      else for (const cell of this.cellsById.values()) {\n        if (cell?.chart?.drawings?.supported) this.drawingsSettled.set(cell.id, this.chartSymbolOf(cell));\n      }\n      this.relinkIdenticalDrawings();\n      if (this.syncOpts.drawings && (align || this.cellsById.size > 1)) this.syncAllCellsFromMainLayout();\n      this.drawToolbar?.setDrawingsSyncMode(!!this.syncOpts.drawings);\n      if (this.topbar && this.def) this.topbar.setLayout(this.def.id);\n      globalThis.dispatchEvent(new CustomEvent("noobchart:drawings-sync-changed", { detail: { active: !!this.syncOpts.drawings, align: !!align } }));\n      this.markStateDirty();\n      return;\n    }\n    if (kind === "crosshair") {\n      for (const cell of this.cellsById.values()) cell.chart.renderer.setExternalCrosshair(null);\n      if (setting && ![...this.cellsById.values()].some((c) => c.chart.renderer.supportsExternalCrosshair)) {\n        console.warn("[vela] crosshair sync: no cell renderer supports an external crosshair — nothing will show.");\n      }\n      if (this.topbar && this.def) this.topbar.setLayout(this.def.id);\n      this.markStateDirty();\n      return;\n    }`
        )
        .replace(
          `  alignNewCellDrawings(preexisting) {\n    const setting = this.syncOpts.drawings;\n    if (!setting) return;\n    for (const id of [...this.cellsById.keys()]) {\n      if (preexisting.has(id)) continue;\n      this.alignCellDrawings(\n        id,\n        this.drawingSyncTargets(id, setting).filter((p) => preexisting.has(p))\n      );\n    }\n  }`,
          `  syncAllCellsFromMainLayout() {\n    const setting = this.syncOpts.drawings;\n    if (!setting) return;\n    const ids = [...this.cellsById.keys()];\n    if (ids.length <= 1) return;\n    for (const cell of this.cellsById.values()) {\n      if (cell?.chart?.drawings?.supported) this.drawingsSettled.set(cell.id, this.chartSymbolOf(cell));\n    }\n    this.relinkIdenticalDrawings();\n    for (const group of syncGroups(setting, ids)) {\n      const byMarket = /* @__PURE__ */ new Map();\n      for (const cid of group) {\n        const cell = this.cellsById.get(cid);\n        if (!cell?.chart.drawings.supported) continue;\n        const market = this.drawingMarketOf(cell);\n        let list = byMarket.get(market);\n        if (!list) byMarket.set(market, list = []);\n        list.push(cid);\n      }\n      for (const [, members] of byMarket) {\n        if (members.length <= 1) continue;\n        const ordered = [];\n        for (const cid of this.order) {\n          if (members.includes(cid) && !ordered.includes(cid)) ordered.push(cid);\n        }\n        if (this.activeId && members.includes(this.activeId) && !ordered.includes(this.activeId)) {\n          ordered.push(this.activeId);\n        }\n        for (const cid of members) {\n          if (!ordered.includes(cid)) ordered.push(cid);\n        }\n        const masterId = (this.activeId && ordered.includes(this.activeId) && (this.cellsById.get(this.activeId)?.chart.drawings.all().length || 0) > 0) ? this.activeId : (ordered.find((cid) => (this.cellsById.get(cid)?.chart.drawings.all().length || 0) > 0) || ordered[0]);\n        if (!masterId) continue;\n        const master = this.cellsById.get(masterId);\n        if (!master?.chart.drawings.supported) continue;\n        const masterExisting = master.chart.drawings.all();\n        const masterContents = new Set(masterExisting.map((d) => drawingLinkContent(d)));\n        let mergedIntoMaster = false;\n        this.drawingSyncBusy = true;\n        try {\n          master.history.silently(() => {\n            for (const otherId of ordered) {\n              if (otherId === masterId) continue;\n              const other = this.cellsById.get(otherId);\n              if (!other?.chart.drawings.supported) continue;\n              for (const d of other.chart.drawings.all()) {\n                const sig = drawingLinkContent(d);\n                if (masterContents.has(sig)) continue;\n                masterContents.add(sig);\n                master.chart.drawings.add(d.type, {\n                  paneId: d.paneId,\n                  anchors: d.anchors,\n                  style: d.style,\n                  text: d.text,\n                  locked: d.locked,\n                  visible: d.visible,\n                  showOn: d.showOn,\n                  props: cleanLinkProps(d.props),\n                  zIndex: d.zIndex\n                });\n                mergedIntoMaster = true;\n              }\n            }\n          });\n        } finally {\n          this.drawingSyncBusy = false;\n        }\n        if (mergedIntoMaster) this.relinkIdenticalDrawings();\n        if (master.chart.drawings.all().length === 0) continue;\n        for (const targetId of ordered) {\n          if (targetId === masterId) continue;\n          this.alignCellDrawings(targetId, [masterId]);\n        }\n      }\n    }\n  }\n  syncHistoryToPeers(originCell) {\n    if (this.drawingSyncBusy || this.destroyed) return;\n    const setting = this.syncOpts.drawings;\n    if (!setting || !originCell) return;\n    const market = this.drawingMarketOf(originCell);\n    const liveIds = new Set(originCell.chart.drawings.all().map((d) => d.id));\n    for (const targetId of this.drawingSyncTargets(originCell.id, setting)) {\n      const peer = this.cellsById.get(targetId);\n      if (!peer?.chart.drawings.supported) continue;\n      this.drawingSyncBusy = true;\n      try {\n        peer.history.silently(() => {\n          for (const d of [...peer.chart.drawings.all()]) {\n            const group = this.drawingLinks.get(this.drawingLinkKey(market, targetId, d.id));\n            if (!group) continue;\n            const origId = group.get(originCell.id);\n            if (origId != null && !liveIds.has(origId)) {\n              peer.chart.drawings.remove(d.id);\n              this.drawingLinks.delete(this.drawingLinkKey(market, targetId, d.id));\n              group.delete(targetId);\n            }\n          }\n        });\n      } finally {\n        this.drawingSyncBusy = false;\n      }\n      this.alignCellDrawings(targetId, [originCell.id]);\n    }\n  }\n  alignNewCellDrawings(preexisting) {\n    const setting = this.syncOpts.drawings;\n    if (!setting) return;\n    for (const id of [...this.cellsById.keys()]) {\n      if (preexisting.has(id)) continue;\n      const peers = this.drawingSyncTargets(id, setting).filter((p) => preexisting.has(p));\n      const mainOrdered = this.order.find((p) => peers.includes(p));\n      const orderedPeers = mainOrdered ? [mainOrdered, ...peers.filter((p) => p !== mainOrdered)] : peers;\n      this.alignCellDrawings(id, orderedPeers);\n    }\n    this.syncAllCellsFromMainLayout();\n  }`
        )
        .replace(
          `    chart.on("drawing:history", () => this.markStateDirty());`,
          `    chart.on("drawing:history", () => {\n      this.syncHistoryToPeers(cell);\n      this.markStateDirty();\n    });\n    chart.on("load:end", ({ bars } = {}) => {\n      if (bars > 0 || (chart.renderer?.renderer || chart.renderer)?.bars?.length > 0) {\n        this.drawingsSettled.set(cell.id, this.chartSymbolOf(cell));\n      }\n    });`
        )
        .replace(
          `      { id: "crosshair", label: this.t(TEXT24.syncCrosshair), checked: this.syncOpts.crosshair === true },`,
          `      { id: "crosshair", label: this.t(TEXT24.syncCrosshair), checked: this.syncOpts.crosshair === true },\n      { id: "drawings", label: "Drawings", checked: Boolean(this.syncOpts.drawings) },`
        )
        .replace(
          `    this.buildCells();\n    this.relinkIdenticalDrawings();\n    this.syncCellPresentation();\n    this.setActiveCell(bootActive`,
          `    this.buildCells();\n    this.relinkIdenticalDrawings();\n    if (this.syncOpts.drawings) this.syncAllCellsFromMainLayout();\n    this.syncCellPresentation();\n    this.setActiveCell(bootActive`
        )
        .replace(
          `      this.relinkIdenticalDrawings();\n      if (st.timezone) this.setTimezone(st.timezone);`,
          `      this.relinkIdenticalDrawings();\n      if (this.syncOpts.drawings) this.syncAllCellsFromMainLayout();\n      if (st.timezone) this.setTimezone(st.timezone);`
        )
        .replace(
          `    this.buildCells();\n    this.relinkIdenticalDrawings();\n    this.syncCellPresentation();\n    this.topbar.setLayout(this.def.id);`,
          `    this.buildCells();\n    this.relinkIdenticalDrawings();\n    if (this.syncOpts.drawings) this.syncAllCellsFromMainLayout();\n    this.syncCellPresentation();\n    this.topbar.setLayout(this.def.id);`
        )
        .replace(
          `    this.alignNewCellStyles(preexisting);\n    this.alignNewCellDrawings(preexisting);`,
          `    this.alignNewCellStyles(preexisting);\n    this.alignNewCellDrawings(preexisting);\n    if (this.syncOpts.drawings) this.syncAllCellsFromMainLayout();`
        )
        .replace(
          `    if (typeof ResizeObserver !== "undefined") {\n      this.fitRO = new ResizeObserver(() => this.fit());\n      this.fitRO.observe(host);\n    }`,
          `    if (typeof ResizeObserver !== "undefined") {\n      this.fitRO = new ResizeObserver(() => {\n        this._ncLastFitAt = 0;\n        this.fit();\n      });\n      this.fitRO.observe(host);\n    }`
        )
        .replace(
          `  setSymbol(symbol) {\n    const ticker = parseSymbol(symbol).ticker;`,
          `  setSymbol(symbol) {\n    this._ncLastFitAt = 0;\n    this._ncValKey = "";\n    const ticker = parseSymbol(symbol).ticker;`
        )
        .replace(
          `  setFitMode(on) {\n    if (on === this.fitMode) return;\n    this.fitMode = on;\n    this.fit();\n  }`,
          `  setFitMode(on) {\n    if (on === this.fitMode) return;\n    this._ncLastFitAt = 0;\n    this.fitMode = on;\n    this.fit();\n  }`
        )
        .replace(
          `  fit() {\n    this.fitKey = this.widthKey();`,
          `  fit() {\n    const now = performance.now();\n    if (this.layout && this._ncLastFitAt && now - this._ncLastFitAt < 280) {\n      this.fitKey = this.widthKey();\n      this.renderValues();\n      return;\n    }\n    this._ncLastFitAt = now;\n    this.fitKey = this.widthKey();`
        )
        .replace(
          `    if (!bar) {\n      this.ohlcEl.replaceChildren();\n      this.changeEl.textContent = "";\n      return;\n    }`,
          `    if (!bar) {\n      this._ncValKey = "";\n      if (!this._ncEmpty) {\n        this._ncEmpty = true;\n        this.ohlcEl.replaceChildren();\n      }\n      if (this._ncChgTxt !== "") {\n        this._ncChgTxt = "";\n        if (this._ncChgNode && this._ncChgNode.parentNode === this.changeEl) this._ncChgNode.nodeValue = "";\n        else this.changeEl.textContent = "";\n      }\n      return;\n    }\n    this._ncEmpty = false;`
        )
        .replace(
          `    this.changeEl.textContent = change;\n    this.changeEl.dataset.dir = up ? "up" : "down";\n    this.changeEl.style.color = ink;`,
          `    if (this._ncChgTxt !== change) {\n      this._ncChgTxt = change;\n      if (this._ncChgNode && this._ncChgNode.parentNode === this.changeEl && this.changeEl.childNodes.length === 1) {\n        this._ncChgNode.nodeValue = change;\n      } else {\n        const tn = doc.createTextNode(change);\n        this.changeEl.replaceChildren(tn);\n        this._ncChgNode = tn;\n      }\n    }\n    const dir = up ? "up" : "down";\n    if (this._ncChgDir !== dir) {\n      this._ncChgDir = dir;\n      this.changeEl.dataset.dir = dir;\n    }\n    if (this._ncChgInk !== ink) {\n      this._ncChgInk = ink;\n      this.changeEl.style.color = ink;\n    }`
        )
        .replace(
          `    const cell = (k, v) => {\n      const s = doc.createElement("span");\n      if (k) s.append(\`\${k} \`);\n      const b = doc.createElement("b");\n      b.dir = "ltr";\n      b.textContent = price(v);\n      b.style.color = ink;\n      s.appendChild(b);\n      return s;\n    };\n    const { level } = this.layout;\n    this.ohlcEl.replaceChildren(...readoutCells(level, this.readout, this.i18n).map((c) => cell(c.label, bar[c.key])));`,
          `    const { level } = this.layout;\n    const cells = readoutCells(level, this.readout, this.i18n);\n    const vKey = \`\${bar.time}|\${bar.open}|\${bar.high}|\${bar.low}|\${bar.close}|\${level}|\${this.readout}|\${ink}\`;\n    if (vKey === this._ncValKey && this.ohlcEl.childElementCount === cells.length) return;\n    this._ncValKey = vKey;\n    const pKey = \`\${level}|\${this.readout}|\${cells.map((c) => c.label).join(",")}\`;\n    if (this._ncPoolKey !== pKey || !Array.isArray(this._ncPool) || this._ncPool.length !== cells.length || this.ohlcEl.childElementCount !== cells.length) {\n      this._ncPoolKey = pKey;\n      this._ncPool = cells.map((c) => {\n        const s = doc.createElement("span");\n        if (c.label) s.append(\`\${c.label} \`);\n        const b = doc.createElement("b");\n        b.dir = "ltr";\n        const tn = doc.createTextNode("");\n        b.appendChild(tn);\n        s.appendChild(b);\n        return { s, b, tn, txt: "", col: "" };\n      });\n      this.ohlcEl.replaceChildren(...this._ncPool.map((p) => p.s));\n    }\n    for (let i = 0; i < cells.length; i += 1) {\n      const item = this._ncPool[i];\n      const nextTxt = price(bar[cells[i].key]);\n      if (item.txt !== nextTxt) {\n        item.txt = nextTxt;\n        item.tn.nodeValue = nextTxt;\n      }\n      if (item.col !== ink) {\n        item.col = ink;\n        item.b.style.color = ink;\n      }\n    }`
        )
        .replace(
          `    el.dataset.layout = this.mode;`,
          `    el.dataset.layout = this.mode;\n    if (el.ownerDocument?.body) el.ownerDocument.body.dataset.velaLayout = this.mode;`
        )
        .replace(
          `    this.el.dataset.layout = next;`,
          `    this.el.dataset.layout = next;\n    if (this.el.ownerDocument?.body) this.el.ownerDocument.body.dataset.velaLayout = next;`
        )
        .replace(
          `    if (tools.defaults) this.toolDefs = { ...tools.defaults };`,
          `    if (tools.defaults) {\n      let defs = { ...tools.defaults };\n      try {\n        if (!globalThis.localStorage?.getItem("nc_migrated_1px_black_v1")) {\n          defs = {};\n          globalThis.localStorage?.setItem("nc_migrated_1px_black_v1", "1");\n        }\n      } catch {}\n      this.toolDefs = defs;\n    }`
        )
        .replace(
          `    this.root = host.ownerDocument.createElement("div");`,
          `    this.root = host.ownerDocument.createElement("div");\n    this.root.className = "vela-cc-root";`
        )
        .replace(
          `    this.onHostMove = (e) => {\n      if (this.suspended) return;\n      if (this.dragging) return;`,
          `    this.onHostMove = (e) => {\n      if (this.suspended || this.dragging || (e.buttons & 1) !== 0) return;`
        )
        .replace(
          `  hostGutters() {\n    const view = this.host.ownerDocument.defaultView;\n    if (!view) return { toolbar: 0, scale: 0 };\n    const cs = view.getComputedStyle(this.host);\n    return {\n      toolbar: Number.parseFloat(cs.getPropertyValue("--vela-toolbar-gutter")) || 0,\n      scale: Number.parseFloat(cs.getPropertyValue("--vela-scale-gutter")) || 0\n    };\n  }`,
          `  hostGutters() {\n    const now = performance.now();\n    if (this._ncGutterCache && now - this._ncGutterAt < 500) return this._ncGutterCache;\n    const view = this.host.ownerDocument.defaultView;\n    if (!view) return { toolbar: 0, scale: 0 };\n    const cs = view.getComputedStyle(this.host);\n    this._ncGutterCache = {\n      toolbar: Number.parseFloat(cs.getPropertyValue("--vela-toolbar-gutter")) || 0,\n      scale: Number.parseFloat(cs.getPropertyValue("--vela-scale-gutter")) || 0\n    };\n    this._ncGutterAt = now;\n    return this._ncGutterCache;\n  }`
        )
        .replace(
          `  propagateCrosshair(originId, time, price = null) {\n    if (this.destroyed) return;\n    const setting = this.syncOpts.crosshair;\n    if (!setting) return;\n    const originTicker = parseSymbol(this.cellsById.get(originId)?.symbol ?? "").ticker;\n    for (const id of syncTargets(originId, setting, [...this.cellsById.keys()])) {\n      const follower = this.cellsById.get(id);\n      if (!follower) continue;\n      const comparable = originTicker !== "" && parseSymbol(follower.symbol).ticker === originTicker;\n      follower.chart.renderer.setExternalCrosshair(time, comparable ? price : null);\n    }\n  }`,
          `  propagateCrosshair(originId, time, price = null) {\n    if (this.destroyed) return;\n    const setting = this.syncOpts.crosshair;\n    if (!setting) return;\n    this._ncPendingCross = { originId, time, price };\n    const flush = () => {\n      this._ncCrossRaf = 0;\n      const p = this._ncPendingCross;\n      this._ncPendingCross = null;\n      if (!p || this.destroyed || !this.syncOpts.crosshair) return;\n      const originTicker = parseSymbol(this.cellsById.get(p.originId)?.symbol ?? "").ticker;\n      const ids = [...this.cellsById.keys()];\n      for (const id of syncTargets(p.originId, this.syncOpts.crosshair, ids)) {\n        const follower = this.cellsById.get(id);\n        if (!follower) continue;\n        const comparable = originTicker !== "" && parseSymbol(follower.symbol).ticker === originTicker;\n        const r = follower.chart?.renderer;\n        if (!r) continue;\n        r.setExternalCrosshair(p.time, comparable ? p.price : null);\n        const nr = r.renderer || r;\n        if (nr.scheduler && nr.scheduler.handle !== null && !nr.animator?.active && nr.scheduler.level <= 2) {\n          nr.scheduler.flushNow(0);\n        }\n      }\n    };\n    if (time === null) {\n      if (this._ncCrossRaf) { cancelAnimationFrame(this._ncCrossRaf); this._ncCrossRaf = 0; }\n      flush();\n      return;\n    }\n    if (!this._ncCrossRaf) this._ncCrossRaf = requestAnimationFrame(flush);\n  }`
        )
        .replace(
          `    queueMicrotask(() => {\n      if (this.destroyed || this.cellsById.get(cell.id) !== cell) return;\n      if (this.chartSymbolOf(cell) !== symbol) return;\n      this.drawingsSettled.set(cell.id, symbol);\n      const setting = this.syncOpts.drawings;\n      if (!setting) return;\n      this.alignCellDrawings(cell.id, this.drawingSyncTargets(cell.id, setting));\n    });`,
          `    queueMicrotask(() => {\n      if (this.destroyed || this.cellsById.get(cell.id) !== cell) return;\n      if (this.chartSymbolOf(cell) !== symbol) return;\n      this.drawingsSettled.set(cell.id, symbol);\n      const setting = this.syncOpts.drawings;\n      if (!setting) return;\n      const runWrap = globalThis.__ncRunAsGlobalSyncApply || ((fn) => fn());\n      runWrap(() => {\n        this.alignCellDrawings(cell.id, this.drawingSyncTargets(cell.id, setting));\n      });\n    });`
        )
        .replace(
          `    for (const { market, members } of byMarket) {\n      const cells = members.map((cellId) => ({\n        cellId,\n        drawings: (this.cellsById.get(cellId)?.chart.drawings.all() ?? []).filter((d) => !this.drawingLinks.has(this.drawingLinkKey(market, cellId, d.id)))\n      }));\n      for (const link of pairIdenticalDrawings(cells)) {\n        for (const [cellId, dId] of link) this.drawingLinks.set(this.drawingLinkKey(market, cellId, dId), link);\n      }\n    }`,
          `    for (const { market, members } of byMarket) {\n      const existingByContent = /* @__PURE__ */ new Map();\n      for (const cellId of members) {\n        for (const d of this.cellsById.get(cellId)?.chart.drawings.all() ?? []) {\n          const group = this.drawingLinks.get(this.drawingLinkKey(market, cellId, d.id));\n          if (!group) continue;\n          const sig = drawingLinkContent(d);\n          let groups = existingByContent.get(sig);\n          if (!groups) existingByContent.set(sig, groups = []);\n          if (!groups.includes(group)) groups.push(group);\n        }\n      }\n      const cells = members.map((cellId) => {\n        const unlinked = [];\n        for (const d of this.cellsById.get(cellId)?.chart.drawings.all() ?? []) {\n          if (this.drawingLinks.has(this.drawingLinkKey(market, cellId, d.id))) continue;\n          const sig = drawingLinkContent(d);\n          const group = existingByContent.get(sig)?.find((g) => !g.has(cellId));\n          if (group) {\n            group.set(cellId, d.id);\n            this.drawingLinks.set(this.drawingLinkKey(market, cellId, d.id), group);\n            continue;\n          }\n          unlinked.push(d);\n        }\n        return { cellId, drawings: unlinked };\n      });\n      for (const link of pairIdenticalDrawings(cells)) {\n        for (const [cellId, dId] of link) this.drawingLinks.set(this.drawingLinkKey(market, cellId, dId), link);\n      }\n    }`
        );
      src = src.replace(
        `  setTimeframe(timeframe) {\n    if (!this.inner || !this.fallback && timeframe === this.timeframe) return;\n    const shown = this.timeframe;\n    this.fallback = null;\n    if (timeframe === shown) {\n      this.projectMarket(this.symbol, timeframe);\n      this.deps.onMarketChanged(this.id);\n      return;\n    }\n    this.activeRangeId = null;\n    this.rangeBars = 0;\n    void this.inner.setMarket({ timeframe, bars: this.state.bars });\n    this.projectMarket(this.symbol, timeframe);\n    this.deps.onMarketChanged(this.id);\n  }`,
        `  _ncApplyTimeframeNow(timeframe, shown, checked = false) {\n    if (!this.inner || this.destroyed) return;\n    this.activeRangeId = null;\n    this.rangeBars = 0;\n    void this.inner.setMarket({ timeframe, bars: this.state.bars, ...(checked ? { __ncReplayChecked: true } : {}) });\n    this.projectMarket(this.symbol, timeframe);\n    this.deps.onMarketChanged(this.id);\n  }\n  setTimeframe(timeframe) {\n    if (!this.inner || !this.fallback && timeframe === this.timeframe) return;\n    const shown = this.timeframe;\n    this.fallback = null;\n    if (timeframe === shown) {\n      this.projectMarket(this.symbol, timeframe);\n      this.deps.onMarketChanged(this.id);\n      return;\n    }\n    if (this.inner.replay?.state?.active && typeof this.inner.replay?.canChangeResolution === "function") {\n      const reqSeq = (this._ncTfSeq = (this._ncTfSeq || 0) + 1);\n      void this.inner.replay.canChangeResolution(timeframe).then((ok) => {\n        if (this.destroyed || reqSeq !== this._ncTfSeq) return;\n        if (!ok) {\n          this.projectMarket(this.symbol, shown);\n          this.deps.onMarketChanged(this.id);\n          return;\n        }\n        this._ncApplyTimeframeNow(timeframe, shown, true);\n      });\n      return;\n    }\n    this._ncApplyTimeframeNow(timeframe, shown, false);\n  }`
      );
      if (
        !src.includes('_ncApplyTimeframeNow') ||
        !src.includes('__ncRunAsGlobalSyncApply') ||
        !src.includes('existingByContent') ||
        !src.includes('mergedIntoMaster') ||
        !src.includes('drawingLinkContent(ownDoc)') ||
        !src.includes('minWidth: "216px"') ||
        !src.includes('groupChartStyles(') ||
        !src.includes('toolTemplates?.save(this.toolTemplates)') ||
        !src.includes('if (!this.styleSyncBusy && this.booted) this.markStateDirty()') ||
        !src.includes('reset-time-scale') ||
        !src.includes('session-breaks') ||
        !src.includes('anchorX: opts.anchorX') ||
        !src.includes('state.timeframeFavorites = [...this.tfFavs];') ||
        !src.includes('cleanLinkProps(d.props)') ||
        !src.includes('syncAllCellsFromMainLayout()') ||
        !src.includes('noobchart:drawings-sync-changed') ||
        !src.includes('syncHistoryToPeers(cell)') ||
        !src.includes('vela-lp-tabs') ||
        !src.includes('volume: this.opts.volume ?? false') ||
        !src.includes('}, 200);') ||
        !src.includes('this._ncPool') ||
        !src.includes('this._ncChgNode') ||
        !src.includes('this._ncGutterCache') ||
        !src.includes('this._ncCrossRaf') ||
        !src.includes('vela-cc-root') ||
        !src.includes('velaLayout') ||
        !src.includes('border-radius: 10px; overflow: hidden; contain: layout style paint;')
      ) {
        throw new Error('Topbar/Workspace chart-polish patch failed to match chunk-4RHDE7YW.js');
      }
      return { contents: src, loader: 'js' };
    });
    buildApi.onLoad({ filter: /@luxalgo\/vela\/dist\/chunk-TU3IUIQG\.js$/ }, async (args) => {
      let src = await readFile(args.path, 'utf8');
      src = src.replace(
        `function zoneOffsetMs(ms, timeZone) {\n  if (!timeZone || timeZone === "UTC") return 0;`,
        `var __ncZoneOffCache = /* @__PURE__ */ new Map();\nfunction zoneOffsetMs(ms, timeZone) {\n  if (!timeZone || timeZone === "UTC") return 0;\n  const bucket = Math.floor(ms / 36e5);\n  const ck = \`\${timeZone}|\${bucket}\`;\n  const cached = __ncZoneOffCache.get(ck);\n  if (cached !== void 0) return cached;`
      ).replace(
        `    const asUTC = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));\n    return asUTC - ms;`,
        `    const asUTC = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));\n    const diff = asUTC - ms;\n    if (__ncZoneOffCache.size > 512) __ncZoneOffCache.clear();\n    __ncZoneOffCache.set(ck, diff);\n    return diff;`
      );
      if (!src.includes('__ncZoneOffCache')) {
        throw new Error('Timezone offset cache patch failed to match chunk-TU3IUIQG.js');
      }
      return { contents: src, loader: 'js' };
    });
    buildApi.onLoad({ filter: /@luxalgo\/vela-ui\/dist\/chunk-TGJNHUYV\.js$/ }, async (args) => {
      let src = await readFile(args.path, 'utf8');
      src = src
        .replace(
          `var recents = [ACCENT, BULLISH, BEARISH, WARNING, NEUTRAL];`,
          `var recents = [];`
        )
        .replace(
          `  if (recents.length > 10) recents.length = 10;\n}`,
          `  if (recents.length > 20) recents.length = 20;\n  globalThis.__ncCloudState?.customColors?.save(recents);\n}`
        )
        .replace(
          `  const renderRecents = () => {\n    recentSwatches.replaceChildren();\n    for (const c of recents) {`,
          `  const renderRecents = () => {\n    const synced = globalThis.__ncCloudState?.customColors?.load();\n    if (Array.isArray(synced)) recents = synced;\n    recentSwatches.replaceChildren();\n    for (const c of recents) {`
        )
        .replace(
          `  function pickHex(hex, custom = false) {\n    previewHex(hex);\n    addRecent(curHex);\n    customInput.value = curHex;\n    if (custom) renderRecents();\n  }`,
          `  function pickHex(hex, custom = false) {\n    previewHex(hex);\n    customInput.value = curHex;\n    if (custom) {\n      addRecent(curHex);\n      renderRecents();\n    }\n  }`
        );
      if (src.includes('[ACCENT, BULLISH, BEARISH, WARNING, NEUTRAL]') || !src.includes('globalThis.__ncCloudState?.customColors?.save(recents)')) {
        throw new Error('Custom color patch failed to match chunk-TGJNHUYV.js');
      }
      return { contents: src, loader: 'js' };
    });
    buildApi.onLoad({ filter: /@luxalgo\/vela\/dist\/chunk-P5CV6FJE\.js$/ }, async (args) => {
      let src = await readFile(args.path, 'utf8');
      src = src.replace('return `dw-${this.seq}`;',
        'return globalThis.__ncSyncGuardInstalled && globalThis.crypto?.randomUUID ? `dw-${crypto.randomUUID()}` : `dw-${this.seq}`;');
      const helper = `\nfunction raiseDrawingFlyout(menu) {\n  if (typeof menu.showPopover !== 'function') return;\n  const { left, top } = menu.getBoundingClientRect();\n  menu.setAttribute('popover', 'manual');\n  menu.style.position = 'fixed';\n  menu.style.inset = 'auto';\n  menu.style.margin = '0';\n  menu.style.color = 'inherit';\n  menu.style.left = left + 'px';\n  menu.style.maxWidth = Math.max(0, innerWidth - left - 6) + 'px';\n  menu.style.maxHeight = Math.max(0, innerHeight - 12) + 'px';\n  menu.showPopover();\n  menu.style.top = Math.max(6, Math.min(top, innerHeight - menu.getBoundingClientRect().height - 6)) + 'px';\n}\n`;
      const tvLineLabelPatch = `
    case "hline": {
      if (!pts[0]) return null;
      const y = pts[0][1];
      const place = text.place ?? "start";
      const side = text.side ?? "above";
      const align = place === "start" ? "left" : place === "end" ? "right" : "center";
      const x = place === "start" ? 8 : place === "end" ? Math.max(8, proj.width - 8) : proj.width / 2;
      const top = side === "middle" ? y - lh * lines / 2 : side === "below" ? y + 5 : y - 5 - lh * lines;
      return { x, top, align, middleGap: side === "middle", place };
    }
    case "hray": {
      if (!pts[0]) return null;
      const [x1, y1] = pts[0];
      const x2 = Math.max(x1 + 24, proj.width);
      const place = text.place ?? "start";
      const side = text.side ?? "above";
      const align = place === "start" ? "left" : place === "end" ? "right" : "center";
      const x = place === "start" ? x1 + 6 : place === "end" ? x2 - 6 : (x1 + x2) / 2;
      const top = side === "middle" ? y1 - lh * lines / 2 : side === "below" ? y1 + 5 : y1 - 5 - lh * lines;
      return { x, top, align, middleGap: side === "middle", place, anchorStartX: x1, anchorEndX: x2 };
    }
    case "trendline":
    case "ray":
    case "extendedline":
    case "infoline":
    case "trendangle":
    case "arrow": {
      if (pts.length < 2) return null;
      const [x1, y1] = pts[0];
      const [x2, y2] = pts[1];
      const [lx, ly] = x1 <= x2 ? [x1, y1] : [x2, y2];
      const [rx, ry] = x1 <= x2 ? [x2, y2] : [x1, y1];
      const segLen = Math.hypot(rx - lx, ry - ly);
      const place = text.place ?? "middle";
      const side = text.side ?? "above";
      const inset = Math.min(side === "middle" ? 6 : 4, segLen * 0.14);
      const cx = place === "start" ? lx : place === "end" ? rx : (lx + rx) / 2;
      const cy = place === "start" ? ly : place === "end" ? ry : (ly + ry) / 2;
      const xOff = place === "start" ? inset : place === "end" ? -inset : 0;
      const align = place === "start" ? "left" : place === "end" ? "right" : "center";
      const top = side === "middle" ? -(lh * lines) / 2 : side === "below" ? 5 : -5 - lh * lines;
      return {
        x: xOff,
        top,
        align,
        middleGap: side === "middle",
        place,
        isEndpointRotated: true,
        rotate: { angle: uprightLineAngle(x1, y1, x2, y2), cx, cy }
      };
    }`;
      const tvShowOnFold = `
  showOnFold(b) {
    const readVis = () => {
      const cur = b.live();
      if (cur.visibility && typeof cur.visibility === "object") return sanitizeTvVisibility(cur.visibility);
      if (Array.isArray(cur.showOn)) return tvVisibilityFromShowOn(cur.showOn);
      return defaultTvVisibility();
    };
    const isRowActiveOnHere = (v) => shownOnTimeframe(void 0, this.env.chartBarMs(), v);
    const summary = () => {
      const v = readVis();
      if (isFullTvVisibility(v)) return this.t(TEXT9.allTimeframes);
      if (!isRowActiveOnHere(v)) return this.t(TEXT9.hiddenOnThisTimeframe);
      const parts = [];
      for (const u of TV_VISIBILITY_UNITS) {
        const cur = v[u.key];
        if (!cur?.enabled) continue;
        const unitShort = u.key === "seconds" ? "s" : u.key === "minutes" ? "m" : u.key === "hours" ? "H" : u.key === "days" ? "D" : u.key === "weeks" ? "W" : "M";
        if (cur.min === u.minBound && cur.max === u.maxBound) parts.push(u.label);
        else parts.push(\`\${cur.min}-\${cur.max}\${unitShort}\`);
      }
      if (!parts.length && !v.ticks && !v.ranges) return this.t(TEXT9.nowhere);
      return parts.slice(0, 3).join(", ") || this.t(TEXT9.custom);
    };
    return this.fold(b, "show", this.t(TEXT9.showOn), summary, () => {
      const commitVis = (updater) => {
        const next = sanitizeTvVisibility(JSON.parse(JSON.stringify(readVis())));
        updater(next);
        b.edit({ visibility: isFullTvVisibility(next) ? void 0 : next, showOn: void 0 });
      };
      const list = document.createElement("div");
      list.className = "vela-dsp-vis-list";
      const makeCheckRow = (labelText, getter, onToggle) => {
        const rowEl = document.createElement("div");
        rowEl.className = "vela-dsp-vis-row";
        const lbl = document.createElement("label");
        lbl.className = "vela-dsp-vis-chk";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.addEventListener("change", () => onToggle(cb.checked));
        const sp = document.createElement("span");
        sp.textContent = labelText;
        lbl.append(cb, sp);
        rowEl.appendChild(lbl);
        b.watch(() => { cb.checked = Boolean(getter(readVis())); });
        return rowEl;
      };
      list.appendChild(makeCheckRow("Ticks", (v) => v.ticks !== false, (en) => commitVis((v) => { v.ticks = en; })));
      for (const u of TV_VISIBILITY_UNITS) {
        const rowEl = document.createElement("div");
        rowEl.className = "vela-dsp-vis-row";
        const lbl = document.createElement("label");
        lbl.className = "vela-dsp-vis-chk";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        const sp = document.createElement("span");
        sp.textContent = u.label;
        lbl.append(cb, sp);

        const controls = document.createElement("div");
        controls.className = "vela-dsp-vis-ctrl";

        const minInp = document.createElement("input");
        minInp.type = "number";
        minInp.className = "vela-dsp-vis-num";
        minInp.min = String(u.minBound);
        minInp.max = String(u.maxBound);

        const maxInp = document.createElement("input");
        maxInp.type = "number";
        maxInp.className = "vela-dsp-vis-num";
        maxInp.min = String(u.minBound);
        maxInp.max = String(u.maxBound);

        const sliderWrap = document.createElement("div");
        sliderWrap.className = "vela-dsp-vis-slider";
        const trackBg = document.createElement("div");
        trackBg.className = "vela-dsp-vis-track";
        const fillBar = document.createElement("div");
        fillBar.className = "vela-dsp-vis-fill";
        trackBg.appendChild(fillBar);

        const rangeMin = document.createElement("input");
        rangeMin.type = "range";
        rangeMin.min = String(u.minBound);
        rangeMin.max = String(u.maxBound);
        rangeMin.step = "1";

        const rangeMax = document.createElement("input");
        rangeMax.type = "range";
        rangeMax.min = String(u.minBound);
        rangeMax.max = String(u.maxBound);
        rangeMax.step = "1";

        sliderWrap.append(trackBg, rangeMin, rangeMax);
        controls.append(minInp, sliderWrap, maxInp);
        rowEl.append(lbl, controls);

        const syncVisual = (st) => {
          const span = Math.max(1, u.maxBound - u.minBound);
          const leftPct = ((st.min - u.minBound) / span) * 100;
          const rightPct = ((st.max - u.minBound) / span) * 100;
          fillBar.style.left = \`\${leftPct}%\`;
          fillBar.style.width = \`\${Math.max(0, rightPct - leftPct)}%\`;
          rowEl.toggleAttribute("data-disabled", !st.enabled);
          rangeMin.style.zIndex = st.min >= u.maxBound - 1 ? "4" : "2";
        };
        const applyRange = (nextMinRaw, nextMaxRaw) => {
          let lo = Math.max(u.minBound, Math.min(u.maxBound, Math.round(Number(nextMinRaw))));
          let hi = Math.max(u.minBound, Math.min(u.maxBound, Math.round(Number(nextMaxRaw))));
          if (lo > hi) { const tmp = lo; lo = hi; hi = tmp; }
          commitVis((v) => {
            v[u.key] = { ...v[u.key], min: lo, max: hi };
          });
        };
        cb.addEventListener("change", () => commitVis((v) => { v[u.key] = { ...v[u.key], enabled: cb.checked }; }));
        rangeMin.addEventListener("input", () => {
          const hi = Number(rangeMax.value);
          const lo = Math.min(Number(rangeMin.value), hi);
          rangeMin.value = String(lo);
          minInp.value = String(lo);
          applyRange(lo, hi);
        });
        rangeMax.addEventListener("input", () => {
          const lo = Number(rangeMin.value);
          const hi = Math.max(Number(rangeMax.value), lo);
          rangeMax.value = String(hi);
          maxInp.value = String(hi);
          applyRange(lo, hi);
        });
        minInp.addEventListener("change", () => applyRange(minInp.value || u.minBound, maxInp.value || u.maxBound));
        maxInp.addEventListener("change", () => applyRange(minInp.value || u.minBound, maxInp.value || u.maxBound));
        minInp.addEventListener("keydown", (e) => e.stopPropagation());
        maxInp.addEventListener("keydown", (e) => e.stopPropagation());

        b.watch(() => {
          const st = readVis()[u.key];
          cb.checked = Boolean(st.enabled);
          if (document.activeElement !== minInp) minInp.value = String(st.min);
          if (document.activeElement !== maxInp) maxInp.value = String(st.max);
          rangeMin.value = String(st.min);
          rangeMax.value = String(st.max);
          syncVisual(st);
        });
        list.appendChild(rowEl);
      }
      list.appendChild(makeCheckRow("Ranges", (v) => v.ranges !== false, (en) => commitVis((v) => { v.ranges = en; })));

      const note = document.createElement("div");
      note.className = "vela-dsp-note";
      b.watch(() => {
        const v = readVis();
        const hiddenHere = !isRowActiveOnHere(v);
        note.hidden = !hiddenHere;
        const noneAll = !v.ticks && !v.ranges && TV_VISIBILITY_UNITS.every((u) => !v[u.key]?.enabled);
        note.textContent = noneAll ? this.t(TEXT9.hiddenOnEveryTimeframe) : this.t(TEXT9.hiddenOnThisTimeframe);
      });
      return [list, note];
    });
  }`;
      src = (src + helper)
        .replace(
          `import { icon, iconAt, WARNING, ACCENT, NEUTRAL, INFO, BULLISH, BEARISH, CATEGORICAL, sanitizeShowOn,`,
          `import { TV_VISIBILITY_UNITS, defaultTvVisibility, sanitizeTvVisibility, isFullTvVisibility, tvVisibilityFromShowOn, icon, iconAt, WARNING, ACCENT, NEUTRAL, INFO, BULLISH, BEARISH, CATEGORICAL, sanitizeShowOn,`
        )
        .replace(
          `    if ("showOn" in patch) d.showOn = sanitizeShowOn(patch.showOn);`,
          `    if ("showOn" in patch) d.showOn = sanitizeShowOn(patch.showOn);\n    if ("visibility" in patch) d.visibility = sanitizeTvVisibility(patch.visibility);`
        )
        .replace(
          `    return this.drawings.filter((d) => shownOnTimeframe(d.showOn, barMs));`,
          `    return this.drawings.filter((d) => shownOnTimeframe(d.showOn, barMs, d.visibility));`
        )
        .replace(
          `        d.showOn = doc.showOn ? [...doc.showOn] : void 0;`,
          `        d.showOn = doc.showOn ? [...doc.showOn] : void 0;\n        d.visibility = doc.visibility ? sanitizeTvVisibility(doc.visibility) : void 0;`
        )
        .replace(
          `  showOn: msg("drawing.settings.showOn", "Show on"),`,
          `  showOn: msg("drawing.settings.showOn", "Visibility"),`
        )
        .replace(
          `var LINE_LABEL_TYPES = /* @__PURE__ */ new Set(["trendline", "ray", "extendedline", "infoline", "trendangle"]);`,
          `var LINE_LABEL_TYPES = /* @__PURE__ */ new Set(["trendline", "ray", "extendedline", "infoline", "trendangle", "arrow", "hline", "hray"]);`
        )
        .replace(
          `    case "hline":\n      return pts[0] ? { x: pts[0][0] + 8, top: pts[0][1] - 4 - lh * lines, align: "left" } : null;\n    // above the line\n    case "trendline":\n    case "ray":\n    case "extendedline":\n    case "infoline":\n    case "trendangle": {\n      if (pts.length < 2) return null;\n      const [x1, y1] = pts[0];\n      const [x2, y2] = pts[1];\n      const t9 = text.place === "start" ? 0.12 : text.place === "end" ? 0.88 : 0.5;\n      const below = text.side === "below";\n      return {\n        x: 0,\n        top: below ? 6 : -6 - lh * lines,\n        align: "center",\n        rotate: { angle: uprightLineAngle(x1, y1, x2, y2), cx: x1 + (x2 - x1) * t9, cy: y1 + (y2 - y1) * t9 }\n      };\n    }`,
          tvLineLabelPatch
        )
        .replace(
          `    if (d.type !== "text" && d.type !== "box") {\n      ctx.lineJoin = "round";\n      ctx.lineWidth = 3;\n      ctx.strokeStyle = theme.background;\n      lines.forEach((line, i) => ctx.strokeText(line, layout.x, layout.top + i * lh));\n    }`,
          `    if (layout.middleGap) {\n      const maxW = Math.max(4, ...lines.map((line) => ctx.measureText(line).width));\n      let gx = layout.align === "center" ? layout.x - maxW / 2 - 5 : layout.align === "right" ? layout.x - maxW - 5 : layout.x - 5;\n      let gw = maxW + 10;\n      if (layout.isEndpointRotated && layout.place === "end") {\n        gw = Math.max(gw, 2 - gx);\n      } else if (layout.isEndpointRotated && layout.place === "start") {\n        const rightEdge = layout.x + maxW + 5;\n        gx = Math.min(gx, -2);\n        gw = Math.max(gw, rightEdge - gx);\n      } else if (layout.anchorEndX != null && layout.place === "end") {\n        gw = Math.max(gw, layout.anchorEndX + 2 - gx);\n      } else if (layout.anchorStartX != null && layout.place === "start") {\n        const rightEdge = layout.x + maxW + 5;\n        gx = Math.min(gx, layout.anchorStartX - 2);\n        gw = Math.max(gw, rightEdge - gx);\n      }\n      ctx.save();\n      ctx.globalCompositeOperation = "destination-out";\n      ctx.fillStyle = "#000";\n      ctx.fillRect(gx, layout.top - 2, gw, lines.length * lh + 4);\n      ctx.restore();\n    } else if (d.type !== "text" && d.type !== "box") {\n      ctx.lineJoin = "round";\n      ctx.lineWidth = 3;\n      ctx.strokeStyle = theme.background;\n      lines.forEach((line, i) => ctx.strokeText(line, layout.x, layout.top + i * lh));\n    }`
        )
        .replace(
          `        const place = row(\n          this.t(TEXT9.place),\n          this.seg(b, this.t(TEXT9.positionAlongTheLine), [\n            { value: "start", html: this.t(TEXT9.start) },\n            { value: "middle", html: this.t(TEXT9.middle) },\n            { value: "end", html: this.t(TEXT9.end) }\n          ], () => b.live().text?.place ?? "middle", (v) => b.edit({ "text.place": v }), true)\n        );\n        const side = row(\n          this.t(TEXT9.side),\n          this.seg(b, this.t(TEXT9.sideOfTheLine), [\n            { value: "above", html: this.t(TEXT9.above) },\n            { value: "below", html: this.t(TEXT9.below) }\n          ], () => b.live().text?.side ?? "above", (v) => b.edit({ "text.side": v }), true)\n        );`,
          `        const defPlace = type === "hline" || type === "hray" ? "start" : "middle";\n        const place = row(\n          this.t(TEXT9.place),\n          this.seg(b, this.t(TEXT9.positionAlongTheLine), [\n            { value: "start", html: this.t(TEXT9.start) },\n            { value: "middle", html: this.t(TEXT9.middle) },\n            { value: "end", html: this.t(TEXT9.end) }\n          ], () => b.live().text?.place ?? defPlace, (v) => b.edit({ "text.place": v }), true)\n        );\n        const side = row(\n          this.t(TEXT9.side),\n          this.seg(b, this.t(TEXT9.sideOfTheLine), [\n            { value: "above", html: this.t(TEXT9.above) },\n            { value: "middle", html: this.t(TEXT9.middle) },\n            { value: "below", html: this.t(TEXT9.below) }\n          ], () => b.live().text?.side ?? "above", (v) => b.edit({ "text.side": v }), true)\n        );`
        )
        .replace(
          `  showOnFold(b) {\n    const bands = () => b.live().showOn;\n    let pickedCustom = false;\n    const mode = () => pickedCustom && bands() ? "custom" : modeOf(bands());\n    const here = timeframeBandOf(this.env.chartBarMs());\n    const summary = () => {\n      const s = bands();\n      if (!s) return this.t(TEXT9.allTimeframes);\n      if (mode() === "intraday") return this.t(TEXT9.intraday);\n      if (mode() === "higher") return this.t(TEXT9.n1HAndUp);\n      if (s.length === 0) return this.t(TEXT9.nowhere);\n      return s.map((k) => {\n        const band = TIMEFRAME_BANDS.find((t9) => t9.key === k);\n        return band ? this.t(band.label) : k;\n      }).join(", ");\n    };\n    return this.fold(b, "show", this.t(TEXT9.showOn), summary, () => {\n      const set = (next) => b.edit({ showOn: next });\n      const pick = this.seg(\n        b,\n        this.t(TEXT9.showOn),\n        [\n          { value: "all", html: this.t(TEXT9.all) },\n          { value: "intraday", html: this.t(TEXT9.intraday) },\n          { value: "higher", html: this.t(TEXT9.n1HAndUp) },\n          { value: "custom", html: this.t(TEXT9.custom) }\n        ],\n        mode,\n        (v) => {\n          pickedCustom = v === "custom";\n          if (v === "all") set(void 0);\n          else if (v === "intraday") set([...INTRADAY]);\n          else if (v === "higher") set([...HIGHER]);\n          else set([...bands() ?? TIMEFRAME_BANDS.map((t9) => t9.key)]);\n        },\n        true\n      );\n      const grid = document.createElement("div");\n      grid.className = "vela-dsp-tf";\n      for (const band of TIMEFRAME_BANDS) {\n        const btn = document.createElement("button");\n        btn.type = "button";\n        btn.textContent = this.t(band.label);\n        if (band.key === here) {\n          btn.dataset.here = "";\n          btn.title = this.t(TEXT9.chartTimeframe);\n        }\n        btn.addEventListener("click", () => {\n          const cur = new Set(bands() ?? []);\n          if (cur.has(band.key)) cur.delete(band.key);\n          else cur.add(band.key);\n          set(TIMEFRAME_BANDS.map((t9) => t9.key).filter((k) => cur.has(k)));\n        });\n        b.watch(() => btn.setAttribute("aria-pressed", String(bands()?.includes(band.key) ?? true)));\n        grid.appendChild(btn);\n      }\n      const note = document.createElement("div");\n      note.className = "vela-dsp-note";\n      b.watch(() => {\n        grid.hidden = mode() !== "custom";\n        const s = bands();\n        const hidden = s != null && here != null && !s.includes(here);\n        note.hidden = !hidden;\n        note.textContent = s?.length === 0 ? this.t(TEXT9.hiddenOnEveryTimeframe) : this.t(TEXT9.hiddenOnThisTimeframe);\n      });\n      return [pick, grid, note];\n    });\n  }`,
          tvShowOnFold
        )
        .replace(
          `function clonePlain(value) {\n  const sc = globalThis.structuredClone;\n  return sc ? sc(value) : JSON.parse(JSON.stringify(value));\n}`,
          `function clonePlain(value) {\n  if (value === null || typeof value !== "object") return value;\n  if (Array.isArray(value)) {\n    const out = new Array(value.length);\n    for (let i = 0; i < value.length; i += 1) out[i] = clonePlain(value[i]);\n    return out;\n  }\n  const proto = Object.getPrototypeOf(value);\n  if (proto === Object.prototype || proto === null) {\n    const out = {};\n    for (const k in value) {\n      if (Object.prototype.hasOwnProperty.call(value, k)) out[k] = clonePlain(value[k]);\n    }\n    return out;\n  }\n  const sc = globalThis.structuredClone;\n  return sc ? sc(value) : JSON.parse(JSON.stringify(value));\n}`
        )
        .replace(
          `var STYLE_REV = "1";`,
          `var STYLE_REV = "2";`
        )
        .replace(
          `.vela-dialog.vela-dsp { pointer-events: auto; width: 360px;`,
          `.vela-dialog.vela-dsp { pointer-events: auto; width: 396px;`
        )
        .replace(
          `.vela-dsp-tf > button[data-here]::after { content: ''; position: absolute; top: 3px; inset-inline-end: 3px; width: 5px; height: 5px; border-radius: 50%; background: \${t.selected.bg}; }`,
          `.vela-dsp-tf > button[data-here]::after { content: ''; position: absolute; top: 3px; inset-inline-end: 3px; width: 5px; height: 5px; border-radius: 50%; background: \${t.selected.bg}; }
.vela-dsp-vis-list { display: flex; flex-direction: column; gap: 8px; }
.vela-dsp-vis-row { display: flex; align-items: center; gap: 10px; min-height: 28px; }
.vela-dsp-vis-row[data-disabled] .vela-dsp-vis-ctrl { opacity: 0.45; }
.vela-dsp-vis-chk { display: inline-flex; align-items: center; gap: 8px; flex: 0 0 92px; cursor: pointer; font-size: 13px; color: \${t.fg.bright}; user-select: none; }
.vela-dsp-vis-chk > input[type='checkbox'] { width: 15px; height: 15px; margin: 0; accent-color: \${t.selected.bg}; cursor: pointer; border-radius: 3px; }
.vela-dsp-vis-ctrl { flex: 1 1 auto; display: flex; align-items: center; gap: 8px; min-width: 0; }
.vela-dsp-vis-num { width: 58px; height: 28px; box-sizing: border-box; padding: 0 7px; border-radius: \${t.radius.md}; border: 1px solid \${t.border.strong}; background: transparent; color: \${t.fg.bright}; font: inherit; font-variant-numeric: tabular-nums; outline: none; text-align: left; }
.vela-dsp-vis-num:not(:focus)::-webkit-outer-spin-button,
.vela-dsp-vis-num:not(:focus)::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
.vela-dsp-vis-num:focus { border-color: \${t.selected.bg}; }
.vela-dsp-vis-slider { position: relative; flex: 1 1 auto; height: 22px; min-width: 68px; display: flex; align-items: center; }
.vela-dsp-vis-track { position: relative; width: 100%; height: 4px; border-radius: 999px; background: \${t.border.strong}; overflow: hidden; pointer-events: none; }
.vela-dsp-vis-fill { position: absolute; top: 0; bottom: 0; background: \${t.fg.bright}; border-radius: 999px; }
.vela-dsp-vis-slider > input[type='range'] { -webkit-appearance: none; appearance: none; position: absolute; inset: 0; width: 100%; height: 22px; margin: 0; background: transparent; pointer-events: none; outline: none; }
.vela-dsp-vis-slider > input[type='range']::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 13px; height: 13px; border-radius: 50%; background: \${t.bg}; border: 2px solid \${t.fg.bright}; cursor: pointer; pointer-events: auto; box-shadow: 0 1px 2px rgba(0,0,0,0.2); }
.vela-dsp-vis-slider > input[type='range']::-moz-range-thumb { width: 13px; height: 13px; border-radius: 50%; background: \${t.bg}; border: 2px solid \${t.fg.bright}; cursor: pointer; pointer-events: auto; box-shadow: 0 1px 2px rgba(0,0,0,0.2); }`
        )
        .replace(/announceSurface\(fly, true, "menu", cell\);/g, 'raiseDrawingFlyout(fly);\n    announceSurface(fly, true, "menu", cell);')
        .replace(
          `    ui.show();\n    this.layoutPanes(panes);`,
          `    ui.show();\n    globalThis.__ncBringToFront?.(ui.positioner);\n    this.layoutPanes(panes);`
        )
        .replace(
          `    ui.show();\n    if (toolbar) this.placeBeside(ui, toolbar, anchor);`,
          `    ui.show();\n    if (toolbar) this.placeBeside(ui, toolbar, anchor);\n    globalThis.__ncBringToFront?.(ui.positioner);`
        )
        .replace(
          `  closeOpenPopovers();\n    this.refreshVisibility = null;`,
          `  closeOpenPopovers();\n    globalThis.__ncCloudState?.closeActiveTemplateMenu?.();\n    this.refreshVisibility = null;`
        )
        .replace(
          `  resetAction() {\n    const b = this.dialogButton(this.t(TEXT2.resetDefaults), false, () => this.resetToDefaults());\n    b.style.marginRight = "auto";\n    return b;\n  }`,
          `  resetAction() {\n    const bridge = globalThis.__ncCloudState;\n    if (!bridge?.createTemplateControl || !bridge?.indTemplates) {\n      const b = this.dialogButton(this.t(TEXT2.resetDefaults), false, () => this.resetToDefaults());\n      b.style.marginRight = "auto";\n      return b;\n    }\n    const indKeyOf = () => this.row?.scriptId || this.row?.type || this.row?.title || "indicator";\n    return bridge.createTemplateControl({\n      isDark: () => this.isDarkTheme(),\n      getTemplates: () => bridge.indTemplates.load(indKeyOf()),\n      onApplyDefaults: () => this.resetToDefaults(),\n      onSaveTemplate: (name) => {\n        const r = this.row;\n        if (r) bridge.indTemplates.save(indKeyOf(), name, r.values, r.propValues);\n      },\n      onApplyTemplate: (tpl) => {\n        const row2 = this.row;\n        if (!row2 || !tpl) return;\n        const snap = this.snapshot;\n        const propSnap = this.propSnapshot;\n        for (const inp of row2.inputs) {\n          if (tpl.values && Object.prototype.hasOwnProperty.call(tpl.values, inp.key)) {\n            const next = tpl.values[inp.key];\n            if (row2.values[inp.key] !== next) {\n              row2.values[inp.key] = next;\n              this.host.onChange?.({ indicatorId: row2.id, key: inp.key, value: next });\n            }\n          }\n        }\n        for (const p of row2.props) {\n          if (tpl.propValues && Object.prototype.hasOwnProperty.call(tpl.propValues, p.key)) {\n            const next = tpl.propValues[p.key];\n            if (row2.propValues[p.key] !== next) {\n              row2.propValues[p.key] = next;\n              this.host.onChange?.({ indicatorId: row2.id, key: p.key, value: next, kind: "prop" });\n            }\n          }\n        }\n        this.open(row2);\n        if (snap) this.snapshot = snap;\n        if (propSnap) this.propSnapshot = propSnap;\n      },\n      onDeleteTemplate: (name) => bridge.indTemplates.remove(indKeyOf(), name)\n    });\n  }`
        )
        .replace(
          `      footer: (foot) => {\n        foot.style.cssText = \`padding:10px 14px;display:flex;align-items:center;justify-content:flex-start;gap:8px;\`;\n        const resetBtn = document.createElement("button");\n        resetBtn.type = "button";\n        resetBtn.textContent = this.t(TEXT6.resetDefaults);\n        resetBtn.className = "vela-sd-btn";\n        resetBtn.addEventListener("click", () => this.onReset?.());\n        foot.appendChild(resetBtn);\n      },`,
          `      footer: (foot) => {\n        foot.style.cssText = \`padding:10px 14px;display:flex;align-items:center;justify-content:flex-start;gap:8px;\`;\n        const bridge = globalThis.__ncCloudState;\n        if (bridge?.createTemplateControl && bridge?.chartTemplates) {\n          foot.appendChild(bridge.createTemplateControl({\n            getTemplates: () => bridge.chartTemplates.load(),\n            onApplyDefaults: () => this.onReset?.(),\n            onSaveTemplate: (name) => {\n              const cfg = this.getLiveConfig ? this.getLiveConfig() : this.config;\n              bridge.chartTemplates.save(name, cfg);\n            },\n            onApplyTemplate: (tpl) => {\n              if (!tpl?.config) return;\n              const next = this.onImport?.(tpl.config) || tpl.config;\n              this.refresh(next);\n            },\n            onDeleteTemplate: (name) => bridge.chartTemplates.remove(name)\n          }));\n        } else {\n          const resetBtn = document.createElement("button");\n          resetBtn.type = "button";\n          resetBtn.textContent = this.t(TEXT6.resetDefaults);\n          resetBtn.className = "vela-sd-btn";\n          resetBtn.addEventListener("click", () => this.onReset?.());\n          foot.appendChild(resetBtn);\n        }\n      },`
        )
        .replace(
          `    closeOpenPopovers();\n    closeWidthPopover();\n    const ui = this.ui;`,
          `    closeOpenPopovers();\n    closeWidthPopover();\n    globalThis.__ncCloudState?.closeActiveTemplateMenu?.();\n    const ui = this.ui;`
        )
        .replace(
          `  resetToDefault: msg("drawing.settings.resetToDefault", "Reset to default"),\n  saveAsStyle: msg("drawing.settings.saveAsStyle", "Save as style…"),`,
          `  resetToDefault: msg("drawing.settings.resetToDefault", "Apply Default Drawing Template"),\n  saveAsStyle: msg("drawing.settings.saveAsStyle", "Save Drawing Template As..."),`
        )
        .replace(
          `          x.addEventListener("click", (e) => {\n            e.stopPropagation();\n            b.actions.preview?.(null);\n            b.actions.removeTemplate?.(tpl.name);\n            fill2();\n            refresh();\n          });`,
          `          x.addEventListener("click", (e) => {\n            e.stopPropagation();\n            const delFn = () => {\n              b.actions.preview?.(null);\n              b.actions.removeTemplate?.(tpl.name);\n              fill2();\n              refresh();\n            };\n            const confirmFn = globalThis.__ncCloudState?.confirmDeleteTemplate;\n            if (confirmFn) confirmFn(this.templateName(tpl), "drawing template", delFn);\n            else delFn();\n          });`
        )
        .replace(
          `      if (builtins.length) {\n        el.appendChild(menuHeading(this.t(TEXT9.presets)));\n        for (const tpl of builtins) el.appendChild(item(tpl, false));\n      }\n      if (saved.length) {\n        el.appendChild(menuHeading(this.t(TEXT9.saved)));\n        for (const tpl of saved) el.appendChild(item(tpl, true));\n      }\n      if (builtins.length || saved.length) el.appendChild(separator());\n      if (b.actions.saveTemplate) el.appendChild(this.saveRow(b, fill2, refresh));\n      const reset = document.createElement("button");\n      reset.type = "button";\n      reset.className = "vela-dsp-mi";\n      reset.setAttribute("role", "menuitem");\n      reset.appendChild(menuText(this.t(TEXT9.resetToDefault)));\n      reset.addEventListener("click", () => {\n        b.actions.resetSettings();\n        pop.hide();\n        b.rebuild();\n      });\n      el.appendChild(reset);`,
          `      if (b.actions.saveTemplate) el.appendChild(this.saveRow(b, fill2, refresh));\n      const reset = document.createElement("button");\n      reset.type = "button";\n      reset.className = "vela-dsp-mi";\n      reset.setAttribute("role", "menuitem");\n      reset.appendChild(menuText(this.t(TEXT9.resetToDefault)));\n      reset.addEventListener("click", () => {\n        b.actions.resetSettings();\n        pop.hide();\n        b.rebuild();\n      });\n      el.appendChild(reset);\n      if (saved.length || builtins.length) el.appendChild(separator());\n      if (saved.length) {\n        for (const tpl of saved) el.appendChild(item(tpl, true));\n      }\n      if (builtins.length) {\n        el.appendChild(menuHeading(this.t(TEXT9.presets)));\n        for (const tpl of builtins) el.appendChild(item(tpl, false));\n      }`
        )
        .replace(
          `    this.settingsDialog.toggle(\n      this.getConfig(),\n      (patch) => this.applyConfig(patch),\n      (json) => this.applyConfig(json),`,
          `    this.settingsDialog.getLiveConfig = () => this.getConfig();\n    this.settingsDialog.toggle(\n      this.getConfig(),\n      (patch) => this.applyConfig(patch),\n      (json) => { this.applyConfig(json); return this.getConfig(); },`
        )
        .replace(
          `    this.host.appendChild(el);\n    this.el = el;`,
          `    this.host.appendChild(el);\n    this.el = el;\n    globalThis.__ncBringToFront?.(el);`
        )
        .replace(
          `  position(anchor) {\n    const el = this.el;\n    if (!el) return;\n    const host = this.host.getBoundingClientRect();\n    const w = el.offsetWidth;\n    const h = el.offsetHeight;\n    const gap = 10;\n    let left = host.width / 2 - w / 2;\n    let top = 12;\n    if (anchor) {\n      left = anchor.x + anchor.w / 2 - w / 2;\n      top = anchor.y - h - gap;\n      if (top < 4) top = anchor.y + anchor.h + gap;\n    }\n    el.style.left = \`\${Math.max(4, Math.min(left, host.width - w - 4))}px\`;\n    el.style.top = \`\${Math.max(4, Math.min(top, host.height - h - 4))}px\`;\n  }`,
          `  position(anchor) {\n    const el = this.el;\n    if (!el) return;\n    const host = this.host.getBoundingClientRect();\n    const w = el.offsetWidth;\n    const h = el.offsetHeight;\n    let savedPos = null;\n    try {\n      const st = globalThis.__ncCloudStorage ?? globalThis.localStorage;\n      const rawPos = JSON.parse(st?.getItem('noobchart_dpop_pos_v1') || 'null');\n      if (rawPos && Number.isFinite(rawPos.x) && Number.isFinite(rawPos.y)) savedPos = rawPos;\n    } catch {}\n    const gap = 10;\n    let left = savedPos ? savedPos.x : host.width / 2 - w / 2;\n    let top = savedPos ? savedPos.y : 12;\n    if (!savedPos && anchor) {\n      left = anchor.x + anchor.w / 2 - w / 2;\n      top = anchor.y - h - gap;\n      if (top < 4) top = anchor.y + anchor.h + gap;\n    }\n    el.style.left = \`\${Math.max(4, Math.min(left, host.width - w - 4))}px\`;\n    el.style.top = \`\${Math.max(4, Math.min(top, host.height - h - 4))}px\`;\n    globalThis.__ncBringToFront?.(el);\n  }`
        )
        .replace(
          `      const up = () => {\n        b.style.cursor = "grab";\n        window.removeEventListener("pointermove", move);\n        window.removeEventListener("pointerup", up);\n        window.removeEventListener("pointercancel", up);\n      };`,
          `      const up = () => {\n        b.style.cursor = "grab";\n        try {\n          const x = parseFloat(el.style.left);\n          const y = parseFloat(el.style.top);\n          if (Number.isFinite(x) && Number.isFinite(y)) {\n            const st = globalThis.__ncCloudStorage ?? globalThis.localStorage;\n            st?.setItem('noobchart_dpop_pos_v1', JSON.stringify({ x, y }));\n          }\n        } catch {}\n        window.removeEventListener("pointermove", move);\n        window.removeEventListener("pointerup", up);\n        window.removeEventListener("pointercancel", up);\n      };`
        )
        .replace(
          `    const pop = el.closest(".vela-popover");\n    return pop != null && this.host.contains(pop);`,
          `    if (el.closest(".nc-fav-drawbar, .nc-dtb-fav-btn, .replay-dock, .nc-ds-tpl-menu")) return true;\n    const pop = el.closest(".vela-popover");\n    return pop != null && this.host.contains(pop);`
        )
        .replace(
          `    guide(a.time);\n    if (b) guide(b.time);`,
          `    /* no-side-guides */`
        )
        .replace(
          `      if (!freeMatch && this.drawings && (e.ctrlKey || e.metaKey) && this.regionAt(x, y) === "data" && this.deps.drawingsMarqueeStart?.(x, y)) {`,
          `      if (!freeMatch && this.drawings && (e.ctrlKey || e.metaKey) && this.regionAt(x, y) === "data" && this.deps.drawingsMarqueeStart?.(x, y)) {\n        if (e.ctrlKey) this.rightCancelled = true;`
        )
        .replace(
          `  setSelection(ids) {\n    this.selectedIds = new Set(ids);\n    if (ids.length >= 2) this.openSettingsForSelection(ids);\n    else if (this.popupMulti) {\n      this.popupMulti = false;\n      this.popup.close();\n      if (ids.length === 1) this.openSettingsById(ids[0], 0, 0);\n    }\n    this.render();\n  }`,
          `  setSelection(ids) {\n    const prev = this.selectedIds;\n    this.selectedIds = new Set(ids);\n    if (ids.length >= 2) this.openSettingsForSelection(ids);\n    else if (ids.length === 1) {\n      this.popupMulti = false;\n      if (!this._inSetSel && (!this.popup.isOpen() || !prev.has(ids[0]) || prev.size !== 1)) {\n        this._inSetSel = true;\n        try { this.openSettingsById(ids[0], 0, 0); } finally { this._inSetSel = false; }\n      }\n    } else if (this.popupMulti) {\n      this.popupMulti = false;\n      this.popup.close();\n    }\n    this.render();\n  }`
        )
        .replace(
          `var CANDLE_WICK_W = 1.5;\nvar CANDLE_AGG_MAX_SPACING = 1;\nfunction wickWidth(spacing) {\n  const halfBody = Math.max(0.5, Math.floor(spacing * 0.7) / 2);\n  return Math.max(1, Math.min(CANDLE_WICK_W, halfBody));\n}`,
          `var CANDLE_WICK_W = 1;\nvar CANDLE_AGG_MAX_SPACING = 1;\nfunction wickWidth(spacing, dpr = 1) {\n  const bodyCss = Math.floor(spacing * 0.6);\n  const halfBody = Math.max(0.5 / dpr, (bodyCss - 1) / 2);\n  return Math.max(1 / dpr, Math.min(CANDLE_WICK_W, halfBody));\n}`
        )
        .replace(
          `const wickDev = Math.max(1, Math.round(wickWidth(spacing) * dpr));`,
          `const wickDev = Math.max(1, Math.round(wickWidth(spacing, dpr) * dpr));`
        )
        .replace(
          `const wDev = Math.max(1, Math.round(wickWidth(spacing) * coords.dpr));`,
          `const wDev = Math.max(1, Math.round(wickWidth(spacing, coords.dpr) * coords.dpr));`
        )
        .replace(
          `ctx.lineWidth = wickWidth(spacing);`,
          `ctx.lineWidth = wickWidth(spacing, coords.dpr);`
        )
        .replace(
          `      ctx.beginPath();\n      for (const tick of timeTicks(tr.from, tr.to, 8, offset, void 0, coords.logicalToTime(0))) {\n        const x = Math.round(coords.timeToX(tick.time)) + 0.5;\n        if (x < 0 || x > dataW) continue;\n        ctx.moveTo(x, 0);\n        ctx.lineTo(x, coords.height);\n      }`,
          `      ctx.beginPath();\n      let lastGridX = -999;\n      for (const tick of timeTicks(tr.from, tr.to, 8, offset, void 0, coords.logicalToTime(0))) {\n        const x = Math.round(coords.timeToX(tick.time)) + 0.5;\n        if (x < 0 || x > dataW) continue;\n        if (Math.abs(x - lastGridX) < 24) continue;\n        lastGridX = x;\n        ctx.moveTo(x, 0);\n        ctx.lineTo(x, coords.height);\n      }`
        )
        .replace(
          `    const zone = (yA, yB, color) => {\n      ctx.save();\n      ctx.globalAlpha = 0.13 * ctx.globalAlpha;\n      ctx.fillStyle = color;\n      ctx.fillRect(x1, Math.min(yA, yB), w, Math.abs(yB - yA));\n      ctx.restore();\n    };\n    zone(ey, ty, d.profitColor);\n    zone(ey, sy, d.lossColor);`,
          `    const zone = (yA, yB, color, alphaMult = 0.13, zx1 = x1, zx2 = x2) => {\n      const zw = zx2 - zx1;\n      if (!(zw > 0) || !(Math.abs(yB - yA) > 0)) return;\n      ctx.save();\n      ctx.globalAlpha = alphaMult * ctx.globalAlpha;\n      ctx.fillStyle = color;\n      ctx.fillRect(zx1, Math.min(yA, yB), zw, Math.abs(yB - yA));\n      ctx.restore();\n    };\n    zone(ey, ty, d.profitColor, 0.13);\n    zone(ey, sy, d.lossColor, 0.13);\n    /* __ncPositionTradeActive */\n    const posRes = typeof d.resolved === "function" ? d.resolved() : null;\n    const posPrices = typeof d.prices === "function" ? d.prices() : null;\n    if (posRes && posPrices && typeof proj.barsInRange === "function") {\n      const tFrom = Math.min(posRes[0].time, posRes[1].time);\n      const tTo = Math.max(posRes[0].time, posRes[1].time);\n      const bars = proj.barsInRange(tFrom, tTo);\n      if (Array.isArray(bars) && bars.length > 0) {\n        const entry = posPrices.entry;\n        const stop = posPrices.stop;\n        const target = posPrices.target;\n        const isLong = target >= entry;\n        let entryIdx = -1;\n        for (let i = 0; i < bars.length; i++) {\n          const b = bars[i];\n          if (b && b.low <= entry && b.high >= entry) {\n            entryIdx = i;\n            break;\n          }\n        }\n        if (entryIdx >= 0) {\n          let outcome = "open";\n          let exitIdx = bars.length - 1;\n          for (let j = entryIdx; j < bars.length; j++) {\n            const b = bars[j];\n            if (!b) continue;\n            const hitSL = isLong ? b.low <= stop : b.high >= stop;\n            const hitTP = isLong ? b.high >= target : b.low <= target;\n            if (j === entryIdx) {\n              const entryReachedFirst = isLong ? b.open >= entry || b.high >= entry : b.open <= entry || b.low <= entry;\n              if (!entryReachedFirst) continue;\n            }\n            if (hitSL && hitTP) {\n              outcome = Math.abs(b.open - stop) <= Math.abs(b.open - target) ? "sl" : "tp";\n              exitIdx = j;\n              break;\n            }\n            if (hitSL) {\n              outcome = "sl";\n              exitIdx = j;\n              break;\n            }\n            if (hitTP) {\n              outcome = "tp";\n              exitIdx = j;\n              break;\n            }\n          }\n          const eBar = bars[entryIdx];\n          const xBar = bars[exitIdx];\n          if (eBar && xBar) {\n            const ax1 = Math.max(x1, Math.min(x2, proj.xOf(eBar.time)));\n            const ax2 = Math.max(ax1, Math.min(x2, proj.xOf(xBar.time)));\n            const curY = proj.yOf(xBar.close, d.paneId);\n            const ay2 = outcome === "tp" ? ty : outcome === "sl" ? sy : curY ?? ey;\n            const activeInProfit = outcome === "tp" || outcome === "open" && (isLong ? xBar.close >= entry : xBar.close <= entry);\n            const activeColor = outcome === "sl" ? d.lossColor : activeInProfit ? d.profitColor : d.lossColor;\n            zone(ey, ay2, activeColor, 0.16, ax1, ax2);\n            const dx = ax2 - ax1;\n            const dy = ay2 - ey;\n            const dist = Math.hypot(dx, dy);\n            if (dist >= 4) {\n              ctx.save();\n              ctx.strokeStyle = d.text?.color || contrastColor(theme.background);\n              ctx.globalAlpha = 0.66 * ctx.globalAlpha;\n              ctx.lineWidth = 1.25;\n              ctx.lineCap = "round";\n              ctx.setLineDash([5, 4]);\n              ctx.beginPath();\n              ctx.moveTo(ax1, ey);\n              ctx.lineTo(ax2, ay2);\n              ctx.stroke();\n              ctx.setLineDash([]);\n              if (dist >= 10) {\n                const ang = Math.atan2(dy, dx);\n                const head = 6.5;\n                ctx.beginPath();\n                ctx.moveTo(ax2 - head * Math.cos(ang - 0.5), ay2 - head * Math.sin(ang - 0.5));\n                ctx.lineTo(ax2, ay2);\n                ctx.lineTo(ax2 - head * Math.cos(ang + 0.5), ay2 - head * Math.sin(ang + 0.5));\n                ctx.stroke();\n              }\n              ctx.restore();\n            }\n          }\n        }\n      }\n    }`
        )
        .replace(
          `  setBars(times) {\n    this.times = times.slice();\n    this.intervalMs = medianInterval(this.times);\n  }`,
          `  setBars(times) {\n    this.times = times.slice();\n    this.intervalMs = medianInterval(this.times) || this.fallbackIntervalMs || 0;\n  }`
        )
        .replace(
          `  setBarSeries(raw, opts) {\n    this.rawBars = raw;`,
          `  setBarSeries(raw, opts) {\n    if (this.renderer?.coords) this.renderer.coords.fallbackIntervalMs = this.barIntervalMs();\n    this.rawBars = raw;`
        )
        .replace(
          `  async loadRange(cfg, range) {\n    if (!this.inner.loadRange) return this.inner.load(cfg);`,
          `  async loadRange(cfg, range) {\n    if (!this.inner.loadRange) return this.inner.load(cfg);\n    if (range?.anchor === "from") return this.inner.loadRange(cfg, range);`
        )
        .replace(
          `  async loadMarketInner(gen, opts) {\n    const market = this.config.market;\n    this.syncSymbolFacts();\n    const requested = market.bars ?? 500;`,
          `  async loadMarketInner(gen, opts) {\n    const market = this.config.market;\n    this.syncSymbolFacts();\n    const pendingReplayEnd = this._pendingReplayWindow;\n    if (pendingReplayEnd != null) {\n      this._pendingReplayWindow = null;\n      const winBars = await this.loadReplayWindowAt(pendingReplayEnd, gen);\n      if (this.generation !== gen) return;\n      if (Array.isArray(winBars) && winBars.length > 0) {\n        this.setBarSeries(winBars);\n        if (opts.firstLoad) this.activateBarLayers();\n        this.completeHistory("depth");\n        this.syncSymbolFacts({ refresh: true });\n        return;\n      }\n    }\n    const requested = market.bars ?? 500;`
        )
        .replace(
          `  setTicks(source) {\n    this.ctrl.replaySetTicks(source);\n    return this;\n  }\n};`,
          `  setTicks(source) {\n    this.ctrl.replaySetTicks(source);\n    return this;\n  }\n  loadMore(count = 900) {\n    return this.ctrl.replayLoadMore(count);\n  }\n  canChangeResolution(timeframe) {\n    return this.ctrl.canChangeReplayResolution(timeframe);\n  }\n};`
        )
        .replace(
          `    const replayCarry = this.replayQueue && sameClock && this.rawBars.length > 0 ? { revealedEnd: this.rawBars[this.rawBars.length - 1].time + this.barIntervalMs(), playing: this.replayPlaying, cancelled: false } : pending && sameClock ? { revealedEnd: pending.revealedEnd, playing: pending.playing, cancelled: false } : null;`,
          `    const replayCarry = this.replayQueue && sameClock && this.rawBars.length > 0 ? { revealedEnd: this.rawBars[this.rawBars.length - 1].time + this.barIntervalMs(), playing: this.replayPlaying, cancelled: false, prevTimeframe: m.timeframe } : pending && sameClock ? { revealedEnd: pending.revealedEnd, playing: pending.playing, cancelled: false, prevTimeframe: pending.prevTimeframe ?? m.timeframe } : null;`
        )
        .replace(
          `    if (replayCarry && this.replayQueue) {\n      this.endReplay(null, { restore: false, resume: false });\n      const depth = this.replayDepth;\n      this.replayDepth = null;\n      if (depth && next.bars === void 0) {\n        if (depth.bars === void 0) delete m.bars;\n        else m.bars = depth.bars;\n      }\n    }`,
          `    let _carryBaseBars = m.bars;\n    if (replayCarry && this.replayQueue) {\n      this.endReplay(null, { restore: false, resume: false });\n      const depth = this.replayDepth;\n      this.replayDepth = null;\n      _carryBaseBars = depth ? depth.bars : m.bars;\n      this.replayDepth = { bars: _carryBaseBars };\n      if (next.bars === void 0) {\n        if (_carryBaseBars === void 0) delete m.bars;\n        else m.bars = _carryBaseBars;\n      }\n    }\n    this._pendingReplayWindow = replayCarry && typeof this.feed.loadRange === "function" ? replayCarry.revealedEnd : null;\n    if (this._pendingReplayWindow == null && identityChanged) {\n      this.replayForwardExhausted = true;\n      this.replayForwardInflight = null;\n      this.replayBackfillInflight = null;\n    }`
        )
        .replace(
          `  async setMarket(next) {\n    const m = this.config.market;\n    const identityChanged = next.force === true || next.symbol !== void 0 && next.symbol !== m.symbol || next.timeframe !== void 0 && next.timeframe !== m.timeframe || // A session switch changes WHICH bars exist (RTH vs ETH) — a full reload,\n    // exactly like a timeframe change; the cache keys the sessions apart.\n    next.session !== void 0 && next.session !== m.session || next.data !== void 0;\n    const depthChanged = next.bars !== void 0 && next.bars !== m.bars;\n    const sameClock = identityChanged && next.data === void 0 && (next.symbol === void 0 || next.symbol === m.symbol) && (next.timeframe !== void 0 || next.session !== void 0);`,
          `  async setMarket(next) {\n    const m = this.config.market;\n    const identityChanged = next.force === true || next.symbol !== void 0 && next.symbol !== m.symbol || next.timeframe !== void 0 && next.timeframe !== m.timeframe || // A session switch changes WHICH bars exist (RTH vs ETH) — a full reload,\n    // exactly like a timeframe change; the cache keys the sessions apart.\n    next.session !== void 0 && next.session !== m.session || next.data !== void 0;\n    const depthChanged = next.bars !== void 0 && next.bars !== m.bars;\n    const sameClock = identityChanged && next.data === void 0 && (next.symbol === void 0 || next.symbol === m.symbol) && (next.timeframe !== void 0 || next.session !== void 0);\n    if ((this.replayQueue !== null || (this.replayCarrying && !this.replayCarrying.cancelled) || this.replayLoading !== null) && sameClock && next.timeframe !== void 0 && next.timeframe !== m.timeframe && !next.__ncReplayChecked) {\n      const canSwitch = await this.canChangeReplayResolution(next.timeframe);\n      if (!canSwitch) return;\n    }`
        )
        .replace(
          `    if (this.replayQueue && (identityChanged || depthChanged)) this.endReplay("market", { restore: !identityChanged, resume: false });`,
          `    if (!identityChanged && depthChanged && this.replayQueue !== null && (next.bars ?? 0) > this.rawBars.length) {\n      await this.replayLoadMore(Math.max(200, (next.bars ?? this.rawBars.length) - this.rawBars.length));\n      return;\n    }\n    if (this.replayQueue && (identityChanged || depthChanged)) this.endReplay("market", { restore: !identityChanged, resume: false });`
        )
        .replace(
          `    const carry = replayCarry && !replayCarry.cancelled ? replayCarry : null;\n    const carryFrom = carry ? carry.revealedEnd - this.barIntervalMs() : 0;\n    const carryNow = carry != null && this.rawBars.length > 0 && carryFrom >= this.rawBars[0].time;`,
          `    const carry = replayCarry && !replayCarry.cancelled ? replayCarry : null;\n    const carryFrom = carry ? carry.revealedEnd - this.barIntervalMs() : 0;\n    const carryNow = carry != null && this.rawBars.length > 0 && carryFrom >= this.rawBars[0].time;\n    if (carry && !carryNow) {\n      const fallbackTf = carry.prevTimeframe && carry.prevTimeframe !== m.timeframe ? carry.prevTimeframe : null;\n      this.events.emit("replay:tf-unavailable", { timeframe: m.timeframe, cursorTime: carryFrom, available: 0 });\n      if (fallbackTf) {\n        this.replayCarrying = { revealedEnd: carry.revealedEnd, playing: carry.playing, cancelled: false, prevTimeframe: fallbackTf };\n        void this.setMarket({ timeframe: fallbackTf, bars: this.replayDepth?.bars ?? m.bars, __ncReplayChecked: true });\n      } else {\n        this.endReplay("market", { restore: true, resume: false });\n      }\n      return;\n    }`
        )
        .replace(
          `    if (!replayBack) this.startLive();`,
          `    if (!replayBack && !this.replayLoading && this.replayQueue === null && this.replayCarrying === null) this.startLive();`
        )
        .replace(
          `      if (e.button === 1 && !freeMatch) {\n        this.middleDeleted = this.drawings && (this.deps.drawingsDeleteAt?.(x, y) ?? false);`,
          `      if (e.button === 1 && !freeMatch) {\n        this.middleDeleted = this.drawings && this.regionAt(x, y) === "data" && (this.deps.drawingsDeleteAt?.(x, y) ?? false);`
        )
        .replace(
          `      if (e.button === 0 && this.drawings && this.deps.drawingsClaim?.(x, y)) {`,
          `      if (e.button === 0 && this.drawings && this.regionAt(x, y) === "data" && this.deps.drawingsClaim?.(x, y)) {`
        )
        .replace(
          `      } else if (this.el) {\n        const drawCursor = this.deps.drawingsCursor?.(x, y);\n        const r = this.regionAt(x, y);\n        this.el.style.cursor = drawCursor ?? (r === "price" ? "ns-resize" : r === "time" ? "ew-resize" : r === "separator" ? "row-resize" : "");\n        if (this.drawings) this.deps.drawingsPointerMove?.(x, y, this.snapMode(e), e.shiftKey, e.ctrlKey || e.metaKey);\n      }`,
          `      } else if (this.el) {\n        const r = this.regionAt(x, y);\n        const drawCursor = r === "data" ? this.deps.drawingsCursor?.(x, y) : null;\n        this.el.style.cursor = drawCursor ?? (r === "price" ? "ns-resize" : r === "time" ? "ew-resize" : r === "separator" ? "row-resize" : "");\n        if (this.drawings && r === "data") this.deps.drawingsPointerMove?.(x, y, this.snapMode(e), e.shiftKey, e.ctrlKey || e.metaKey);\n      }`
        )
        .replace(
          `  doubleActivate(x, y) {\n    if (this.drawings && this.deps.drawingsDblClick?.(x, y)) return;\n    const region = this.regionAt(x, y);`,
          `  doubleActivate(x, y) {\n    const region = this.regionAt(x, y);\n    if (region === "data" && this.drawings && this.deps.drawingsDblClick?.(x, y)) return;`
        )
        .replace(
          `  async backfillHistory(gen, requested) {\n    try {\n      while (this.generation === gen && this.rawBars.length < requested && this.rawBars.length > 0) {\n        const remaining = requested - this.rawBars.length;\n        const step = CHUNK_BARS;\n        const chunk = await this.feed.loadRange(this.config.market, {\n          to: this.rawBars[0].time,\n          // overlap-by-one: the boundary bar dedupes below\n          limit: Math.min(step, remaining) + 1\n        });\n        if (this.generation !== gen) return;\n        const oldest = this.rawBars[0].time;\n        const head = chunk.filter((b) => b.time < oldest);\n        if (head.length === 0) {\n          this.completeHistory("genesis");\n          return;\n        }`,
          `  async backfillHistory(gen, requested) {\n    try {\n      let emptyAttempts = 0;\n      let cursorTo = null;\n      while (this.generation === gen && this.rawBars.length < requested && this.rawBars.length > 0) {\n        const remaining = requested - this.rawBars.length;\n        const step = CHUNK_BARS;\n        const oldest = this.rawBars[0].time;\n        const qTo = cursorTo != null ? Math.min(oldest, cursorTo) : oldest;\n        const chunk = await this.feed.loadRange(this.config.market, {\n          to: qTo,\n          limit: Math.min(step, remaining) + 1\n        });\n        if (this.generation !== gen) return;\n        const head = Array.isArray(chunk) ? chunk.filter((b) => b.time < oldest) : [];\n        if (head.length === 0) {\n          emptyAttempts += 1;\n          if (emptyAttempts >= 2) {\n            this.completeHistory("genesis");\n            return;\n          }\n          cursorTo = oldest - Math.max(this.barIntervalMs() * Math.max(step, 600), emptyAttempts * 48 * 36e5);\n          continue;\n        }\n        emptyAttempts = 0;\n        cursorTo = null;`
        )
        .replace(
          `    let gen = this.generation;\n    if (opts.from < this.rawBars[0].time) {\n      await this.historyCompletePromise;\n      if (this.generation !== gen || this.rawBars.length === 0) return;\n    }\n    const oldest = this.rawBars[0].time;\n    if (opts.from < oldest && this.canHeal() && typeof this.feed.loadRange === "function") {\n      const held = this.rawBars.length + (this.replayQueue?.length ?? 0);\n      const bars = held + Math.ceil((oldest - opts.from) / this.barIntervalMs()) + 1;\n      const seek = this.replayQueue !== null;\n      if (seek) this.endReplay(null, { restore: true, resume: false });\n      this.replayDepth ?? (this.replayDepth = { bars: this.config.market.bars });\n      const deepened = this.setMarket({ bars });\n      this.replayLoading = { seek };\n      await deepened;\n      gen = this.generation;\n      await this.historyCompletePromise;\n      if (!this.replayLoading || this.generation !== gen || this.rawBars.length === 0) return;\n      this.replayLoading = null;\n    }`,
          `    let gen = this.generation;\n    if (opts.from < this.rawBars[0].time && typeof this.feed.loadRange !== "function") {\n      await this.historyCompletePromise;\n      if (this.generation !== gen || this.rawBars.length === 0) return;\n    }\n    const oldest = this.rawBars[0].time;\n    const _tfStepMs = Math.max(1e3, this.barIntervalMs());\n    const latestHeld = this.replayQueue?.[this.replayQueue.length - 1]?.time ?? this.rawBars[this.rawBars.length - 1].time;\n    const needForwardSeek = this.replayQueue !== null && opts.from >= latestHeld && opts.from < Date.now() - _tfStepMs;\n    if ((opts.from < oldest || needForwardSeek) && this.canHeal() && typeof this.feed.loadRange === "function") {\n      const seek = this.replayQueue !== null;\n      if (seek) this.endReplay(null, { restore: false, resume: false });\n      this.replayDepth ?? (this.replayDepth = { bars: this.config.market.bars ?? 350 });\n      this.replayLoading = { seek };\n      const winBars = await this.loadReplayWindowAt(opts.from + _tfStepMs, gen);\n      if (!this.replayLoading || this.generation !== gen) return;\n      this.replayLoading = null;\n      if (Array.isArray(winBars) && winBars.length > 0) {\n        this.setBarSeries(winBars);\n      } else {\n        this.events.emit("replay:unavailable", { cursorTime: opts.from });\n        return;\n      }\n    }`
        )
        .replace(
          `    const prevVp = this.renderer.coords?.getViewport?.();\n    const anchorX = Number.isFinite(opts.anchorX) ? opts.anchorX : null;\n    const keepView = opts.preserveView === true && prevVp != null && this.renderer.coords?.width > 0;\n    this.replayQueue = tape.slice(cut);\n    this.setBarSeries(tape.slice(0, cut), keepView ? { preserveView: true } : void 0);\n    if (keepView) {\n      const pitch = prevVp.barSpacing * (this.renderer.coords?.spacingScale || 1);\n      const targetRo = anchorX != null && pitch > 0 ? (this.renderer.coords.width - anchorX) / pitch : prevVp.rightOffset;\n      if (typeof this.renderer.applyViewport === "function") {\n        this.renderer.applyViewport({ barSpacing: prevVp.barSpacing, rightOffset: targetRo });\n      }\n    }`,
          `    const prevVp = this.renderer.coords?.getViewport?.();\n    const anchorX = Number.isFinite(opts.anchorX) ? opts.anchorX : null;\n    const keepView = opts.preserveView === true && prevVp != null && this.renderer.coords?.width > 0;\n    this.replayQueue = tape.slice(cut);\n    this.setBarSeries(tape.slice(0, cut), keepView ? { preserveView: true } : void 0);\n    if (keepView) {\n      const pitch = prevVp.barSpacing * (this.renderer.coords?.spacingScale || 1);\n      const targetRo = anchorX != null && pitch > 0 ? (this.renderer.coords.width - anchorX) / pitch : prevVp.rightOffset;\n      if (typeof this.renderer.applyViewport === "function") {\n        this.renderer.applyViewport({ barSpacing: prevVp.barSpacing, rightOffset: targetRo });\n      }\n    }`
        )
        .replace(
          `    const tape = this.replayQueue ? [...this.rawBars, ...this.replayQueue] : this.rawBars;\n    let cut = 0;\n    while (cut < tape.length && tape[cut].time <= opts.from) cut += 1;\n    cut = Math.max(1, cut);\n    if (cut >= tape.length) {`,
          `    const tape = this.replayQueue ? [...this.rawBars, ...this.replayQueue] : this.rawBars;\n    let cut = 0;\n    while (cut < tape.length && tape[cut].time <= opts.from) cut += 1;\n    const _stepMs = Math.max(1e3, this.barIntervalMs());\n    const _minCtx = _stepMs >= 604_800_000 ? 8 : _stepMs >= 86_400_000 ? 15 : 35;\n    const _requestedPreGenesis = tape.length > 0 && opts.from < tape[0].time - _stepMs * 2;\n    if (tape.length > _minCtx && cut < _minCtx && (_requestedPreGenesis || opts.from < tape[0].time + _stepMs * _minCtx)) {\n      cut = Math.min(tape.length - 1, _minCtx);\n    }\n    cut = Math.max(1, cut);\n    if (cut >= tape.length) {`
        )
        .replace(
          `    this.events.emit("replay:start", { cursorTime: tape[cut - 1].time, remaining: this.replayQueue.length });\n    this.prefetchTicks();\n  }`,
          `    this.events.emit("replay:start", { cursorTime: tape[cut - 1].time, remaining: this.replayQueue.length });\n    if (_requestedPreGenesis) this.events.emit("replay:moved-to-genesis", { requested: opts.from, cursorTime: tape[cut - 1].time });\n    this.prefetchTicks();\n    if (cut < 600 && this.canHeal() && typeof this.feed.loadRange === "function") {\n      void this.replayLoadMore(Math.max(1200, 1400 - cut));\n    }\n  }`
        )
        .replace(
          `  /** Reveal the next queued bar through the live-bar path — or complete the bar forming\n   *  tick by tick; the last one ends the replay. */`,
          `  async canChangeReplayResolution(nextTf) {\n    const carryEnd = this.replayCarrying && !this.replayCarrying.cancelled ? this.replayCarrying.revealedEnd : null;\n    if (this.replayQueue === null && carryEnd == null && this.replayLoading === null) return true;\n    const curTf = this.config.market.timeframe ?? "60";\n    if (!nextTf || nextTf === curTf) return true;\n    const curMs = Math.max(1e3, this.barIntervalMs());\n    const nextMs = Math.max(1e3, timeframeToMs(nextTf));\n    const curCursor = this.rawBars.length > 0 ? this.rawBars[this.rawBars.length - 1].time : null;\n    const revealedEnd = curCursor != null ? curCursor + curMs : carryEnd;\n    if (revealedEnd == null) return true;\n    if (nextMs >= curMs && this.rawBars.length > 0) return true;\n    const rangeLoader = typeof this.feed?.inner?.loadRange === "function"\n      ? this.feed.inner.loadRange.bind(this.feed.inner)\n      : (typeof this.feed?.loadRange === "function" ? this.feed.loadRange.bind(this.feed) : null);\n    if (!rangeLoader) return true;\n    const reqId = (this._ncReplayTfCheckSeq = (this._ncReplayTfCheckSeq || 0) + 1);\n    const testMarket = { ...this.config.market, timeframe: nextTf };\n    let past = [];\n    try {\n      past = await rangeLoader(testMarket, { to: revealedEnd - 1, limit: 38 });\n    } catch {\n      past = [];\n    }\n    const stillActive = this.replayQueue !== null || (this.replayCarrying && !this.replayCarrying.cancelled) || this.replayLoading !== null;\n    if (reqId !== this._ncReplayTfCheckSeq || !stillActive) return false;\n    const validPast = Array.isArray(past) ? past.filter((b) => b && Number.isFinite(b.time) && b.time < revealedEnd) : [];\n    const minRequired = nextMs >= 604_800_000 ? 6 : nextMs >= 86_400_000 ? 15 : 30;\n    if (validPast.length < minRequired) {\n      this.events.emit("replay:tf-unavailable", { timeframe: nextTf, cursorTime: curCursor ?? Math.max(0, revealedEnd - curMs), available: validPast.length });\n      return false;\n    }\n    return true;\n  }\n  async loadReplayWindowAt(cursorMs, gen) {\n    if (typeof this.feed.loadRange !== "function") return null;\n    const market = this.config.market;\n    const tfMs = Math.max(1e3, this.barIntervalMs());\n    const pastTarget = 460;\n    const futureLimit = 900;\n    const futureHorizon = Math.min(Date.now(), cursorMs + Math.max(4 * 864e5, tfMs * 1400));\n    const [pastRes, futureRes] = await Promise.all([\n      this.feed.loadRange(market, { to: cursorMs + tfMs, limit: pastTarget }).catch(() => []),\n      this.feed.loadRange(market, { from: Math.max(0, cursorMs - tfMs * 2), to: futureHorizon, limit: futureLimit, anchor: "from" }).catch(() => [])\n    ]);\n    if (this.generation !== gen) return null;\n    let future = Array.isArray(futureRes) ? futureRes : [];\n    const past = Array.isArray(pastRes) ? pastRes : [];\n    if (future.length === 0 && cursorMs < Date.now() - Math.max(tfMs * 2, 12e4) && futureHorizon < Date.now()) {\n      const f2 = await this.feed.loadRange(market, { from: Math.max(0, cursorMs - tfMs * 2), to: Date.now(), limit: futureLimit, anchor: "from" }).catch(() => []);\n      if (this.generation !== gen) return null;\n      if (Array.isArray(f2)) future = f2;\n    }\n    const mergedMap = /* @__PURE__ */ new Map();\n    for (const b of past) {\n      if (b && Number.isFinite(b.time)) mergedMap.set(b.time, b);\n    }\n    for (const b of future) {\n      if (b && Number.isFinite(b.time)) mergedMap.set(b.time, b);\n    }\n    const merged = [...mergedMap.values()].sort((a, b) => a.time - b.time);\n    const tailTime = merged.length ? merged[merged.length - 1].time : 0;\n    this.replayForwardExhausted = merged.length === 0 ? true : tailTime >= Date.now() - Math.max(tfMs * 4, 24e4);\n    return merged;\n  }\n  async replayLoadForward() {\n    if (!this.replayQueue || this.replayForwardExhausted || this.replayForwardInflight || typeof this.feed.loadRange !== "function") {\n      return 0;\n    }\n    const gen = this.generation;\n    const market = this.config.market;\n    const tfMs = Math.max(1e3, this.barIntervalMs());\n    const lastKnown = this.replayQueue.length > 0 ? this.replayQueue[this.replayQueue.length - 1].time : (this.rawBars[this.rawBars.length - 1]?.time ?? 0);\n    if (!lastKnown || lastKnown >= Date.now() - Math.max(tfMs * 2, 12e4)) {\n      this.replayForwardExhausted = true;\n      return 0;\n    }\n    this.replayForwardInflight = (async () => {\n      try {\n        const chunk = await this.feed.loadRange(market, { from: lastKnown + 1, to: Date.now(), limit: 1200, anchor: "from" });\n        if (this.generation !== gen || !this.replayQueue) return 0;\n        const fresh = Array.isArray(chunk) ? chunk.filter((b) => b && b.time > lastKnown) : [];\n        if (fresh.length === 0 || fresh[fresh.length - 1].time >= Date.now() - Math.max(tfMs * 4, 24e4)) {\n          this.replayForwardExhausted = true;\n        }\n        if (fresh.length > 0) {\n          this.replayQueue.push(...fresh);\n          this.events.emit("replay:queue", { remaining: this.replayQueue.length });\n        }\n        return fresh.length;\n      } catch {\n        return 0;\n      } finally {\n        this.replayForwardInflight = null;\n      }\n    })();\n    return this.replayForwardInflight;\n  }\n  async loadLiveTailAfterReplay(keepBars) {\n    const gen = this.generation;\n    const limit = Number.isFinite(keepBars) ? Math.max(100, keepBars) : (this.config.market.bars ?? 350);\n    try {\n      const tail = await this.feed.loadRange(this.config.market, { limit });\n      if (this.generation !== gen || this.replayQueue !== null || !Array.isArray(tail) || tail.length === 0) return;\n      this.setBarSeries(tail);\n      this.restartBarConsumers({ blank: false });\n      if (this.config.live) {\n        this.stopLive();\n        this.startLive();\n      }\n    } catch {}\n  }\n  async replayLoadMore(additionalBars = 900) {\n    if (!this.replayQueue || this.rawBars.length === 0 || typeof this.feed.loadRange !== "function") {\n      return { added: 0, genesis: false, notReady: true };\n    }\n    if (this.replayBackfillInflight) return this.replayBackfillInflight;\n    const gen = this.generation;\n    const step = Math.max(200, Math.min(3600, Math.round(additionalBars) || 1800));\n    const tfMs = this.barIntervalMs();\n    const maxEmptyAttempts = tfMs >= 86_400_000 ? 2 : 3;\n    const run = (async () => {\n      let totalAdded = 0;\n      let attempts = 0;\n      let genesis = false;\n      let cursorTo = this.rawBars[0].time;\n      while (totalAdded === 0 && attempts < maxEmptyAttempts) {\n        attempts += 1;\n        let chunk;\n        try {\n          chunk = await this.feed.loadRange(this.config.market, {\n            to: cursorTo,\n            limit: step + 1\n          });\n        } catch {\n          return { added: totalAdded, genesis: false, transient: true };\n        }\n        if (this.generation !== gen || !this.replayQueue || this.rawBars.length === 0) {\n          return { added: totalAdded, genesis: false, notReady: true };\n        }\n        const oldest = this.rawBars[0].time;\n        const head = Array.isArray(chunk) ? chunk.filter((b) => b.time < oldest) : [];\n        if (head.length === 0) {\n          if (attempts >= maxEmptyAttempts) {\n            genesis = true;\n            break;\n          }\n          const skipMs = attempts === 1 ? 5 * 864e5 : attempts === 2 ? 21 * 864e5 : 60 * 864e5;\n          cursorTo = Math.max(0, oldest - Math.max(tfMs * Math.max(step, 600), skipMs));\n          if (cursorTo <= 0) {\n            genesis = true;\n            break;\n          }\n          continue;\n        }\n        for (let i = 1; i < head.length; i += 1) {\n          if (!isNewerBar(head[i], head[i - 1])) {\n            return { added: totalAdded, genesis: false };\n          }\n        }\n        this.setBarSeries([...head, ...this.rawBars], { preserveView: true });\n        this.notifySessionsBars("backfill");\n        totalAdded += head.length;\n        this.events.emit("history:progress", { loaded: this.rawBars.length, target: this.rawBars.length });\n      }\n      return { added: totalAdded, genesis };\n    })();\n    const wrapped = run.finally(() => {\n      if (this.replayBackfillInflight === wrapped) this.replayBackfillInflight = null;\n    });\n    this.replayBackfillInflight = wrapped;\n    return wrapped;\n  }\n  /** Reveal the next queued bar through the live-bar path — or complete the bar forming\n   *  tick by tick; the last one ends the replay. */`
        )
        .replace(
          `    this.applyBar(bar);\n    this.completeReveal(bar);\n    this.prefetchTicks();\n    return true;`,
          `    this.applyBar(bar);\n    this.completeReveal(bar);\n    this.prefetchTicks();\n    if (queue.length <= 160 && !this.replayForwardExhausted) void this.replayLoadForward();\n    return true;`
        )
        .replace(
          `      nextTime: this.replayForming?.bar.time ?? this.replayQueue?.[0]?.time ?? null,\n      intervalMs: this.replayIntervalMs\n    };`,
          `      nextTime: this.replayForming?.bar.time ?? this.replayQueue?.[0]?.time ?? null,\n      intervalMs: this.replayIntervalMs,\n      forwardExhausted: this.replayForwardExhausted !== false\n    };`
        )
        .replace(
          `    this.events.emit("replay:step", { cursorTime: bar.time, remaining: queue.length });\n    if (queue.length === 0) this.endReplay("finished", { restore: true, resume: true });`,
          `    this.events.emit("replay:step", { cursorTime: bar.time, remaining: queue.length });\n    if (queue.length === 0) {\n      if (!this.replayForwardExhausted && typeof this.feed.loadRange === "function") {\n        void this.replayLoadForward().then((added) => {\n          if (this.replayQueue && this.replayQueue.length === 0 && added === 0) {\n            this.endReplay("finished", { restore: true, resume: true });\n          }\n        });\n      } else {\n        this.endReplay("finished", { restore: true, resume: true });\n      }\n    }`
        )
        .replace(
          `  endReplay(reason, opts) {\n    const queue = this.replayQueue;\n    if (!queue) return;`,
          `  endReplay(reason, opts) {\n    const queue = this.replayQueue;\n    if (!queue) return;\n    const needTailReload = opts.restore && opts.resume && reason !== "finished" && reason !== "market" && this.replayForwardExhausted === false && typeof this.feed.loadRange === "function";`
        )
        .replace(
          `    if (opts.resume && this.config.live) {\n      this.startLive();\n      const last = this.rawBars[this.rawBars.length - 1];\n      if (last && this.canHeal()) void this.healGap(last.time);\n    }\n    if (reason) this.events.emit("replay:end", { reason });`,
          `    if (opts.resume && this.config.live) {\n      this.startLive();\n      const last = this.rawBars[this.rawBars.length - 1];\n      if (last && this.canHeal() && !needTailReload) void this.healGap(last.time);\n    }\n    this.replayForwardExhausted = true;\n    this.replayForwardInflight = null;\n    if (needTailReload) void this.loadLiveTailAfterReplay(depth ? depth.bars ?? 350 : 350);\n    if (reason) this.events.emit("replay:end", { reason });`
        )
        .replace(
          `var ELLIOTT_TYPES = ["elliottimpulse", "elliottcorrection"];`,
          `var ELLIOTT_TYPES = ["elliottimpulse", "elliottcorrection", "elliotttriangle", "elliottdouble", "elliotttriple"];`
        )
        .replace(
          `function captureToolDefaults(d) {\n  const out = { style: { ...d.style } };\n  if (d.text) {\n    const { value: _value, ...styling } = d.text;\n    out.text = styling;\n  }\n  const props = d.serialize().props;\n  if (props !== void 0) out.props = clonePlain(props);\n  return out;\n}\nfunction applyToolDefaults(d, defaults2) {\n  if (!defaults2) return;\n  if (defaults2.style) d.style = { ...d.style, ...defaults2.style };\n  if (defaults2.text) d.text = { ...d.text ?? defaultText(), ...defaults2.text, value: d.text?.value ?? "" };\n  if (defaults2.props) d.applyProps(clonePlain(defaults2.props));\n}`,
          `function stripNcMeta(props) {\n  if (!props || typeof props !== "object") return props;\n  const copy = clonePlain(props);\n  delete copy.ncSymbol;\n  delete copy.ncCellId;\n  return copy;\n}\nfunction captureToolDefaults(d) {\n  const out = { style: { ...d.style } };\n  if (d.text) {\n    const { value: _value, ...styling } = d.text;\n    out.text = styling;\n  }\n  const props = d.serialize().props;\n  if (props !== void 0) {\n    const cleaned = stripNcMeta(props);\n    if (Object.keys(cleaned).length > 0) out.props = cleaned;\n  }\n  return out;\n}\nfunction applyToolDefaults(d, defaults2) {\n  if (!defaults2) return;\n  if (defaults2.style) d.style = { ...d.style, ...defaults2.style };\n  if (defaults2.text) d.text = { ...d.text ?? defaultText(), ...defaults2.text, value: d.text?.value ?? "" };\n  if (defaults2.props) d.applyProps(stripNcMeta(defaults2.props));\n}`
        )
        .replace(
          `  paintRadialFib(ctx, d, proj, theme) {\n    const g = d.radial(proj);\n    if (g && g.R0 >= 1) {\n      const font = \`\${namedFontSize(d.numbersSize)}px \${theme.fontFamily}\`;\n      const mid = (g.a0 + g.a1) / 2;\n      ctx.textBaseline = "middle";\n      for (const lv of d.levels) {\n        if (!lv.enabled) continue;\n        const r = g.R0 * lv.ratio;\n        if (r < 0.5) continue;\n        this.applyStroke(ctx, { ...d.style, lineColor: lv.color });\n        ctx.beginPath();\n        ctx.arc(g.cx, g.cy, r, g.a0, g.a1);\n        ctx.stroke();\n        ctx.setLineDash([]);\n        ctx.fillStyle = lv.color;\n        ctx.font = font;\n        ctx.textAlign = "left";\n        ctx.fillText(String(lv.ratio), g.cx + Math.cos(mid) * r + 3, g.cy + Math.sin(mid) * r);\n      }\n      ctx.textBaseline = "alphabetic";\n      ctx.textAlign = "left";\n    }\n    for (const b of d.boundingLines(proj)) {\n      this.stroke(ctx, d.style, () => {\n        ctx.moveTo(b[0], b[1]);\n        ctx.lineTo(b[2], b[3]);\n      });\n    }\n  }`,
          `  paintRadialFib(ctx, d, proj, theme) {\n    const g = d.radial(proj);\n    const isCircle = d.type === "fibcircles";\n    for (const b of d.boundingLines(proj)) {\n      const rayStyle = isCircle ? { ...d.style, lineStyle: "dashed" } : d.style;\n      this.stroke(ctx, rayStyle, () => {\n        ctx.moveTo(b[0], b[1]);\n        ctx.lineTo(b[2], b[3]);\n      });\n    }\n    if (g && g.R0 >= 1) {\n      const enabled = d.levels.filter((lv) => lv.enabled && g.R0 * lv.ratio >= 0.5);\n      if (isCircle && d.fillBackground !== false && enabled.length > 0) {\n        for (let idx = enabled.length - 1; idx >= 0; idx -= 1) {\n          const lv = enabled[idx];\n          const outerR = g.R0 * lv.ratio;\n          const innerR = idx > 0 ? g.R0 * enabled[idx - 1].ratio : 0;\n          ctx.save();\n          ctx.globalAlpha = 0.055 * ctx.globalAlpha;\n          ctx.fillStyle = lv.color;\n          ctx.beginPath();\n          ctx.arc(g.cx, g.cy, outerR, 0, Math.PI * 2, false);\n          if (innerR > 0.5) ctx.arc(g.cx, g.cy, innerR, 0, Math.PI * 2, true);\n          ctx.closePath();\n          ctx.fill();\n          ctx.restore();\n        }\n      }\n      const font = \`\${namedFontSize(d.numbersSize)}px \${theme.fontFamily}\`;\n      const labelAng = isCircle && g.ex != null && g.ey != null ? Math.atan2(g.ey - g.cy, g.ex - g.cx) : (g.a0 + g.a1) / 2;\n      const cosA = Math.cos(labelAng);\n      const sinA = Math.sin(labelAng);\n      ctx.textBaseline = "middle";\n      for (const lv of enabled) {\n        const r = g.R0 * lv.ratio;\n        this.applyStroke(ctx, { ...d.style, lineColor: lv.color });\n        ctx.beginPath();\n        ctx.arc(g.cx, g.cy, r, g.a0, g.a1);\n        ctx.stroke();\n        ctx.setLineDash([]);\n        const labelText = isCircle && d.coeffsAsPercents ? \`\${Number((lv.ratio * 100).toFixed(2))}%\` : String(lv.ratio);\n        const lx = g.cx + cosA * r + (cosA >= 0 ? 4 : -4);\n        const ly = g.cy + sinA * r + (isCircle ? (sinA >= 0 ? 9 : -9) : 0);\n        ctx.font = font;\n        ctx.textAlign = cosA >= 0 ? "left" : "right";\n        ctx.lineJoin = "round";\n        ctx.lineWidth = 3;\n        ctx.strokeStyle = theme.background;\n        ctx.strokeText(labelText, lx, ly);\n        ctx.fillStyle = lv.color;\n        ctx.fillText(labelText, lx, ly);\n      }\n      ctx.textBaseline = "alphabetic";\n      ctx.textAlign = "left";\n    }\n  }`
        )
        .replace(
          `    const labels = d.vertexLabels();\n    ctx.fillStyle = theme.textColor;\n    ctx.font = \`bold 12px \${theme.fontFamily}\`;\n    ctx.textAlign = "center";\n    pts.forEach((p, i) => {\n      const lbl = labels[i];\n      if (!lbl) return;\n      const ny = ((pts[i - 1]?.[1] ?? p[1]) + (pts[i + 1]?.[1] ?? p[1])) / 2;\n      const above = p[1] <= ny;\n      ctx.textBaseline = above ? "bottom" : "top";\n      ctx.fillText(this.t(lbl), p[0], above ? p[1] - 7 : p[1] + 7);\n    });`,
          `    const labels = d.vertexLabels();\n    const isElliott = String(d.type || "").startsWith("elliott");\n    ctx.font = \`\${isElliott ? "700" : "bold"} 12px \${theme.fontFamily}\`;\n    ctx.textAlign = "center";\n    pts.forEach((p, i) => {\n      const lbl = labels[i];\n      if (!lbl) return;\n      const ny = ((pts[i - 1]?.[1] ?? p[1]) + (pts[i + 1]?.[1] ?? p[1])) / 2;\n      const above = p[1] <= ny;\n      const dy = isElliott ? 9 : 7;\n      const tx = p[0];\n      const ty = above ? p[1] - dy : p[1] + dy;\n      const txt = this.t(lbl);\n      ctx.textBaseline = above ? "bottom" : "top";\n      ctx.lineJoin = "round";\n      ctx.lineWidth = 3.5;\n      ctx.strokeStyle = theme.background;\n      ctx.strokeText(txt, tx, ty);\n      ctx.fillStyle = isElliott ? d.style.lineColor : theme.textColor;\n      ctx.fillText(txt, tx, ty);\n    });`
        )
        .replace(
          `var ANGLE_SNAP_TYPES = /* @__PURE__ */ new Set(["trendline", "ray", "extendedline", "infoline", "trendangle", "arrow"]);`,
          `var SQUARE_SNAP_TYPES = /* @__PURE__ */ new Set(["box", "ellipse", "circle"]);\nvar ANGLE_SNAP_TYPES = /* @__PURE__ */ new Set(["trendline", "ray", "hray", "extendedline", "infoline", "trendangle", "arrow", "polyline", "path", "fibretracement", "fibextension", "fibextensiontrend", "fibfan", "fibspeedfan", "fibchannel", "fibcircles", "fibarcs", "fibwedge", "elliottimpulse", "elliottcorrection", "elliotttriangle", "elliottdouble", "elliotttriple", "xabcd", "abcd", "headshoulders", "gartley", "bat", "butterfly", "crab", "shark", "cypher", "measurebox", "regressionchannel", "parallelchannel"]);`
        )
        .replace(
          `  placingPivot(draft) {\n    if (!ANGLE_SNAP_TYPES.has(draft.type)) return null;\n    return draft.anchors[draft.anchors.length - 1] ?? null;\n  }`,
          `  resolveSquareSnapped(pivot, paneId, x, y) {\n    const proj = this.deps.projector();\n    const px = proj.xOf(pivot.time);\n    const py = proj.yOf(pivot.price, paneId);\n    this.snapAt = null;\n    if (py == null) return proj.pxToPoint(x, y, paneId);\n    const side = Math.max(Math.abs(x - px), Math.abs(y - py));\n    if (side < 1) return proj.pxToPoint(x, y, paneId);\n    const sx = x >= px ? 1 : -1;\n    const sy = y >= py ? 1 : -1;\n    return proj.pxToPoint(px + sx * side, py + sy * side, paneId);\n  }\n  placingPivot(draft) {\n    if (!ANGLE_SNAP_TYPES.has(draft.type) && !SQUARE_SNAP_TYPES.has(draft.type)) return null;\n    return draft.anchors[draft.anchors.length - 1] ?? null;\n  }`
        )
        .replace(
          `      const pivot = shift2 ? this.placingPivot(this.state.draft) : null;\n      const point = pivot ? this.resolveAngleSnapped(pivot, this.state.draft.paneId, x, y) : this.resolve(x, y, this.state.draft.paneId, mode);`,
          `      const pivot = shift2 ? this.placingPivot(this.state.draft) : null;\n      const point = pivot ? (SQUARE_SNAP_TYPES.has(this.state.draft.type) ? this.resolveSquareSnapped(pivot, this.state.draft.paneId, x, y) : this.resolveAngleSnapped(pivot, this.state.draft.paneId, x, y)) : this.resolve(x, y, this.state.draft.paneId, mode);`
        )
        .replace(
          `    if (hit) {\n      if (shift2) {\n        this.deps.emit({ kind: "select", ids: [hit.id], additive: true });\n        return;\n      }\n      const handle = hit.hitHandle(x, y, proj, HIT_TOLERANCE);`,
          `    if (hit) {\n      const handle = hit.hitHandle(x, y, proj, HIT_TOLERANCE);\n      if (shift2 && handle < 0) {\n        this.deps.emit({ kind: "select", ids: [hit.id], additive: true });\n        return;\n      }`
        )
        .replace(
          `      const pivot = shift2 ? this.placingPivot(this.state.draft) : null;\n      this.state.cursor = pivot ? this.resolveAngleSnapped(pivot, this.state.draft.paneId, x, y) : this.resolve(x, y, this.state.draft.paneId, mode);`,
          `      const pivot = shift2 ? this.placingPivot(this.state.draft) : null;\n      this.state.cursor = pivot ? (SQUARE_SNAP_TYPES.has(this.state.draft.type) ? this.resolveSquareSnapped(pivot, this.state.draft.paneId, x, y) : this.resolveAngleSnapped(pivot, this.state.draft.paneId, x, y)) : this.resolve(x, y, this.state.draft.paneId, mode);`
        )
        .replace(
          `      const pivot = shift2 && ANGLE_SNAP_TYPES.has(d.type) && d.anchors.length === 2 ? d.anchors[1 - this.state.handle] : void 0;\n      const point = pivot ? this.resolveAngleSnapped(pivot, d.paneId, x, y) : this.resolve(x, y, d.paneId, mode);`,
          `      const canSquare = shift2 && SQUARE_SNAP_TYPES.has(d.type) && d.anchors.length >= 2;\n      const canAngle = shift2 && ANGLE_SNAP_TYPES.has(d.type) && d.anchors.length >= 2;\n      const adjIdx = this.state.handle > 0 ? this.state.handle - 1 : 1;\n      const pivot = (canSquare || canAngle) ? d.anchors[adjIdx] : void 0;\n      const point = pivot ? (canSquare ? this.resolveSquareSnapped(pivot, d.paneId, x, y) : this.resolveAngleSnapped(pivot, d.paneId, x, y)) : this.resolve(x, y, d.paneId, mode);`
        )
        .replace(
          `function readableText(bg, over = "#000000") {\n  const [r, g, b, a] = parseColor(bg);`,
          `var __ncReadableCache = /* @__PURE__ */ new Map();\nfunction readableText(bg, over = "#000000") {\n  const rk = \`\${bg}|\${over}\`;\n  const hit = __ncReadableCache.get(rk);\n  if (hit !== void 0) return hit;\n  const [r, g, b, a] = parseColor(bg);`
        )
        .replace(
          `  const contrastWhite = 1.05 / (L + 0.05);\n  return contrastBlack >= contrastWhite ? "#000000" : "#ffffff";`,
          `  const contrastWhite = 1.05 / (L + 0.05);\n  const res = contrastBlack >= contrastWhite ? "#000000" : "#ffffff";\n  if (__ncReadableCache.size > 128) __ncReadableCache.clear();\n  __ncReadableCache.set(rk, res);\n  return res;`
        )
        .replace(
          `function tzOffsetMs(ms, timeZone) {\n  return zoneOffsetMs(ms, timeZone);\n}`,
          `var __ncTzOffCache = /* @__PURE__ */ new Map();\nfunction tzOffsetMs(ms, timeZone) {\n  const bucket = Math.floor(ms / 36e5);\n  const k = \`\${timeZone}|\${bucket}\`;\n  let hit = __ncTzOffCache.get(k);\n  if (hit === void 0) {\n    hit = zoneOffsetMs(ms, timeZone);\n    if (__ncTzOffCache.size > 512) __ncTzOffCache.clear();\n    __ncTzOffCache.set(k, hit);\n  }\n  return hit;\n}`
        )
        .replace(
          `    this.onMove = (e) => {\n      if (e.pointerType !== "mouse") return;`,
          `    this.onMove = (e) => {\n      if (e.pointerType !== "mouse" || (e.buttons & 1) !== 0) return;`
        )
        .replace(
          `    const showSeconds = scene.variableDuration || coords.barInterval > 0 && coords.barInterval < 6e4;\n    if (vertical) this.chip(ctx, x, dataH + 1, formatTimeStamp(coords.logicalToTime(logical), scene.timezone, coords.barInterval, scene.format, "crosshair", showSeconds), chipBg, "center", true, theme.background);`,
          `    const showSeconds = scene.variableDuration || coords.barInterval > 0 && coords.barInterval < 6e4;\n    if (vertical) {\n      const tVal = coords.logicalToTime(logical);\n      const tKey = \`\${tVal}|\${scene.timezone}|\${coords.barInterval}|\${showSeconds}\`;\n      const tLbl = this._ncChTKey === tKey ? this._ncChTLbl : (this._ncChTKey = tKey, this._ncChTLbl = formatTimeStamp(tVal, scene.timezone, coords.barInterval, scene.format, "crosshair", showSeconds));\n      this.chip(ctx, x, dataH + 1, tLbl, chipBg, "center", true, theme.background);\n    }`
        )
        .replace(
          `    const showSeconds = scene.variableDuration || coords.barInterval > 0 && coords.barInterval < 6e4;\n    this.chip(ctx, x, dataH + 1, formatTimeStamp(ext.time, scene.timezone, coords.barInterval, scene.format, "crosshair", showSeconds), chipBg, "center", true, theme.background);`,
          `    const showSeconds = scene.variableDuration || coords.barInterval > 0 && coords.barInterval < 6e4;\n    const extKey = \`\${ext.time}|\${scene.timezone}|\${coords.barInterval}|\${showSeconds}\`;\n    const extLbl = this._ncExtTKey === extKey ? this._ncExtTLbl : (this._ncExtTKey = extKey, this._ncExtTLbl = formatTimeStamp(ext.time, scene.timezone, coords.barInterval, scene.format, "crosshair", showSeconds));\n    this.chip(ctx, x, dataH + 1, extLbl, chipBg, "center", true, theme.background);`
        )
        .replace(
          `    if (!fn || !(height > 0)) return paneAxisTicks(pane.scale, height, pct, scene.priceMintick, format, scene.format);`,
          `    if (!(height > 0)) return paneAxisTicks(pane.scale, height, pct, scene.priceMintick, format, scene.format);\n    const s = pane.scale;\n    const m = this.memo.get(pane);\n    const fontSize = scene.style.fontSize;\n    if (m && m.fn === fn && m.kind === pane.kind && m.min === s.min && m.max === s.max && m.log === !!s.log && m.invert === !!s.invert && m.height === height && m.baseline === pct?.baseline && m.indexed === !!pct?.indexed && m.mintick === scene.priceMintick && m.format === format && m.fmt === scene.format && m.fontSize === fontSize) {\n      return m.ticks;\n    }\n    if (!fn) {\n      const ticks = paneAxisTicks(s, height, pct, scene.priceMintick, format, scene.format);\n      this.memo.set(pane, { fn: null, kind: pane.kind, min: s.min, max: s.max, log: !!s.log, invert: !!s.invert, height, baseline: pct?.baseline, indexed: !!pct?.indexed, mintick: scene.priceMintick, format, fmt: scene.format, fontSize, ticks });\n      return ticks;\n    }`
        )
        .replace(
          `    const s = pane.scale;\n    const m = this.memo.get(pane);\n    const fontSize = scene.style.fontSize;\n    if (m && m.kind === pane.kind && m.min === s.min && m.max === s.max && m.log === !!s.log && m.invert === !!s.invert && m.height === height && m.baseline === pct?.baseline && m.indexed === !!pct?.indexed && m.mintick === scene.priceMintick && m.format === format && m.fmt === scene.format && m.fontSize === fontSize) {\n      return m.ticks;\n    }\n    const defaults2 = paneAxisTicks(s, height, pct, scene.priceMintick, format, scene.format);\n    const ticks = this.callHook(fn, scene, pane, coords, defaults2, pct?.baseline, pct ? pct.indexed ? "indexed" : "percent" : "price");\n    this.memo.set(pane, {`,
          `    const defaults2 = paneAxisTicks(s, height, pct, scene.priceMintick, format, scene.format);\n    const ticks = this.callHook(fn, scene, pane, coords, defaults2, pct?.baseline, pct ? pct.indexed ? "indexed" : "percent" : "price");\n    this.memo.set(pane, {\n      fn,`
        )
        .replace(
          `    out.push({ time: t9, label: fmt.timeTick(t9, { unit, major, offsetMs, surface: "timeAxis" }), major });`,
          `    let ttCache = fmt.__ncTickCache;\n    if (!ttCache) fmt.__ncTickCache = ttCache = /* @__PURE__ */ new Map();\n    const ttKey = \`\${t9}|\${unit}|\${major ? 1 : 0}|\${offsetMs}\`;\n    let ttLabel = ttCache.get(ttKey);\n    if (ttLabel === void 0) {\n      ttLabel = fmt.timeTick(t9, { unit, major, offsetMs, surface: "timeAxis" });\n      if (ttCache.size > 600) ttCache.clear();\n      ttCache.set(ttKey, ttLabel);\n    }\n    out.push({ time: t9, label: ttLabel, major });`
        )
        .replace(
          `  onTick(cb) {\n    this.subs.add(cb);\n    if (this.timer == null) this.arm();\n    return () => {\n      this.subs.delete(cb);\n      if (this.subs.size === 0 && this.timer != null) {\n        clearTimeout(this.timer);\n        this.timer = null;\n      }\n    };\n  }\n  /** Milliseconds from \`now\` to just past the next second boundary. */\n  static delayToNextSecond(now2) {\n    const intoSecond = (now2 % 1e3 + 1e3) % 1e3;\n    return 1e3 - intoSecond + BOUNDARY_SLACK_MS;\n  }\n  arm() {\n    this.timer = setTimeout(() => {\n      this.timer = null;\n      const now2 = this.now();\n      for (const cb of this.subs) cb(now2);\n      if (this.subs.size > 0) this.arm();\n    }, _SecondClock.delayToNextSecond(this.now()));\n  }`,
          `  onTick(cb) {\n    this.subs.add(cb);\n    if (this.timer == null) this.arm();\n    return () => {\n      this.subs.delete(cb);\n      if (this.subs.size === 0) {\n        if (this.timer != null) {\n          clearTimeout(this.timer);\n          this.timer = null;\n        }\n        if (this._ncVisHandler && typeof document !== "undefined") {\n          document.removeEventListener("visibilitychange", this._ncVisHandler);\n          this._ncVisHandler = null;\n        }\n      }\n    };\n  }\n  /** Milliseconds from \`now\` to just past the next second boundary. */\n  static delayToNextSecond(now2) {\n    const intoSecond = (now2 % 1e3 + 1e3) % 1e3;\n    return 1e3 - intoSecond + BOUNDARY_SLACK_MS;\n  }\n  arm() {\n    if (typeof document !== "undefined" && document.hidden) {\n      if (!this._ncVisHandler) {\n        this._ncVisHandler = () => {\n          if (document.hidden || this.subs.size === 0) return;\n          const now2 = this.now();\n          for (const cb of this.subs) cb(now2);\n          if (this.timer == null && this.subs.size > 0) this.arm();\n        };\n        document.addEventListener("visibilitychange", this._ncVisHandler);\n      }\n      return;\n    }\n    this.timer = setTimeout(() => {\n      this.timer = null;\n      if (typeof document !== "undefined" && document.hidden) {\n        if (this.subs.size > 0) this.arm();\n        return;\n      }\n      const now2 = this.now();\n      for (const cb of this.subs) cb(now2);\n      if (this.subs.size > 0) this.arm();\n    }, _SecondClock.delayToNextSecond(this.now()));\n  }`
        )
        .replace(
          `  drawCandles(ctx, scene, bars, i0, i1, coords, pane, theme, barColors) {\n    const spacing = coords.bodySpacing();\n    const tier = candleTier(spacing);\n    const paint = effectiveCandlePaint(scene.style.candle, scene.candleOverride, theme.upColor, theme.downColor);\n    const cs = paint.candle;\n    const stick = candleStickExtent(cs);\n    if (stick === "none") return;\n    const bodyStickAlpha = cs.bodyVisible ? this.candleBodyAlpha : this.candleStructureAlpha;\n    if (tier === "aggregate") {\n      if (stick === "body") ctx.globalAlpha = bodyStickAlpha;\n      this.drawCandlesAggregated(ctx, bars, i0, i1, coords, pane, (b) => {\n        const up = b.close >= b.open;\n        return candleStickColor(cs, stick, up, barColors.get(b.time) ?? (up ? paint.up : paint.down));\n      }, stick);\n      return;\n    }\n    const drawBody = tier === "full";\n    const bodyStick = !drawBody && stick === "body";\n    const fading = this.candleStructureAlpha > this.candleBodyAlpha + 1e-3;\n    for (let i = i0; i <= i1; i += 1) {\n      const b = bars[i];\n      if (!b || b.high <= b.low) continue;\n      const g = candleGeometry(coords.logicalToX(i), spacing, coords.dpr, this.candleBodyScale);\n      const x = g.center;\n      const up = b.close >= b.open;\n      const dir = up ? paint.up : paint.down;\n      const bc = barColors.get(b.time);\n      const color = bc ?? dir;\n      let top = 0;\n      let bodyH = 0;\n      if (drawBody || bodyStick) {\n        const oY = coords.priceToY(b.open, pane.scale, pane.bounds);\n        const cY = coords.priceToY(b.close, pane.scale, pane.bounds);\n        top = snapY(Math.min(oY, cY), coords.dpr);\n        bodyH = Math.max(1 / coords.dpr, snapY(Math.max(oY, cY), coords.dpr) - top);\n      }\n      if (bodyStick) {\n        ctx.globalAlpha = bodyStickAlpha;\n        ctx.strokeStyle = candleStickColor(cs, "body", up, color);\n        ctx.lineWidth = g.wickW;\n        ctx.beginPath();\n        ctx.moveTo(x, top);\n        ctx.lineTo(x, top + bodyH);\n        ctx.stroke();\n      } else if (cs.wickVisible) {\n        const wick = (up ? cs.wickUpColor : cs.wickDownColor) ?? (drawBody ? dir : color);\n        const hY = snapY(coords.priceToY(b.high, pane.scale, pane.bounds), coords.dpr);\n        const lY = snapY(coords.priceToY(b.low, pane.scale, pane.bounds), coords.dpr);\n        ctx.globalAlpha = this.candleStructureAlpha;\n        ctx.strokeStyle = wick;\n        ctx.lineWidth = g.wickW;\n        ctx.beginPath();\n        if (drawBody) {\n          ctx.moveTo(x, hY);\n          ctx.lineTo(x, top);\n          ctx.moveTo(x, top + bodyH);\n          ctx.lineTo(x, lY);\n        } else {\n          ctx.moveTo(x, hY);\n          ctx.lineTo(x, lY);\n        }\n        ctx.stroke();\n      }\n      if (drawBody) {\n        if (cs.bodyVisible) {\n          ctx.globalAlpha = this.candleBodyAlpha;\n          ctx.fillStyle = color;\n          ctx.fillRect(g.bodyX, top, g.bodyW, bodyH);\n        }\n        if (cs.borderVisible || fading && cs.bodyVisible) {\n          ctx.globalAlpha = this.candleStructureAlpha;\n          ctx.strokeStyle = cs.borderVisible ? (up ? cs.borderUpColor : cs.borderDownColor) ?? color : color;\n          ctx.lineWidth = 1;\n          const bw = Math.max(0, g.bodyW - 1);\n          const bh = Math.max(0, bodyH - 1);\n          ctx.strokeRect(g.bodyX + 0.5, top + 0.5, bw, bh);\n        }\n      }\n    }\n  }`,
          `  drawCandles(ctx, scene, bars, i0, i1, coords, pane, theme, barColors) {\n    const spacing = coords.bodySpacing();\n    const tier = candleTier(spacing);\n    const paint = effectiveCandlePaint(scene.style.candle, scene.candleOverride, theme.upColor, theme.downColor);\n    const cs = paint.candle;\n    const stick = candleStickExtent(cs);\n    if (stick === "none") return;\n    const bodyStickAlpha = cs.bodyVisible ? this.candleBodyAlpha : this.candleStructureAlpha;\n    if (tier === "aggregate") {\n      if (stick === "body") ctx.globalAlpha = bodyStickAlpha;\n      this.drawCandlesAggregated(ctx, bars, i0, i1, coords, pane, (b) => {\n        const up = b.close >= b.open;\n        return candleStickColor(cs, stick, up, barColors.get(b.time) ?? (up ? paint.up : paint.down));\n      }, stick);\n      return;\n    }\n    const drawBody = tier === "full";\n    const bodyStick = !drawBody && stick === "body";\n    const fading = this.candleStructureAlpha > this.candleBodyAlpha + 1e-3;\n    const dpr = coords.dpr;\n    const scale = pane.scale;\n    const bounds = pane.bounds;\n    const wickDev = Math.max(1, Math.round(wickWidth(spacing, dpr) * dpr));\n    const wickW = wickDev / dpr;\n    let bodyDev = Math.max(wickDev, Math.round(Math.floor(spacing * 0.7 * this.candleBodyScale) * dpr));\n    if ((bodyDev - wickDev) % 2 !== 0) bodyDev += 1;\n    const bodyW = bodyDev / dpr;\n    const sideW = (bodyDev - wickDev) / (2 * dpr);\n    const halfWickDev = wickDev / 2;\n    const minBodyH = 1 / dpr;\n    if (drawBody && !fading && barColors.size === 0) {\n      const count = i1 - i0 + 1;\n      const need = count * 6;\n      if (!this._ncUpBuf || this._ncUpBuf.length < need) {\n        this._ncUpBuf = new Float64Array(need);\n        this._ncDnBuf = new Float64Array(need);\n      }\n      const upBuf = this._ncUpBuf;\n      const dnBuf = this._ncDnBuf;\n      let upN = 0;\n      let dnN = 0;\n      const hasWick = cs.wickVisible;\n      for (let i = i0; i <= i1; i += 1) {\n        const b = bars[i];\n        if (!b || b.high <= b.low) continue;\n        const wickLeftDev = Math.round(coords.logicalToX(i) * dpr - halfWickDev);\n        const wickX = wickLeftDev / dpr;\n        const bodyX = wickX - sideW;\n        const center = wickX + wickW / 2;\n        const oY = coords.priceToY(b.open, scale, bounds);\n        const cY = coords.priceToY(b.close, scale, bounds);\n        const top = snapY(oY < cY ? oY : cY, dpr);\n        let bodyH = snapY(oY > cY ? oY : cY, dpr) - top;\n        if (bodyH < minBodyH) bodyH = minBodyH;\n        const hY = hasWick ? snapY(coords.priceToY(b.high, scale, bounds), dpr) : 0;\n        const lY = hasWick ? snapY(coords.priceToY(b.low, scale, bounds), dpr) : 0;\n        if (b.close >= b.open) {\n          upBuf[upN++] = bodyX;\n          upBuf[upN++] = top;\n          upBuf[upN++] = bodyH;\n          upBuf[upN++] = hY;\n          upBuf[upN++] = lY;\n          upBuf[upN++] = center;\n        } else {\n          dnBuf[dnN++] = bodyX;\n          dnBuf[dnN++] = top;\n          dnBuf[dnN++] = bodyH;\n          dnBuf[dnN++] = hY;\n          dnBuf[dnN++] = lY;\n          dnBuf[dnN++] = center;\n        }\n      }\n      const paintGroup = (buf, len, dirColor, wickCol, borderCol) => {\n        if (len === 0) return;\n        if (hasWick) {\n          ctx.globalAlpha = this.candleStructureAlpha;\n          ctx.strokeStyle = wickCol;\n          ctx.lineWidth = wickW;\n          ctx.beginPath();\n          for (let k = 0; k < len; k += 6) {\n            const c = buf[k + 5];\n            ctx.moveTo(c, buf[k + 3]);\n            ctx.lineTo(c, buf[k + 1]);\n            ctx.moveTo(c, buf[k + 1] + buf[k + 2]);\n            ctx.lineTo(c, buf[k + 4]);\n          }\n          ctx.stroke();\n        }\n        if (cs.bodyVisible) {\n          ctx.globalAlpha = this.candleBodyAlpha;\n          ctx.fillStyle = dirColor;\n          for (let k = 0; k < len; k += 6) {\n            ctx.fillRect(buf[k], buf[k + 1], bodyW, buf[k + 2]);\n          }\n        }\n        if (cs.borderVisible) {\n          ctx.globalAlpha = this.candleStructureAlpha;\n          ctx.strokeStyle = borderCol;\n          ctx.lineWidth = 1;\n          const bw = bodyW > 1 ? bodyW - 1 : 0;\n          ctx.beginPath();\n          for (let k = 0; k < len; k += 6) {\n            const bh = buf[k + 2] > 1 ? buf[k + 2] - 1 : 0;\n            ctx.rect(buf[k] + 0.5, buf[k + 1] + 0.5, bw, bh);\n          }\n          ctx.stroke();\n        }\n      };\n      paintGroup(upBuf, upN, paint.up, cs.wickUpColor ?? paint.up, cs.borderUpColor ?? paint.up);\n      paintGroup(dnBuf, dnN, paint.down, cs.wickDownColor ?? paint.down, cs.borderDownColor ?? paint.down);\n      ctx.globalAlpha = 1;\n      return;\n    }\n    for (let i = i0; i <= i1; i += 1) {\n      const b = bars[i];\n      if (!b || b.high <= b.low) continue;\n      const wickLeftDev = Math.round(coords.logicalToX(i) * dpr - halfWickDev);\n      const wickX = wickLeftDev / dpr;\n      const bodyX = wickX - sideW;\n      const center = wickX + wickW / 2;\n      const up = b.close >= b.open;\n      const dir = up ? paint.up : paint.down;\n      const bc = barColors.get(b.time);\n      const color = bc ?? dir;\n      let top = 0;\n      let bodyH = 0;\n      if (drawBody || bodyStick) {\n        const oY = coords.priceToY(b.open, scale, bounds);\n        const cY = coords.priceToY(b.close, scale, bounds);\n        top = snapY(Math.min(oY, cY), dpr);\n        bodyH = Math.max(minBodyH, snapY(Math.max(oY, cY), dpr) - top);\n      }\n      if (bodyStick) {\n        ctx.globalAlpha = bodyStickAlpha;\n        ctx.strokeStyle = candleStickColor(cs, "body", up, color);\n        ctx.lineWidth = wickW;\n        ctx.beginPath();\n        ctx.moveTo(center, top);\n        ctx.lineTo(center, top + bodyH);\n        ctx.stroke();\n      } else if (cs.wickVisible) {\n        const wick = (up ? cs.wickUpColor : cs.wickDownColor) ?? (drawBody ? dir : color);\n        const hY = snapY(coords.priceToY(b.high, scale, bounds), dpr);\n        const lY = snapY(coords.priceToY(b.low, scale, bounds), dpr);\n        ctx.globalAlpha = this.candleStructureAlpha;\n        ctx.strokeStyle = wick;\n        ctx.lineWidth = wickW;\n        ctx.beginPath();\n        if (drawBody) {\n          ctx.moveTo(center, hY);\n          ctx.lineTo(center, top);\n          ctx.moveTo(center, top + bodyH);\n          ctx.lineTo(center, lY);\n        } else {\n          ctx.moveTo(center, hY);\n          ctx.lineTo(center, lY);\n        }\n        ctx.stroke();\n      }\n      if (drawBody) {\n        if (cs.bodyVisible) {\n          ctx.globalAlpha = this.candleBodyAlpha;\n          ctx.fillStyle = color;\n          ctx.fillRect(bodyX, top, bodyW, bodyH);\n        }\n        if (cs.borderVisible || fading && cs.bodyVisible) {\n          ctx.globalAlpha = this.candleStructureAlpha;\n          ctx.strokeStyle = cs.borderVisible ? (up ? cs.borderUpColor : cs.borderDownColor) ?? color : color;\n          ctx.lineWidth = 1;\n          const bw = Math.max(0, bodyW - 1);\n          const bh = Math.max(0, bodyH - 1);\n          ctx.strokeRect(bodyX + 0.5, top + 0.5, bw, bh);\n        }\n      }\n    }\n  }`
        )
        .replace(
          `function timeTicks(fromMs, toMs, target = 8, offsetMs = 0, fmt = ENGLISH_FORMAT, notBeforeMs = -Infinity) {\n  const span = toMs - fromMs;\n  if (!(span > 0)) return [];\n  const step = pickStep(span / Math.max(1, target));\n  const zFrom = Math.max(fromMs, notBeforeMs) + offsetMs;\n  const zTo = toMs + offsetMs;\n  if (step >= MONTH) return calendarTicks(zFrom, zTo, step >= YEAR ? 12 * yearStep(span, target) : step >= 3 * MONTH ? 3 : 1, offsetMs, fmt);\n  const first = Math.ceil(zFrom / step) * step;\n  const clockUnit = step < MIN ? "second" : step < HOUR ? "minute" : "hour";\n  const out = [];\n  for (let zt = first; zt <= zTo; zt += step) {\n    const t9 = zt - offsetMs;\n    const d = new Date(zt);\n    let unit;\n    let major = false;\n    if (step < DAY) {\n      major = d.getUTCHours() === 0 && d.getUTCMinutes() === 0;\n      unit = major ? "day" : clockUnit;\n    } else if (step < YEAR) {\n      major = d.getUTCDate() === 1;\n      unit = major ? "month" : "day";\n    } else {\n      unit = "year";\n      major = true;\n    }`,
          `var __ncFmtSeq = 0;\nvar __ncTimeTicksCache = /* @__PURE__ */ new Map();\nfunction timeTicks(fromMs, toMs, target = 8, offsetMs = 0, fmt = ENGLISH_FORMAT, notBeforeMs = -Infinity) {\n  const span = toMs - fromMs;\n  if (!(span > 0)) return [];\n  const step = pickStep(span / Math.max(1, target));\n  const zFrom = Math.max(fromMs, notBeforeMs) + offsetMs;\n  const zTo = toMs + offsetMs;\n  if (step >= MONTH) return calendarTicks(zFrom, zTo, step >= YEAR ? 12 * yearStep(span, target) : step >= 3 * MONTH ? 3 : 1, offsetMs, fmt);\n  const first = Math.ceil(zFrom / step) * step;\n  const endStep = Math.floor(zTo / step);\n  const fmtId = fmt === ENGLISH_FORMAT ? 0 : (fmt.__ncId || (fmt.__ncId = ++__ncFmtSeq));\n  const ck = \`\${fmtId}|\${step}|\${first}|\${endStep}|\${offsetMs}\`;\n  const cachedTicks = __ncTimeTicksCache.get(ck);\n  if (cachedTicks !== void 0) return cachedTicks;\n  const clockUnit = step < MIN ? "second" : step < HOUR ? "minute" : "hour";\n  const out = [];\n  for (let zt = first; zt <= zTo; zt += step) {\n    const t9 = zt - offsetMs;\n    let unit;\n    let major = false;\n    if (step < DAY) {\n      major = ((zt % 864e5) + 864e5) % 864e5 === 0;\n      unit = major ? "day" : clockUnit;\n    } else if (step < YEAR) {\n      major = new Date(zt).getUTCDate() === 1;\n      unit = major ? "month" : "day";\n    } else {\n      unit = "year";\n      major = true;\n    }`
        )
        .replace(
          `    out.push({ time: t9, label: ttLabel, major });\n  }\n  return out;\n}`,
          `    out.push({ time: t9, label: ttLabel, major });\n  }\n  if (__ncTimeTicksCache.size > 160) __ncTimeTicksCache.clear();\n  __ncTimeTicksCache.set(ck, out);\n  return out;\n}`
        )
        .replace(
          `    beginPlotFrame(ctx, dpr);\n    ctx.clearRect(0, 0, fullW, fullH);\n    if (surface && (fullW > dataW || fullH > dataH)) {\n      ctx.fillStyle = surface.background;\n      if (fullW > dataW) ctx.fillRect(dataW, 0, fullW - dataW, fullH);\n      if (fullH > dataH) ctx.fillRect(0, dataH, dataW, fullH - dataH);\n    }\n    ctx.font = \`\${scene.style.fontSize}px \${theme.fontFamily}\`;\n    ctx.textBaseline = "middle";\n    const panes = scene.orderedPanes();\n    if (coords.barCount === 0) {\n      this.drawPaneSeparators(ctx, scene, theme, fullW, panes);\n      this.markLayout = { glyphs: [], stacks: /* @__PURE__ */ new Map() };\n      return;\n    }`,
          `    beginPlotFrame(ctx, dpr);\n    const panes = scene.orderedPanes();\n    let hasIndPlotChrome = false;\n    if (scene.indicators.size > 0) {\n      for (const m of scene.indicators.values()) {\n        if ((scene.showPriceLabel && m.priceAxisLabel === true) || (scene.tradeMarkers.visible && m.trades?.length > 0)) {\n          hasIndPlotChrome = true;\n          break;\n        }\n      }\n    }\n    const hasPlotChrome = panes.length > 1 || scene.showIndicatorNameLabels || (scene.marks.visible && scene.timelineMarks.length > 0) || hasIndPlotChrome;\n    if (!this._ncChromeInit || this._ncHadPlotChrome || hasPlotChrome) {\n      ctx.clearRect(0, 0, fullW, fullH);\n      this._ncChromeInit = true;\n    } else {\n      const gx = dataW > 1 ? dataW - 1 : 0;\n      const gy = dataH > 1 ? dataH - 1 : 0;\n      if (fullW > dataW) ctx.clearRect(gx, 0, fullW - gx, fullH);\n      if (fullH > dataH) ctx.clearRect(0, gy, dataW, fullH - gy);\n      if (this._ncPrevLineY != null) ctx.clearRect(0, this._ncPrevLineY - 1.5, dataW + 1, 3);\n    }\n    this._ncHadPlotChrome = hasPlotChrome;\n    this._ncPrevLineY = null;\n    if (surface && (fullW > dataW || fullH > dataH)) {\n      ctx.fillStyle = surface.background;\n      if (fullW > dataW) ctx.fillRect(dataW, 0, fullW - dataW, fullH);\n      if (fullH > dataH) ctx.fillRect(0, dataH, dataW, fullH - dataH);\n    }\n    ctx.font = \`\${scene.style.fontSize}px \${theme.fontFamily}\`;\n    ctx.textBaseline = "middle";\n    if (coords.barCount === 0) {\n      this.drawPaneSeparators(ctx, scene, theme, fullW, panes);\n      this.markLayout = { glyphs: [], stacks: /* @__PURE__ */ new Map() };\n      return;\n    }`
        )
        .replace(
          `    if (scene.showPriceLine) {\n      const yy = Math.round(y) + 0.5;`,
          `    if (scene.showPriceLine) {\n      const yy = Math.round(y) + 0.5;\n      this._ncPrevLineY = yy;`
        )
        .replace(
          `    const ticks = timeTicks(tr.from, tr.to, target, offset, scene.format, coords.logicalToTime(0)).map((tick) => ({ ...tick, x: coords.timeToX(tick.time), half: ctx.measureText(tick.label).width / 2 })).filter((tick) => tick.x >= 20 && tick.x <= dataW - 20);\n    const GAP = 12;\n    const placed = [];\n    const put = (tick) => {\n      const l = tick.x - tick.half;\n      const r = tick.x + tick.half;\n      if (!placed.every((p) => r + GAP <= p.l || l - GAP >= p.r)) return;\n      placed.push({ l, r });\n      ctx.fillText(tick.label, tick.x, y);\n    };\n    for (const tick of ticks) if (tick.major) put(tick);\n    for (const tick of ticks) if (!tick.major) put(tick);`,
          `    const rawTicks = timeTicks(tr.from, tr.to, target, offset, scene.format, coords.logicalToTime(0));\n    const lwMap = this._ncLblW || (this._ncLblW = /* @__PURE__ */ new Map());\n    const fontKey = ctx.font;\n    const maxX = dataW - 20;\n    const buf = this._ncTickBuf || (this._ncTickBuf = []);\n    let tickN = 0;\n    for (let i = 0; i < rawTicks.length; i += 1) {\n      const tick = rawTicks[i];\n      const tx = coords.timeToX(tick.time);\n      if (tx < 20 || tx > maxX) continue;\n      const wKey = \`\${fontKey}|\${tick.label}\`;\n      let half = lwMap.get(wKey);\n      if (half === void 0) {\n        half = ctx.measureText(tick.label).width / 2;\n        if (lwMap.size > 1024) lwMap.clear();\n        lwMap.set(wKey, half);\n      }\n      let slot = buf[tickN];\n      if (!slot) {\n        slot = { time: tick.time, label: tick.label, major: tick.major, x: tx, half };\n        buf[tickN] = slot;\n      } else {\n        slot.time = tick.time;\n        slot.label = tick.label;\n        slot.major = tick.major;\n        slot.x = tx;\n        slot.half = half;\n      }\n      tickN += 1;\n    }\n    const GAP = 12;\n    const placed = this._ncPlaced || (this._ncPlaced = []);\n    let placedN = 0;\n    const put = (tick) => {\n      const l = tick.x - tick.half;\n      const r = tick.x + tick.half;\n      for (let i = 0; i < placedN; i += 1) {\n        const p = placed[i];\n        if (!(r + GAP <= p.l || l - GAP >= p.r)) return;\n      }\n      let pSlot = placed[placedN];\n      if (!pSlot) {\n        pSlot = { l, r };\n        placed[placedN] = pSlot;\n      } else {\n        pSlot.l = l;\n        pSlot.r = r;\n      }\n      placedN += 1;\n      ctx.fillText(tick.label, tick.x, y);\n    };\n    for (let i = 0; i < tickN; i += 1) if (buf[i].major) put(buf[i]);\n    for (let i = 0; i < tickN; i += 1) if (!buf[i].major) put(buf[i]);`
        )
        .replace(
          `    const dpr = coords.dpr;\n    beginPlotFrame(ctx, dpr);\n    ctx.clearRect(0, 0, canvas.width / dpr, canvas.height / dpr);\n    if (separatorHoverY !== null) this.drawSeparatorHover(ctx, canvas.width / dpr, theme, separatorHoverY);`,
          `    const dpr = coords.dpr;\n    const ch0 = scene.crosshair;\n    const dataW0 = coords.width;\n    const dataH0 = coords.height;\n    const chActive = !!(ch0 && ch0.x >= 0 && ch0.x <= dataW0 && ch0.y >= 0 && ch0.y <= dataH0);\n    if (separatorHoverY === null && !external && !chActive) {\n      if (this._ncHasCursor) {\n        beginPlotFrame(ctx, dpr);\n        ctx.clearRect(0, 0, canvas.width / dpr, canvas.height / dpr);\n        this._ncHasCursor = false;\n      }\n      return;\n    }\n    this._ncHasCursor = true;\n    beginPlotFrame(ctx, dpr);\n    ctx.clearRect(0, 0, canvas.width / dpr, canvas.height / dpr);\n    if (separatorHoverY !== null) this.drawSeparatorHover(ctx, canvas.width / dpr, theme, separatorHoverY);`
        )
        .replace(
          `  render(scene, coords, theme, gridAlpha) {\n    const ctx = this.ctx;\n    const canvas = this.canvas;\n    if (!ctx || !canvas) return;\n    const dpr = coords.dpr;\n    beginPlotFrame(ctx, dpr);\n    ctx.clearRect(0, 0, canvas.width / dpr, canvas.height / dpr);\n    const n = coords.barCount;\n    if (n === 0) return;\n    const vr = coords.visibleLogicalRange();\n    if (Math.min(n - 1, Math.ceil(vr.to)) < Math.max(0, Math.floor(vr.from))) return;\n    this.drawHighlights(ctx, scene, coords);\n    this.drawGrid(ctx, scene, coords, theme, coords.width, gridAlpha);\n  }`,
          `  render(scene, coords, theme, gridAlpha) {\n    const ctx = this.ctx;\n    const canvas = this.canvas;\n    if (!ctx || !canvas) return;\n    const dpr = coords.dpr;\n    const n = coords.barCount;\n    const vr = n > 0 ? coords.visibleLogicalRange() : null;\n    if (!vr || Math.min(n - 1, Math.ceil(vr.to)) < Math.max(0, Math.floor(vr.from))) {\n      if (this._ncHasBackdrop) {\n        beginPlotFrame(ctx, dpr);\n        ctx.clearRect(0, 0, canvas.width / dpr, canvas.height / dpr);\n        this._ncHasBackdrop = false;\n        this._ncBackdropSig = "";\n      }\n      return;\n    }\n    const { gridVert, gridHorz } = scene.style;\n    const tr = coords.visibleTimeRange();\n    const sessions = scene.sessionHighlightBands();\n    const hl = scene.highlights;\n    const fmtId = scene.format ? (scene.format.__ncId || (scene.format.__ncId = ++__ncFmtSeq)) : 0;\n    let sig = \`\${canvas.width}|\${canvas.height}|\${dpr}|\${coords.width}|\${coords.height}|\${n}|\${tr.from}|\${tr.to}|\${coords.logicalToX(0)}|\${coords.barInterval}|\${scene.timezone}|\${scene.priceMintick}|\${fmtId}|\${scene.style.fontSize}|\${gridAlpha}|\${scene.showGrid ? 1 : 0}|\${gridVert.visible ? (gridVert.color ?? theme.gridColor) : "-"}|\${gridHorz.visible ? (gridHorz.color ?? theme.gridColor) : "-"}|\${sessions.length}|\${hl.length}\`;\n    if (sessions.length > 0) {\n      sig += \`|\${sessions[0].from}:\${sessions[sessions.length - 1].to}:\${sessions[0].color}\`;\n    }\n    for (let i = 0; i < hl.length; i += 1) {\n      const band = hl[i];\n      sig += \`|\${band.from}:\${band.to}:\${band.color}\`;\n    }\n    const panes = scene.orderedPanes();\n    for (let i = 0; i < panes.length; i += 1) {\n      const p = panes[i];\n      sig += \`|\${p.id}:\${p.collapsed ? 1 : 0}:\${p.bounds.top}:\${p.bounds.height}:\${p.scale.min}:\${p.scale.max}:\${p.scale.log ? 1 : 0}:\${p.scale.invert ? 1 : 0}:\${p.axisFormat ?? ""}\`;\n    }\n    if (this._ncHasBackdrop && sig === this._ncBackdropSig) return;\n    this._ncBackdropSig = sig;\n    this._ncHasBackdrop = true;\n    beginPlotFrame(ctx, dpr);\n    ctx.clearRect(0, 0, canvas.width / dpr, canvas.height / dpr);\n    this.drawHighlights(ctx, scene, coords);\n    this.drawGrid(ctx, scene, coords, theme, coords.width, gridAlpha);\n  }`
        )
        .replace(
          `    const { bars, data, visible, coords, bounds, fillPane } = args;\n    const dpr = coords.dpr;\n    beginPlotFrame(ctx, dpr);\n    ctx.clearRect(0, 0, canvas.width / dpr, canvas.height / dpr);\n    if (!data || !visible || bars.length === 0 || bounds.height <= 0) return;`,
          `    const { bars, data, visible, coords, bounds, fillPane } = args;\n    const dpr = coords.dpr;\n    if (!data || !visible || bars.length === 0 || bounds.height <= 0) {\n      if (this._ncHasContent) {\n        beginPlotFrame(ctx, dpr);\n        ctx.clearRect(0, 0, canvas.width / dpr, canvas.height / dpr);\n        this._ncHasContent = false;\n      }\n      return;\n    }\n    beginPlotFrame(ctx, dpr);\n    ctx.clearRect(0, 0, canvas.width / dpr, canvas.height / dpr);\n    this._ncHasContent = true;`
        )
        .replace(
          `    const { bars, data, visible, coords, scale, bounds, theme } = args;\n    const dpr = coords.dpr;\n    beginPlotFrame(ctx, dpr);\n    ctx.clearRect(0, 0, canvas.width / dpr, canvas.height / dpr);\n    if (!data || !visible || bars.length === 0 || bounds.height <= 0) return;`,
          `    const { bars, data, visible, coords, scale, bounds, theme } = args;\n    const dpr = coords.dpr;\n    if (!data || !visible || bars.length === 0 || bounds.height <= 0) {\n      if (this._ncHasContent) {\n        beginPlotFrame(ctx, dpr);\n        ctx.clearRect(0, 0, canvas.width / dpr, canvas.height / dpr);\n        this._ncHasContent = false;\n      }\n      return;\n    }\n    beginPlotFrame(ctx, dpr);\n    ctx.clearRect(0, 0, canvas.width / dpr, canvas.height / dpr);\n    this._ncHasContent = true;`
        )
        .replace(
          `    if (this.layoutMode === "mobile") {\n      btn.style.display = latestOffScreen ? "flex" : "none";\n      return;\n    }\n    btn.style.display = latestOffScreen && this.pointerNearScrollBtn ? "flex" : "none";`,
          `    const nextDisp = (this.layoutMode === "mobile" ? latestOffScreen : (latestOffScreen && this.pointerNearScrollBtn)) ? "flex" : "none";\n    if (btn.style.display !== nextDisp) btn.style.display = nextDisp;`
        )
        .replace(
          `        this.countdownUnsub = clock.onTick(() => {\n          if (this.scene.showCountdown && this.scene.bars.length > 0) this.scheduler?.invalidate(2 /* Chrome */);\n        });`,
          `        this.countdownUnsub = clock.onTick(() => {\n          if (this.scene.showCountdown && this.scene.bars.length > 0 && !(typeof document !== "undefined" && document.hidden)) {\n            if (this.scheduler && this.scheduler.level === 0) this._ncClockTickOnly = true;\n            this.scheduler?.invalidate(2 /* Chrome */);\n          }\n        });`
        )
        .replace(
          `    this.hoverSeparatorY = x >= 0 && y >= 0 && y <= this.coords.height ? this.separatorHoverY(y) : null;\n    this.scheduler.invalidate(1 /* Cursor */);\n    this.setMarksExpanded(inData ? this.chrome.markStackAt(x, y) : null);\n    this.setMarkHover(inData ? this.chrome.markGlyphAt(x, y)?.cluster.key ?? null : null);\n    const logical = Math.round(this.coords.xToLogical(x));\n    const onBar = logical >= 0 && logical < this.coords.barCount;\n    const time = onBar ? this.coords.logicalToTime(logical) : null;\n    const pane = this.paneNodeAtY(y);\n    const price = inData && pane ? this.coords.yToPrice(y, pane.scale, pane.bounds) : null;\n    const values = /* @__PURE__ */ new Map();\n    if (onBar) {\n      for (const model of this.scene.indicators.values()) {`,
          `    this._ncClockTickOnly = false;\n    this.hoverSeparatorY = x >= 0 && y >= 0 && y <= this.coords.height ? this.separatorHoverY(y) : null;\n    this.scheduler.invalidate(1 /* Cursor */);\n    if (this.scene.marks.visible && this.scene.timelineMarks.length > 0) {\n      this.setMarksExpanded(inData ? this.chrome.markStackAt(x, y) : null);\n      this.setMarkHover(inData ? this.chrome.markGlyphAt(x, y)?.cluster.key ?? null : null);\n    }\n    const logical = Math.round(this.coords.xToLogical(x));\n    const onBar = logical >= 0 && logical < this.coords.barCount;\n    if (this.crosshairCbs.size === 0) {\n      this.hoverLogical = onBar ? logical : null;\n      return;\n    }\n    const time = onBar ? this.coords.logicalToTime(logical) : null;\n    const pane = this.paneNodeAtY(y);\n    const price = inData && pane ? this.coords.yToPrice(y, pane.scale, pane.bounds) : null;\n    const values = /* @__PURE__ */ new Map();\n    if (onBar && this.scene.indicators.size > 0) {\n      for (const model of this.scene.indicators.values()) {`
        )
        .replace(
          `  updateLegendValues() {\n    if (!this.inputsUI) return;\n    const n = this.bars.length;\n    const values = /* @__PURE__ */ new Map();\n    if (n > 0) {\n      const idx = this.hoverLogical != null ? this.hoverLogical : n - 1;\n      const pricePane = this.dataWindowPricePane();\n      for (const model of this.scene.indicators.values()) {\n        values.set(model.id, this.readoutRowsFor(model, idx, pricePane, "legend").map((r) => ({ value: r.value, color: r.color })));\n      }\n    }\n    this.inputsUI.setPlotValues(values);\n  }\n  renderFrame(level) {\n    if (this.animator.active) return;\n    if (repaintsData(level)) {\n      this.computeScales();\n      this.paintData();\n    } else if (repaintsChrome(level) && this.paintedData) {\n      this.chrome.prepare(this.scene, this.coords, this.theme);\n      this.chrome.render(this.scene, this.coords, this.theme, this.axisSurface());\n      this.trackMarkPopover();\n    }\n    this.renderCrosshairLayer();\n    if (!repaintsData(level) && this.paintedData) this.repaintCursorLayers();\n    this.updateLegendValues();\n  }`,
          `  updateLegendValues() {\n    if (!this.inputsUI) return;\n    const indCount = this.scene.indicators.size;\n    if (indCount === 0) {\n      if (!this._ncHadLegendVals) return;\n      this._ncHadLegendVals = false;\n      this.inputsUI.setPlotValues(this._ncEmptyMap || (this._ncEmptyMap = /* @__PURE__ */ new Map()));\n      return;\n    }\n    this._ncHadLegendVals = true;\n    const n = this.bars.length;\n    const values = /* @__PURE__ */ new Map();\n    if (n > 0) {\n      const idx = this.hoverLogical != null ? this.hoverLogical : n - 1;\n      const pricePane = this.dataWindowPricePane();\n      for (const model of this.scene.indicators.values()) {\n        values.set(model.id, this.readoutRowsFor(model, idx, pricePane, "legend").map((r) => ({ value: r.value, color: r.color })));\n      }\n    }\n    this.inputsUI.setPlotValues(values);\n  }\n  renderFrame(level) {\n    if (this.animator.active) return;\n    const clockTickOnly = !!this._ncClockTickOnly && level === 2 && this.paintedData;\n    this._ncClockTickOnly = false;\n    if (clockTickOnly) {\n      this.chrome.prepare(this.scene, this.coords, this.theme);\n      this.chrome.render(this.scene, this.coords, this.theme, this.axisSurface());\n      this.trackMarkPopover();\n      return;\n    }\n    if (repaintsData(level)) {\n      this.computeScales();\n      this.paintData();\n    } else if (repaintsChrome(level) && this.paintedData) {\n      this.chrome.prepare(this.scene, this.coords, this.theme);\n      this.chrome.render(this.scene, this.coords, this.theme, this.axisSurface());\n      this.trackMarkPopover();\n    }\n    this.renderCrosshairLayer();\n    if (!repaintsData(level) && this.paintedData) this.repaintCursorLayers();\n    this.updateLegendValues();\n  }`
        )
        .replace(
          `      for (const l of this.extLayers) {\n        const lp = this.layerPane(l) ?? pane;\n        if (lp.collapsed || this.layerHiddenWithCandles(l)) {\n          this.clearLayerCanvas(l.canvas);\n          continue;\n        }\n        const args = this.extLayerArgs(l, lp.scale, lp.bounds, nowMs);\n        l.instance.render(args);`,
          `      for (const l of this.extLayers) {\n        const lp = this.layerPane(l) ?? pane;\n        if (lp.collapsed || this.layerHiddenWithCandles(l)) {\n          if (l.canvas._ncHasDrawn !== false) {\n            this.clearLayerCanvas(l.canvas);\n            l.canvas._ncHasDrawn = false;\n          }\n          continue;\n        }\n        const args = this.extLayerArgs(l, lp.scale, lp.bounds, nowMs);\n        l.canvas._ncHasDrawn = true;\n        l.instance.render(args);`
        )
        .replace(
          `  setExternalCrosshair(time, price = null) {`,
          `  setExternalCrosshair(time, price = null) {\n    this._ncClockTickOnly = false;`
        )
        .replace(
          `    for (const pane of panes) {\n      if (pane.collapsed) continue;\n      for (const t9 of this.axisTicks.ticksFor(scene, pane, coords)) {\n        const y = coords.priceToY(t9.price, pane.scale, pane.bounds);\n        if (y < pane.bounds.top + 6 || y > pane.bounds.top + pane.bounds.height - 4) continue;\n        if (t9.major === true) ctx.font = majorFont;\n        else if (t9.major === false) ctx.globalAlpha = alpha * MINOR_LABEL_ALPHA;\n        ctx.fillText(t9.label, dataW + 6, y);\n        if (t9.major === true) ctx.font = font;\n        else if (t9.major === false) ctx.globalAlpha = alpha;\n      }`,
          `    for (const pane of panes) {\n      if (pane.collapsed) continue;\n      const pticks = this.axisTicks.ticksFor(scene, pane, coords);\n      const yMin = pane.bounds.top + 6;\n      const yMax = pane.bounds.top + pane.bounds.height - 4;\n      let hasMinor = false;\n      ctx.font = font;\n      for (let i = 0; i < pticks.length; i += 1) {\n        const t9 = pticks[i];\n        if (t9.major === true) continue;\n        const y = coords.priceToY(t9.price, pane.scale, pane.bounds);\n        if (y < yMin || y > yMax) continue;\n        if (t9.major === false && !hasMinor) {\n          ctx.globalAlpha = alpha * MINOR_LABEL_ALPHA;\n          hasMinor = true;\n        } else if (t9.major !== false && hasMinor) {\n          ctx.globalAlpha = alpha;\n          hasMinor = false;\n        }\n        ctx.fillText(t9.label, dataW + 6, y);\n      }\n      if (hasMinor) ctx.globalAlpha = alpha;\n      let hasMajor = false;\n      for (let i = 0; i < pticks.length; i += 1) {\n        const t9 = pticks[i];\n        if (t9.major !== true) continue;\n        const y = coords.priceToY(t9.price, pane.scale, pane.bounds);\n        if (y < yMin || y > yMax) continue;\n        if (!hasMajor) {\n          ctx.font = majorFont;\n          hasMajor = true;\n        }\n        ctx.fillText(t9.label, dataW + 6, y);\n      }\n      if (hasMajor) ctx.font = font;`
        )
        .replace(
          `    this.scene.crosshair = null;\n    this.layoutPanes();`,
          `    this._ncClockTickOnly = false;\n    this.chrome._ncChromeInit = false;\n    this.chrome._ncHadPlotChrome = false;\n    this.chrome._ncPrevLineY = null;\n    this.backdropRenderer._ncBackdropSig = "";\n    this.backdropRenderer._ncHasBackdrop = false;\n    this.volumeRenderer._ncHasContent = false;\n    this.vpvrRenderer._ncHasContent = false;\n    this.crosshairLayer._ncHasCursor = false;\n    this.scene.crosshair = null;\n    this.layoutPanes();`
        )
        .replace(
          `function topDrawingAt(drawings, x, y, proj, tol = HIT_TOLERANCE) {\n  for (let i = drawings.length - 1; i >= 0; i -= 1) {\n    const d = drawings[i];\n    if (!d.visible) continue;\n    const rect = proj.paneRect?.(d.paneId);\n    if (rect && rect.height <= 0) continue;\n    if (d.hitTest(x, y, proj, tol)) return d;\n  }\n  return null;\n}`,
          `function topDrawingAt(drawings, x, y, proj, tol = HIT_TOLERANCE, ignoreLocked = false) {\n  for (let i = drawings.length - 1; i >= 0; i -= 1) {\n    const d = drawings[i];\n    if (!d.visible) continue;\n    if (ignoreLocked && d.locked) continue;\n    const rect = proj.paneRect?.(d.paneId);\n    if (rect && rect.height <= 0) continue;\n    if (d.hitTest(x, y, proj, tol)) return d;\n  }\n  return null;\n}`
        )
        .replace(
          `  claim(x, y) {\n    if (this.deps.activeTool() != null || this.state.kind !== "idle") return true;\n    return this.hitAt(x, y) != null;\n  }\n  /** A cursor hint for hovering (pointer over a drawing/handle), or null off any drawing. */\n  cursorAt(x, y) {\n    if (this.deps.activeTool() != null) return null;\n    return this.hitAt(x, y) ? "pointer" : null;\n  }`,
          `  claim(x, y) {\n    if (this.deps.activeTool() != null || this.state.kind !== "idle") return true;\n    return this.hitAt(x, y, true) != null;\n  }\n  /** A cursor hint for hovering (pointer over an unlocked drawing/handle), or null off any interactive drawing. */\n  cursorAt(x, y) {\n    if (this.deps.activeTool() != null) return null;\n    return this.hitAt(x, y, true) ? "pointer" : null;\n  }`
        )
        .replace(
          `    const hit = this.hitAt(x, y);\n    if (hit) {\n      const handle = hit.hitHandle(x, y, proj, HIT_TOLERANCE);`,
          `    const hit = this.hitAt(x, y, true);\n    if (hit) {\n      const handle = hit.hitHandle(x, y, proj, HIT_TOLERANCE);`
        )
        .replace(
          `  selectWithin(rect) {\n    const proj = this.deps.projector();\n    const ids = [...this.deps.selectedIds()];\n    for (const d of this.deps.drawings()) {\n      if (!d.visible || ids.includes(d.id)) continue;`,
          `  selectWithin(rect) {\n    const proj = this.deps.projector();\n    const ids = [...this.deps.selectedIds()];\n    for (const d of this.deps.drawings()) {\n      if (!d.visible || d.locked || ids.includes(d.id)) continue;`
        )
        .replace(
          `  hitAt(x, y) {\n    const proj = this.deps.projector();\n    for (const d of this.handleDrawings()) {\n      if (d.hitHandle(x, y, proj, HIT_TOLERANCE) >= 0) return d;\n    }\n    return topDrawingAt(this.deps.drawings(), x, y, proj, HIT_TOLERANCE);\n  }\n  /** Drawings whose handles are currently shown (selected ∪ hovered) — their handles are grabbable. */\n  handleDrawings() {\n    const ids = new Set(this.deps.selectedIds());\n    const hov = this.deps.hoveredId();\n    if (hov) ids.add(hov);\n    const out = [];\n    for (const id of ids) {\n      const d = this.byId(id);\n      if (d) out.push(d);\n    }\n    return out;\n  }`,
          `  hitAt(x, y, ignoreLocked = false) {\n    const proj = this.deps.projector();\n    for (const d of this.handleDrawings(ignoreLocked)) {\n      if (d.hitHandle(x, y, proj, HIT_TOLERANCE) >= 0) return d;\n    }\n    return topDrawingAt(this.deps.drawings(), x, y, proj, HIT_TOLERANCE, ignoreLocked);\n  }\n  /** Drawings whose handles are currently shown (selected ∪ hovered) — their handles are grabbable. */\n  handleDrawings(ignoreLocked = false) {\n    const ids = new Set(this.deps.selectedIds());\n    const hov = this.deps.hoveredId();\n    if (hov) ids.add(hov);\n    const out = [];\n    for (const id of ids) {\n      const d = this.byId(id);\n      if (d && (!ignoreLocked || !d.locked)) out.push(d);\n    }\n    return out;\n  }`
        )
        .replace(
          `    if (!mod && this.activeTool == null && !this.interaction.isPlacing() && !this.interaction.isDragging()) {\n      id = topDrawingAt(this.onScreen(), x, y, this.deps.projector(), HIT_TOLERANCE)?.id ?? null;\n    }`,
          `    if (!mod && this.activeTool == null && !this.interaction.isPlacing() && !this.interaction.isDragging()) {\n      id = topDrawingAt(this.onScreen(), x, y, this.deps.projector(), HIT_TOLERANCE, true)?.id ?? null;\n    }`
        )
        .replace(
          `      } else if (tapRelease && this.region === "data" && e.button === 0) {\n        this.deps.onClick(x, y);`,
          `      } else if (tapRelease && this.region === "data" && e.button === 0) {\n        if (!(this.drawings && this.deps.drawingsClickLocked?.(x, y, e.ctrlKey || e.metaKey))) {\n          this.deps.onClick(x, y);\n        }`
        )
        .replace(
          `      drawingsPointerUp: (x, y, snap) => this.userDrawings?.pointerUp(x, y, snap),`,
          `      drawingsPointerUp: (x, y, snap) => this.userDrawings?.pointerUp(x, y, snap),\n      drawingsClickLocked: (x, y, mod) => this.userDrawings?.clickLockedAt?.(x, y, mod) ?? false,`
        )
        .replace(
          `  dblClick(x, y) {\n    if (this.interaction.finishPlacing(true)) return true;\n    const hit = topDrawingAt(this.onScreen(), x, y, this.deps.projector(), HIT_TOLERANCE);`,
          `  clickLockedAt(x, y, mod = false) {\n    if (this.activeTool != null || this.interaction.isPlacing() || this.interaction.isDragging()) return false;\n    const hit = topDrawingAt(this.onScreen(), x, y, this.deps.projector(), HIT_TOLERANCE, false);\n    const lockAll = Boolean(this._ncIsLockAll?.());\n    if (!hit || (!hit.locked && !lockAll)) return false;\n    if (mod) {\n      const next = new Set(this.selectedIds);\n      if (next.has(hit.id)) next.delete(hit.id);\n      else next.add(hit.id);\n      this.emit({ kind: "select", ids: [...next], additive: true });\n      return true;\n    }\n    this.openSettingsById(hit.id, x, y);\n    this.render();\n    return true;\n  }\n  dblClick(x, y) {\n    if (this.interaction.finishPlacing(true)) return true;\n    const hit = topDrawingAt(this.onScreen(), x, y, this.deps.projector(), HIT_TOLERANCE, true);`
        )
        .replace(
          `    try {\n      const bars = await this.feed.loadRange(this.config.market, { from: fromMs });\n      if (this.generation !== gen) return;\n      if (this.replayQueue) return;\n      for (const b of bars) this.applyBar(b, false);`,
          `    try {\n      const lr = this.feed.loadRange(this.config.market, { from: fromMs });\n      lr.catch(() => {});\n      const bars = await Promise.race([\n        lr,\n        new Promise((resolve) => setTimeout(() => resolve([]), 4500)),\n      ]);\n      if (this.generation !== gen) return;\n      if (this.replayQueue) return;\n      for (const b of bars) this.applyBar(b, false);`
        );
      if (
        !src.includes('raiseDrawingFlyout(fly)') ||
        !src.includes('/* no-side-guides */') ||
        !src.includes('this._inSetSel = true;') ||
        !src.includes('if (e.ctrlKey) this.rightCancelled = true;') ||
        !src.includes('var CANDLE_WICK_W = 1;') ||
        !src.includes('wickWidth(spacing, dpr)') ||
        !src.includes('bridge.indTemplates.load') ||
        !src.includes('bridge.chartTemplates.load') ||
        !src.includes('Apply Default Drawing Template') ||
        !src.includes('confirmDeleteTemplate') ||
        !src.includes('getLiveConfig') ||
        !src.includes('noobchart_dpop_pos_v1') ||
        !src.includes('.nc-fav-drawbar, .nc-dtb-fav-btn') ||
        !src.includes('vela-dsp-vis-slider') ||
        !src.includes('middleGap: side === "middle"') ||
        !src.includes('__ncPositionTradeActive') ||
        !src.includes('TV_VISIBILITY_UNITS') ||
        !src.includes('let lastGridX = -999;') ||
        !src.includes('this.regionAt(x, y) === "data" && this.deps.drawingsClaim') ||
        !src.includes('this.fallbackIntervalMs || 0') ||
        !src.includes('async replayLoadMore(') ||
        !src.includes('async loadReplayWindowAt(') ||
        !src.includes('async canChangeReplayResolution(') ||
        !src.includes('async replayLoadForward(') ||
        !src.includes('this.ctrl.replayLoadMore(') ||
        !src.includes('stripNcMeta(') ||
        !src.includes('elliotttriple') ||
        !src.includes('resolveSquareSnapped') ||
        !src.includes('__ncReadableCache') ||
        !src.includes('__ncTzOffCache') ||
        !src.includes('_ncChTKey') ||
        !src.includes('_ncExtTKey') ||
        !src.includes('__ncTickCache') ||
        !src.includes('_ncVisHandler') ||
        !src.includes('_ncUpBuf') ||
        !src.includes('__ncTimeTicksCache') ||
        !src.includes('_ncChromeInit') ||
        !src.includes('_ncTickBuf') ||
        !src.includes('_ncHasCursor') ||
        !src.includes('_ncBackdropSig') ||
        !src.includes('_ncHasContent') ||
        !src.includes('nextDisp') ||
        !src.includes('_ncClockTickOnly') ||
        !src.includes('_ncHadLegendVals') ||
        !src.includes('_ncHasDrawn') ||
        !src.includes('pticks') ||
        !src.includes('ignoreLocked && d.locked') ||
        !src.includes('d.locked || ids.includes(d.id)') ||
        !src.includes('const proto = Object.getPrototypeOf(value)') ||
        !src.includes('clickLockedAt(x, y, mod = false)') ||
        !src.includes('drawingsClickLocked?.(x, y') ||
        !src.includes('setTimeout(() => resolve([]), 4500)')
      ) {
        throw new Error('Template/flyout patch failed to match chunk-P5CV6FJE.js');
      }
      return { contents: src, loader: 'js' };
    });
  },
};

const CLIENT_PUBLIC_MJS = new Set([
  'account-menu.mjs',
  'account-page.mjs',
  'chart-polish.mjs',
  'google-popup.mjs',
  'signup-otp.mjs',
  'workspace-cloud.mjs',
]);

for (const file of await readdir('.', { withFileTypes: true })) {
  if (!file.isFile()) continue;
  if (/^[\w-]+\.(html|css|svg|png|webp|woff2|webmanifest)$/.test(file.name)) {
    if (file.name.endsWith('.html')) {
      const html = await readFile(file.name, 'utf8');
      await writeFile(`public/${file.name}`, patchHtml(html));
    } else {
      await cp(file.name, `public/${file.name}`);
    }
  } else if (CLIENT_PUBLIC_MJS.has(file.name)) {
    const src = await readFile(file.name, 'utf8');
    await writeFile(`public/${file.name}`, patchMjs(src));
  }
}

await mkdir('public/auth', { recursive: true });
try {
  const cbHtml = await readFile('auth/callback.html', 'utf8');
  await writeFile('public/auth/callback.html', patchHtml(cbHtml));
} catch {}

await cp('brand', 'public/brand', { recursive: true });
await cp('workspace-ui.js', 'public/workspace-ui.js');
await cp('vendor/OFL-Inter.txt', 'public/vendor/OFL-Inter.txt');
try {
  await mkdir('public/downloads', { recursive: true });
  for (const dlFile of ['NoobChart-Windows-x64.exe', 'NoobChart-Windows-x64.zip', 'NoobChart-macOS-Intel.zip']) {
    try {
      await cp(`desktop/build/${dlFile}`, `public/downloads/${dlFile}`);
    } catch {}
  }
} catch {}
try {
  await cp('staticwebapp.config.json', 'public/staticwebapp.config.json');
} catch {}

await mkdir('public/vendor/vela', { recursive: true });
for (const name of ['LICENSE', 'NOTICE']) {
  await cp(`node_modules/@luxalgo/vela/${name}`, `public/vendor/vela/${name}`);
}

await Promise.all([
  build({ entryPoints: ['home.js'], bundle: true, minify: true, format: 'esm', outfile: 'public/home.js', plugins: [sharedMjsPlugin] }),
  build({ entryPoints: ['markets-page.js'], bundle: true, minify: true, format: 'esm', outfile: 'public/markets-page.js', plugins: [sharedMjsPlugin] }),
  build({ entryPoints: ['auth-page.js'], bundle: true, minify: true, format: 'esm', outfile: 'public/auth-page.js', plugins: [sharedMjsPlugin] }),
  build({ entryPoints: ['auth-callback.js'], bundle: true, minify: true, format: 'esm', outfile: 'public/auth-callback.js', plugins: [sharedMjsPlugin] }),
  build({
    entryPoints: ['market-chart.js'],
    bundle: true,
    minify: true,
    splitting: true,
    format: 'esm',
    chunkNames: 'chunks/[name]-[hash]',
    outdir: 'public',
    plugins: [sharedMjsPlugin],
  }),
  build({
    entryPoints: ['src/entries/home-ui.tsx'],
    bundle: true,
    minify: true,
    format: 'esm',
    jsx: 'automatic',
    tsconfig: 'tsconfig.json',
    define: { 'process.env.NODE_ENV': '"production"' },
    outfile: 'public/home-ui.js',
  }),
  build({
    entryPoints: ['src/entries/chart-ui.tsx'],
    bundle: true,
    minify: true,
    format: 'esm',
    jsx: 'automatic',
    tsconfig: 'tsconfig.json',
    define: { 'process.env.NODE_ENV': '"production"' },
    outfile: 'public/chart-ui.js',
  }),
  build({
    entryPoints: ['src/entries/markets-ui.tsx'],
    bundle: true,
    minify: true,
    format: 'esm',
    jsx: 'automatic',
    tsconfig: 'tsconfig.json',
    define: { 'process.env.NODE_ENV': '"production"' },
    outfile: 'public/markets-ui.js',
  }),
  build({
    entryPoints: ['src/entries/auth-ui.tsx'],
    bundle: true,
    minify: true,
    format: 'esm',
    jsx: 'automatic',
    tsconfig: 'tsconfig.json',
    define: { 'process.env.NODE_ENV': '"production"' },
    outfile: 'public/auth-ui.js',
  }),
]);

// Preload tiny shared ES chunk (excluding lazy 1.8MB PineTS chunk) and stamp build ID for stale-tab reload checks
try {
  await writeFile('public/build-id.json', JSON.stringify({ build: String(stamp) }));
  let ch = await readFile('public/chart.html', 'utf8');
  ch = ch.replace('</head>', `  <script>window.__NC_BUILD_ID__="${stamp}";</script>\n</head>`);
  const chunkFiles = (await readdir('public/chunks')).filter((f) => /^chunk-.*\.js$/.test(f));
  if (chunkFiles.length) {
    const preloads = chunkFiles.map((f) => `  <link rel="modulepreload" href="/chunks/${f}">`).join('\n');
    ch = ch.replace('<link rel="modulepreload" href="/market-chart.js', `${preloads}\n  <link rel="modulepreload" href="/market-chart.js`);
  }
  await writeFile('public/chart.html', ch);
} catch {}
