(function () {
  if (window.__ncSymbolIcons) return;

  const uriCache = new Map();
  let idSeq = 0;

  // Encode an SVG string safely for CSS url("...") data URIs without ID collisions.
  function svgToDataUri(inner, bgDefs, square) {
    const id = 'nc' + (++idSeq).toString(36);
    const body = inner.replaceAll('__ID__', id);
    const defs = bgDefs ? '<defs>' + bgDefs.replaceAll('__ID__', id) + '</defs>' : '';
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32">' +
      defs +
      body +
      '</svg>';
    const encoded = encodeURIComponent(svg)
      .replaceAll('(', '%28')
      .replaceAll(')', '%29')
      .replaceAll("'", '%27');
    return { uri: 'data:image/svg+xml;charset=utf-8,' + encoded, square: Boolean(square) };
  }

  function disc(fill, content, stroke) {
    const ring = stroke
      ? '<circle cx="16" cy="16" r="15.25" fill="none" stroke="' + stroke + '" stroke-width="1.1"/>'
      : '';
    return '<circle cx="16" cy="16" r="15.5" fill="' + fill + '"/>' + content + ring;
  }

  function labelText(txt, color, size, y, weight) {
    const w = weight || 800;
    const yy = y || (size >= 14 ? 21 : size >= 11 ? 20 : 19.5);
    return (
      '<text x="16" y="' + yy + '" text-anchor="middle" fill="' + color +
      '" font-family="-apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif" font-size="' +
      size + '" font-weight="' + w + '" letter-spacing="-0.03em">' + txt + '</text>'
    );
  }

  // ---- ISO 3166-1 Country / Currency Flags (0..32 square space, clipped to circle) ----
  const STARS_EU = (() => {
    let s = '';
    for (let i = 0; i < 12; i++) {
      const a = (i * 30 - 90) * Math.PI / 180;
      const x = (16 + Math.cos(a) * 9.2).toFixed(2);
      const y = (16 + Math.sin(a) * 9.2).toFixed(2);
      s += '<circle cx="' + x + '" cy="' + y + '" r="1.4" fill="#FFCC00"/>';
    }
    return s;
  })();

  const US_STRIPES = (() => {
    let s = '';
    for (let i = 0; i < 13; i++) {
      s += '<rect x="0" y="' + (i * 32 / 13).toFixed(2) + '" width="32" height="' + (32 / 13 + 0.15).toFixed(2) +
        '" fill="' + (i % 2 === 0 ? '#B22234' : '#FFFFFF') + '"/>';
    }
    return s + '<rect x="0" y="0" width="16" height="17.3" fill="#3C3B6E"/>' +
      '<g fill="#FFFFFF">' +
      '<circle cx="3.2" cy="3.2" r="1"/><circle cx="8" cy="3.2" r="1"/><circle cx="12.8" cy="3.2" r="1"/>' +
      '<circle cx="5.6" cy="6.6" r="1"/><circle cx="10.4" cy="6.6" r="1"/>' +
      '<circle cx="3.2" cy="10" r="1"/><circle cx="8" cy="10" r="1"/><circle cx="12.8" cy="10" r="1"/>' +
      '<circle cx="5.6" cy="13.4" r="1"/><circle cx="10.4" cy="13.4" r="1"/>' +
      '</g>';
  })();

  const UNION_JACK =
    '<rect width="32" height="32" fill="#012169"/>' +
    '<path d="M0 0L32 32M32 0L0 32" stroke="#FFFFFF" stroke-width="6.2"/>' +
    '<path d="M0 0L32 32M32 0L0 32" stroke="#C8102E" stroke-width="3.4"/>' +
    '<path d="M16 0V32M0 16H32" stroke="#FFFFFF" stroke-width="9"/>' +
    '<path d="M16 0V32M0 16H32" stroke="#C8102E" stroke-width="5.4"/>';

  const FLAG_ART = {
    EU: '<rect width="32" height="32" fill="#003399"/>' + STARS_EU,
    US: US_STRIPES,
    GB: UNION_JACK,
    UK: UNION_JACK,
    JP: '<rect width="32" height="32" fill="#FFFFFF"/><circle cx="16" cy="16" r="8.2" fill="#BC002D"/>',
    AU:
      '<rect width="32" height="32" fill="#00008B"/>' +
      '<g transform="scale(0.54)">' + UNION_JACK + '</g>' +
      '<circle cx="8.6" cy="24" r="2.3" fill="#FFFFFF"/>' +
      '<circle cx="24" cy="9" r="1.4" fill="#FFFFFF"/><circle cx="26.5" cy="15.5" r="1.4" fill="#FFFFFF"/>' +
      '<circle cx="21.5" cy="16.5" r="1.3" fill="#FFFFFF"/><circle cx="24" cy="23.5" r="1.5" fill="#FFFFFF"/>',
    NZ:
      '<rect width="32" height="32" fill="#00247D"/>' +
      '<g transform="scale(0.54)">' + UNION_JACK + '</g>' +
      '<g fill="#CC142B" stroke="#FFFFFF" stroke-width="0.9">' +
      '<circle cx="24" cy="8.8" r="1.8"/><circle cx="27" cy="15.2" r="1.7"/>' +
      '<circle cx="21" cy="15.8" r="1.6"/><circle cx="24" cy="23.6" r="1.9"/></g>',
    CA:
      '<rect width="32" height="32" fill="#FFFFFF"/>' +
      '<rect x="0" y="0" width="8.5" height="32" fill="#FF0000"/>' +
      '<rect x="23.5" y="0" width="8.5" height="32" fill="#FF0000"/>' +
      '<path d="M16 7.5l1.3 4.2 2.4-1.2-.8 3.2 3.1-.7-.9 2.2 1.8.8-3.6 2.8.5 1.7-3.1-.5v4.3h-1.4V20l-3.1.5.5-1.7-3.6-2.8 1.8-.8-.9-2.2 3.1.7-.8-3.2 2.4 1.2z" fill="#FF0000"/>',
    CH:
      '<rect width="32" height="32" fill="#DA291C"/>' +
      '<rect x="13.2" y="7" width="5.6" height="18" rx="0.5" fill="#FFFFFF"/>' +
      '<rect x="7" y="13.2" width="18" height="5.6" rx="0.5" fill="#FFFFFF"/>',
    IN:
      '<rect width="32" height="10.7" fill="#FF9933"/>' +
      '<rect y="10.7" width="32" height="10.6" fill="#FFFFFF"/>' +
      '<rect y="21.3" width="32" height="10.7" fill="#138808"/>' +
      '<circle cx="16" cy="16" r="4.1" fill="none" stroke="#000080" stroke-width="1.2"/>' +
      '<circle cx="16" cy="16" r="1.1" fill="#000080"/>',
    CN:
      '<rect width="32" height="32" fill="#DE2910"/>' +
      '<path d="M9.5 6.8l1.2 3.6h3.8l-3.1 2.2 1.2 3.6-3.1-2.2-3.1 2.2 1.2-3.6-3.1-2.2h3.8z" fill="#FFDE00"/>' +
      '<circle cx="17.5" cy="7.5" r="1.2" fill="#FFDE00"/><circle cx="20" cy="11.5" r="1.2" fill="#FFDE00"/>' +
      '<circle cx="19.8" cy="16.2" r="1.2" fill="#FFDE00"/><circle cx="17" cy="19.7" r="1.2" fill="#FFDE00"/>',
    HK:
      '<rect width="32" height="32" fill="#DE2910"/>' +
      '<g transform="translate(16 16)" fill="#FFFFFF">' +
      '<ellipse cx="0" cy="-5.2" rx="2.4" ry="4.5" transform="rotate(0)"/>' +
      '<ellipse cx="0" cy="-5.2" rx="2.4" ry="4.5" transform="rotate(72)"/>' +
      '<ellipse cx="0" cy="-5.2" rx="2.4" ry="4.5" transform="rotate(144)"/>' +
      '<ellipse cx="0" cy="-5.2" rx="2.4" ry="4.5" transform="rotate(216)"/>' +
      '<ellipse cx="0" cy="-5.2" rx="2.4" ry="4.5" transform="rotate(288)"/>' +
      '<circle r="1.5" fill="#DE2910"/></g>',
    DE:
      '<rect width="32" height="10.7" fill="#111111"/>' +
      '<rect y="10.7" width="32" height="10.6" fill="#DD0000"/>' +
      '<rect y="21.3" width="32" height="10.7" fill="#FFCE00"/>',
    FR:
      '<rect width="10.7" height="32" fill="#002395"/>' +
      '<rect x="10.7" width="10.6" height="32" fill="#FFFFFF"/>' +
      '<rect x="21.3" width="10.7" height="32" fill="#ED2939"/>',
    NL:
      '<rect width="32" height="10.7" fill="#AE1C28"/>' +
      '<rect y="10.7" width="32" height="10.6" fill="#FFFFFF"/>' +
      '<rect y="21.3" width="32" height="10.7" fill="#21468B"/>',
    ES:
      '<rect width="32" height="8" fill="#AA151B"/>' +
      '<rect y="8" width="32" height="16" fill="#F1BF00"/>' +
      '<rect y="24" width="32" height="8" fill="#AA151B"/>',
    IT:
      '<rect width="10.7" height="32" fill="#009246"/>' +
      '<rect x="10.7" width="10.6" height="32" fill="#FFFFFF"/>' +
      '<rect x="21.3" width="10.7" height="32" fill="#CE2B37"/>',
    MX:
      '<rect width="10.7" height="32" fill="#006847"/>' +
      '<rect x="10.7" width="10.6" height="32" fill="#FFFFFF"/>' +
      '<rect x="21.3" width="10.7" height="32" fill="#CE1126"/>' +
      '<circle cx="16" cy="16" r="2.8" fill="#8B5A2B"/>',
    ZA:
      '<rect width="32" height="16" fill="#E03C31"/>' +
      '<rect y="16" width="32" height="16" fill="#001489"/>' +
      '<path d="M0 0L14.5 16L0 32" fill="none" stroke="#FFFFFF" stroke-width="8"/>' +
      '<path d="M14.5 16H32" stroke="#FFFFFF" stroke-width="8"/>' +
      '<path d="M0 0L14.5 16L0 32M14.5 16H32" fill="none" stroke="#007749" stroke-width="5.2"/>' +
      '<polygon points="0,4.5 10.2,16 0,27.5" fill="#FFB612"/>' +
      '<polygon points="0,7.5 7.4,16 0,24.5" fill="#000000"/>',
    TR:
      '<rect width="32" height="32" fill="#E30A17"/>' +
      '<circle cx="14.2" cy="16" r="7.5" fill="#FFFFFF"/>' +
      '<circle cx="16.4" cy="16" r="6" fill="#E30A17"/>' +
      '<path d="M22 12.6l1 2.7h2.8l-2.2 1.6.9 2.7-2.5-1.7-2.4 1.7.8-2.7-2.2-1.6h2.8z" fill="#FFFFFF"/>',
    SE:
      '<rect width="32" height="32" fill="#006AA7"/>' +
      '<rect x="10.5" width="5.2" height="32" fill="#FECC00"/>' +
      '<rect y="13.4" width="32" height="5.2" fill="#FECC00"/>',
    NO:
      '<rect width="32" height="32" fill="#BA0C2F"/>' +
      '<rect x="9.5" width="7.2" height="32" fill="#FFFFFF"/>' +
      '<rect y="12.4" width="32" height="7.2" fill="#FFFFFF"/>' +
      '<rect x="11.2" width="3.8" height="32" fill="#00205B"/>' +
      '<rect y="14.1" width="32" height="3.8" fill="#00205B"/>',
    DK:
      '<rect width="32" height="32" fill="#C60C30"/>' +
      '<rect x="10.5" width="4.8" height="32" fill="#FFFFFF"/>' +
      '<rect y="13.6" width="32" height="4.8" fill="#FFFFFF"/>',
    KR:
      '<rect width="32" height="32" fill="#FFFFFF"/>' +
      '<path d="M16 9a7 7 0 0 1 0 14a3.5 3.5 0 0 1 0-7a3.5 3.5 0 0 0 0-7z" fill="#CD2E3A"/>' +
      '<path d="M16 9a3.5 3.5 0 0 0 0 7a3.5 3.5 0 0 1 0 7a7 7 0 0 1 0-14z" fill="#0047A0"/>' +
      '<g stroke="#111111" stroke-width="1.5" stroke-linecap="round">' +
      '<path d="M5.5 10.5l3.5-3.5M23 7l3.5 3.5M5.5 21.5l3.5 3.5M23 25l3.5-3.5"/></g>',
    IL:
      '<rect width="32" height="32" fill="#FFFFFF"/>' +
      '<rect y="4.5" width="32" height="4" fill="#0038B8"/>' +
      '<rect y="23.5" width="32" height="4" fill="#0038B8"/>' +
      '<polygon points="16,10.5 20.8,18.8 11.2,18.8" fill="none" stroke="#0038B8" stroke-width="1.3"/>' +
      '<polygon points="16,21.5 20.8,13.2 11.2,13.2" fill="none" stroke="#0038B8" stroke-width="1.3"/>',
    HU:
      '<rect width="32" height="10.7" fill="#CD2A3E"/>' +
      '<rect y="10.7" width="32" height="10.6" fill="#FFFFFF"/>' +
      '<rect y="21.3" width="32" height="10.7" fill="#436F4D"/>',
    PL:
      '<rect width="32" height="16" fill="#FFFFFF"/>' +
      '<rect y="16" width="32" height="16" fill="#DC143C"/>',
    TW:
      '<rect width="32" height="32" fill="#FE0000"/>' +
      '<rect width="17" height="17" fill="#000095"/>' +
      '<circle cx="8.5" cy="8.5" r="4.1" fill="#FFFFFF"/>' +
      '<circle cx="8.5" cy="8.5" r="3" fill="none" stroke="#000095" stroke-width="0.6"/>',
    CL:
      '<rect width="32" height="16" fill="#FFFFFF"/>' +
      '<rect y="16" width="32" height="16" fill="#D52B1E"/>' +
      '<rect width="15" height="16" fill="#0039A6"/>' +
      '<path d="M7.5 4.2l1.2 3.3h3.4l-2.8 2 1.1 3.3-2.9-2-2.9 2 1.1-3.3-2.8-2h3.4z" fill="#FFFFFF"/>',
    CO:
      '<rect width="32" height="16" fill="#FCD116"/>' +
      '<rect y="16" width="32" height="8" fill="#003893"/>' +
      '<rect y="24" width="32" height="8" fill="#CE1126"/>',
    SG:
      '<rect width="32" height="16" fill="#EF3340"/>' +
      '<rect y="16" width="32" height="16" fill="#FFFFFF"/>' +
      '<circle cx="10.5" cy="8.5" r="4.6" fill="#FFFFFF"/>' +
      '<circle cx="12.2" cy="8.5" r="3.9" fill="#EF3340"/>',
    BR:
      '<rect width="32" height="32" fill="#009B3A"/>' +
      '<polygon points="16,4.5 28.5,16 16,27.5 3.5,16" fill="#FEDF00"/>' +
      '<circle cx="16" cy="16" r="5.6" fill="#002776"/>',
    TH:
      '<rect width="32" height="32" fill="#A51931"/>' +
      '<rect y="5.5" width="32" height="21" fill="#F4F5F8"/>' +
      '<rect y="10.8" width="32" height="10.4" fill="#2D2A4A"/>',
    ID:
      '<rect width="32" height="16" fill="#CE1126"/>' +
      '<rect y="16" width="32" height="16" fill="#FFFFFF"/>',
    AE:
      '<rect x="8.5" width="23.5" height="10.7" fill="#00732F"/>' +
      '<rect x="8.5" y="10.7" width="23.5" height="10.6" fill="#FFFFFF"/>' +
      '<rect x="8.5" y="21.3" width="23.5" height="10.7" fill="#000000"/>' +
      '<rect width="9" height="32" fill="#FF0000"/>',
    SA:
      '<rect width="32" height="32" fill="#006C35"/>' +
      '<rect x="8" y="19" width="16" height="2" rx="1" fill="#FFFFFF"/>' +
      '<path d="M9 14.5h14M11 11.5h10" stroke="#FFFFFF" stroke-width="1.6" stroke-linecap="round"/>',
    AR:
      '<rect width="32" height="10.7" fill="#74ACDF"/>' +
      '<rect y="10.7" width="32" height="10.6" fill="#FFFFFF"/>' +
      '<rect y="21.3" width="32" height="10.7" fill="#74ACDF"/>' +
      '<circle cx="16" cy="16" r="3.4" fill="#F6B40E"/>',
    RU:
      '<rect width="32" height="10.7" fill="#FFFFFF"/>' +
      '<rect y="10.7" width="32" height="10.6" fill="#0039A6"/>' +
      '<rect y="21.3" width="32" height="10.7" fill="#D52B1E"/>',
  };

  const CCY_TO_FLAG = {
    EUR: 'EU', USD: 'US', GBP: 'GB', JPY: 'JP', AUD: 'AU', CAD: 'CA', CHF: 'CH', NZD: 'NZ',
    INR: 'IN', CNH: 'CN', CNY: 'CN', HKD: 'HK', MXN: 'MX', ZAR: 'ZA', TRY: 'TR', SEK: 'SE',
    NOK: 'NO', DKK: 'DK', KRW: 'KR', ILS: 'IL', HUF: 'HU', PLN: 'PL', POL: 'PL', TWD: 'TW',
    CLP: 'CL', COP: 'CO', SGD: 'SG', BRL: 'BR', THB: 'TH', IDR: 'ID', AED: 'AE', SAR: 'SA',
    ARS: 'AR', RUB: 'RU',
  };

  function makeDualFlag(baseCode, quoteCode) {
    const bArt = FLAG_ART[CCY_TO_FLAG[baseCode]] || FLAG_ART.US;
    const qArt = FLAG_ART[CCY_TO_FLAG[quoteCode]] || FLAG_ART.US;
    // Quote flag upper-right behind, base flag lower-left in front with crisp white separator ring.
    const defs =
      '<clipPath id="__ID__q"><circle cx="20.8" cy="11.2" r="10"/></clipPath>' +
      '<clipPath id="__ID__b"><circle cx="11.2" cy="20.8" r="10"/></clipPath>';
    const inner =
      '<g clip-path="url(#__ID__q)"><g transform="translate(10.8 1.2) scale(0.625)">' + qArt + '</g></g>' +
      '<circle cx="20.8" cy="11.2" r="10.1" fill="none" stroke="rgba(15,23,42,0.18)" stroke-width="0.9"/>' +
      '<circle cx="11.2" cy="20.8" r="11.4" fill="#FFFFFF"/>' +
      '<g clip-path="url(#__ID__b)"><g transform="translate(1.2 10.8) scale(0.625)">' + bArt + '</g></g>' +
      '<circle cx="11.2" cy="20.8" r="10.1" fill="none" stroke="rgba(15,23,42,0.22)" stroke-width="0.9"/>';
    return svgToDataUri(inner, defs, true);
  }

  function singleFlag(country, badgeTxt, badgeBg, badgeFg) {
    const art = FLAG_ART[country] || FLAG_ART.US;
    const defs = '<clipPath id="__ID__f"><circle cx="16" cy="16" r="15.5"/></clipPath>';
    let inner = '<g clip-path="url(#__ID__f)">' + art + '</g>' +
      '<circle cx="16" cy="16" r="15.1" fill="none" stroke="rgba(15,23,42,0.18)" stroke-width="1"/>';
    if (badgeTxt) {
      inner +=
        '<rect x="4" y="10.2" width="24" height="11.6" rx="4.2" fill="' + (badgeBg || '#0F172A') +
        '" fill-opacity="0.9" stroke="rgba(255,255,255,0.65)" stroke-width="0.9"/>' +
        '<text x="16" y="19.1" text-anchor="middle" fill="' + (badgeFg || '#FFFFFF') +
        '" font-family="-apple-system,BlinkMacSystemFont,Inter,system-ui,sans-serif" font-size="' +
        (badgeTxt.length >= 4 ? '7.8' : badgeTxt.length === 3 ? '9.2' : '10.2') +
        '" font-weight="800" letter-spacing="-0.02em">' + badgeTxt + '</text>';
    }
    return svgToDataUri(inner, defs, false);
  }

  // ---- Precious Metals, Energy & Commodities ----
  function commodityIcons(t) {
    if (/^(XAU|GOLD|PAXG)/.test(t)) {
      const defs =
        '<linearGradient id="__ID__g" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0%" stop-color="#FDE047"/><stop offset="52%" stop-color="#F59E0B"/><stop offset="100%" stop-color="#B45309"/></linearGradient>' +
        '<linearGradient id="__ID__b" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0%" stop-color="#FFFBEB"/><stop offset="100%" stop-color="#FDE68A"/></linearGradient>';
      // Iconic stacked gold bullion bars on warm metallic coin background
      const bars =
        '<path d="M12.2 8.2h7.6l1.7 5.2H10.5z" fill="url(#__ID__b)" stroke="#92400E" stroke-width="0.8" stroke-linejoin="round"/>' +
        '<path d="M7.6 15.2h7.6l1.7 5.4H5.9z" fill="url(#__ID__b)" stroke="#92400E" stroke-width="0.8" stroke-linejoin="round"/>' +
        '<path d="M16.8 15.2h7.6l1.7 5.4h-11z" fill="url(#__ID__b)" stroke="#92400E" stroke-width="0.8" stroke-linejoin="round"/>' +
        '<path d="M13 10.1h6M8.5 17.2h5.8M17.7 17.2h5.8" stroke="#FFFFFF" stroke-width="1" stroke-linecap="round" opacity="0.9"/>';
      return svgToDataUri(disc('url(#__ID__g)', bars, 'rgba(146,64,14,0.35)'), defs);
    }
    if (/^(XAG|SILVER)/.test(t)) {
      const defs =
        '<linearGradient id="__ID__g" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0%" stop-color="#E2E8F0"/><stop offset="55%" stop-color="#94A3B8"/><stop offset="100%" stop-color="#475569"/></linearGradient>';
      const bars =
        '<path d="M12.2 8.4h7.6l1.7 5.2H10.5z" fill="#F8FAFC" stroke="#334155" stroke-width="0.8" stroke-linejoin="round"/>' +
        '<path d="M7.6 15.2h7.6l1.7 5.4H5.9z" fill="#F8FAFC" stroke="#334155" stroke-width="0.8" stroke-linejoin="round"/>' +
        '<path d="M16.8 15.2h7.6l1.7 5.4h-11z" fill="#F8FAFC" stroke="#334155" stroke-width="0.8" stroke-linejoin="round"/>';
      return svgToDataUri(disc('url(#__ID__g)', bars, 'rgba(30,41,59,0.28)'), defs);
    }
    if (/^(XPT|PLATINUM)/.test(t)) {
      return svgToDataUri(disc('#475569', labelText('Pt', '#F1F5F9', 14, 21), 'rgba(255,255,255,0.25)'));
    }
    if (/^(XPD|PALLADIUM)/.test(t)) {
      return svgToDataUri(disc('#334155', labelText('Pd', '#E0F2FE', 14, 21), 'rgba(255,255,255,0.25)'));
    }
    if (/^(COPPER|CPER)/.test(t)) {
      const defs = '<linearGradient id="__ID__g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#FB923C"/><stop offset="100%" stop-color="#9A3412"/></linearGradient>';
      return svgToDataUri(disc('url(#__ID__g)', labelText('Cu', '#FFF7ED', 14, 21), 'rgba(124,45,18,0.35)'), defs);
    }
    if (/^ZINC/.test(t)) {
      const defs = '<linearGradient id="__ID__g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#38BDF8"/><stop offset="100%" stop-color="#0369A1"/></linearGradient>';
      return svgToDataUri(disc('url(#__ID__g)',
        '<polygon points="16,4.2 26.2,10.1 26.2,21.9 16,27.8 5.8,21.9 5.8,10.1" fill="none" stroke="rgba(255,255,255,0.38)" stroke-width="1.3"/>' +
        labelText('Zn', '#FFFFFF', 12.5, 20.4), 'rgba(12,74,110,0.3)'), defs);
    }
    if (/^ALUM/.test(t)) {
      const defs = '<linearGradient id="__ID__g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#CBD5E1"/><stop offset="100%" stop-color="#64748B"/></linearGradient>';
      return svgToDataUri(disc('url(#__ID__g)', labelText('Al', '#0F172A', 13.5, 20.8), 'rgba(15,23,42,0.2)'), defs);
    }
    if (/^LEAD/.test(t)) {
      return svgToDataUri(disc('#475569', labelText('Pb', '#E2E8F0', 13.5, 20.8), 'rgba(15,23,42,0.3)'));
    }
    if (/^NICKEL/.test(t)) {
      const defs = '<linearGradient id="__ID__g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#A3E635"/><stop offset="100%" stop-color="#3F6212"/></linearGradient>';
      return svgToDataUri(disc('url(#__ID__g)', labelText('Ni', '#FFFFFF', 13.5, 20.8), 'rgba(54,83,20,0.35)'), defs);
    }
    if (/^URANIUM|^URNM/.test(t)) {
      const tref =
        '<circle cx="16" cy="16" r="2.3" fill="#BEF264"/>' +
        '<path d="M16 12.2L12 5.4a11 11 0 0 1 8 0zM12.7 17.9L8.8 24.7a11 11 0 0 1-4-7h7.9zM19.3 17.9h7.9a11 11 0 0 1-4 7z" fill="#A3E635"/>';
      return svgToDataUri(disc('#18181B', tref, 'rgba(163,230,53,0.4)'));
    }
    if (/^(USOIL|WTI|XTI)/.test(t)) {
      return svgToDataUri(disc('#111827',
        '<path d="M16 6.2C16 6.2 8.8 14.5 8.8 19.6a7.2 7.2 0 1 0 14.4 0C23.2 14.5 16 6.2 16 6.2z" fill="#F59E0B"/>' +
        '<path d="M13 19.5a3.2 3.2 0 0 0 2.8 3.2" fill="none" stroke="#FEF3C7" stroke-width="1.5" stroke-linecap="round"/>',
        'rgba(245,158,11,0.45)'));
    }
    if (/^(UKOIL|BRENT|XBR)/.test(t)) {
      return svgToDataUri(disc('#0C1D3A',
        '<path d="M16 6.2C16 6.2 8.8 14.5 8.8 19.6a7.2 7.2 0 1 0 14.4 0C23.2 14.5 16 6.2 16 6.2z" fill="#38BDF8"/>' +
        '<path d="M13 19.5a3.2 3.2 0 0 0 2.8 3.2" fill="none" stroke="#E0F2FE" stroke-width="1.5" stroke-linecap="round"/>',
        'rgba(56,189,248,0.4)'));
    }
    if (/^NGAS/.test(t)) {
      return svgToDataUri(disc('#1E1B4B',
        '<path d="M16.5 6c.4 4.5-3 6-3 10.2 0 1.4.8 2.4 1.6 3.1-.1-2.5 2-3.4 2.4-5.4 2.8 2.5 3.6 5.2 2.4 7.8A7.3 7.3 0 0 1 16 25.6a7.1 7.1 0 0 1-7.1-7.2c0-5 5.4-7.4 7.6-12.4z" fill="#38BDF8"/>' +
        '<path d="M16 17.2c1.2 1.8 2.4 3.2 2.4 4.8a2.5 2.5 0 0 1-5 0c0-1.6 1.4-3 2.6-4.8z" fill="#E0F2FE"/>',
        'rgba(56,189,248,0.35)'));
    }
    if (/^HEATINGOILF/.test(t)) {
      return svgToDataUri(disc('#451A03',
        '<path d="M16 6.8c3.6 4.8 6.5 7.9 6.5 12.1a6.5 6.5 0 1 1-13 0c0-4.2 2.9-7.3 6.5-12.1z" fill="#FB923C"/>'));
    }
    if (/^GASOLINEF/.test(t)) {
      return svgToDataUri(disc('#991B1B',
        '<rect x="9.5" y="9" width="10" height="14.5" rx="1.5" fill="#FEF2F2"/>' +
        '<rect x="11.2" y="10.8" width="6.6" height="4.8" rx="0.6" fill="#991B1B"/>' +
        '<path d="M19.5 12.5h2a1.5 1.5 0 0 1 1.5 1.5v5.5a1.2 1.2 0 0 1-2.4 0v-2.5" fill="none" stroke="#FEF2F2" stroke-width="1.6"/>'));
    }
    if (/^CARBONF/.test(t)) return svgToDataUri(disc('#14532D', labelText('CO₂', '#BBF7D0', 10.5, 20)));
    if (/^COFFEENYF/.test(t)) {
      return svgToDataUri(disc('#451A03',
        '<ellipse cx="16" cy="16" rx="6.2" ry="8.5" transform="rotate(-24 16 16)" fill="#B45309"/>' +
        '<path d="M13 8.8c3 4 3 10.4 6 14.4" fill="none" stroke="#451A03" stroke-width="1.6" stroke-linecap="round"/>'));
    }
    if (/^SUGARNYF/.test(t)) return svgToDataUri(disc('#64748B', '<rect x="9.5" y="9.5" width="13" height="13" rx="2.5" transform="rotate(15 16 16)" fill="#F8FAFC"/>'));
    if (/^CORNF/.test(t)) return svgToDataUri(disc('#A16207', '<ellipse cx="16" cy="15.8" rx="4.2" ry="8.5" fill="#FDE047"/><path d="M11 22c2-1.5 5-2 5-6M21 22c-2-1.5-5-2-5-6" stroke="#4ADE80" stroke-width="2" fill="none" stroke-linecap="round"/>'));
    if (/^WHEATF/.test(t)) return svgToDataUri(disc('#92400E', '<path d="M16 24V8M16 12l-3.8-2.8M16 12l3.8-2.8M16 16.5l-4-2.8M16 16.5l4-2.8M16 20.8l-3.5-2.5M16 20.8l3.5-2.5" stroke="#FDE68A" stroke-width="2" stroke-linecap="round"/>'));
    if (/^SOYF/.test(t)) return svgToDataUri(disc('#166534', '<path d="M9.5 22.5c1-8 6-13.5 13.5-13-1 7.5-6 13-13.5 13z" fill="#86EFAC"/><path d="M10.5 21.5L21 11" stroke="#166534" stroke-width="1.3"/>'));
    if (/^LCATTLEF/.test(t)) return svgToDataUri(disc('#78350F', labelText('LC', '#FEF3C7', 12, 20.5)));
    return null;
  }

  // ---- Cryptocurrencies (official brand palettes & vector marks) ----
  const CRYPTO_ART = {
    BTC: () => svgToDataUri(disc('#F7931A',
      '<g transform="rotate(14 16 16)" fill="#FFFFFF">' +
      '<path d="M13 8.2h1.6V6.4h1.4v1.8h1.5V6.4h1.4v1.9c2.2.4 3.4 1.6 3.4 3.5 0 1.4-.7 2.5-2 3 1.8.6 2.8 1.9 2.8 3.8 0 2.5-1.8 4-4.6 4.3v1.9h-1.4v-1.8h-1.5v1.8h-1.4v-1.8H11v-2h1.4c.5 0 .6-.3.6-.7v-9.4c0-.5-.2-.8-.7-.8H11V8.2h2zm2.8 2.2v3.9h2.1c1.3 0 2-.6 2-1.9 0-1.3-.8-2-2.2-2h-1.9zm0 6v4.4h2.5c1.5 0 2.3-.7 2.3-2.2 0-1.4-.9-2.2-2.5-2.2h-2.3z"/></g>')),
    ETH: () => svgToDataUri(disc('#627EEA',
      '<polygon points="16,5.2 9.4,16.1 16,20.1 22.6,16.1" fill="#FFFFFF" opacity="0.95"/>' +
      '<polygon points="16,5.2 16,20.1 22.6,16.1" fill="#FFFFFF" opacity="0.72"/>' +
      '<polygon points="16,21.5 9.4,17.5 16,26.8 22.6,17.5" fill="#FFFFFF"/>' +
      '<polygon points="16,21.5 16,26.8 22.6,17.5" fill="#CBD5E1"/>')),
    SOL: () => {
      const defs = '<linearGradient id="__ID__s" x1="0" y1="1" x2="1" y2="0"><stop offset="0%" stop-color="#9945FF"/><stop offset="50%" stop-color="#03E1FF"/><stop offset="100%" stop-color="#00FFA3"/></linearGradient>';
      return svgToDataUri(disc('#0B0E14',
        '<path d="M9 11.4l2.1-2.2h12.2l-2.1 2.2H9zm0 4.6l2.1-2.2h12.2l-2.1 2.2H9zm2.1 2.4h12.2l-2.1 2.2H9l2.1-2.2z" fill="url(#__ID__s)"/>',
        'rgba(0,255,163,0.3)'), defs);
    },
    XRP: () => svgToDataUri(disc('#111827',
      '<path d="M9 9.2h2.7l4.3 4.5 4.3-4.5H23l-5.7 5.9a1.8 1.8 0 0 1-2.6 0L9 9.2zm14 13.6h-2.7L16 18.3l-4.3 4.5H9l5.7-5.9a1.8 1.8 0 0 1 2.6 0l5.7 5.9z" fill="#FFFFFF"/>',
      'rgba(255,255,255,0.18)')),
    LTC: () => svgToDataUri(disc('#345D9D',
      '<path d="M13.2 8.2h3.4l-2 7.5 2.4-.9-.6 2.1-2.4.9-1 3.7h8.2l-.7 2.8H9l1.7-6.1-2 .7.6-2.1 2-.7 1.9-7.9z" fill="#FFFFFF"/>')),
    BCH: () => svgToDataUri(disc('#0AC18E',
      '<g transform="rotate(-14 16 16)">' + labelText('₿', '#FFFFFF', 17.5, 22.2) + '</g>')),
    ADA: () => {
      let dots = '<circle cx="16" cy="16" r="2.2" fill="#FFFFFF"/>';
      for (let i = 0; i < 6; i++) {
        const a = (i * 60) * Math.PI / 180;
        dots += '<circle cx="' + (16 + Math.cos(a) * 5.6).toFixed(2) + '" cy="' + (16 + Math.sin(a) * 5.6).toFixed(2) + '" r="1.45" fill="#FFFFFF"/>';
        dots += '<circle cx="' + (16 + Math.cos(a + 0.52) * 9.5).toFixed(2) + '" cy="' + (16 + Math.sin(a + 0.52) * 9.5).toFixed(2) + '" r="1.05" fill="#DCEBFF"/>';
      }
      return svgToDataUri(disc('#0033AD', dots));
    },
    AVAX: () => svgToDataUri(disc('#FF394A',
      '<path d="M15.4 8.3c.3-.5 1-.5 1.3 0l2.9 5c.3.5.3 1.1 0 1.6L15 22.8c-.3.5-.8.8-1.4.8H8.9c-.6 0-.9-.6-.6-1.1l7.1-14.2zm4.8 8.3c.3-.5 1-.5 1.3 0l2.7 4.9c.3.5-.1 1.1-.6 1.1h-5.3c-.6 0-.9-.6-.6-1.1l2.5-4.9z" fill="#FFFFFF"/>')),
    BNB: () => svgToDataUri(disc('#F0B90B',
      '<g fill="#FFFFFF">' +
      '<polygon points="16,6.8 20,10.8 18.2,12.6 16,10.4 13.8,12.6 12,10.8"/>' +
      '<polygon points="16,25.2 20,21.2 18.2,19.4 16,21.6 13.8,19.4 12,21.2"/>' +
      '<polygon points="6.8,16 9,13.8 11.2,16 9,18.2"/>' +
      '<polygon points="25.2,16 23,13.8 20.8,16 23,18.2"/>' +
      '<polygon points="16,13.4 18.6,16 16,18.6 13.4,16"/></g>')),
    DOGE: () => svgToDataUri(disc('#C2A633',
      '<path d="M11.5 9h5.3c4.2 0 7.1 2.7 7.1 7s-2.9 7-7.1 7h-5.3v-5.7H9.3v-2.4h2.2V9zm3 2.5v3.4h3v2.4h-3v3.2h2.2c2.5 0 4.2-1.7 4.2-4.5s-1.7-4.5-4.2-4.5h-2.2z" fill="#FFFFFF"/>')),
    DOT: () => {
      let d = '';
      for (let i = 0; i < 6; i++) {
        const a = (i * 60 + 30) * Math.PI / 180;
        d += '<ellipse cx="' + (16 + Math.cos(a) * 8.2).toFixed(2) + '" cy="' + (16 + Math.sin(a) * 8.2).toFixed(2) + '" rx="2.7" ry="1.9" transform="rotate(' + (i * 60 + 30) + ' ' + (16 + Math.cos(a) * 8.2).toFixed(2) + ' ' + (16 + Math.sin(a) * 8.2).toFixed(2) + ')" fill="#FFFFFF"/>';
      }
      return svgToDataUri(disc('#E6007A', d));
    },
    LINK: () => svgToDataUri(disc('#0847F7',
      '<polygon points="16,6.8 23.8,11.3 23.8,20.7 16,25.2 8.2,20.7 8.2,11.3" fill="none" stroke="#FFFFFF" stroke-width="3.4" stroke-linejoin="miter"/>')),
    XLM: () => svgToDataUri(disc('#0F172A',
      '<circle cx="16" cy="16" r="6.2" fill="none" stroke="#FDDA24" stroke-width="2.1"/>' +
      '<path d="M7.5 19.6L24.5 10.6M7.5 22.8L24.5 13.8" stroke="#FFFFFF" stroke-width="1.9" stroke-linecap="round"/>',
      'rgba(253,218,36,0.45)')),
    POL: () => svgToDataUri(disc('#8247E5',
      '<polygon points="12.2,10.5 16.5,8 20.8,10.5 20.8,15.4 16.5,17.9 12.2,15.4" fill="none" stroke="#FFFFFF" stroke-width="2.2" stroke-linejoin="round"/>' +
      '<polygon points="11.2,16.6 15.5,14.1 19.8,16.6 19.8,21.5 15.5,24 11.2,21.5" fill="none" stroke="#FFFFFF" stroke-width="2.2" stroke-linejoin="round"/>')),
    MATIC: () => CRYPTO_ART.POL(),
    XTZ: () => svgToDataUri(disc('#0078F2', labelText('ꜩ', '#FFFFFF', 18, 22, 700))),
    KSM: () => svgToDataUri(disc('#111827',
      '<path d="M8.5 18.5c2.2-5 5.4-7.5 9.2-7.2 1.8.2 3 .9 4 1.8 1 .1 1.8.5 2.4 1.1l-2.1.8c.2 1.3-.3 3.4-2.2 4.6-.8 1.2-.8 2.3-.5 3.1h-2.5c-.2-1 .1-2 .6-2.8-1.9.3-3.6-.1-5.1-1l-3.8 1.4z" fill="#FF0066"/>',
      'rgba(255,0,102,0.4)')),
    SUI: () => svgToDataUri(disc('#3898EC',
      '<path d="M16 7.2c3.8 4.9 6.6 8 6.6 12.2a6.6 6.6 0 1 1-13.2 0c0-4.2 2.8-7.3 6.6-12.2z" fill="none" stroke="#FFFFFF" stroke-width="2.5"/>' +
      '<path d="M11.3 18.6c1.5-2.1 4.2-2.2 5.6 0s3.8 2 4.8-.1" fill="none" stroke="#FFFFFF" stroke-width="2.1" stroke-linecap="round"/>')),
    UNI: () => svgToDataUri(disc('#FF007A', labelText('UNI', '#FFFFFF', 9.8, 19.6))),
    AAVE: () => {
      const defs = '<linearGradient id="__ID__a" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#2EBAC6"/><stop offset="100%" stop-color="#B6509E"/></linearGradient>';
      return svgToDataUri(disc('url(#__ID__a)',
        '<path d="M10.5 22.8L15.1 9.5c.3-.8 1.5-.8 1.8 0l4.6 13.3M11.8 17h6" fill="none" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round"/>'), defs);
    },
    TON: () => svgToDataUri(disc('#0098EA',
      '<path d="M9.6 11h12.8c.7 0 1.2.8.8 1.4l-6.4 11.4c-.3.6-1.3.6-1.6 0L8.8 12.4c-.4-.6.1-1.4.8-1.4zm6.4 0v12.8" fill="none" stroke="#FFFFFF" stroke-width="2.3" stroke-linejoin="round"/>')),
    SHIB: () => svgToDataUri(disc('#F59E0B', labelText('SH', '#FFFFFF', 12, 20.4))),
    TRX: () => svgToDataUri(disc('#EF0027',
      '<polygon points="9.2,9.2 22.8,12 14.5,24" fill="none" stroke="#FFFFFF" stroke-width="2.1" stroke-linejoin="round"/>' +
      '<path d="M9.2 9.2l7.5 7.4L22.8 12" fill="none" stroke="#FFFFFF" stroke-width="1.6"/>')),
    PEPE: () => svgToDataUri(disc('#16A34A', labelText('PE', '#DCFCE7', 12, 20.4))),
    NEAR: () => svgToDataUri(disc('#111827',
      '<path d="M10.2 22V10l11.6 12V10" fill="none" stroke="#FFFFFF" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>')),
    ATOM: () => svgToDataUri(disc('#2E3148',
      '<ellipse cx="16" cy="16" rx="10" ry="4" fill="none" stroke="#FFFFFF" stroke-width="1.4" transform="rotate(35 16 16)"/>' +
      '<ellipse cx="16" cy="16" rx="10" ry="4" fill="none" stroke="#FFFFFF" stroke-width="1.4" transform="rotate(-35 16 16)"/>' +
      '<circle cx="16" cy="16" r="2.2" fill="#FFFFFF"/>')),
    HYPE: () => svgToDataUri(disc('#042F2E',
      '<path d="M10.2 16c0-4.2 3.2-4.8 4.4-1.8 1.2 3 4.4 2.4 4.4-1.8" fill="none" stroke="#97FCE4" stroke-width="3.6" stroke-linecap="round"/>',
      'rgba(151,252,228,0.45)')),
    ARB: () => svgToDataUri(disc('#28A0F0', labelText('A', '#FFFFFF', 15, 21.5))),
    OP: () => svgToDataUri(disc('#FF0420', labelText('OP', '#FFFFFF', 12.2, 20.4))),
    APT: () => svgToDataUri(disc('#111827', labelText('AP', '#FFFFFF', 12, 20.4))),
    FIL: () => svgToDataUri(disc('#0090FF', labelText('ƒ', '#FFFFFF', 17, 21.8))),
    ALGO: () => svgToDataUri(disc('#111827', labelText('A', '#FFFFFF', 15, 21.5))),
    ETC: () => svgToDataUri(disc('#328332', '<polygon points="16,5.5 10,16 16,19.4 22,16" fill="#FFFFFF"/><polygon points="16,20.8 10,17.4 16,26.5 22,17.4" fill="#DCFCE7"/>')),
    XMR: () => svgToDataUri(disc('#FF6600', '<path d="M7.5 21.5h3.5V12l5 5.4 5-5.4v9.5h3.5" fill="none" stroke="#FFFFFF" stroke-width="2.6" stroke-linejoin="round"/>')),
  };

  function resolveCrypto(t) {
    // Direct coin match or crypto pair (e.g. BTCUSD, BTCUSDT, BTCEUR, BTCJPY, ETHBTC, BCHJPY)
    const keys = Object.keys(CRYPTO_ART).sort((a, b) => b.length - a.length);
    for (const coin of keys) {
      if (t === coin || t === coin + 'USD' || t === coin + 'USDT' || t === coin + 'USDC' ||
          t === coin + 'PERP' || t === coin + 'EUR' || t === coin + 'GBP' || t === coin + 'JPY' ||
          t === coin + 'AUD' || t === coin + 'BTC' || t === coin + 'ETH') {
        return CRYPTO_ART[coin]();
      }
    }
    return null;
  }

  // ---- Indices, Bonds & Thematic Baskets ----
  const SPECIAL_ICONS = {
    NAS100: () => singleFlag('US', '100', '#1D4ED8', '#FFFFFF'),
    USTEC: () => singleFlag('US', '100', '#1D4ED8', '#FFFFFF'),
    US100: () => singleFlag('US', '100', '#1D4ED8', '#FFFFFF'),
    NDX: () => singleFlag('US', '100', '#1D4ED8', '#FFFFFF'),
    SPX500: () => singleFlag('US', '500', '#DC2626', '#FFFFFF'),
    US500: () => singleFlag('US', '500', '#DC2626', '#FFFFFF'),
    SP500: () => singleFlag('US', '500', '#DC2626', '#FFFFFF'),
    SPX: () => singleFlag('US', '500', '#DC2626', '#FFFFFF'),
    US30: () => singleFlag('US', '30', '#0F766E', '#FFFFFF'),
    DJ30: () => singleFlag('US', '30', '#0F766E', '#FFFFFF'),
    WS30: () => singleFlag('US', '30', '#0F766E', '#FFFFFF'),
    US2000: () => singleFlag('US', '2000', '#4338CA', '#FFFFFF'),
    GER30: () => singleFlag('DE', '30', '#111827', '#FCD34D'),
    GER40: () => singleFlag('DE', '40', '#111827', '#FCD34D'),
    DE40: () => singleFlag('DE', '40', '#111827', '#FCD34D'),
    DE30: () => singleFlag('DE', '30', '#111827', '#FCD34D'),
    UK100: () => singleFlag('GB', '100', '#0F172A', '#FFFFFF'),
    FRA40: () => singleFlag('FR', '40', '#002395', '#FFFFFF'),
    AUS200: () => singleFlag('AU', '200', '#0F172A', '#FFFFFF'),
    JPN225: () => singleFlag('JP', '225', '#BC002D', '#FFFFFF'),
    JP225: () => singleFlag('JP', '225', '#BC002D', '#FFFFFF'),
    HKG33: () => singleFlag('HK', '33', '#991B1B', '#FFFFFF'),
    HK50: () => singleFlag('HK', '50', '#991B1B', '#FFFFFF'),
    CHN50: () => singleFlag('CN', '50', '#B91C1C', '#FDE047'),
    EUSTX50: () => singleFlag('EU', '50', '#003399', '#FFCC00'),
    ESP35: () => singleFlag('ES', '35', '#7F1D1D', '#FDE047'),
    USDOLLAR: () => svgToDataUri(disc('#047857', labelText('$', '#FFFFFF', 17, 22), 'rgba(255,255,255,0.28)')),
    DXY: () => svgToDataUri(disc('#047857', labelText('DXY', '#FFFFFF', 9.8, 19.6), 'rgba(255,255,255,0.28)')),
    VOLX: () => svgToDataUri(disc('#1E293B',
      '<polyline points="6,19 10,19 12.5,11 15.8,22.5 18.8,8.5 21.8,19 26,19" fill="none" stroke="#F97316" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>')),
    VIX: () => SPECIAL_ICONS.VOLX(),
    INDIAVIX: () => singleFlag('IN', 'VIX', '#EA580C', '#FFFFFF'),
    BANKNIFTY: () => singleFlag('IN', 'BNK', '#0F172A', '#38BDF8'),
    NIFTY: () => singleFlag('IN', '50', '#1E3A8A', '#FFFFFF'),
    NIFTY50: () => singleFlag('IN', '50', '#1E3A8A', '#FFFFFF'),
    FINNIFTY: () => singleFlag('IN', 'FIN', '#4F46E5', '#FFFFFF'),
    SENSEX: () => singleFlag('IN', 'BS', '#B45309', '#FFFFFF'),
    '2USNOTE': () => singleFlag('US', '2Y', '#14532D', '#DCFCE7'),
    '5USNOTE': () => singleFlag('US', '5Y', '#14532D', '#DCFCE7'),
    '10USNOTE': () => singleFlag('US', '10Y', '#14532D', '#DCFCE7'),
    FED30D: () => singleFlag('US', 'FED', '#0F172A', '#FDE047'),
    BOBL: () => singleFlag('DE', '5Y', '#334155', '#FDE68A'),
    BUND: () => singleFlag('DE', '10Y', '#334155', '#FDE68A'),
    SCHATZ: () => singleFlag('DE', '2Y', '#334155', '#FDE68A'),
    EURIBOR3M: () => singleFlag('EU', 'EUR', '#003399', '#FFCC00'),
    SONIA3M: () => singleFlag('GB', 'SON', '#0F172A', '#FFFFFF'),
    JPYBASKET: () => singleFlag('JP', 'JPY', '#111827', '#FFFFFF'),
    EMBASKET: () => svgToDataUri(disc('#0F766E', labelText('EM', '#FFFFFF', 11.5, 20.4))),
    FAANG: () => svgToDataUri(disc('#111827', labelText('F5', '#38BDF8', 12, 20.5))),
    'MAG7.24H': () => svgToDataUri(disc('#1E1B4B', labelText('M7', '#C084FC', 12, 20.5))),
    CRYPTOMAJOR: () => svgToDataUri(disc('#F59E0B', labelText('CM', '#111827', 11.5, 20.4))),
    CRYPTOSTOCK: () => svgToDataUri(disc('#6366F1', labelText('CS', '#FFFFFF', 11.5, 20.4))),
    BIOTECH: () => svgToDataUri(disc('#0D9488', '<path d="M10 9c6 4 6 10 12 14M22 9c-6 4-6 10-12 14" stroke="#FFFFFF" stroke-width="2.2" fill="none" stroke-linecap="round"/>')),
    AIRLINES: () => svgToDataUri(disc('#0369A1', '<path d="M16 7l2 6.8 6 2.8v2l-6-1.2v4.3l2.2 1.5v1.4L16 23.4l-4.2 1.2v-1.4l2.2-1.5v-4.3L8 18.6v-2l6-2.8L16 7z" fill="#FFFFFF"/>')),
    CASINOS: () => svgToDataUri(disc('#7F1D1D', labelText('♠', '#FDE047', 16, 21.8))),
    CANNABIS: () => svgToDataUri(disc('#15803D', labelText('CB', '#DCFCE7', 11.5, 20.4))),
    TRAVEL: () => svgToDataUri(disc('#0284C7', labelText('TR', '#FFFFFF', 11.5, 20.4))),
    ESPORTS: () => svgToDataUri(disc('#6D28D9', labelText('GG', '#FFFFFF', 11.5, 20.4))),
    WFH: () => svgToDataUri(disc('#2563EB', '<path d="M16 9l8 6.5h-2.5v7H10.5v-7H8L16 9z" fill="#FFFFFF"/>')),
    USEQUITIES: () => singleFlag('US', 'EQ', '#1E3A8A', '#FFFFFF'),
    ATMX: () => singleFlag('HK', 'AT', '#991B1B', '#FFFFFF'),
    'US.AUTO': () => singleFlag('US', 'AU', '#0F172A', '#FFFFFF'),
    'US.BANKS': () => singleFlag('US', 'BK', '#1E3A8A', '#FFFFFF'),
    'US.ECOMM': () => singleFlag('US', 'EC', '#D97706', '#FFFFFF'),
    'CHN.ECOMM': () => singleFlag('CN', 'EC', '#B91C1C', '#FDE047'),
    'CHN.TECH': () => singleFlag('CN', 'TC', '#1D4ED8', '#FFFFFF'),
    IBHY: () => svgToDataUri(disc('#334155', labelText('HY', '#FCD34D', 11.5, 20.4))),
  };

  // ---- Recognizable Global & Indian Stock Brand Badges ----
  const BRANDS = {
    AAPL: ['#111827', '#FFFFFF', ''],
    MSFT: ['#0F172A', '#FFFFFF', 'MS_GRID'],
    NVDA: ['#76B900', '#FFFFFF', 'NV'],
    TSLA: ['#CC0000', '#FFFFFF', 'T'],
    AMZN: ['#111827', '#FF9900', 'a'],
    GOOG: ['#FFFFFF', '#4285F4', 'G_DOT'],
    GOOGL: ['#FFFFFF', '#4285F4', 'G_DOT'],
    META: ['#0668E1', '#FFFFFF', 'M'],
    NFLX: ['#111827', '#E50914', 'N'],
    AMD: ['#111827', '#FFFFFF', 'AMD'],
    INTC: ['#0068B5', '#FFFFFF', 'in'],
    BABA: ['#FF6A00', '#FFFFFF', 'B'],
    NIO: ['#0052CC', '#FFFFFF', 'N'],
    COIN: ['#0052FF', '#FFFFFF', 'C_RING'],
    PLTR: ['#111827', '#FFFFFF', 'P'],
    JPM: ['#111827', '#FFFFFF', 'JPM'],
    BAC: ['#012169', '#E31837', 'BA'],
    GS: ['#6FA3D6', '#FFFFFF', 'GS'],
    C: ['#003B70', '#FFFFFF', 'C'],
    WFC: ['#D71E28', '#FFCD41', 'WF'],
    V: ['#1A1F71', '#FFFFFF', 'V'],
    MA: ['#111827', '#FFFFFF', 'MC_DUAL'],
    PYPL: ['#003087', '#0079C1', 'P'],
    DIS: ['#0A1F62', '#FFFFFF', 'D'],
    KO: ['#F40009', '#FFFFFF', 'KO'],
    PEP: ['#004B93', '#E32934', 'P'],
    MCD: ['#DA291C', '#FFC72C', 'M'],
    NKE: ['#111827', '#FFFFFF', 'N'],
    SBUX: ['#00704A', '#FFFFFF', 'SB'],
    BA: ['#0039A6', '#FFFFFF', 'BA'],
    UBER: ['#000000', '#FFFFFF', 'U'],
    LYFT: ['#FF00BF', '#FFFFFF', 'ly'],
    DASH: ['#FF3008', '#FFFFFF', 'D'],
    ABNB: ['#FF5A5F', '#FFFFFF', 'A'],
    SPOT: ['#1DB954', '#111827', 'SP_WAVE'],
    CRM: ['#00A1E0', '#FFFFFF', 'SF'],
    ORCL: ['#C74634', '#FFFFFF', 'O'],
    ADBE: ['#FF0000', '#FFFFFF', 'A'],
    CSCO: ['#049FD9', '#FFFFFF', 'CS'],
    QCOM: ['#3253DC', '#FFFFFF', 'Q'],
    AVGO: ['#CC092F', '#FFFFFF', 'AV'],
    MU: ['#0F172A', '#38BDF8', 'μ'],
    MRVL: ['#D41F26', '#FFFFFF', 'M'],
    TSM: ['#D41E28', '#FFFFFF', 'TS'],
    ASML: ['#0F238C', '#FFFFFF', 'AS'],
    SNAP: ['#FFFC00', '#111827', 'S'],
    RBLX: ['#111827', '#FFFFFF', 'R'],
    HOOD: ['#00C805', '#111827', 'RH'],
    SOFI: ['#00A2E1', '#FFFFFF', 'SF'],
    MARA: ['#111827', '#FCD34D', 'M'],
    RIOT: ['#EA580C', '#FFFFFF', 'R'],
    GME: ['#111827', '#E31837', 'GM'],
    COST: ['#005DAA', '#E31837', 'C'],
    WMT: ['#0071CE', '#FFC220', 'W'],
    TGT: ['#CC0000', '#FFFFFF', 'TGT_RING'],
    HD: ['#F96302', '#FFFFFF', 'HD'],
    JNJ: ['#D51900', '#FFFFFF', 'JJ'],
    PFE: ['#0000C9', '#FFFFFF', 'Pf'],
    LLY: ['#D52B1E', '#FFFFFF', 'L'],
    MRK: ['#00857C', '#FFFFFF', 'M'],
    MRNA: ['#0076CE', '#FFFFFF', 'mR'],
    UNH: ['#002677', '#FFFFFF', 'UH'],
    XOM: ['#FE000C', '#FFFFFF', 'X'],
    CVX: ['#0066B2', '#ED1C24', 'CV'],
    OXY: ['#E31837', '#FFFFFF', 'OX'],
    SLB: ['#0014DC', '#FFFFFF', 'SL'],
    F: ['#003478', '#FFFFFF', 'F'],
    GM: ['#0170CE', '#FFFFFF', 'GM'],
    RIVN: ['#111827', '#F59E0B', 'R'],
    LCID: ['#111827', '#E2E8F0', 'L'],
    BMW: ['#0066B1', '#FFFFFF', 'BMW_Q'],
    MBG: ['#111827', '#E2E8F0', 'MB'],
    VOW: ['#001E50', '#FFFFFF', 'VW'],
    STLA: ['#243782', '#FFFFFF', 'ST'],
    SONY: ['#000000', '#FFFFFF', 'SO'],
    MC: ['#111827', '#D4AF37', 'LV'],
    SAP: ['#008FD3', '#FFFFFF', 'SA'],
    SIE: ['#009999', '#FFFFFF', 'SI'],
    AIR: ['#00205B', '#FFFFFF', 'AB'],
    ALV: ['#003781', '#FFFFFF', 'AL'],
    BAS: ['#004A96', '#FFFFFF', 'BA'],
    BAYN: ['#00BCFF', '#111827', 'BY'],
    DBK: ['#0018A8', '#FFFFFF', 'DB'],
    DTE: ['#E20074', '#FFFFFF', 'T'],
    RWE: ['#003E7E', '#FFFFFF', 'RW'],
    ADS: ['#000000', '#FFFFFF', 'AD'],
    BARC: ['#00AEEF', '#FFFFFF', 'B'],
    HSBA: ['#DB0011', '#FFFFFF', 'HS'],
    HSBC: ['#DB0011', '#FFFFFF', 'HS'],
    LLOY: ['#006A4D', '#FFFFFF', 'LL'],
    NWG: ['#42145F', '#FFFFFF', 'NW'],
    BP: ['#007A33', '#FFD100', 'BP'],
    SHEL: ['#DD1D21', '#FBCE07', 'SH'],
    AZN: ['#830051', '#FFFFFF', 'AZ'],
    GSK: ['#F36633', '#FFFFFF', 'GS'],
    VOD: ['#E60000', '#FFFFFF', 'V'],
    BATS: ['#0E2B63', '#FFFFFF', 'BA'],
    RR: ['#10069F', '#FFFFFF', 'RR'],
    TSCO: ['#00539F', '#EE1C2E', 'TS'],
    GLEN: ['#0F172A', '#38BDF8', 'GL'],
    SHOP: ['#95BF47', '#FFFFFF', 'S'],
    BIDU: ['#2932E1', '#FFFFFF', 'BD'],
    JD: ['#E1251B', '#FFFFFF', 'JD'],
    PDD: ['#E02E24', '#FFFFFF', 'PD'],
    LI: ['#007E7A', '#FFFFFF', 'LI'],
    XPEV: ['#111827', '#FFFFFF', 'XP'],
    TENC: ['#0052D9', '#FFFFFF', 'TC'],
    MEIT: ['#FFD100', '#111827', 'MT'],
    XIAO: ['#FF6900', '#FFFFFF', 'MI'],
    NONG: ['#DC2626', '#FFFFFF', 'NF'],
    ANTA: ['#D6001C', '#FFFFFF', 'AT'],
    BYDC: ['#111827', '#E31837', 'BY'],
    IBIT: ['#111827', '#F7931A', 'IB'],
    FBTC: ['#15803D', '#FFFFFF', 'FB'],
    ARKB: ['#4F46E5', '#FFFFFF', 'AK'],
    GBTC: ['#334155', '#FFFFFF', 'GB'],
    BITB: ['#0284C7', '#FFFFFF', 'BB'],
    HODL: ['#0F172A', '#FDE047', 'HD'],
    // Japan numeric tickers
    '7203': ['#EB0A1E', '#FFFFFF', 'TM'],
    '6758': ['#000000', '#FFFFFF', 'SN'],
    '7974': ['#E60012', '#FFFFFF', 'NI'],
    '9984': ['#111827', '#CBD5E1', 'SB'],
    '9983': ['#FF0000', '#FFFFFF', 'UQ'],
    '8306': ['#E60012', '#FFFFFF', 'MU'],
    '6861': ['#E60012', '#FFFFFF', 'KY'],
    '6501': ['#E6002D', '#FFFFFF', 'HI'],
    '7267': ['#CC0000', '#FFFFFF', 'H'],
    '7269': ['#003F98', '#FFFFFF', 'SZ'],
    '9432': ['#0068B7', '#FFFFFF', 'NT'],
    '9433': ['#001E62', '#FFFFFF', 'KD'],
    '8035': ['#004EA2', '#FFFFFF', 'TE'],
    '6857': ['#E60012', '#FFFFFF', 'AV'],
    '4502': ['#E1251B', '#FFFFFF', 'TK'],
    // India NSE majors
    RELIANCE: ['#1D4ED8', '#FCD34D', 'R'],
    TCS: ['#0284C7', '#FFFFFF', 'TCS'],
    HDFCBANK: ['#004C8F', '#FFFFFF', 'HB'],
    ICICIBANK: ['#F37021', '#FFFFFF', 'IC'],
    SBIN: ['#00B5EF', '#FFFFFF', 'SBI'],
    INFY: ['#007CC3', '#FFFFFF', 'IN'],
    BHARTIARTL: ['#E40000', '#FFFFFF', 'AT'],
    ITC: ['#1E3A8A', '#FCD34D', 'ITC'],
    LT: ['#0F172A', '#FFFFFF', 'LT'],
    KOTAKBANK: ['#ED1C24', '#003874', 'KB'],
    AXISBANK: ['#97144D', '#FFFFFF', 'AX'],
    TATAMOTORS: ['#1D4ED8', '#FFFFFF', 'TM'],
    TATASTEEL: ['#0284C7', '#FFFFFF', 'TS'],
    SUNPHARMA: ['#EA580C', '#FFFFFF', 'SP'],
    MARUTI: ['#1E3A8A', '#FFFFFF', 'MS'],
    WIPRO: ['#4338CA', '#FFFFFF', 'W'],
    ZOMATO: ['#E23744', '#FFFFFF', 'Z'],
    ADANIENT: ['#0284C7', '#FFFFFF', 'AE'],
    BAJFINANCE: ['#0057A8', '#FFFFFF', 'BF'],
  };

  function renderBrand(bg, fg, mark) {
    if (mark === '') {
      // Clean geometric apple-leaf emblem
      return svgToDataUri(disc(bg,
        '<path d="M18.9 10.6c-.9.9-2.2 1.4-3.3 1.2-.2-1.2.4-2.5 1.2-3.4.9-1 2.3-1.6 3.4-1.6.1 1.3-.4 2.7-1.3 3.8zm3.7 10.5c-.5 1.2-.9 1.8-1.6 2.9-1 1.5-2.3 3.3-3.9 3.3-1.5 0-1.9-.9-3.9-.9s-2.5.9-3.9.9c-1.7 0-2.9-1.7-3.9-3.2-2.7-4.1-3-8.9-1.3-11.5 1.2-1.8 3-2.9 4.8-2.9 1.8 0 2.9 1 4.4 1 1.4 0 2.3-1 4.4-1 1.6 0 3.2.9 4.4 2.4-3.8 2.1-3.2 7.6.5 9z" fill="' + fg + '" transform="translate(0 -1.5) scale(0.84) translate(3 2)"/>'));
    }
    if (mark === 'MS_GRID') {
      return svgToDataUri(disc(bg,
        '<rect x="8.5" y="8.5" width="6.8" height="6.8" fill="#F25022"/>' +
        '<rect x="16.7" y="8.5" width="6.8" height="6.8" fill="#7FBA00"/>' +
        '<rect x="8.5" y="16.7" width="6.8" height="6.8" fill="#00A4EF"/>' +
        '<rect x="16.7" y="16.7" width="6.8" height="6.8" fill="#FFB900"/>'));
    }
    if (mark === 'G_DOT') {
      return svgToDataUri(disc('#FFFFFF',
        '<path d="M23.5 16.3c0-.5 0-1-.1-1.5H16v3h4.2c-.2 1-.8 1.9-1.7 2.5v2h2.7c1.6-1.5 2.3-3.6 2.3-6z" fill="#4285F4"/>' +
        '<path d="M16 24c2.1 0 3.9-.7 5.2-1.9l-2.7-2c-.7.5-1.5.8-2.5.8-1.9 0-3.6-1.3-4.2-3H9v2.1A7.9 7.9 0 0 0 16 24z" fill="#34A853"/>' +
        '<path d="M11.8 17.9a4.8 4.8 0 0 1 0-3V12.8H9a7.9 7.9 0 0 0 0 7.2l2.8-2.1z" fill="#FBBC05"/>' +
        '<path d="M16 11.1c1.1 0 2.2.4 3 1.1l2.2-2.2A7.9 7.9 0 0 0 9 12.8l2.8 2.1c.6-1.7 2.3-3 4.2-3.8z" fill="#EA4335"/>',
        'rgba(15,23,42,0.12)'));
    }
    if (mark === 'MC_DUAL') {
      return svgToDataUri(disc(bg,
        '<circle cx="12.8" cy="16" r="6.2" fill="#EB001B"/>' +
        '<circle cx="19.2" cy="16" r="6.2" fill="#F79E1B" opacity="0.92"/>'));
    }
    if (mark === 'C_RING') {
      return svgToDataUri(disc(bg,
        '<path d="M22.5 18.8a7 7 0 1 1 0-5.6h-3.6a3.9 3.9 0 1 0 0 5.6h3.6z" fill="#FFFFFF"/>'));
    }
    if (mark === 'TGT_RING') {
      return svgToDataUri(disc(bg,
        '<circle cx="16" cy="16" r="8.2" fill="none" stroke="#FFFFFF" stroke-width="3.2"/>' +
        '<circle cx="16" cy="16" r="3" fill="#FFFFFF"/>'));
    }
    if (mark === 'SPOT_WAVE' || mark === 'SP_WAVE') {
      return svgToDataUri(disc(bg,
        '<path d="M9 12.6c4.5-1.4 9.7-1.1 13.8 1.2M10 16.5c3.8-1.1 8-.8 11.5 1M11.2 20.1c2.9-.8 6-.6 8.8.8" fill="none" stroke="' + fg + '" stroke-width="2.1" stroke-linecap="round"/>'));
    }
    if (mark === 'BMW_Q') {
      return svgToDataUri(disc('#111827',
        '<circle cx="16" cy="16" r="9.6" fill="#FFFFFF"/>' +
        '<path d="M16 16V6.6A9.4 9.4 0 0 0 6.6 16H16zM16 16v9.4a9.4 9.4 0 0 0 9.4-9.4H16z" fill="#0066B1"/>',
        'rgba(255,255,255,0.4)'));
    }
    const sz = mark.length >= 3 ? 9.5 : mark.length === 2 ? 11.8 : 16.5;
    return svgToDataUri(disc(bg, labelText(mark, fg, sz, mark.length === 1 ? 22 : 20.3)));
  }

  const EXCHANGE_COUNTRY = {
    US: 'US', EXT: 'US', UK: 'GB', DE: 'DE', FR: 'FR', CA: 'CA', HK: 'HK', JP: 'JP', NL: 'NL',
  };

  function hashColor(str) {
    const pal = ['#1D4ED8', '#0F766E', '#6D28D9', '#BE123C', '#C2410C', '#0369A1', '#4338CA', '#047857', '#B45309', '#334155'];
    let h = 0;
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
    return pal[h % pal.length];
  }

  function cleanTicker(symbol) {
    const s = String(symbol || '').trim();
    const raw = s.includes(':') ? s.split(':').pop() || s : s;
    return raw.toUpperCase().replace(/[^A-Z0-9.-]/g, '');
  }

  function getIconEntry(symbol) {
    const key = cleanTicker(symbol);
    if (!key) return null;
    if (uriCache.has(key)) return uriCache.get(key);

    let entry = null;
    if (SPECIAL_ICONS[key]) {
      entry = SPECIAL_ICONS[key]();
    } else if ((entry = commodityIcons(key))) {
      // handled
    } else if ((entry = resolveCrypto(key))) {
      // handled
    } else if (/^[A-Z]{6}$/.test(key) && CCY_TO_FLAG[key.slice(0, 3)] && CCY_TO_FLAG[key.slice(3, 6)]) {
      entry = makeDualFlag(key.slice(0, 3), key.slice(3, 6));
    } else {
      const [root, suffix] = key.split('.');
      if (BRANDS[root]) {
        const [bg, fg, mark] = BRANDS[root];
        entry = renderBrand(bg, fg, mark);
      } else {
        const short = (root || key).replace(/(SPOT|USD|USDT)$/g, '').slice(0, 2) || key.slice(0, 2);
        const bg = hashColor(root || key);
        const flagKey = suffix && EXCHANGE_COUNTRY[suffix];
        const flagCorner = flagKey && FLAG_ART[flagKey]
          ? '<g clip-path="url(#__ID__c)"><g transform="translate(20 20) scale(0.34)">' + FLAG_ART[flagKey] + '</g></g>' +
            '<circle cx="25.4" cy="25.4" r="5.4" fill="none" stroke="#FFFFFF" stroke-width="1.2"/>'
          : '';
        const defs = flagCorner ? '<clipPath id="__ID__c"><circle cx="25.4" cy="25.4" r="5.3"/></clipPath>' : '';
        entry = svgToDataUri(disc(bg, labelText(short, '#FFFFFF', short.length >= 2 ? 11.4 : 14.5, 20.4) + flagCorner, 'rgba(255,255,255,0.16)'), defs);
      }
    }

    if (uriCache.size > 700) uriCache.delete(uriCache.keys().next().value);
    uriCache.set(key, entry);
    return entry;
  }

  function injectStyles() {
    if (document.getElementById('nc-symbol-icons-style')) return;
    const style = document.createElement('style');
    style.id = 'nc-symbol-icons-style';
    style.textContent =
      'html body .nc-sym-logo,' +
      'html body .vela-statusline .vela-sl-avatar.nc-sym-logo{' +
      'position:relative!important;' +
      'display:inline-flex!important;' +
      'align-items:center!important;' +
      'justify-content:center!important;' +
      'flex-shrink:0!important;' +
      'background-color:transparent!important;' +
      'background-image:var(--nc-sym-url)!important;' +
      'background-size:100% 100%!important;' +
      'background-position:center!important;' +
      'background-repeat:no-repeat!important;' +
      'border:0!important;' +
      'box-shadow:none!important;' +
      'color:transparent!important;' +
      'font-size:0!important;' +
      'line-height:0!important;' +
      'padding:0!important;' +
      'overflow:visible!important;' +
      'border-radius:50%!important;' +
      '}' +
      'html body .nc-sym-logo[data-nc-sym-shape="sq"],' +
      'html body .vela-statusline .vela-sl-avatar.nc-sym-logo[data-nc-sym-shape="sq"]{border-radius:0!important;}' +
      'html body .nc-sym-logo>*,' +
      'html body .vela-statusline .vela-sl-avatar.nc-sym-logo>*{display:none!important;visibility:hidden!important;}';
    (document.head || document.documentElement).appendChild(style);
  }

  function applyToElement(el, symbol, forcedSize) {
    if (!el || !symbol) return false;
    const clean = cleanTicker(symbol);
    if (!clean) return false;
    if (el.dataset.ncSymIcon === clean && el.classList?.contains?.('nc-sym-logo') && el.style?.getPropertyValue?.('--nc-sym-url')) {
      if (forcedSize && el.style.width !== forcedSize + 'px') {
        el.style.setProperty('width', forcedSize + 'px', 'important');
        el.style.setProperty('height', forcedSize + 'px', 'important');
      }
      return true;
    }
    const entry = getIconEntry(symbol);
    if (!entry) return false;
    injectStyles();
    el.dataset.ncSymIcon = clean;
    el.dataset.ncSymShape = entry.square ? 'sq' : 'rd';
    el.classList.add('nc-sym-logo');
    el.style.setProperty('--nc-sym-url', 'url("' + entry.uri + '")');
    el.style.setProperty('background-color', 'transparent', 'important');
    el.style.setProperty('background-image', 'url("' + entry.uri + '")', 'important');
    el.style.setProperty('background-size', '100% 100%', 'important');
    el.style.setProperty('background-position', 'center', 'important');
    el.style.setProperty('background-repeat', 'no-repeat', 'important');
    el.style.setProperty('border-radius', entry.square ? '0px' : '50%', 'important');
    if (forcedSize) {
      el.style.setProperty('width', forcedSize + 'px', 'important');
      el.style.setProperty('height', forcedSize + 'px', 'important');
    }
    return true;
  }

  function applyAvatar(avatar, symbol) {
    if (!avatar || !symbol) return false;
    return applyToElement(avatar, symbol, 18);
  }

  function scanSurface() {
    // 1. Chart statusline avatars (all brokers: FXCM, PEPPERSTONE, BINANCE, INDIA, etc.)
    const ws = window.__ncActiveWorkspace;
    const cells = ws?.cells?.() || [];
    for (const entry of cells) {
      const chart = entry?.chart;
      const sym = chart?.market?.symbol;
      if (!sym) continue;
      const renderer = chart?.renderer?.renderer || chart?.renderer;
      const cellEl = renderer?.wrapper?.closest?.('.vela-cell');
      const avatar = cellEl?.querySelector?.('.vela-sl-avatar');
      if (avatar) applyAvatar(avatar, sym);
    }

    // 2. Watchlist rows ([data-symbol])
    const rows = document.querySelectorAll('[data-symbol]');
    for (const row of rows) {
      const sym = row.getAttribute('data-symbol');
      if (!sym) continue;
      const badge = row.querySelector('button[data-flag] + span');
      if (badge) applyToElement(badge, sym, 18);
    }

    // 3. Watchlist active symbol detail card (bottom card inside sidebar)
    const activeSym = window.__ncWatchlistCtrl?.activeSymbol || ws?.active?.chart?.market?.symbol;
    if (activeSym) {
      const sideCards = document.querySelectorAll('.border-t [class*="gap-2.5"] > span[aria-hidden="true"]');
      for (const sideCard of sideCards) {
        if (sideCard.style.width === '26px' || sideCard.dataset.ncSymIcon) {
          applyToElement(sideCard, activeSym, 26);
        }
      }
    }

    // 4. Symbol Search modal rows
    const searchInput = document.querySelector('input[placeholder^="Symbol, description"]');
    if (searchInput) {
      const dialog = searchInput.closest('[role="dialog"]') || searchInput.parentElement?.parentElement;
      if (dialog) {
        const buttons = dialog.querySelectorAll('button');
        for (const btn of buttons) {
          const tickerEl = btn.querySelector(':scope > div span.font-mono') || btn.querySelector('div > span.font-mono');
          if (!tickerEl) continue;
          const badge = btn.querySelector(':scope > span[aria-hidden="true"]');
          if (!badge) continue;
          const t = (tickerEl.textContent || '').trim().toUpperCase().replaceAll('/', '');
          if (t) applyToElement(badge, t, 32);
        }
      }
    }
  }

  let scanRaf = 0;
  let scanTimer = 0;
  let lastScanAt = 0;
  function scheduleScan(force = false) {
    if (document.hidden || scanRaf) return;
    const renderer = window.__ncActiveWorkspace?.active?.chart?.renderer;
    if (renderer && performance.now() < ((renderer?.renderer || renderer)?.__ncInteractionUntil || 0)) {
      if (!scanTimer) scanTimer = setTimeout(() => { scanTimer = 0; scheduleScan(true); }, 160);
      return;
    }
    const waitMs = force ? 0 : Math.max(0, 220 - (Date.now() - lastScanAt));
    if (waitMs > 0) {
      if (!scanTimer) {
        scanTimer = setTimeout(() => { scanTimer = 0; scheduleScan(true); }, waitMs);
      }
      return;
    }
    scanRaf = requestAnimationFrame(() => {
      scanRaf = 0;
      lastScanAt = Date.now();
      if (document.hidden) return;
      try {
        scanSurface();
      } catch {}
    });
  }

  if (typeof document !== 'undefined') {
    const startObserver = () => {
      injectStyles();
      scheduleScan(true);
      const target = document.body || document.documentElement;
      if (target && typeof MutationObserver === 'function') {
        new MutationObserver(muts => {
          if (document.hidden) return;
          // Ignore pure OHLC/statusline text churn inside active chart cells.
          let relevant = false;
          for (let i = 0; i < muts.length; i++) {
            const m = muts[i];
            if (!m.addedNodes?.length || !Array.prototype.some.call(m.addedNodes, node => node.nodeType === 1)) continue;
            const tgt = m.target;
            if (tgt instanceof Element && (tgt.closest?.('.vela-sl-ohlc') || tgt.closest?.('.vela-sl-price'))) continue;
            relevant = true;
            break;
          }
          if (relevant) scheduleScan(false);
        }).observe(target, { childList: true, subtree: true });
      }
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', startObserver, { once: true });
    } else {
      startObserver();
    }
    for (const ev of ['noobchart:workspace-mounted', 'noobchart:tabs-changed', 'noobchart:watchlist-mount', 'noobchart:open-symbol-search']) {
      window.addEventListener(ev, () => scheduleScan(true));
    }
    setInterval(() => scheduleScan(false), 1800);
  }

  window.__ncSymbolIcons = {
    getIconEntry,
    getDataUri: symbol => getIconEntry(symbol)?.uri || '',
    applyToElement,
    applyAvatar,
    scanSurface,
  };
})();
