// TradingView-parity Long/Short Position engine, organized left drawing rail,
// and restored Favorite Drawing Tools star button + floating bar (Mac Worker 2 only).
(() => {
  if (!window.__NC_DESKTOP__ || !location.pathname.startsWith('/chart') || window.__ncTvTools) return;
  window.__ncTvTools = true;

  const FAV_OPEN_KEY = 'noobchart_fav_open_v1';
  const FAV_POS_KEY = 'noobchart_fav_pos_v1';
  const FAV_LIST_KEY = 'noobchart_fav_tools_v1';
  const STARTER_FAVS = ['trendline', 'ray', 'hline', 'box', 'fibretracement', 'longposition', 'shortposition'];

  const TV_GREEN = '#089981';
  const TV_RED = '#f23645';
  const TV_SLATE = '#363a45';

  const LONG_ICON =
    '<svg viewBox="0 0 28 28" width="18" height="18" fill="none">' +
    '<rect x="4" y="4" width="20" height="20" rx="2.5" stroke="currentColor" stroke-width="1.35" stroke-opacity="0.72"/>' +
    '<rect x="4.5" y="4.5" width="19" height="5.5" rx="1.5" fill="currentColor" fill-opacity="0.14"/>' +
    '<path d="M11.4 10.4V19.6H17.6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<circle cx="23.5" cy="4.5" r="1.4" fill="currentColor"/>' +
    '<path d="M4.5 20H8" stroke="currentColor" stroke-width="1.2" stroke-opacity="0.5"/>' +
    '<path d="M20 20H23.5" stroke="currentColor" stroke-width="1.2" stroke-opacity="0.5"/>' +
    '</svg>';

  const SHORT_ICON =
    '<svg viewBox="0 0 28 28" width="18" height="18" fill="none">' +
    '<rect x="4" y="4" width="20" height="20" rx="2.5" stroke="currentColor" stroke-width="1.35" stroke-opacity="0.72"/>' +
    '<rect x="4.5" y="18" width="19" height="5.5" rx="1.5" fill="currentColor" fill-opacity="0.14"/>' +
    '<path d="M16.9 11.4C16.6 10.3 15.5 9.6 14 9.6C12.3 9.6 11.1 10.5 11.1 11.9C11.1 13.2 12.1 13.9 14 14.3C15.9 14.7 17.1 15.4 17.1 16.9C17.1 18.4 15.8 19.3 14 19.3C12.3 19.3 11.1 18.6 10.8 17.4" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<circle cx="23.5" cy="23.5" r="1.4" fill="currentColor"/>' +
    '<path d="M4.5 8H8" stroke="currentColor" stroke-width="1.2" stroke-opacity="0.5"/>' +
    '<path d="M20 8H23.5" stroke="currentColor" stroke-width="1.2" stroke-opacity="0.5"/>' +
    '</svg>';

  const STAR_OUTLINE =
    '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linejoin="round">' +
    '<path d="m12 3.2 2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>' +
    '</svg>';

  const STAR_FILLED =
    '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round">' +
    '<path d="m12 3.2 2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>' +
    '</svg>';

  const FALLBACK_ICONS = {
    longposition: LONG_ICON,
    shortposition: SHORT_ICON,
    trendline: '<svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3.5 14.5L14.5 3.5"/><circle cx="3.5" cy="14.5" r="1.4"/><circle cx="14.5" cy="3.5" r="1.4"/></svg>',
    ray: '<svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3.5 14.5L15 3"/><circle cx="3.5" cy="14.5" r="1.4"/></svg>',
    hline: '<svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M2.5 9h13"/><circle cx="9" cy="9" r="1.5"/></svg>',
    box: '<svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3.5" y="4.5" width="11" height="9" rx="1"/></svg>',
    fibretracement: '<svg viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M3 4h12M3 7.3h12M3 10.6h12M3 14h12"/></svg>',
  };

  let pendingPosDir = null;
  let activePosToolAlias = null;
  let toolMetaCache = new Map();
  let favOpen = false;
  let favPos = { x: 66, y: 122 };
  let favBarEl = null;
  let favToolsEl = null;
  let starBtnEl = null;
  const wrappedWorkspaces = new WeakSet();
  const wrappedCharts = new WeakSet();
  const wrappedPainters = new WeakSet();
  const wrappedFrvpProtos = new WeakSet();
  const wrappedFrvpInstances = new WeakSet();
  const pillWidthCache = new Map();
  const posTextCache = new WeakMap();
  let unifiedListenersBound = false;
  let menuObserverBound = false;

  // FXCM (Altare) returns volume: 0 for every bar. Vela's FRVP skips bars where volume <= 0
  // and returns null (completely blank). Synthesize deterministic price-activity tick volume
  // ONLY when every bar in the selected span has zero/missing volume so real-volume markets stay untouched.
  function applyFrvpActivityVolume(bars) {
    if (!Array.isArray(bars) || !bars.length) return bars;
    for (let i = 0; i < bars.length; i++) {
      if (Number(bars[i]?.volume) > 0) return bars;
    }
    let sumRange = 0, rangeCount = 0;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      if (!b) continue;
      const rng = Number(b.high) - Number(b.low);
      if (Number.isFinite(rng) && rng > 0) { sumRange += rng; rangeCount++; }
    }
    const avgRange = rangeCount > 0 ? (sumRange / rangeCount) : 1;
    return bars.map(b => {
      if (!b) return b;
      const rng = Number(b.high) - Number(b.low);
      const vol = Number.isFinite(rng) && rng > 0 && avgRange > 0
        ? Math.max(1, Math.round((rng / avgRange) * 100))
        : 1;
      return { ...b, volume: vol };
    });
  }

  function ensureFrvpPatch(drawing) {
    if (!drawing || drawing.type !== 'fixedrangevp') return;
    const proto = Object.getPrototypeOf(drawing);
    if (proto && proto !== Object.prototype && typeof proto.barsInSpan === 'function' && !wrappedFrvpProtos.has(proto)) {
      wrappedFrvpProtos.add(proto);
      const origProtoBarsInSpan = proto.barsInSpan;
      proto.barsInSpan = function(proj) {
        const rows = origProtoBarsInSpan.call(this, proj);
        return rows ? applyFrvpActivityVolume(rows) : rows;
      };
      return;
    }
    if (typeof drawing.barsInSpan === 'function' && !wrappedFrvpInstances.has(drawing) && !wrappedFrvpProtos.has(proto)) {
      wrappedFrvpInstances.add(drawing);
      const origBarsInSpan = drawing.barsInSpan;
      drawing.barsInSpan = function(proj) {
        const rows = origBarsInSpan.call(this, proj);
        return rows ? applyFrvpActivityVolume(rows) : rows;
      };
    }
  }

  function readJson(k, fallback) {
    try {
      if (typeof localStorage === 'undefined') return fallback;
      const v = JSON.parse(localStorage.getItem(k) || 'null');
      return v != null ? v : fallback;
    } catch { return fallback; }
  }
  function writeJson(k, v) {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(k, JSON.stringify(v));
    } catch {}
  }
  function readStr(k) {
    try { return typeof localStorage !== 'undefined' ? localStorage.getItem(k) : null; } catch { return null; }
  }
  function writeStr(k, v) {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem(k, v); } catch {}
  }

  function sanitizeFavPos(pos) {
    const rawX = Number(pos?.x);
    const rawY = Number(pos?.y);
    const vw = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 200 ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) && window.innerHeight > 150 ? window.innerHeight : 800;
    const x = Number.isFinite(rawX) ? Math.max(52, Math.min(vw - 180, rawX)) : 68;
    const y = Number.isFinite(rawY) ? Math.max(48, Math.min(vh - 56, rawY)) : 132;
    return { x, y };
  }

  favOpen = readStr(FAV_OPEN_KEY) === '1';
  favPos = sanitizeFavPos(readJson(FAV_POS_KEY, { x: 68, y: 132 }));

  function parseColorRgba(raw, alpha) {
    const s = String(raw || '').trim();
    const m3 = s.match(/^#([0-9a-f]{3})$/i);
    if (m3) {
      const r = parseInt(m3[1][0] + m3[1][0], 16);
      const g = parseInt(m3[1][1] + m3[1][1], 16);
      const b = parseInt(m3[1][2] + m3[1][2], 16);
      return `rgba(${r},${g},${b},${alpha})`;
    }
    const m6 = s.match(/^#([0-9a-f]{6})/i);
    if (m6) {
      const r = parseInt(m6[1].slice(0, 2), 16);
      const g = parseInt(m6[1].slice(2, 4), 16);
      const b = parseInt(m6[1].slice(4, 6), 16);
      return `rgba(${r},${g},${b},${alpha})`;
    }
    const rgb = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (rgb) return `rgba(${rgb[1]},${rgb[2]},${rgb[3]},${alpha})`;
    return `rgba(8,153,129,${alpha})`;
  }

  function isLightBg(raw) {
    const s = String(raw || '').trim();
    const m6 = s.match(/^#([0-9a-f]{6})/i);
    let r = 20, g = 22, b = 28;
    if (m6) {
      r = parseInt(m6[1].slice(0, 2), 16);
      g = parseInt(m6[1].slice(2, 4), 16);
      b = parseInt(m6[1].slice(4, 6), 16);
    } else {
      const rgb = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
      if (rgb) { r = +rgb[1]; g = +rgb[2]; b = +rgb[3]; }
    }
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) > 138;
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function inferDecimals(mintick, price) {
    if (Number.isFinite(mintick) && mintick > 0) {
      for (let places=0;places<=10;places++) {
        const n=mintick*10**places;
        if (n>=1 && Math.abs(n-Math.round(n))<1e-8) return places;
      }
    }
    const p = Math.abs(Number(price) || 0);
    if (p >= 1000) return 2;
    if (p >= 10) return 2;
    if (p >= 1) return 4;
    return 5;
  }

  function fmtNum(v, dec) {
    if (!Number.isFinite(v)) return '0';
    return v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }

  function fmtMoney(v) {
    if (!Number.isFinite(v)) return '0.00';
    const abs = Math.abs(v);
    const sign = v < 0 ? '-' : '';
    if (abs >= 1000) return sign + abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return sign + abs.toFixed(2);
  }

  function fmtQty(q) {
    if (!Number.isFinite(q) || q <= 0) return '0';
    if (q >= 100) return q.toLocaleString('en-US', { maximumFractionDigits: 2 });
    if (q >= 1) return q.toFixed(2);
    return q.toFixed(4);
  }

  function computePositionMetrics(d, mintick) {
    const prices = typeof d.prices === 'function' ? d.prices() : null;
    if (!prices || !Number.isFinite(prices.entry) || !Number.isFinite(prices.stop) || !Number.isFinite(prices.target)) {
      return null;
    }
    const { entry, stop, target } = prices;
    const isLong = d.direction ? d.direction === 'long' : target >= entry;
    const rewardDiff = Math.abs(target - entry);
    const riskDiff = Math.abs(entry - stop);
    const rr = riskDiff > 0 ? rewardDiff / riskDiff : 0;
    const rewardPct = entry > 0 ? (rewardDiff / entry) * 100 : 0;
    const riskPct = entry > 0 ? (riskDiff / entry) * 100 : 0;
    const dec = inferDecimals(mintick, entry);
    const tick = Number.isFinite(mintick) && mintick > 0 ? mintick : Math.pow(10, -dec);
    const rewardTicks = tick > 0 ? Math.round(rewardDiff / tick) : 0;
    const riskTicks = tick > 0 ? Math.round(riskDiff / tick) : 0;
    const accountBalance = Number.isFinite(Number(d.accountBalance)) && Number(d.accountBalance) > 0 ? Number(d.accountBalance) : 10000;
    const riskPctSetting = Number.isFinite(Number(d.riskPercent)) && Number(d.riskPercent) >= 0 ? Number(d.riskPercent) : 1;
    const unit = (Number(d.pointValue)>0 ? Number(d.pointValue) : 1) * (Number(d.lotSize)>0 ? Number(d.lotSize) : 1);
    const riskBudget = d.riskAmount != null && Number(d.riskAmount)>=0 ? Number(d.riskAmount) : accountBalance*riskPctSetting/100;
    const marginLimit = Number(d.leverage)>0 && entry>0 ? accountBalance*Number(d.leverage)/(entry*unit) : Infinity;
    // Vela exposes a calculated quantity getter, not a manual size override.
    const explicitQty = Object.hasOwn(d,'quantity') ? Number(d.quantity) : NaN;
    const qty = Math.min(marginLimit,explicitQty>0 ? explicitQty : riskDiff>0 ? riskBudget/(riskDiff*unit) : 0);
    const riskAmount = qty * riskDiff * unit;
    const rewardAmount = qty * rewardDiff * unit;
    return {
      entry, stop, target, isLong,
      rewardDiff, riskDiff, rr, rewardPct, riskPct,
      dec, tick, rewardTicks, riskTicks,
      accountBalance, riskPctSetting, qty, riskAmount, rewardAmount, unit,
      targetBalance:accountBalance+rewardAmount, stopBalance:accountBalance-riskAmount,
    };
  }

  // Reuse the visible replay/live series. Panning changes pixels, not the
  // simulated outcome. Never look past the revealed end of a replay.
  const outcomes = new WeakMap();
  function positionOutcome(d, m, proj, chart) {
    const anchors=d.resolved?.();
    if (!anchors?.[1])return null;
    const first=Math.min(anchors[0].time,anchors[1].time), end=Math.max(anchors[0].time,anchors[1].time);
    const raw=chart?.orchestrator?.rawBars;
    const bars=raw?.length ? raw : proj.barsInRange?.(first,end);
    if (!Array.isArray(bars)||!bars.length)return null;
    const last=bars.at(-1);
    const key=[first,end,m.entry,m.stop,m.target,bars.length,last.time,last.high,last.low,last.close].join('|');
    const hit=outcomes.get(d);
    if (hit?.bars===bars && key===hit.key)return hit.value;
    const at=t=>{
      let a=0,b=bars.length;
      while(a<b){const mid=(a+b)>>>1;if(bars[mid].time<t)a=mid+1;else b=mid;}
      return a;
    };
    const stop=at(end+1);
    if (!stop)return null;
    let entry=null, exit=bars[stop-1], state='open';
    for(let i=at(first);i<stop;i++){
      const b=bars[i];
      if(!entry && b.low<=m.entry && b.high>=m.entry)entry=b;
      if(!entry)continue;
      const sl=m.isLong? b.low<=m.stop:b.high>=m.stop;
      const tp=m.isLong? b.high>=m.target:b.low<=m.target;
      if(sl||tp){
        // Both prices inside one OHLC bar do not establish which hit first.
        state=sl&&tp?'ambiguous':sl?'sl':'tp';
        exit=b;
        break;
      }
    }
    if(!entry)state='pending';
    const price=state==='tp'?m.target:state==='sl'?m.stop:exit.close;
    const value={state,entry,exit,price,pnl:entry && state!=='ambiguous' ? (m.isLong?1:-1)*(price-m.entry) : 0};
    outcomes.set(d,{key,bars,value});
    return value;
  }

  function tvPaintPosition(ctx, d, proj, theme, chart) {
    const layout = typeof d.layout === 'function' ? d.layout(proj) : null;
    if (!layout) return;
    const { x1, x2, ey, sy, ty } = layout;
    const left = Math.min(x1, x2);
    const right = Math.max(x1, x2);
    const width = right - left;
    if (!(width > 0) || right < 0 || left > proj?.width) return;

    const mintick = chart?.symbolFacts?.()?.mintick;
    const m = computePositionMetrics(d, mintick);
    if (!m) return;

    const profitBase = d.profitColor && !/^#?(26a69a|2bb693|10b981|0ecb81)$/i.test(d.profitColor) ? d.profitColor : TV_GREEN;
    const lossBase = d.lossColor && !/^#?(ef5350|e11d48|dc2626|f6465d)$/i.test(d.lossColor) ? d.lossColor : TV_RED;
    const light = isLightBg(theme?.background);
    const fontFamily = theme?.fontFamily || "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, sans-serif";
    const dpr = proj?.dpr || (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
    const snap = v => Math.round(v * dpr) / dpr;

    const fillZone = (yA, yB, hex, alpha, lx = left, rx = right) => {
      const h = Math.abs(yB - yA);
      const w = rx - lx;
      if (!(w > 0) || !(h > 0)) return;
      ctx.save();
      ctx.fillStyle = parseColorRgba(hex, alpha);
      ctx.fillRect(lx, Math.min(yA, yB), w, h);
      ctx.restore();
    };

    // 1. Base TradingView profit & stop zones (crisp 0.20 opacity)
    fillZone(ey, ty, profitBase, 0.20);
    fillZone(ey, sy, lossBase, 0.20);

    const outcome=positionOutcome(d,m,proj,chart);
    const tradeState=outcome?.state || 'pending', tradePnl=outcome?.pnl ?? 0;
    if(outcome?.entry && tradeState!=='ambiguous'){
      const ex=Math.max(left, Math.min(right,proj.xOf(outcome.entry.time)));
      const xx=Math.max(ex,Math.min(right,proj.xOf(outcome.exit.time)));
      const xy=proj.yOf(outcome.price,d.paneId) ?? ey;
      fillZone(ey,xy,tradePnl>=0?profitBase:lossBase,0.17,ex,xx);
      if(Math.hypot(xx-ex,xy-ey)>=4){
        ctx.save();
        ctx.strokeStyle=light?'rgba(19,23,34,.65)':'rgba(241,245,249,.70)';
        ctx.lineWidth=1;
        ctx.setLineDash([4,3]);
        ctx.beginPath();ctx.moveTo(ex,ey);ctx.lineTo(xx,xy);ctx.stroke();
        ctx.restore();
      }
    }

    // 3. Sharp TradingView horizontal edge borders + entry divider line
    const drawHLine = (y, color, lw = 1) => {
      const py = snap(y) + (lw === 1 ? 0.5 / dpr : 0);
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(left, py);
      ctx.lineTo(right, py);
      ctx.stroke();
      ctx.restore();
    };
    drawHLine(ty, profitBase, 1);
    drawHLine(sy, lossBase, 1);
    drawHLine(ey, d.style?.lineColor || (light ? '#6a6d78' : '#868993'), Math.max(1, Number(d.style?.lineWidth) || 1));

    if (d.showText === false) return;

    // 4. TradingView alwaysShowStats=false parity: show TP/SL/R:R pill text ONLY while
    // actively drawing/placing, dragging/resizing handles, or clicked/selected (unless alwaysShowStats=true).
    const ud = rendererOf(chart)?.userDrawings;
    const st = ud?.interaction?.state;
    const isSelected = Boolean(
      ud?.selectedIds?.has?.(d.id) ||
      (Array.isArray(ud?.selectedIds) && ud.selectedIds.includes(d.id)) ||
      d.selected
    );
    const isDraggingThis = Boolean(
      (d.id != null && ud?.interaction?.activeDragId?.() === d.id) ||
      ((st?.kind === 'pressed' || st?.kind === 'handle' || st?.kind === 'dragging') &&
        (st?.id === d.id || st?.drawing?.id === d.id || st?.drawing === d))
    );
    const isPlacingThis = Boolean(
      d === ud?.externalGhost ||
      st?.draft === d ||
      (ud?.interaction?.isPlacing?.() && (!d.id || (Array.isArray(ud?.drawings) && !ud.drawings.includes(d))))
    );
    const alwaysShow = d.alwaysShowStats === true || d.props?.alwaysShowStats === true;
    if (!alwaysShow && !isSelected && !isDraggingThis && !isPlacingThis) return;

    const cx = left + width / 2;
    const pillAlpha = (isSelected || isDraggingThis || isPlacingThis) ? 0.97 : 0.91;

    const drawPill = (textLines, centerX, centerY, bgHex) => {
      ctx.save();
      ctx.font = `600 11px ${fontFamily}`;
      const lineH = 14;
      const padX = 8;
      const padY = 4;
      let maxW = 0;
      for (const ln of textLines) {
        const id=ctx.font+ln;
        let w = pillWidthCache.get(id);
        if (w === undefined) {
          w = ctx.measureText(ln).width;
          if (pillWidthCache.size > 256) pillWidthCache.clear();
          pillWidthCache.set(id, w);
        }
        if (w > maxW) maxW = w;
      }
      const bw = Math.ceil(maxW + padX * 2);
      const bh = Math.ceil(textLines.length * lineH + padY * 2 - 2);
      const bx = snap(proj?.width>=bw+8 ? Math.max(4,Math.min(proj.width-bw-4,centerX-bw/2)) : centerX-bw/2);
      const by = snap(centerY - bh / 2);
      ctx.globalAlpha = pillAlpha;
      ctx.fillStyle = bgHex;
      roundRectPath(ctx, bx, by, bw, bh, 4);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 0.75;
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      textLines.forEach((ln, idx) => {
        const tyPos = by + padY + idx * lineH + (lineH - 2) / 2;
        ctx.fillText(ln, bx + bw / 2, snap(tyPos));
      });
      ctx.restore();
    };

    const compact = width < 96 && !isSelected;
    const tpIsAbove = ty <= ey;
    const viewH = Number.isFinite(proj?.height) && proj.height > 40 ? proj.height
      : (ctx?.canvas?.height && dpr > 0 ? ctx.canvas.height / dpr : 0);
    const clampY = (y, bh) => viewH > 0 ? Math.max(bh / 2 + 4, Math.min(viewH - bh / 2 - 4, y)) : y;
    const showPrices = d.showPrices === true;
    const tpPriceSuffix = showPrices ? ` @ ${fmtNum(m.target, m.dec)}` : '';
    const slPriceSuffix = showPrices ? ` @ ${fmtNum(m.stop, m.dec)}` : '';

    // Avoid pill collision when profit/stop zone is very short.
    const tpSpan = Math.abs(ty - ey);
    const slSpan = Math.abs(sy - ey);
    const centerLinesCount = compact ? 1 : (d.showLossSize !== false ? 2 : 1);
    const centerHalfH = (centerLinesCount * 14 + 6) / 2;
    const minOuterClear = centerHalfH + 14;
    const tpPillY = clampY(tpIsAbove ? Math.min(ty - 14, ey - minOuterClear) : Math.max(ty + 14, ey + minOuterClear), 20);
    const slPillY = clampY(tpIsAbove ? Math.max(sy + 14, ey + minOuterClear) : Math.min(sy - 14, ey - minOuterClear), 20);
    const showOuterTp = d.showTargetLabel !== false && (tpSpan >= 10 || !compact);
    const showOuterSl = d.showStopLabel !== false && (slSpan >= 10 || !compact);

    const cacheKey = `${m.accountBalance}|${m.unit}|${m.tick}|${m.entry}|${m.stop}|${m.target}|${m.dec}|${m.qty.toFixed(4)}|${tradeState}|${tradePnl.toFixed(m.dec)}|${compact ? 1 : 0}|${showPrices ? 1 : 0}|${d.showLossSize !== false ? 1 : 0}`;
    let cachedText = posTextCache.get(d);
    if (!cachedText || cachedText.key !== cacheKey) {
      const tpText = compact
        ? `TP ${m.rewardPct.toFixed(2)}%${tpPriceSuffix}`
        : `Target: ${fmtNum(m.rewardDiff, m.dec)} (${m.rewardPct.toFixed(2)}%) ${m.rewardTicks}${tpPriceSuffix}  ·  Amount: ${fmtMoney(m.targetBalance)}`;
      const slText = compact
        ? `SL ${m.riskPct.toFixed(2)}%${slPriceSuffix}`
        : `Stop: ${fmtNum(m.riskDiff, m.dec)} (${m.riskPct.toFixed(2)}%) ${m.riskTicks}${slPriceSuffix}  ·  Amount: ${fmtMoney(m.stopBalance)}`;
      const centerLines = compact
        ? [`R/R ${m.rr.toFixed(2)}`]
        : [
            ...(d.showLossSize !== false
              ? [tradeState === 'tp' || tradeState === 'sl'
                  ? `Closed P&L: ${tradePnl >= 0 ? '+' : ''}${fmtNum(tradePnl,m.dec)}  ·  Qty: ${fmtQty(m.qty)}`
                  : tradeState === 'open'
                    ? `Open P&L: ${tradePnl >= 0 ? '+' : ''}${fmtNum(tradePnl,m.dec)}  ·  Qty: ${fmtQty(m.qty)}`
                    : tradeState === 'ambiguous' ? 'TP and SL in same bar' : `Qty: ${fmtQty(m.qty)}  ·  Risk: ${fmtMoney(m.riskAmount)}`]
              : []),
            `Risk/Reward Ratio: ${m.rr.toFixed(2)}`,
          ];
      cachedText = { key: cacheKey, tpText, slText, centerLines };
      if (d && typeof d === 'object') posTextCache.set(d, cachedText);
    }

    if (showOuterTp) {
      drawPill([cachedText.tpText], cx, tpPillY, profitBase);
    }

    if (showOuterSl) {
      drawPill([cachedText.slText], cx, slPillY, lossBase);
    }

    if (d.showHeader !== false) {
      const centerBg = tradeState === 'tp' ? profitBase
        : tradeState === 'sl' ? lossBase
          : tradeState === 'open' ? (tradePnl >= 0 ? profitBase : lossBase)
            : TV_SLATE;
      const centerY = clampY(ey, centerHalfH * 2);
      drawPill(cachedText.centerLines, cx, centerY, centerBg);
    }
  }

  function applyDirectionToDrawing(d, dir) {
    if (!d || !dir || d.type !== 'position') return false;
    const targetDir = dir === 'short' ? 'short' : 'long';
    let changed = false;
    // Real Vela Vl instances expose a `direction` setter that mirrors anchors[1] & anchors[2]
    // around anchors[0] immediately — call it ONCE before inspecting prices() to avoid double-flipping.
    if (d.direction !== targetDir) {
      try { d.direction = targetDir; changed = true; } catch {}
    }
    const p = typeof d.prices === 'function' ? d.prices() : null;
    if (p && Number.isFinite(p.entry) && Number.isFinite(p.stop) && Number.isFinite(p.target)) {
      const stillWrong = (targetDir === 'long' && p.target < p.entry) || (targetDir === 'short' && p.target > p.entry);
      if (stillWrong) {
        const distT = Math.abs(p.target - p.entry);
        const distS = Math.abs(p.entry - p.stop);
        const nextTarget = targetDir === 'long' ? p.entry + Math.max(distT, distS * 2) : p.entry - Math.max(distT, distS * 2);
        const nextStop = targetDir === 'long' ? p.entry - distS : p.entry + distS;
        if (Array.isArray(d.anchors) && d.anchors.length >= 3 && d.anchors[1] && d.anchors[2]) {
          d.anchors[1].price = nextStop;
          d.anchors[2].price = nextTarget;
        } else if (typeof d.patch === 'function') {
          try { d.patch({ direction: targetDir, targetPrice: nextTarget, stopPrice: nextStop }); } catch {}
        } else {
          if ('targetPrice' in d) d.targetPrice = nextTarget;
          if ('stopPrice' in d) d.stopPrice = nextStop;
        }
        changed = true;
      }
    }
    return changed;
  }

  // ---- TradingView Left Drawing Toolbar Organization (Zero Extra Tools Dropped) ----
  const TV_GROUP_SPEC = [
    {
      id: 'tv-lines',
      label: 'Trend Lines',
      sections: [
        { label: 'Lines', types: ['trendline', 'ray', 'infoline', 'extendedline', 'trendangle', 'hray', 'hline', 'vline', 'crossline'], fallbackGroup: 'lines' },
        { label: 'Channels', types: ['parallelchannel', 'regressionchannel', 'flattopbottom', 'disjointchannel'], fallbackGroup: 'channels' },
        { label: 'Pitchforks', types: ['pitchfork', 'schiffpitchfork', 'modschiffpitchfork', 'insidepitchfork'], fallbackGroup: 'pitchforks' },
      ],
    },
    {
      id: 'tv-fib-gann',
      label: 'Fib & Gann',
      sections: [
        { label: 'Fibonacci', types: ['fibretracement', 'fibextension', 'fibextensiontrend', 'fibchannel', 'fibtimezones', 'trendfibtime', 'fibspeedfan', 'fibfan', 'fibarcs', 'fibcircles', 'fibspiral', 'fibwedge'] },
        { label: 'Gann', types: ['gannbox', 'gannsquare', 'gannfan'] },
        { label: 'Price Action', types: ['fairvaluegap', 'orderblock', 'liquidity'] },
        { label: 'Geometry', types: ['dedekind', 'sonic', 'supersonic', 'goldensonic', 'goldensupersonic'] },
      ],
    },
    {
      id: 'tv-patterns',
      label: 'Patterns',
      sections: [
        { label: 'Patterns', types: ['xabcd', 'abcd', 'headshoulders'] },
        { label: 'Harmonics', types: ['gartley', 'bat', 'butterfly', 'crab', 'shark', 'cypher'] },
        { label: 'Elliott Waves', types: ['elliottimpulse', 'elliottcorrection', 'elliotttriangle', 'elliottdouble', 'elliotttriple'] },
      ],
    },
    {
      id: 'tv-forecast',
      label: 'Forecasting & Measure',
      sections: [
        { label: 'Projection', types: ['longposition', 'shortposition'] },
        { label: 'Volume-Based', types: ['fixedrangevp', 'anchoredvwap'] },
        { label: 'Measurer', types: ['datepricerange', 'magnifier'] },
      ],
    },
    {
      id: 'tv-brushes',
      label: 'Brushes & Shapes',
      sections: [
        { label: 'Brushes', types: ['freehand', 'highlighter'] },
        { label: 'Arrows', types: ['arrow', 'arrowmarkup', 'arrowmarkdown'] },
        { label: 'Shapes', types: ['box', 'rotatedrect', 'path', 'circle', 'ellipse', 'polyline', 'triangle', 'arc', 'curve'] },
      ],
    },
    {
      id: 'tv-text',
      label: 'Annotation Tools',
      sections: [
        { label: 'Text', types: ['text', 'callout', 'note', 'pricenote', 'comment', 'pricelabel', 'signpost'] },
      ],
    },
    {
      id: 'tv-icons',
      label: 'Icons',
      sections: [
        { label: 'Icons', types: ['flagmark', 'iconstamp'] },
      ],
    },
  ];

  function organizeToolbarDefinition(origDef) {
    if (!origDef?.groups?.length) return origDef;
    const byType = new Map();
    const byOrigGroup = new Map();
    for (const g of origDef.groups) {
      for (const t of g.tools || []) {
        if (!t?.type) continue;
        byType.set(t.type, t);
      }
      if (g.sections) {
        for (const s of g.sections) {
          const lbl = typeof s.label === 'string' ? s.label.toLowerCase() : '';
          for (const t of s.tools || []) {
            if (!t?.type) continue;
            byType.set(t.type, t);
            if (lbl) {
              if (!byOrigGroup.has(lbl)) byOrigGroup.set(lbl, []);
              byOrigGroup.get(lbl).push(t);
            }
          }
        }
      }
    }

    // Replace the single combined `position` tool with TradingView's dedicated Long & Short tools.
    byType.set('longposition', { type: 'longposition', label: 'Long Position', icon: LONG_ICON });
    byType.set('shortposition', { type: 'shortposition', label: 'Short Position', icon: SHORT_ICON });
    toolMetaCache = new Map(byType);

    const used = new Set(['position']);
    const groups = [];
    for (const gSpec of TV_GROUP_SPEC) {
      const sections = [];
      const flat = [];
      for (const sSpec of gSpec.sections) {
        const sTools = [];
        for (const type of sSpec.types) {
          const item = byType.get(type);
          if (item && !used.has(type)) {
            used.add(type);
            sTools.push(item);
          }
        }
        if (sSpec.fallbackGroup && byOrigGroup.has(sSpec.fallbackGroup)) {
          for (const item of byOrigGroup.get(sSpec.fallbackGroup)) {
            if (item?.type && !used.has(item.type)) {
              used.add(item.type);
              sTools.push(item);
            }
          }
        }
        if (sTools.length) {
          sections.push({ label: sSpec.label, tools: sTools });
          flat.push(...sTools);
        }
      }
      if (flat.length) {
        groups.push({ id: gSpec.id, label: gSpec.label, tools: flat, sections });
      }
    }

    // Safety net: keep ANY extra tool from the original toolbar so nothing is ever lost.
    const extras = [];
    for (const [type, item] of byType) {
      if (!used.has(type)) {
        used.add(type);
        extras.push(item);
      }
    }
    if (extras.length) {
      const target = groups.find(g => g.id === 'tv-fib-gann') || groups.at(-1);
      if (target) {
        target.sections.push({ label: 'Extras', tools: extras });
        target.tools.push(...extras);
      }
    }
    return { ...origDef, groups };
  }

  // ---- Favorite Drawing Tools Star Button + Floating Bar ----
  function ensureStyles() {
    if (typeof document === 'undefined' || !document.head || document.getElementById('nc-w2-tv-tools-style')) return;
    const st = document.createElement('style');
    st.id = 'nc-w2-tv-tools-style';
    st.textContent = `
      /* Always hide hosted duplicate Favorite Drawings Bar so only ONE unified bar exists. */
      .nc-fav-drawbar{display:none!important;visibility:hidden!important;pointer-events:none!important}
      .vela-dtb .nc-w2-zoom{display:flex;align-items:center;justify-content:center;width:32px;height:30px;flex:none;margin:0 auto;border:0;border-radius:5px;background:transparent;color:inherit;cursor:pointer;padding:0}
      .vela-dtb .nc-w2-zoom:hover{background:rgba(128,128,128,.15)}
      .vela-dtb .nc-w2-zoom[aria-pressed="true"]{background:rgba(41,98,255,.13);color:#2962ff}
      .vela-dtb .nc-w2-zoom[hidden],.vela-dtb[data-collapsed="1"] .nc-w2-zoom{display:none!important}
      .vela-dtb > .vela-dtb-collapse{display:none!important}
      .vela-dtb > .nc-w2-fav-star{
        width:38px!important;height:38px!important;border-radius:8px!important;border:0!important;
        background:transparent;color:var(--vela-fg-muted, #787b86);
        display:inline-flex!important;align-items:center;justify-content:center;
        cursor:pointer;flex:none;margin:auto auto 8px!important;padding:0!important;
        transition:background .12s ease,color .12s ease;
      }
      .vela-dtb > .nc-w2-fav-star svg{width:22px!important;height:22px!important;display:block;pointer-events:none}
      .vela-dtb > .nc-w2-fav-star:hover{background:rgba(128,128,128,.16);color:var(--vela-fg, #131722)}
      .vela-dtb > .nc-w2-fav-star.is-active{background:var(--c-text, #131722);color:var(--c-bg, #ffffff)}
      html[data-canvas-tone="dark"] .vela-dtb > .nc-w2-fav-star.is-active{background:#f1f5f9;color:#131722}
      html[data-canvas-tone="light"] .vela-dtb > .nc-w2-fav-star.is-active{background:#131722;color:#ffffff}
      .vela-dtb[data-collapsed="1"] > .nc-w2-fav-star{
        position:fixed;left:4px;bottom:44px;width:36px!important;height:36px!important;
        border-radius:8px!important;background:var(--vela-surface,#fff)!important;
        border:1px solid var(--vela-border-strong,rgba(0,0,0,.18))!important;
        box-shadow:0 4px 12px rgba(0,0,0,.22);z-index:60;display:inline-flex!important;
        margin:0!important;
      }
      #nc-w2-fav-bar{
        position:fixed;z-index:60;display:inline-flex;align-items:center;gap:2px;height:38px;
        padding:3px 5px;border-radius:10px;background:#131722;
        border:1px solid rgba(255,255,255,.14);box-shadow:0 10px 28px rgba(0,0,0,.44);
        user-select:none;
      }
      html[data-canvas-tone="light"] #nc-w2-fav-bar{
        background:#ffffff;border-color:rgba(15,23,42,.14);
        box-shadow:0 10px 24px rgba(15,23,42,.15);
      }
      #nc-w2-fav-bar[hidden]{display:none!important}
      .nc-w2-fav-grip{
        cursor:grab;color:rgba(148,163,184,.72);font-size:12px;width:16px;height:28px;
        display:inline-flex;align-items:center;justify-content:center;flex:none;
      }
      .nc-w2-fav-btn{
        width:30px;height:30px;border-radius:6px;border:0;background:transparent;
        color:#e2e8f0;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;flex:none;
      }
      html[data-canvas-tone="light"] .nc-w2-fav-btn{color:#1e293b}
      .nc-w2-fav-btn:hover{background:rgba(148,163,184,.18)}
      .nc-w2-fav-btn.is-active{background:#2962ff;color:#ffffff}
      .nc-w2-fav-btn svg{width:17px;height:17px}
      /* TradingView parity: alert line shows ONLY the dashed line at rest.
         Hovering anywhere on the dashed line reveals the full pill + modify buttons. */
      .nc-alert-line-dash::after{top:-8px!important;height:16px!important}
      .nc-alert-line-row .nc-alert-pill{
        opacity:0!important;visibility:hidden!important;pointer-events:none!important;
        transform:translate(-50%,-50%) scale(.96)!important;gap:4px;padding:0 6px;
        transition:opacity .12s ease,visibility .12s ease,transform .12s ease!important
      }
      .nc-alert-line-row:hover .nc-alert-pill,
      .nc-alert-line-row:focus-within .nc-alert-pill,
      .nc-alert-line-row.is-dragging .nc-alert-pill{
        opacity:1!important;visibility:visible!important;pointer-events:auto!important;
        transform:translate(-50%,-50%) scale(1)!important
      }
      .nc-drawing-alert-badge .nc-alert-pill-btn{
        opacity:0!important;width:0!important;max-width:0!important;min-width:0!important;
        padding:0!important;margin:0!important;border:0!important;overflow:hidden!important;
        pointer-events:none!important;flex:0 0 0!important;transition:opacity .12s ease,width .12s ease,max-width .12s ease
      }
      .nc-drawing-alert-badge:hover .nc-alert-pill-btn,
      .nc-drawing-alert-badge:focus-within .nc-alert-pill-btn{
        opacity:.85!important;width:15px!important;max-width:20px!important;flex:0 0 15px!important;pointer-events:auto!important
      }
      .nc-drawing-alert-badge:hover .nc-alert-pill-btn:hover{opacity:1!important}
    `;
    document.head.appendChild(st);
  }

  function currentFavList() {
    const ch = window.__ncActiveWorkspace?.active?.chart;
    const saved = readJson(FAV_LIST_KEY, null);
    const engineFavs = ch?.drawings?.favorites?.() || [];
    const merged = Array.isArray(saved) && saved.length ? saved : engineFavs;
    return Array.isArray(merged) ? merged.filter(Boolean) : [];
  }

  function saveFavList(list) {
    const clean = [...new Set(list.filter(Boolean))];
    writeJson(FAV_LIST_KEY, clean);
  }

  function mountFavBar() {
    if (typeof document === 'undefined' || !document.body) return;
    if (favBarEl) {
      if (!favBarEl.isConnected) document.body.appendChild(favBarEl);
      return;
    }
    ensureStyles();
    favPos = sanitizeFavPos(favPos);
    const bar = document.createElement('div');
    bar.id = 'nc-w2-fav-bar';
    bar.hidden = !favOpen;
    bar.style.left = `${Math.round(favPos.x)}px`;
    bar.style.top = `${Math.round(favPos.y)}px`;
    const grip = document.createElement('span');
    grip.className = 'nc-w2-fav-grip';
    grip.title = 'Drag favorite drawing tools';
    grip.textContent = '⋮⋮';
    const tools = document.createElement('div');
    tools.style.cssText = 'display:inline-flex;align-items:center;gap:2px;';
    bar.append(grip, tools);
    document.body.appendChild(bar);
    favBarEl = bar;
    favToolsEl = tools;

    grip.addEventListener('pointerdown', e => {
      e.preventDefault();
      const sx = e.clientX, sy = e.clientY, ox = favPos.x, oy = favPos.y;
      const move = ev => {
        favPos = {
          x: Math.max(48, Math.min(window.innerWidth - 160, ox + (ev.clientX - sx))),
          y: Math.max(44, Math.min(window.innerHeight - 60, oy + (ev.clientY - sy))),
        };
        bar.style.left = `${Math.round(favPos.x)}px`;
        bar.style.top = `${Math.round(favPos.y)}px`;
      };
      const up = () => {
        writeJson(FAV_POS_KEY, favPos);
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
    renderFavBar();
  }

  function syncFavControls() {
    if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
    // Keep any hosted duplicate bar permanently hidden.
    document.querySelectorAll('.nc-fav-drawbar').forEach(el => { el.hidden = true; });
    if (starBtnEl) {
      starBtnEl.classList.toggle('is-active', favOpen);
      starBtnEl.setAttribute('aria-pressed', String(favOpen));
      starBtnEl.innerHTML = favOpen ? STAR_FILLED : STAR_OUTLINE;
    }
    const menuRow = typeof document.querySelector === 'function' ? document.querySelector('[data-menu-favbar]') : null;
    if (menuRow) {
      const want = String(favOpen);
      if (menuRow.getAttribute('aria-checked') !== want) {
        menuRow.setAttribute('aria-checked', want);
      }
      if (!menuObserverBound && typeof MutationObserver === 'function') {
        menuObserverBound = true;
        new MutationObserver(() => {
          const cur = menuRow.getAttribute('aria-checked');
          const expected = String(favOpen);
          if (cur !== expected) menuRow.setAttribute('aria-checked', expected);
        }).observe(menuRow, { attributes: true, attributeFilter: ['aria-checked'] });
      }
    }
  }

  function bindUnifiedFavToggles() {
    if (unifiedListenersBound || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    unifiedListenersBound = true;
    // Intercept BOTH the top-right "Drawings panel" switch ([data-menu-favbar]) AND
    // the right-click context menu "Toggle Favorite Drawings Bar" so ALL 3 controls drive
    // our single #nc-w2-fav-bar and NEVER open a duplicate hosted .nc-fav-drawbar.
    document.addEventListener('click', e => {
      const t = e.target;
      if (!(t instanceof Element)) return;
      const star = t.closest('[data-nc-w2-fav-star]');
      if (star) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        toggleFavBar();
        return;
      }
      const menuRow = t.closest('[data-menu-favbar]');
      if (menuRow) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        toggleFavBar();
        return;
      }
      const item = t.closest('button, [role="menuitem"], [role="menuitemcheckbox"]');
      if (item && item.textContent && item.textContent.trim() === 'Toggle Favorite Drawings Bar') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        toggleFavBar();
        // Close the context menu cleanly.
        try { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); } catch {}
      }
    }, true);
    document.addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const menuRow = e.target instanceof Element ? e.target.closest('[data-menu-favbar]') : null;
      if (menuRow) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        toggleFavBar();
      }
    }, true);
    document.addEventListener('pointerdown', () => {
      requestAnimationFrame(syncFavControls);
    }, { capture: true, passive: true });
  }

  function renderFavBar() {
    syncFavControls();
    if (!favBarEl || !favToolsEl) return;
    if (!favBarEl.isConnected && typeof document !== 'undefined' && document.body) {
      document.body.appendChild(favBarEl);
    }
    favPos = sanitizeFavPos(favPos);
    favBarEl.style.left = `${Math.round(favPos.x)}px`;
    favBarEl.style.top = `${Math.round(favPos.y)}px`;
    const ch = window.__ncActiveWorkspace?.active?.chart;
    let list = currentFavList();
    // Never leave the star button active with an empty hidden bar.
    if (favOpen && list.length === 0) {
      saveFavList(STARTER_FAVS);
      list = STARTER_FAVS.slice();
    }
    favBarEl.hidden = !favOpen || list.length === 0;
    const curRaw = typeof ch?.drawings?.getTool === 'function' ? ch.drawings.getTool() : null;
    const cur = curRaw === 'position' && activePosToolAlias ? activePosToolAlias : curRaw;
    favToolsEl.replaceChildren();
    for (const type of list) {
      const meta = toolMetaCache.get(type);
      const label = meta?.label || (type === 'longposition' ? 'Long Position' : type === 'shortposition' ? 'Short Position' : type);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'nc-w2-fav-btn' + (cur === type ? ' is-active' : '');
      btn.dataset.ncFavTool = type;
      btn.title = typeof label === 'string' ? label : type;
      btn.setAttribute('aria-label', btn.title);
      const rawIcon = typeof meta?.icon === 'string' ? meta.icon : '';
      const safeIcon = rawIcon.includes('<svg') && !/<script|<foreignObject|javascript:|\son[a-z]+\s*=/i.test(rawIcon)
        ? rawIcon
        : (FALLBACK_ICONS[type] || FALLBACK_ICONS.trendline);
      btn.innerHTML = safeIcon;
      btn.addEventListener('click', () => {
        cancelZoom?.();
        const activeCh = window.__ncActiveWorkspace?.active?.chart;
        if (!activeCh?.drawings) return;
        const armed = typeof activeCh.drawings.getTool === 'function' ? activeCh.drawings.getTool() : null;
        if (type === 'longposition' || type === 'shortposition') {
          const dir = type === 'shortposition' ? 'short' : 'long';
          if (armed === 'position' && activePosToolAlias === type) {
            pendingPosDir = null; activePosToolAlias = null;
            activeCh.drawings.setTool(null);
          } else {
            pendingPosDir = dir; activePosToolAlias = type;
            activeCh.drawings.setTool('position');
          }
        } else {
          pendingPosDir = null; activePosToolAlias = null;
          activeCh.drawings.setTool(armed === type ? null : type);
        }
        renderFavBar();
      });
      favToolsEl.appendChild(btn);
    }
  }

  function setFavOpen(next) {
    favOpen = Boolean(next);
    if (favOpen && currentFavList().length === 0) {
      saveFavList(STARTER_FAVS);
    }
    writeStr(FAV_OPEN_KEY, favOpen ? '1' : '0');
    mountFavBar();
    renderFavBar();
    syncFavControls();
  }

  function toggleFavBar() {
    setFavOpen(!favOpen);
  }

  // View history belongs to the pane, never to the drawing document.
  const zoomHistory = new WeakMap();
  let cancelZoom = null;
  const rendererOf = chart => chart?.renderer?.renderer || chart?.renderer;
  const zoomSeries = chart => JSON.stringify([chart.market.symbol,chart.market.timeframe,chart.market.session,!!chart.replay?.state?.active]);
  function zoomStack(chart) {
    const key = zoomSeries(chart);
    let history = zoomHistory.get(chart);
    if (history?.key !== key) {
      history = { key, stack: [] };
      zoomHistory.set(chart, history);
    }
    return history.stack;
  }
  function zoomArea(chart, a, b) {
    const r = rendererOf(chart), c = r?.coords, p = r?.scene?.panes?.get('price');
    if (!p?.bounds?.height || !c?.barCount || !c.width || !p.scale) return;
    const stack = zoomStack(chart);
    const view = c.getViewport();
    const last = r.bars?.at(-1);
    const x = Math.min(a.x,b.x), w = Math.abs(a.x-b.x);
    const box = w >= 6;
    const center = c.xToLogical(box ? x + w/2 : a.x);
    const wanted = view.barSpacing * (box ? c.width / w : 2);
    const spacing = r.clampViewport(wanted,view.rightOffset).barSpacing;
    const pitch = spacing * (c.spacingScale || 1);
    const offset = center + c.width / (2*pitch) - (c.barCount-1);
    if (!Number.isFinite(offset)) return;
    stack.push({view:{...view},scale:p.manualScale ? {...p.manualScale} : null,last:last?.time});
    if (stack.length > 32) stack.shift();
    if (box && Math.abs(a.y-b.y) >= 8) {
      const y1 = c.yToPrice(a.y,p.scale,p.bounds), y2 = c.yToPrice(b.y,p.scale,p.bounds);
      if (Number.isFinite(y1) && Number.isFinite(y2) && y1 !== y2) {
        p.manualScale = { ...p.scale, min:Math.min(y1,y2), max:Math.max(y1,y2) };
      }
    }
    r.__ncFlingCtrl?.stop?.();
    r.applyViewport({barSpacing:spacing,rightOffset:offset});
    r.axisScaleButtons?.reposition?.();
  }
  function zoomBack(chart) {
    const r=rendererOf(chart), p=r?.scene?.panes?.get('price');
    if (!p) return;
    const old=zoomStack(chart).pop();
    if (!old) return;
    p.manualScale=old.scale;
    if (old.last != null && r.bars?.at(-1)?.time !== old.last && old.view.rightOffset < 0) {
      const index=r.coords.timeToLogical(old.last);
      if (Number.isFinite(index)) old.view.rightOffset -= r.coords.barCount-1-index;
    }
    r.__ncFlingCtrl?.stop?.();
    r.applyViewport(old.view);
    r.axisScaleButtons?.reposition?.();
  }
  function armZoom(chart, button, refresh) {
    const r=rendererOf(chart), pane=r?.scene?.panes?.get('price');
    if (!r?.plot || !pane?.bounds) return;
    pendingPosDir = activePosToolAlias = null;
    chart.drawings?.setTool?.(null);
    r.__ncFlingCtrl?.stop?.();
    const key=zoomSeries(chart);
    const overlay=document.createElement('div'), box=document.createElement('div');
    overlay.className='nc-zoom-surface';
    overlay.style.cssText='position:absolute;inset:0;z-index:35;cursor:zoom-in;touch-action:none;user-select:none';
    box.style.cssText='position:absolute;top:0;left:0;border:1px solid #2962ff;box-sizing:border-box;background:rgba(41,98,255,.13);pointer-events:none;display:none';
    overlay.appendChild(box);
    r.plot.appendChild(overlay);
    button.setAttribute('aria-pressed','true');
    let start, rect, pointer;
    const point=e=>({x:Math.max(0,Math.min(r.coords.width,e.clientX-rect.left)),
      y:Math.max(pane.bounds.top,Math.min(pane.bounds.top+pane.bounds.height,e.clientY-rect.top))});
    const escape=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();finish();}};
    const finish=()=>{
      overlay.remove();
      button.setAttribute('aria-pressed','false');
      window.removeEventListener('keydown',escape,true);
      window.removeEventListener('blur',finish);
      window.removeEventListener('noobchart:tabs-changed',finish);
      if(cancelZoom===finish)cancelZoom=null;
      refresh();
    };
    cancelZoom=finish;
    window.addEventListener('keydown',escape,true);
    window.addEventListener('blur',finish);
    window.addEventListener('noobchart:tabs-changed',finish);
    overlay.onpointerdown=e=>{
      e.preventDefault();e.stopPropagation();
      if(e.button!==0 || key!==zoomSeries(chart))return finish();
      rect=r.plot.getBoundingClientRect();
      start=point(e);pointer=e.pointerId;
      overlay.setPointerCapture?.(pointer);
    };
    overlay.onpointermove=e=>{
      e.stopPropagation();
      if(!start||pointer!==e.pointerId)return;
      const p=point(e);
      Object.assign(box.style,{display:'block',transform:'translate('+Math.min(start.x,p.x)+'px,'+Math.min(start.y,p.y)+'px)',
        width:Math.abs(p.x-start.x)+'px',height:Math.abs(p.y-start.y)+'px'});
    };
    overlay.onpointerup=e=>{
      if(!start||pointer!==e.pointerId)return;
      e.preventDefault();e.stopPropagation();
      if(key===zoomSeries(chart))zoomArea(chart,start,point(e));
      finish();
    };
    overlay.onpointercancel=finish;
    overlay.oncontextmenu=e=>{e.preventDefault();finish();};
    overlay.onwheel=e=>{e.preventDefault();e.stopPropagation();};
  }
  function mountZoom(root) {
    if (!root?.insertBefore) return;
    const existing=root.querySelector('[data-w2-zoom]');
    if(existing)return existing.refreshZoom?.();
    const measure=root.querySelector('[aria-label="Measure"]');
    const before=measure?.nextElementSibling || root.querySelector('.vela-dtb-collapse');
    const active=()=>window.__ncActiveWorkspace?.active?.chart;
    function make(out) {
      const btn=document.createElement('button');
      btn.type='button';btn.className='vela-dtb-btn nc-w2-zoom';
      btn.dataset.w2Zoom=out?'out':'in';
      btn.title=out?'Zoom out · Previous view':'Zoom in · Drag an area or click';
      btn.setAttribute('aria-label',out?'Zoom out':'Zoom in');
      btn.setAttribute('aria-pressed','false');
      btn.innerHTML='<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="10" cy="10" r="7.25"/><path d="M15.3 15.3 21 21M6.8 10h6.4'+(out?'':'M10 6.8v6.4')+'"/></svg>';
      root.insertBefore(btn,before);
      return btn;
    }
    const plus=make(false), minus=make(true);
    const refresh=()=>{minus.hidden=!active() || !zoomStack(active()).length;};
    plus.refreshZoom=refresh;
    plus.onclick=e=>{
      e.stopPropagation();
      if(cancelZoom)return cancelZoom();
      if(active())armZoom(active(),plus,refresh);
    };
    minus.onclick=e=>{e.stopPropagation();cancelZoom?.();if(active())zoomBack(active());refresh();};
    refresh();
  }

  function mountStarButton(tb) {
    const root = tb?.root;
    if (!root) return;
    ensureStyles();
    // Never leave a duplicate smaller star button beside our bottom-left toggle.
    root.querySelectorAll('.nc-dtb-fav-btn').forEach(el => el.remove());
    let btn = root.querySelector('[data-nc-w2-fav-star]');
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'nc-w2-fav-star' + (favOpen ? ' is-active' : '');
      btn.dataset.ncW2FavStar = '1';
      btn.title = 'Favorite Drawing Tools';
      btn.setAttribute('aria-label', 'Favorite Drawing Tools');
      btn.setAttribute('aria-pressed', String(favOpen));
      btn.innerHTML = favOpen ? STAR_FILLED : STAR_OUTLINE;
      btn.style.pointerEvents = 'auto';
    }
    mountZoom(root);
    starBtnEl = btn;
    // Pin as the sole big button at the bottom of the left drawing rail (beside the [N] logo).
    if (root.lastElementChild !== btn) root.appendChild(btn);
    mountFavBar();
    renderFavBar();
  }

  const positionHandles = new WeakSet();
  const positionGrips = new WeakSet();
  const tickRound = (v,t) => t>0 ? Number((Math.round(v/t)*t).toFixed(10)) : v;
  function positionPoints(entry, end, proj, pane, dir, tick) {
    const x=proj.xOf(entry.time), y=proj.yOf(entry.price,pane);
    if (!Number.isFinite(x)||!Number.isFinite(y)) return null;
    const dx=end ? proj.xOf(end.time)-x : 0;
    const dy=end ? Math.abs(proj.yOf(end.price,pane)-y) : 0;
    const right=dx>=12 ? x+dx : x+Math.max(100,Math.min(200,(proj.width||900)*0.25));
    const price=tickRound(entry.price,tick);
    const offset=Math.max(tick,Math.abs(tickRound(proj.pxToPoint(x,y+(dy>=6?dy:76),pane).price-entry.price,tick)));
    const time=proj.pxToPoint(right,y,pane).time;
    if(!Number.isFinite(time)||time<=entry.time||!Number.isFinite(offset))return null;
    const sign=dir==='short'?-1:1;
    return [{time:entry.time,price},{time,price:tickRound(price-sign*offset,tick)},{time,price:tickRound(price+sign*offset,tick)}];
  }

  function wirePosition(d,chart) {
    if(d?.type!=='position'||!d.handlePoints||positionHandles.has(d))return;
    positionHandles.add(d);
    const handles=d.handlePoints,drag=d.dragHandle;
    // Keep Vela's three serialized anchors. Width is a fourth, virtual grip.
    d.handlePoints=function(proj) {
      const pts=handles.call(this,proj);
      if(pts.length!==3)return pts;
      const [[x,ey],[sx,sy],[tx,ty]]=pts;
      const grips=[[x,ey],[x,sy],[x,ty],[Math.max(sx,tx),ey]];
      positionGrips.add(grips);
      return grips;
    };
    d.dragHandle=function(index,point) {
      const [entry,stop,target]=this.anchors;
      if(!target)return drag.call(this,index,point);
      const tick=Number(chart.symbolFacts?.()?.mintick)||1e-8;
      const price=tickRound(point.price,tick);
      const sign=target.price>=entry.price ? 1 : -1;
      if(index===3){
        if(point.time>entry.time)stop.time=target.time=point.time;
      }else if(index===0){
        if(point.time<Math.max(target.time,stop.time))entry.time=point.time;
        const lo=Math.min(stop.price,target.price)+tick, hi=Math.max(stop.price,target.price)-tick;
        if(lo<=hi)entry.price=tickRound(Math.max(lo,Math.min(hi,price)),tick);
      }else {
        const side=index===1?-sign:sign;
        this.anchors[index].price=tickRound(entry.price+side*Math.max(tick,(price-entry.price)*side),tick);
      }
    };
  }

  function installPositions(ud,chart) {
    if(!ud)return;
    const bind=()=>{for(const drawing of ud.drawings||[])wirePosition(drawing,chart);};
    bind();
    if(ud.syncDrawings){
      const sync=ud.syncDrawings;
      ud.syncDrawings=function(...args){const out=sync.apply(this,args);bind();return out;};
    }
    if(ud.popup?.open){
      const open=ud.popup.open;
      ud.popup.open=function(list,bounds,...rest){
        // Reserve the labels above and below the zones for the floating toolbar.
        if(list.length===1&&list[0].type==='position'&&bounds)
          bounds={...bounds,y:bounds.y-31,h:bounds.h+62};
        return open.call(this,list,bounds,...rest);
      };
    }
    const interaction=ud.interaction;
    if(!interaction?.down || !interaction.up || !interaction.finalize)return;
    const {down,up,ghost}=interaction;
    let placement;
    interaction.down=function(...args){
      const dir=pendingPosDir;
      const result=down.apply(this,args);
      const draft=this.state?.draft;
      placement=null;
      if(dir&&draft?.type==='position'&&draft.anchors.length===1){
        const tick=Number(chart.symbolFacts?.()?.mintick)||1e-8;
        placement={draft,dir,tick};
      }
      return result;
    };
    const points=state=>positionPoints(state.draft.anchors[0],state.cursor,interaction.deps.projector(),state.draft.paneId,placement.dir,placement.tick);
    if(ghost)interaction.ghost=function(){
      const g=ghost.call(this);
      if(g&&placement&&this.state?.draft===placement.draft){
        const anchors=points(this.state);
        if(anchors)g.anchors=anchors;
      }
      return g;
    };
    interaction.up=function(...args){
      if(!placement||this.state?.draft!==placement.draft)return up.apply(this,args);
      const anchors=points(this.state), {draft}=placement;
      placement=null;
      if(!anchors)return up.apply(this,args);
      // Commit the final direction before create/history/sync receive the doc.
      draft.onPlaced=()=>{draft.anchors=anchors;};
      return this.finalize();
    };
  }

  // TradingView price-axis (TP green / Entry slate / SL red) & time-axis (blue) highlight chips
  // drawn directly onto the Retina chrome canvas when a position drawing is hovered, selected, dragged, or placed.
  function formatAxisTimeChip(ms, tf) {
    if (!Number.isFinite(ms)) return '';
    try {
      const d = new Date(ms);
      const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const mons = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const datePart = `${days[d.getUTCDay()]} ${String(d.getUTCDate()).padStart(2, '0')} ${mons[d.getUTCMonth()]} '${String(d.getUTCFullYear()).slice(-2)}`;
      if (['D', 'W', 'M', '1D', '1W', '1M'].includes(String(tf || '').toUpperCase())) return datePart;
      return `${datePart} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
    } catch { return ''; }
  }

  function findActivePositions(ud) {
    if (!ud) return [];
    const st = ud.interaction?.state;
    const list = [];
    const seen = new Set();
    const consider = d => {
      if (!d || d.type !== 'position' || d.visible === false || seen.has(d)) return;
      const isSelected = Boolean(
        ud.selectedIds?.has?.(d.id) ||
        (Array.isArray(ud.selectedIds) && ud.selectedIds.includes(d.id)) ||
        d.selected
      );
      const isHovered = d.id != null && ud.hoveredId === d.id;
      const isDraggingThis = Boolean(
        (d.id != null && ud.interaction?.activeDragId?.() === d.id) ||
        ((st?.kind === 'pressed' || st?.kind === 'handle' || st?.kind === 'dragging') &&
          (st?.id === d.id || st?.drawing?.id === d.id || st?.drawing === d))
      );
      const isPlacingThis = Boolean(
        d === ud.externalGhost ||
        st?.draft === d ||
        (ud.interaction?.isPlacing?.() && (!d.id || (Array.isArray(ud.drawings) && !ud.drawings.includes(d))))
      );
      if (isSelected || isHovered || isDraggingThis || isPlacingThis) {
        seen.add(d);
        list.push(d);
      }
    };
    if (Array.isArray(ud.drawings)) {
      for (const d of ud.drawings) consider(d);
    }
    if (ud.externalGhost) consider(ud.externalGhost);
    if (st?.draft) consider(st.draft);
    return list;
  }

  function paintPositionAxisHighlights(ctx, chart, r, coords, theme) {
    const ud = r?.userDrawings;
    if (!ctx || !ud || !coords?.width) return;
    const active = findActivePositions(ud);
    if (!active.length) return;
    const d = active[active.length - 1];
    const proj = ud.deps?.projector?.();
    if (!proj) return;
    const layout = typeof d.layout === 'function' ? d.layout(proj) : null;
    const mintick = chart?.symbolFacts?.()?.mintick;
    const m = computePositionMetrics(d, mintick);
    if (!layout || !m) return;

    const dpr = coords.dpr || (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
    const snap = v => Math.round(v * dpr) / dpr;
    const fontFamily = theme?.fontFamily || "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, sans-serif";
    const plotW = Math.round(coords.width);
    const axisW = Math.max(48, Math.round(r.rightAxisW || 68));
    const pane = r.scene?.panes?.get?.(d.paneId || 'price') || r.scene?.panes?.get?.('price');
    const paneTop = pane?.bounds?.top ?? 0;
    const paneH = pane?.bounds?.height ?? coords.dataHeight ?? coords.height ?? 0;
    const timeAxisY = Number.isFinite(coords.dataHeight) ? coords.dataHeight : (Number.isFinite(coords.height) ? coords.height : paneTop + paneH);
    const profitBase = d.profitColor && !/^#?(26a69a|2bb693|10b981|0ecb81)$/i.test(d.profitColor) ? d.profitColor : TV_GREEN;
    const lossBase = d.lossColor && !/^#?(ef5350|e11d48|dc2626|f6465d)$/i.test(d.lossColor) ? d.lossColor : TV_RED;

    const chipH = 18;
    const minY = paneTop + chipH / 2 + 1;
    const maxY = paneTop + Math.max(chipH, paneH) - chipH / 2 - 1;
    const clampAxisY = y => Math.max(minY, Math.min(maxY, y));
    // Keep Entry chip anchored cleanly; nudge TP / SL outward slightly if colliding (< 18px apart).
    let ey = clampAxisY(layout.ey);
    let ty = clampAxisY(layout.ty);
    let sy = clampAxisY(layout.sy);
    if (Math.abs(ty - ey) < chipH) ty = clampAxisY(ty <= ey ? ey - chipH : ey + chipH);
    if (Math.abs(sy - ey) < chipH) sy = clampAxisY(sy >= ey ? ey + chipH : ey - chipH);

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = `600 11px ${fontFamily}`;
    ctx.textBaseline = 'middle';

    // Right price-axis chips: TP (green), Entry (slate), SL (red).
    const chips = [
      { y: ty, text: fmtNum(m.target, m.dec), bg: profitBase },
      { y: ey, text: fmtNum(m.entry, m.dec), bg: '#5d606b' },
      { y: sy, text: fmtNum(m.stop, m.dec), bg: lossBase },
    ];
    for (const ch of chips) {
      if (!Number.isFinite(ch.y)) continue;
      const bw = Math.max(axisW - 2, Math.ceil(ctx.measureText(ch.text).width) + 10);
      const bx = snap(plotW);
      const by = snap(ch.y - chipH / 2);
      ctx.fillStyle = ch.bg;
      roundRectPath(ctx, bx, by, Math.min(axisW, bw), chipH, 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.fillText(ch.text, snap(bx + 6), snap(by + chipH / 2 + 0.5));
    }

    // Bottom time-axis highlight chips (TradingView #2962ff blue).
    const anchors = typeof d.resolved === 'function' ? d.resolved() : null;
    if (Array.isArray(anchors) && anchors.length >= 2) {
      const t1 = Math.min(anchors[0].time, anchors[1].time);
      const t2 = Math.max(anchors[0].time, anchors[1].time);
      const x1 = Math.min(layout.x1, layout.x2);
      const x2 = Math.max(layout.x1, layout.x2);
      const tf = chart?.market?.timeframe;
      const drawTimeChip = (ms, centerX) => {
        if (!Number.isFinite(centerX) || centerX < -20 || centerX > plotW + 20) return;
        const txt = formatAxisTimeChip(ms, tf);
        if (!txt) return;
        const tw = Math.ceil(ctx.measureText(txt).width) + 14;
        const bx = snap(Math.max(2, Math.min(plotW - tw - 2, centerX - tw / 2)));
        const by = snap(timeAxisY + 2);
        ctx.fillStyle = '#2962ff';
        roundRectPath(ctx, bx, by, tw, 18, 3);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.fillText(txt, snap(bx + tw / 2), snap(by + 9.5));
      };
      drawTimeChip(t1, x1);
      if (Math.abs(x2 - x1) >= 120) drawTimeChip(t2, x2);
    }
    ctx.restore();
  }

  function installPositionAxisHook(chart, r) {
    if (!r?.chrome?.render || r.chrome.__ncW2PosAxisHooked) return;
    r.chrome.__ncW2PosAxisHooked = true;
    const origChromeRender = r.chrome.render.bind(r.chrome);
    r.chrome.render = (scene, coords, theme, surface, ...rest) => {
      const out = origChromeRender(scene, coords, theme, surface, ...rest);
      try { paintPositionAxisHighlights(r.chrome.ctx, chart, r, coords, theme); } catch {}
      return out;
    };
    const ud = r.userDrawings;
    if (ud && typeof ud.render === 'function' && !ud.__ncW2PosAxisUdHooked) {
      ud.__ncW2PosAxisUdHooked = true;
      const origUdRender = ud.render.bind(ud);
      let lastSig = '';
      ud.render = (...args) => {
        const out = origUdRender(...args);
        const active = findActivePositions(ud);
        const d = active[active.length - 1];
        const sig = d
          ? `${d.id || 'draft'}|${(typeof d.prices === 'function' ? JSON.stringify(d.prices()) : '')}|${d.anchors?.[0]?.time || 0}|${d.anchors?.[1]?.time || 0}`
          : '';
        if (sig !== lastSig) {
          lastSig = sig;
          r.scheduler?.invalidate?.(2);
        }
        return out;
      };
    }
  }

  function attachChart(chart) {
    if (!chart || wrappedCharts.has(chart)) return;
    wrappedCharts.add(chart);
    const r = chart.renderer?.renderer || chart.renderer;
    const ud = r?.userDrawings;
    installPositions(ud, chart);
    installPositionAxisHook(chart, r);
    if (ud?.painter && !wrappedPainters.has(ud.painter)) {
      wrappedPainters.add(ud.painter);
      const paintHandles = ud.painter.paintHandles;
      if (paintHandles) ud.painter.paintHandles = function(ctx, points) {
        if (!positionGrips.has(points)) return paintHandles.apply(this,arguments);
        ctx.save();
        ctx.setLineDash([]);
        ctx.lineWidth=1.5;
        ctx.strokeStyle='#2962ff';
        ctx.fillStyle=r.theme?.background || '#ffffff';
        points.forEach(([x,y],i)=>{
          ctx.beginPath();
          if(i===0 || i===3) ctx.arc(x,y,4.25,0,2*Math.PI);
          else ctx.rect(x-4,y-4,8,8);
          ctx.fill();
          ctx.stroke();
        });
        ctx.restore();
      };
      if (typeof ud.painter.paintPosition === 'function') {
        ud.painter.paintPosition = function(ctx, drawing, proj, theme) {
          return tvPaintPosition(ctx, drawing, proj, theme, chart);
        };
      }
      if (typeof ud.painter.paintFixedRangeVp === 'function') {
        const origPaintFrvp = ud.painter.paintFixedRangeVp.bind(ud.painter);
        ud.painter.paintFixedRangeVp = function(ctx, drawing, proj, theme) {
          ensureFrvpPatch(drawing);
          return origPaintFrvp(ctx, drawing, proj, theme);
        };
      }
    }
    if (Array.isArray(ud?.drawings)) {
      for (const d of ud.drawings) ensureFrvpPatch(d);
    }
    if (ud?.externalGhost) ensureFrvpPatch(ud.externalGhost);
    if (typeof chart.on === 'function') {
      chart.on('drawing:created', ev => {
        // Vela emits { id } — resolve the live drawing object before mutating/patching.
        const id = ev?.id || ev?.drawing?.id;
        const d = ev?.drawing || (Array.isArray(ud?.drawings) ? ud.drawings.find(x => x.id === id) : null) || ev;
        ensureFrvpPatch(d);
        wirePosition(d,chart);
        if (d?.type === 'position' && pendingPosDir) {
          applyDirectionToDrawing(d, pendingPosDir);
          try { ud?.render?.(); } catch {}
        }
        const stayOn = Boolean(chart.drawings?.getStayMode?.());
        if (!stayOn) {
          pendingPosDir = null;
          activePosToolAlias = null;
          // Auto-deselect tool after placement (TradingView parity) so the blue highlight clears immediately.
          const clearTool = () => {
            if (!chart.drawings?.getStayMode?.()) {
              try { chart.drawings?.setTool?.(null); } catch {}
            }
            renderFavBar();
          };
          if (typeof queueMicrotask === 'function') queueMicrotask(clearTool);
          else setTimeout(clearTool, 0);
        }
        renderFavBar();
      });
      chart.on('market:changed', () => {
        const ws=window.__ncActiveWorkspace;
        if (ws?.active?.chart!==chart) return;
        cancelZoom?.();
        mountZoom(ws.drawToolbar?.root);
      });
      chart.on('drawing:tool', () => renderFavBar());
      chart.on('drawing:stay', () => renderFavBar());
      chart.on('drawing:replaced', () => {
        if (Array.isArray(ud?.drawings)) {
          for (const d of ud.drawings) ensureFrvpPatch(d);
        }
      });
    }
    if (ud?.setTool) {
      const origSetTool = ud.setTool.bind(ud);
      ud.setTool = t => {
        if (t !== 'position') { pendingPosDir = null; activePosToolAlias = null; }
        const out = origSetTool(t);
        renderFavBar();
        return out;
      };
    }
  }

  function attachWorkspace(ws) {
    if (!ws || wrappedWorkspaces.has(ws)) return;
    wrappedWorkspaces.add(ws);
    for (const cell of ws.cells?.() || []) attachChart(cell.chart);
    ws.on?.('cell:created', ({ id } = {}) => {
      const cell = ws.cell?.(id);
      if (cell?.chart) attachChart(cell.chart);
    });
    ws.on?.('cell:active', () => {
      cancelZoom?.();
      mountZoom(ws.drawToolbar?.root);
    });
    ws.on?.('layout:changed', () => {
      for (const cell of ws.cells?.() || []) attachChart(cell.chart);
      if (ws.drawToolbar) mountStarButton(ws.drawToolbar);
    });

    const tb = ws.drawToolbar;
    if (tb && typeof tb.setDefinition === 'function') {
      const origSetDef = tb.setDefinition.bind(tb);
      const origOnArm = tb.onArm;
      const origOnFav = tb.onToggleFavorite;
      const origRebuild = tb.rebuild?.bind(tb);

      if (typeof origOnArm === 'function') {
        tb.onArm = type => {
          cancelZoom?.();
          if (type === 'longposition' || type === 'shortposition') {
            pendingPosDir = type === 'shortposition' ? 'short' : 'long';
            activePosToolAlias = type;
            const out = origOnArm.call(tb, 'position');
            renderFavBar();
            return out;
          }
          pendingPosDir = null;
          activePosToolAlias = null;
          const out = origOnArm.call(tb, type);
          renderFavBar();
          return out;
        };
      }
      if (typeof origOnFav === 'function') {
        tb.onToggleFavorite = (type, on) => {
          const list = currentFavList();
          const next = on ? [...new Set([...list, type])] : list.filter(x => x !== type);
          saveFavList(next);
          const out = type === 'longposition' || type === 'shortposition'
            ? (tb.favorites?.[on ? 'add' : 'delete']?.(type), tb.closeFlyout?.(), undefined)
            : origOnFav.call(tb, type, on);
          renderFavBar();
          return out;
        };
      }
      tb.setDefinition = def => {
        const organized = organizeToolbarDefinition(def);
        const out = origSetDef(organized);
        try {
          if (tb.lastUsed && !tb.lastUsed.get('tv-forecast')) tb.lastUsed.set('tv-forecast', 'longposition');
        } catch {}
        mountStarButton(tb);
        return out;
      };
      if (origRebuild) {
        tb.rebuild = () => {
          cancelZoom?.();
          const out = origRebuild();
          mountStarButton(tb);
          return out;
        };
      }
      if (tb.def) {
        tb.setDefinition(tb.def);
      } else {
        mountStarButton(tb);
      }
    }
  }

  function scan() {
    ensureStyles();
    bindUnifiedFavToggles();
    syncFavControls();
    const ws = window.__ncActiveWorkspace;
    if (!ws) return;
    attachWorkspace(ws);
    for (const cell of ws.cells?.() || []) attachChart(cell.chart);
    if (ws.drawToolbar) mountStarButton(ws.drawToolbar);
  }

  for (const ev of ['noobchart:workspace-mounted', 'noobchart:tabs-changed', 'DOMContentLoaded']) {
    window.addEventListener(ev, () => setTimeout(scan, 0));
  }
  scan();
  setTimeout(scan, 400);
  setTimeout(scan, 1400);

  // Expose testable helpers
  window.__ncTvToolsApi = {
    zoomArea, zoomBack, positionPoints, wirePosition, positionOutcome,
    organizeToolbarDefinition,
    computePositionMetrics,
    tvPaintPosition,
    paintPositionAxisHighlights,
    formatAxisTimeChip,
    applyDirectionToDrawing,
    applyFrvpActivityVolume,
    ensureFrvpPatch,
    setFavOpen,
    toggleFavBar,
    isFavOpen: () => favOpen,
    syncFavControls,
    getPendingPosDir: () => pendingPosDir,
    scan,
  };
})();
