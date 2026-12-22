import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

function loadTvTools(extraWindow = {}) {
  const store = new Map();
  const styles = [];
  const doc = Object.assign(new EventTarget(), {
    readyState: 'complete',
    head: { appendChild: el => styles.push(el) },
    body: null,
    getElementById: id => styles.find(s => s.id === id) || null,
    createElement: tag => ({ tag, id: '', textContent: '', className: '', dataset: {}, style: {}, append() {}, appendChild() {}, replaceChildren() {}, setAttribute() {}, addEventListener() {}, classList: { toggle() {}, add() {} } }),
  });
  const window = Object.assign(new EventTarget(), { __NC_DESKTOP__: true }, extraWindow);
  const src = readFileSync(new URL('../macos/tv-tools.js', import.meta.url), 'utf8');
  vm.runInNewContext(src, {
    window,
    document: doc,
    location: { pathname: '/chart' },
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    queueMicrotask,
    setTimeout: () => 1,
    clearTimeout() {},
  });
  return { api: window.__ncTvToolsApi, window, styles, store };
}

test('organizeToolbarDefinition puts tools in TradingView order, splits Long/Short Position, and preserves all extras', () => {
  const { api } = loadTvTools();
  const orig = {
    groups: [
      { id: 'lines-channels-pitchforks', label: 'Lines', tools: [{ type: 'trendline', label: 'Trend' }, { type: 'hline', label: 'HLine' }] },
      { id: 'fibonacci-gann', label: 'Fib', tools: [{ type: 'fibretracement', label: 'Fib' }, { type: 'fairvaluegap', label: 'FVG' }, { type: 'dedekind', label: 'Dedekind' }, { type: 'customextra', label: 'Custom Extra' }] },
      { id: 'patterns-waves-harmonics', label: 'Patterns', tools: [{ type: 'xabcd', label: 'XABCD' }, { type: 'elliottimpulse', label: 'Impulse' }, { type: 'gartley', label: 'Gartley' }] },
      { id: 'measurements', label: 'Measurements', tools: [{ type: 'position', label: 'Position' }, { type: 'datepricerange', label: 'Date & Price' }, { type: 'anchoredvwap', label: 'AVWAP' }] },
      { id: 'brushes-arrows-shapes', label: 'Shapes', tools: [{ type: 'freehand', label: 'Brush' }, { type: 'box', label: 'Box' }] },
      { id: 'text', label: 'Text', tools: [{ type: 'text', label: 'Text' }] },
      { id: 'icons', label: 'Icons', tools: [{ type: 'flagmark', label: 'Flag' }] },
    ],
  };
  const organized = api.organizeToolbarDefinition(orig);
  assert.deepEqual([...organized.groups.map(g => g.id)], ['tv-lines', 'tv-fib-gann', 'tv-patterns', 'tv-forecast', 'tv-brushes', 'tv-text', 'tv-icons']);
  const forecastTypes = organized.groups.find(g => g.id === 'tv-forecast').tools.map(t => t.type);
  assert.ok(forecastTypes.includes('longposition'));
  assert.ok(forecastTypes.includes('shortposition'));
  assert.equal(forecastTypes.includes('position'), false);
  const allTypes = organized.groups.flatMap(g => g.tools.map(t => t.type));
  assert.ok(allTypes.includes('fairvaluegap'));
  assert.ok(allTypes.includes('dedekind'));
  assert.ok(allTypes.includes('customextra'));
  assert.ok(allTypes.includes('anchoredvwap'));
});

test('TV Long/Short position metrics compute exact R:R, ticks, risk amount, qty, and direction mirroring', () => {
  const { api } = loadTvTools();
  const longDraw = {
    type: 'position',
    direction: 'long',
    accountBalance: 10000,
    riskPercent: 2,
    prices: () => ({ entry: 3650, stop: 3640, target: 3675 }),
  };
  const m = api.computePositionMetrics(longDraw, 0.01);
  assert.equal(m.isLong, true);
  assert.equal(m.rewardDiff, 25);
  assert.equal(m.riskDiff, 10);
  assert.equal(m.rr, 2.5);
  assert.equal(m.rewardTicks, 2500);
  assert.equal(m.riskTicks, 1000);
  assert.equal(m.riskAmount, 200);
  assert.equal(m.rewardAmount, 500);
  assert.equal(m.qty, 20);

  let patched = null;
  const misoriented = {
    type: 'position',
    direction: 'long',
    prices: () => ({ entry: 100, stop: 105, target: 90 }),
    patch: p => { patched = p; },
  };
  assert.equal(api.applyDirectionToDrawing(misoriented, 'short'), true);
  assert.equal(misoriented.direction, 'short');
  assert.equal(api.applyDirectionToDrawing(misoriented, 'long'), true);
  assert.equal(patched.direction, 'long');
  assert.ok(patched.targetPrice > 100);
  assert.ok(patched.stopPrice < 100);

  // Real Vela Vl instance behavior: direction setter already mirrors anchors[1] & anchors[2] around anchors[0]
  let setterCalls = 0;
  const realVl = {
    type: 'position',
    anchors: [{ time: 1, price: 3650 }, { time: 2, price: 3640 }, { time: 2, price: 3670 }],
    prices() { return { entry: this.anchors[0].price, stop: this.anchors[1].price, target: this.anchors[2].price }; },
    get direction() { return this.anchors[2].price >= this.anchors[0].price ? 'long' : 'short'; },
    set direction(t) {
      setterCalls++;
      if (t !== this.direction) {
        this.anchors[1].price = 2 * this.anchors[0].price - this.anchors[1].price;
        this.anchors[2].price = 2 * this.anchors[0].price - this.anchors[2].price;
      }
    },
  };
  assert.equal(api.applyDirectionToDrawing(realVl, 'short'), true);
  assert.equal(setterCalls, 1);
  assert.equal(realVl.direction, 'short');
  assert.equal(realVl.anchors[1].price, 3660);
  assert.equal(realVl.anchors[2].price, 3630);
});

test('tvPaintPosition draws TradingView zones, dashed trade path, and Target/Stop/RR pills without error', () => {
  const { api } = loadTvTools();
  const texts = [], rects = [];
  const ctx = {
    globalAlpha: 1, fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '', textBaseline: '',
    save() {}, restore() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arcTo() {}, arc() {},
    stroke() {}, fill() {}, setLineDash() {},
    fillRect(x, y, w, h) { rects.push([x, y, w, h]); },
    measureText: t => ({ width: t.length * 6.5 }),
    fillText(t, x, y) { texts.push(t); },
  };
  const d = {
    id: 'p1', type: 'position', direction: 'long', accountBalance: 10000, riskPercent: 1,
    showText: true, showHeader: true, showLossSize: true, showTargetLabel: true, showStopLabel: true,
    layout: () => ({ x1: 100, x2: 360, ey: 200, sy: 250, ty: 100 }),
    prices: () => ({ entry: 3650, stop: 3640, target: 3670 }),
    resolved: () => [{ time: 1000 }, { time: 4000 }],
    style: { lineColor: '#787b86', lineWidth: 1 },
  };
  const proj = {
    dpr: 2,
    barsInRange: () => [{ time: 1500, open: 3649, high: 3652, low: 3648, close: 3651 }, { time: 2500, open: 3651, high: 3672, low: 3650, close: 3671 }],
    xOf: t => 100 + (t - 1000) * 0.08,
    yOf: p => 200 - (p - 3650) * 5,
  };
  // Idle (unselected, not drawing): TradingView alwaysShowStats=false hides pill text completely
  api.tvPaintPosition(ctx, d, proj, { background: '#d7d3c8' }, { symbolFacts: () => ({ mintick: 0.01 }) });
  assert.ok(rects.length >= 3); // TP fill, SL fill, trade outcome fill
  assert.equal(texts.length, 0);

  // Hover alone must NOT reveal pill text (only click/select or active draw/drag)
  api.tvPaintPosition(ctx, { ...d, hovered: true }, proj, { background: '#d7d3c8' }, {
    symbolFacts: () => ({ mintick: 0.01 }),
    renderer: { userDrawings: { hoveredId: 'p1', selectedIds: new Set(), drawings: [d] } },
  });
  assert.equal(texts.length, 0);

  // Clicked / selected -> shows all TradingView pills
  api.tvPaintPosition(ctx, { ...d, selected: true }, proj, { background: '#d7d3c8' }, { symbolFacts: () => ({ mintick: 0.01 }) });
  assert.ok(texts.some(t => t.includes('Target:') && t.includes('10,200.00')));
  assert.ok(texts.some(t => t.includes('Stop:') && t.includes('9,900.00')));
  assert.ok(texts.some(t => t.includes('Risk/Reward Ratio: 2.00')));
  assert.ok(texts.some(t => t.includes('Closed P&L: +20.00')));

  // Actively placing ghost -> shows live pills
  texts.length = 0;
  const ghost = { ...d, id: undefined };
  api.tvPaintPosition(ctx, ghost, proj, { background: '#d7d3c8' }, {
    symbolFacts: () => ({ mintick: 0.01 }),
    renderer: { userDrawings: { drawings: [d], selectedIds: new Set(), interaction: { isPlacing: () => true, state: { kind: 'placing', draft: ghost } } } },
  });
  assert.ok(texts.some(t => t.includes('Risk/Reward Ratio: 2.00')));

  // Dragging/resizing existing position -> shows live pills
  texts.length = 0;
  api.tvPaintPosition(ctx, d, proj, { background: '#d7d3c8' }, {
    symbolFacts: () => ({ mintick: 0.01 }),
    renderer: { userDrawings: { drawings: [d], selectedIds: new Set(), interaction: { isPlacing: () => false, activeDragId: () => 'p1', state: { kind: 'pressed', moved: true, id: 'p1' } } } },
  });
  assert.ok(texts.some(t => t.includes('Target:')));

  // L & S icons must use currentColor theme matching (no hardcoded red/green) and carry L/S vector paths
  const def = api.organizeToolbarDefinition({ groups: [{ id: 'm', label: 'M', tools: [{ type: 'position', label: 'Position' }] }] });
  const forecast = def.groups.find(g => g.id === 'tv-forecast').tools;
  const longIcon = forecast.find(t => t.type === 'longposition').icon;
  const shortIcon = forecast.find(t => t.type === 'shortposition').icon;
  assert.ok(longIcon.includes('currentColor') && !longIcon.includes('#089981') && !longIcon.includes('#f23645'));
  assert.ok(shortIcon.includes('currentColor') && !shortIcon.includes('#089981') && !shortIcon.includes('#f23645'));
});

test('FRVP synthesizes activity tick volume only for all-zero-volume feeds (FXCM) and patches prototype once', () => {
  const { api } = loadTvTools();
  const realBars = [
    { time: 1, open: 100, high: 105, low: 99, close: 104, volume: 250 },
    { time: 2, open: 104, high: 106, low: 103, close: 105, volume: 0 },
  ];
  assert.equal(api.applyFrvpActivityVolume(realBars), realBars);

  const fxcmBars = [
    { time: 1, open: 3640, high: 3642, low: 3640, close: 3641, volume: 0 }, // range 2
    { time: 2, open: 3641, high: 3647, low: 3641, close: 3646, volume: 0 }, // range 6
    { time: 3, open: 3646, high: 3646, low: 3646, close: 3646, volume: 0 }, // flat doji -> vol 1
  ];
  const enriched = api.applyFrvpActivityVolume(fxcmBars);
  assert.ok(enriched.every(b => b.volume > 0));
  assert.ok(enriched[1].volume > enriched[0].volume);
  assert.equal(enriched[2].volume, 1);
  // Original FXCM array must remain unmutated
  assert.ok(fxcmBars.every(b => b.volume === 0));

  class FakeFrvp {
    constructor() { this.type = 'fixedrangevp'; }
    barsInSpan() { return fxcmBars; }
  }
  const a = new FakeFrvp();
  const b = new FakeFrvp();
  api.ensureFrvpPatch(a);
  assert.ok(a.barsInSpan({}).every(x => x.volume > 0));
  // Sibling instance shares patched prototype automatically
  assert.ok(b.barsInSpan({}).every(x => x.volume > 0));
});

test('attachWorkspace hooks cell:created and layout:changed for multi-pane TV position and FRVP patches', () => {
  const { window } = loadTvTools();
  const listeners = new Map();
  let cell2PaintedFrvp = false;
  const makeCell = () => {
    const ud = {
      drawings: [],
      painter: {
        paintPosition() {},
        paintFixedRangeVp(_ctx, d) {
          if (d.barsInSpan({}).every(b => b.volume > 0)) cell2PaintedFrvp = true;
        },
      },
    };
    return {
      chart: {
        renderer: { userDrawings: ud },
        on() {},
        drawings: { getTool: () => null },
      },
    };
  };
  const c1 = makeCell();
  const c2 = makeCell();
  const cells = [c1];
  window.__ncActiveWorkspace = {
    cells: () => cells,
    cell: id => (id === 'c2' ? c2 : c1),
    on(ev, fn) { listeners.set(ev, fn); },
    drawToolbar: null,
  };
  window.__ncTvToolsApi.scan();
  cells.push(c2);
  listeners.get('cell:created')?.({ id: 'c2' });
  class MockFrvp { constructor() { this.type = 'fixedrangevp'; } barsInSpan() { return [{ time: 1, open: 10, high: 12, low: 9, close: 11, volume: 0 }]; } }
  c2.chart.renderer.userDrawings.painter.paintFixedRangeVp({}, new MockFrvp(), {}, {});
  assert.equal(cell2PaintedFrvp, true);
});

test('drawing:created auto-deselects fav tool when Stay Mode is off and keeps it active when Stay Mode is on', async () => {
  const { window } = loadTvTools();
  const chartEvents = new Map();
  let tool = 'trendline';
  let stay = false;
  const setToolCalls = [];
  let realPosDir = 'long';
  const ud = {
    drawings: [
      {
        id: 'dw-p', type: 'position',
        get direction() { return realPosDir; },
        set direction(v) { realPosDir = v; },
        prices: () => ({ entry: 100, stop: 105, target: 90 }),
      },
    ],
    painter: { paintPosition() {} },
    render() {},
  };
  const chart = {
    renderer: { userDrawings: ud },
    on(ev, fn) { chartEvents.set(ev, fn); },
    drawings: {
      getTool: () => tool,
      setTool(t) { tool = t; setToolCalls.push(t); },
      getStayMode: () => stay,
      favorites: () => ['trendline'],
    },
  };
  window.__ncActiveWorkspace = {
    active: { chart },
    cells: () => [{ chart }],
    on() {},
    drawToolbar: null,
  };
  window.__ncTvToolsApi.scan();

  // Stay mode OFF -> drawing:created ({ id }) must clear tool to null immediately
  chartEvents.get('drawing:created')({ id: 'dw-1' });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(tool, null);
  assert.equal(setToolCalls.at(-1), null);

  // Stay mode ON -> drawing:created must NOT clear tool
  tool = 'trendline';
  stay = true;
  setToolCalls.length = 0;
  chartEvents.get('drawing:created')({ id: 'dw-2' });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(tool, 'trendline');
  assert.equal(setToolCalls.length, 0);
});

test('position grips change target, stop, entry and width independently for both directions', () => {
  const { api } = loadTvTools();
  const proj = { xOf:t=>t, yOf:p=>500-p, pxToPoint:(x,y)=>({time:x,price:500-y}) };
  for (const dir of ['long','short']) {
    const sign = dir === 'long' ? 1 : -1;
    const anchors = api.positionPoints({time:1,price:100.01},{time:201,price:110.01},proj,'price',dir,0.05);
    assert.deepEqual(Array.from(anchors,a=>a.price),[100,100-sign*10,100+sign*10]);
    const d = { type:'position',anchors,handlePoints:()=>anchors.map(a=>[a.time,500-a.price]) };
    api.wirePosition(d,{symbolFacts:()=>({mintick:0.05})});
    assert.equal(d.handlePoints().length,4);
    d.dragHandle(2,{time:400,price:100+sign*20});
    assert.equal(anchors[2].time,201);
    d.dragHandle(3,{time:331,price:222});
    assert.deepEqual(Array.from(anchors,a=>a.time),[1,331,331]);
    assert.deepEqual(Array.from(anchors,a=>a.price),[100,100-sign*10,100+sign*20]);
    d.dragHandle(1,{time:50,price:100+sign*5});
    assert.equal(anchors[1].price,100-sign*0.05);
    d.dragHandle(0,{time:30,price:100+sign*40});
    assert.ok((anchors[2].price-anchors[0].price)*sign>0);
  }
});

test('positions respect revealed bars, unfilled entries and ambiguous exits', () => {
  const { api } = loadTvTools();
  const d = {resolved:()=>[{time:2},{time:5}]};
  const m = {entry:100,stop:95,target:110,isLong:true};
  const rawBars = [{time:1,high:120,low:80,close:100},{time:2,high:99,low:94,close:98}];
  const outcome=()=>api.positionOutcome(d,m,{}, {orchestrator:{rawBars}});
  assert.equal(outcome().state,'pending');
  rawBars.push({time:3,high:104,low:98,close:103});
  assert.equal(outcome().pnl,3);
  rawBars.push({time:4,high:111,low:96,close:108});
  assert.equal(outcome().state,'tp');
  rawBars.at(-1).low=94;
  assert.equal(outcome().state,'ambiguous');
  rawBars.pop();
  assert.equal(outcome().state,'open');
});

test('reverse rectangle zoom and click zoom restore nested viewport history per market', () => {
  const {api}=loadTvTools();
  let view={barSpacing:10,rightOffset:0};
  const p={bounds:{height:500},scale:{min:0,max:500},manualScale:null};
  const chart={market:{symbol:'A',timeframe:'1'},renderer:{
    scene:{panes:new Map([['price',p]])},bars:[{time:1}],
    coords:{width:1000,barCount:100,getViewport:()=>view,xToLogical:x=>x/10-1,yToPrice:y=>500-y},
    clampViewport:(barSpacing,rightOffset)=>({barSpacing,rightOffset}),applyViewport:v=>view=v,
  }};
  const a={x:800,y:400}, b={x:300,y:200};
  api.zoomArea(chart,a,b);
  assert.equal(view.barSpacing,20);
  assert.deepEqual([p.manualScale.min,p.manualScale.max],[100,300]);
  api.zoomArea(chart,b,b);
  assert.equal(view.barSpacing,40);
  api.zoomBack(chart);
  assert.equal(view.barSpacing,20);
  api.zoomBack(chart);
  assert.equal(view.barSpacing,10);
  assert.equal(p.manualScale,null);
  api.zoomArea(chart,b,b);
  chart.market.symbol='B';
  api.zoomBack(chart);
  assert.equal(view.barSpacing,20);
});

test('TradingView position axis highlights draw TP green, Entry slate, SL red chips and blue time chips', () => {
  const { api } = loadTvTools();
  const rects = [];
  const texts = [];
  const ctx = {
    font: '', fillStyle: '', strokeStyle: '', lineWidth: 1, textAlign: '', textBaseline: '',
    save() {}, restore() {}, setTransform() {}, beginPath() {}, moveTo() {}, lineTo() {},
    quadraticCurveTo() {}, arcTo() {}, closePath() {},
    fill() { rects.push(this.fillStyle); },
    measureText(s) { return { width: s.length * 6 }; },
    fillText(s, x, y) { texts.push({ s, x, y, color: this.fillStyle }); },
  };
  const d = {
    id: 'pos-1', type: 'position', visible: true, paneId: 'price', direction: 'long',
    selected: true,
    prices: () => ({ entry: 3593.32, target: 3600.33, stop: 3591.31 }),
    layout: () => ({ x1: 120, x2: 320, ey: 200, ty: 100, sy: 260 }),
    resolved: () => [{ time: Date.UTC(2026, 11, 22, 14, 11) }, { time: Date.UTC(2026, 11, 22, 14, 37) }],
  };
  const r = {
    rightAxisW: 72,
    scene: { panes: new Map([['price', { bounds: { top: 0, height: 400 } }]]) },
    userDrawings: {
      drawings: [d],
      selectedIds: new Set(['pos-1']),
      hoveredId: null,
      deps: { projector: () => ({ width: 800, height: 400 }) },
    },
  };
  const chart = { market: { symbol: 'FXCM:XAUUSD', timeframe: '1' }, symbolFacts: () => ({ mintick: 0.01 }) };
  api.paintPositionAxisHighlights(ctx, chart, r, { width: 800, dataHeight: 400, height: 400, dpr: 2 }, {});
  assert.ok(rects.includes('#089981'));
  assert.ok(rects.includes('#5d606b'));
  assert.ok(rects.includes('#f23645'));
  assert.ok(rects.includes('#2962ff'));
  assert.ok(texts.some(t => t.s.replaceAll(',', '') === '3600.33'));
  assert.ok(texts.some(t => t.s.replaceAll(',', '') === '3593.32'));
  assert.ok(texts.some(t => t.s.replaceAll(',', '') === '3591.31'));
  assert.ok(texts.some(t => t.s.includes('14:11')));
});

test('alert hover CSS hides modify buttons at rest and reveals on hover, session-breaks fixes 1W & opacity, and fxcm uses fast coin fallback', () => {
  const tools = readFileSync(new URL('../macos/tv-tools.js', import.meta.url), 'utf8');
  const sb = readFileSync(new URL('../../chart/session-breaks.js', import.meta.url), 'utf8');
  const rt = readFileSync(new URL('../macos/chart-runtime.js', import.meta.url), 'utf8');
  const fx = readFileSync(new URL('../macos/fxcm-provider.js', import.meta.url), 'utf8');
  assert.match(tools, /\.nc-alert-line-row \.nc-alert-pill\{/);
  assert.match(tools, /\.nc-alert-line-row:hover \.nc-alert-pill,/);
  assert.match(tools, /sanitizeFavPos/);
  assert.match(tools, /closest\('\[data-nc-w2-fav-star\]'\)/);
  assert.match(sb, /'1W'/);
  assert.match(sb, /0\.72/);
  assert.match(sb, /Math\.abs\(x - lastDrawnX\) >= 8/);
  assert.match(rt, /installSessionBreaksPatch/);
  assert.match(fx, /barFallbackCount>=2/);
  assert.match(fx, /'pre','post'/);
  assert.match(fx, /const headLimit=range\?\.anchor==='from'\?target:Math\.min\(target,300\);/);
});
