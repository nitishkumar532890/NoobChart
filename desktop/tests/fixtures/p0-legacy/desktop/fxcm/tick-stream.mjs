// Local FXCM tick stream for the Mac engine (.kiro/specs/fxcm-candle-sync-lag, design.md §7).
//
// The Azure server pushes every tick on an authenticated SSE route (`/api/fxcm/stream`,
// `event: tick` + JSON `data:` frames, `: ping` comments every 15 s). The Mac engine keeps one
// connection open and answers the WebView's `ticks` polls from a local buffer that follows the
// server's `ticks` op exactly, so a poll no longer waits for an HTTPS round trip. Whenever the
// local buffer cannot prove it holds every tick the server would return, `answer` returns null
// and the caller polls over HTTPS as before.
//
// Only the Mac engine uses this module. The bearer key is sent in the Authorization header and
// is never stored in status, errors, telemetry or answers.

const DEFAULT_RING_MAX = 240;
const DEFAULT_RING_KEEP = 180;
const DEFAULT_MAX_AGE_MS = 60_000;
const MAX_WANTED = 24;

// Health window: the stream answers only while it is connected, any event (tick or ping) arrived
// within 20 s and a tick arrived within 5 s.
export const STREAM_EVENT_MAX_AGE_MS = 20_000;
export const STREAM_TICK_MAX_AGE_MS = 5_000;
export const STREAM_BACKOFF_MIN_MS = 1_000;
export const STREAM_BACKOFF_MAX_MS = 30_000;
// A connection that delivered a tick or stayed open this long resets the backoff.
const STREAM_STABLE_MS = 60_000;
const STREAM_CONNECT_TIMEOUT_MS = 15_000;
const STREAM_WATCHDOG_MS = 5_000;
const PARSER_MAX_BUFFER = 1 << 20;

const noop = () => {};
const unrefTimer = (t) => {
  if (t && typeof t.unref === 'function') t.unref();
  return t;
};

// --- SSE parser ---

// Stateful text/event-stream parser. `push(chunk)` accepts a string or bytes (Uint8Array /
// ArrayBuffer, decoded as streaming UTF-8 so multi-byte characters may be split across chunks)
// and returns the tick objects completed by that chunk, in order. It follows the WHATWG
// event-stream rules: LF, CRLF or CR line endings (a CRLF split across chunks is one line end),
// `:` comment lines, multi-line `data:` joined with "\n", one optional space after the colon,
// unknown fields ignored, a blank line dispatches. Only `event: tick` frames whose data is a JSON
// object are returned; other events and malformed JSON are dropped.
export function createSseParser({ maxBuffer = PARSER_MAX_BUFFER } = {}) {
  let decoder = null;
  let buf = '';
  let started = false;
  let skipLine = false;
  let eventType = '';
  let data = [];
  let dataLen = 0;
  let oversized = false;

  function dispatch(out) {
    const type = eventType || 'message';
    const drop = oversized;
    eventType = '';
    oversized = false;
    if (!data.length || drop) {
      data = [];
      dataLen = 0;
      return;
    }
    const payload = data.join('\n');
    data = [];
    dataLen = 0;
    if (type !== 'tick') return;
    try {
      const v = JSON.parse(payload);
      if (v && typeof v === 'object' && !Array.isArray(v)) out.push(v);
    } catch {}
  }

  function handleLine(line, out) {
    if (line === '') return dispatch(out);
    if (line.charCodeAt(0) === 58) return; // ':' comment, e.g. ": ping"
    const c = line.indexOf(':');
    let field = line;
    let value = '';
    if (c !== -1) {
      field = line.slice(0, c);
      value = line.slice(c + 1);
      if (value.charCodeAt(0) === 32) value = value.slice(1);
    }
    if (field === 'event') {
      eventType = value;
    } else if (field === 'data') {
      if (oversized) return;
      dataLen += value.length + 1;
      if (dataLen > maxBuffer) {
        // Oversized event: drop it whole (up to its blank line) instead of growing without bound.
        oversized = true;
        data = [];
        dataLen = 0;
        return;
      }
      data.push(value);
    }
    // `id`, `retry` and unknown fields are ignored.
  }

  function toText(chunk) {
    if (typeof chunk === 'string') return chunk;
    let bytes = null;
    if (chunk instanceof ArrayBuffer) bytes = new Uint8Array(chunk);
    else if (ArrayBuffer.isView(chunk)) bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    if (!bytes) return '';
    decoder ??= new TextDecoder('utf-8');
    return decoder.decode(bytes, { stream: true });
  }

  function push(chunk) {
    const out = [];
    const text = toText(chunk);
    if (!text) return out;
    buf += text;
    if (!started) {
      if (buf.charCodeAt(0) === 0xfeff) buf = buf.slice(1);
      if (!buf) return out;
      started = true;
    }
    let pos = 0;
    const n = buf.length;
    for (;;) {
      let i = pos;
      while (i < n) {
        const ch = buf.charCodeAt(i);
        if (ch === 10 || ch === 13) break;
        i++;
      }
      if (i >= n) break;
      let next = i + 1;
      if (buf.charCodeAt(i) === 13) {
        // A trailing CR may be the first half of a CRLF split across chunks: wait for more data.
        if (i + 1 >= n) break;
        if (buf.charCodeAt(i + 1) === 10) next = i + 2;
      }
      if (skipLine) skipLine = false;
      else handleLine(buf.slice(pos, i), out);
      pos = next;
    }
    buf = pos ? buf.slice(pos) : buf;
    if (buf.length > maxBuffer) {
      // A line that never ends: discard it up to its terminator. An overlong `data` line makes
      // its event oversized, as it does when the line arrives complete, so the event is dropped
      // whole instead of being dispatched with its earlier data lines only.
      if (buf.startsWith('data:')) {
        oversized = true;
        data = [];
        dataLen = 0;
      }
      buf = '';
      skipLine = true;
    }
    return out;
  }

  function reset() {
    decoder = null;
    buf = '';
    started = false;
    skipLine = false;
    eventType = '';
    data = [];
    dataLen = 0;
    oversized = false;
  }

  return { push, reset };
}

// --- Local tick buffer ---

const isTick = (t) =>
  Boolean(t) &&
  typeof t.ticker === 'string' &&
  t.ticker.length > 0 &&
  t.ticker.length <= 64 &&
  Number.isSafeInteger(t.seq) &&
  t.seq > 0 &&
  Number.isFinite(t.time) &&
  Number.isFinite(t.bid);

const copyTick = (t) => ({ ticker: t.ticker, time: t.time, bid: t.bid, ask: t.ask, seq: t.seq });

// Same parsing as the server's `ticks` op: comma list, first 24 entries, trimmed, upper-cased,
// empty entries dropped, duplicates removed in first-seen order.
function parseWanted(wanted) {
  const raw = Array.isArray(wanted) ? wanted.join(',') : String(wanted || '');
  return new Set(
    raw
      .split(',')
      .slice(0, MAX_WANTED)
      .map((x) => x.trim().toUpperCase())
      .filter(Boolean),
  );
}

// Mirror of the server's tick state for one stream: per-ticker rings (push, trim to `ringKeep`
// once longer than `ringMax`), latest quote per ticker and the newest seq.
//
// Continuity: `connectSeq` is the first seq of the current unbroken run of ticks. The buffer holds
// every tick with seq >= connectSeq, so a snapshot can answer `since >= connectSeq - 1`. Call
// `beginConnection()` on every new stream connection. The first tick after it decides:
//   - seq < lastSeq - 1: the server restarted (seq starts again at 1), so the buffer resets first;
//   - seq <= lastSeq: a tick already held, ignored;
//   - seq === lastSeq + 1: nothing was missed, connectSeq is kept;
//   - otherwise ticks were missed, connectSeq moves to this seq.
// On the same connection, ticks with seq <= lastSeq are ignored.
//
// Each quote also records the server seq it is known to be current through (`quoteAsOf`): its own
// seq for a stream tick, the response seq for a seeded HTTPS quote. A snapshot uses a quote only
// when that is >= connectSeq - 1, because every later tick of the ticker then reached the buffer.
export function createTickBuffer({
  ringMax = DEFAULT_RING_MAX,
  ringKeep = DEFAULT_RING_KEEP,
  maxAgeMs = DEFAULT_MAX_AGE_MS,
} = {}) {
  const rings = new Map();
  const quotes = new Map();
  const quoteAsOf = new Map();
  let lastSeq = 0;
  let connectSeq = 0;
  let awaitingFirst = true;
  let resets = 0;

  function reset() {
    rings.clear();
    quotes.clear();
    quoteAsOf.clear();
    lastSeq = 0;
    connectSeq = 0;
    resets++;
  }

  function beginConnection() {
    awaitingFirst = true;
  }

  // Returns the stored tick copy when accepted, otherwise null.
  function push(raw) {
    if (!isTick(raw)) return null;
    const seq = raw.seq;
    if (awaitingFirst) {
      if (lastSeq > 0 && seq < lastSeq - 1) reset();
      else if (seq <= lastSeq) return null;
      if (!(connectSeq > 0 && seq === lastSeq + 1)) connectSeq = seq;
      awaitingFirst = false;
    } else if (seq <= lastSeq) {
      return null;
    }
    const tick = copyTick(raw);
    lastSeq = seq;
    const q = quotes.get(tick.ticker);
    if (!q || q.seq < seq) {
      quotes.set(tick.ticker, tick);
      quoteAsOf.set(tick.ticker, seq);
    }
    let ring = rings.get(tick.ticker);
    if (!ring) {
      ring = [];
      rings.set(tick.ticker, ring);
    }
    ring.push(tick);
    if (ring.length > ringMax) ring.splice(0, ring.length - ringKeep);
    return tick;
  }

  // Quotes from an HTTPS `ticks` response built at server seq `asOf` (the response's `seq`). The
  // newer quote (higher seq) wins; rings are untouched. The same quote seen in a later response
  // is known current through that later seq.
  function seedQuotes(list, asOf = 0) {
    if (!Array.isArray(list)) return;
    const at = Number.isSafeInteger(asOf) && asOf > 0 ? asOf : 0;
    for (const raw of list) {
      if (!isTick(raw)) continue;
      const through = Math.max(at, raw.seq);
      const q = quotes.get(raw.ticker);
      if (!q || q.seq < raw.seq) {
        quotes.set(raw.ticker, copyTick(raw));
        quoteAsOf.set(raw.ticker, through);
      } else if (q.seq === raw.seq && (quoteAsOf.get(raw.ticker) || 0) < through) {
        quoteAsOf.set(raw.ticker, through);
      }
    }
  }

  // `{ seq, quotes, ticks }` with the server `ticks` op semantics, or null when the buffer cannot
  // prove the server would return the same: no tick yet, `since < connectSeq - 1`, a wanted ticker
  // without a quote known current through connectSeq - 1, or `ringKeep` or more ticks of one
  // wanted ticker newer than `since` (the server's ring also holds ticks from before this
  // connection, so its 240 -> 180 trims fall at other points than the local ones; both always
  // keep at least the newest `ringKeep`).
  function snapshot({ wanted, since = 0, now = Date.now() } = {}) {
    if (!(connectSeq > 0)) return null;
    const from = Math.max(0, Number(since) || 0);
    if (from < connectSeq - 1) return null;
    const want = parseWanted(wanted);
    const outQuotes = [];
    for (const t of want) {
      const q = quotes.get(t);
      if (!q || !((quoteAsOf.get(t) || 0) >= connectSeq - 1)) return null;
      outQuotes.push(copyTick(q));
    }
    const cutoff = now - maxAgeMs;
    const ticks = [];
    for (const t of want) {
      const ring = rings.get(t);
      if (!ring) continue;
      let n = 0;
      for (let i = ring.length - 1; i >= 0; i--) {
        const q = ring[i];
        if (q.seq <= from || q.time <= cutoff) break;
        if (++n >= ringKeep) return null;
        ticks.push(copyTick(q));
      }
    }
    ticks.sort((a, b) => a.seq - b.seq);
    return { seq: lastSeq, quotes: outQuotes, ticks };
  }

  return {
    push,
    seedQuotes,
    snapshot,
    beginConnection,
    reset,
    get lastSeq() {
      return lastSeq;
    },
    get connectSeq() {
      return connectSeq;
    },
    get awaitingFirst() {
      return awaitingFirst;
    },
    get resets() {
      return resets;
    },
  };
}

// --- Stream client ---

function isAllowedStreamUrl(raw) {
  try {
    const u = new URL(String(raw || ''));
    const host = u.hostname.toLowerCase();
    if (u.username || u.password) return false;
    return u.protocol === 'https:' || (u.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost'));
  } catch {
    return false;
  }
}

// Short, secret-free error codes. Error messages are never used because a fetch error message
// can contain the request URL.
function errorCode(e) {
  if (e?.name === 'AbortError' || e?.name === 'TimeoutError') return 'aborted';
  const code = e?.cause?.code ?? e?.code;
  if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(code)) return code;
  return 'network';
}

// Keeps one authenticated SSE connection to `url` (the server's `/api/fxcm/stream`) and fills a
// tick buffer from it. Reconnects after 1 s, 2 s, 4 s ... up to 30 s; a connection that delivered
// a tick or stayed open for 60 s resets the delay to 1 s.
//
// `answer(p, meta)`: for `p.op === 'ticks'` (same `symbol` / `since` params as the HTTPS poll)
// returns `{ phase, count, seq, quotes, ticks }`, the shape of the server's `ticks` op, where
// `meta = { phase, count }` comes from the latest server response the caller holds. Returns null
// (the caller then polls over HTTPS) when the stream is closed, disconnected, waiting for the
// first tick of a new connection, silent (no event within 20 s or no tick within 5 s), when
// `meta` is missing or not `ready`, when `since` is ahead of the newest local seq (stream behind
// or server restarted), when `since < connectSeq - 1`, or when the buffer snapshot cannot prove
// the server's answer (a wanted ticker without a current quote, or too many ticks since `since`).
// `seedQuotes(quotes, seq)` takes the quotes and `seq` of every ready HTTPS `ticks` response.
export function createTickStream({
  url,
  key,
  fetchImpl = null,
  now = Date.now,
  onTick = null,
  buffer = createTickBuffer(),
} = {}) {
  if (!isAllowedStreamUrl(url)) throw new TypeError('tick-stream: invalid url');
  if (typeof key !== 'string' || !key || /\s/.test(key)) throw new TypeError('tick-stream: invalid key');
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : (...args) => globalThis.fetch(...args);
  const streamUrl = String(url);
  const authHeader = 'Bearer ' + key;

  let closed = false;
  let state = 'connecting';
  let ctrl = null;
  let reader = null;
  let abortReason = '';
  let retryTimer = null;
  let retryAt = 0;
  let backoffMs = STREAM_BACKOFF_MIN_MS;
  let attemptAt = 0;
  let openedAt = 0;
  let lastEventAt = 0;
  let lastTickAt = 0;
  let gotTick = false;
  let lastError = '';
  let lastFallback = '';
  const counters = { attempts: 0, connects: 0, ticks: 0, localAnswers: 0, fallbacks: 0 };

  function abortCurrent(reason) {
    if (!abortReason) abortReason = reason;
    try {
      ctrl?.abort();
    } catch {}
    try {
      reader?.cancel().catch(noop);
    } catch {}
  }

  function accept(raw) {
    const tick = buffer.push(raw);
    if (!tick) return;
    lastTickAt = now();
    gotTick = true;
    counters.ticks++;
    if (onTick) {
      try {
        onTick(copyTick(tick));
      } catch {}
    }
  }

  async function connectOnce() {
    const c = new AbortController();
    ctrl = c;
    abortReason = '';
    gotTick = false;
    openedAt = 0;
    attemptAt = now();
    counters.attempts++;
    state = 'connecting';
    let res;
    try {
      res = await doFetch(streamUrl, {
        method: 'GET',
        headers: { Authorization: authHeader, Accept: 'text/event-stream', 'Cache-Control': 'no-cache' },
        redirect: 'error',
        cache: 'no-store',
        signal: c.signal,
      });
    } catch (e) {
      lastError = abortReason || errorCode(e);
      return;
    }
    const body = res?.body;
    const ctype = typeof res?.headers?.get === 'function' ? res.headers.get('content-type') : null;
    let failure = '';
    if (closed || c.signal.aborted) failure = abortReason || 'aborted';
    else if (!res?.ok) failure = 'http-' + (Number(res?.status) || 0);
    else if (!body || typeof body.getReader !== 'function') failure = 'no-body';
    else if (ctype && !/text\/event-stream/i.test(ctype)) failure = 'bad-type';
    if (failure) {
      lastError = failure;
      try {
        body?.cancel?.().catch(noop);
      } catch {}
      return;
    }
    const parser = createSseParser();
    const r = body.getReader();
    reader = r;
    state = 'open';
    openedAt = lastEventAt = now();
    counters.connects++;
    buffer.beginConnection();
    try {
      for (;;) {
        const { done, value } = await r.read();
        if (done) break;
        lastEventAt = now();
        for (const t of parser.push(value)) accept(t);
      }
      lastError = abortReason || 'ended';
    } catch (e) {
      lastError = abortReason || errorCode(e);
    } finally {
      reader = null;
      try {
        r.cancel().catch(noop);
      } catch {}
    }
  }

  async function run() {
    retryTimer = null;
    retryAt = 0;
    if (closed) return;
    await connectOnce();
    ctrl = null;
    if (closed) {
      state = 'closed';
      return;
    }
    if (gotTick || (openedAt && now() - openedAt >= STREAM_STABLE_MS)) backoffMs = STREAM_BACKOFF_MIN_MS;
    const delay = backoffMs;
    backoffMs = Math.min(STREAM_BACKOFF_MAX_MS, backoffMs * 2);
    state = 'waiting';
    retryAt = now() + delay;
    retryTimer = unrefTimer(setTimeout(run, delay));
  }

  // Aborts a connection that went silent (no data, not even a ping, for 20 s) or a connect that
  // hangs, so the retry loop reconnects.
  const watchdog = unrefTimer(
    setInterval(() => {
      if (closed || !ctrl) return;
      const t = now();
      if (state === 'open' && t - lastEventAt > STREAM_EVENT_MAX_AGE_MS) abortCurrent('stalled');
      else if (state === 'connecting' && t - attemptAt > STREAM_CONNECT_TIMEOUT_MS) abortCurrent('connect-timeout');
    }, STREAM_WATCHDOG_MS),
  );

  function isHealthy(t) {
    return (
      !closed &&
      state === 'open' &&
      !buffer.awaitingFirst &&
      lastEventAt > 0 &&
      t - lastEventAt <= STREAM_EVENT_MAX_AGE_MS &&
      lastTickAt > 0 &&
      t - lastTickAt <= STREAM_TICK_MAX_AGE_MS
    );
  }

  function fallback(reason) {
    counters.fallbacks++;
    lastFallback = reason;
    return null;
  }

  function answer(p, meta) {
    if (!p || p.op !== 'ticks') return null;
    const t = now();
    if (!isHealthy(t)) return fallback('unhealthy');
    if (!meta || meta.phase !== 'ready' || !Number.isFinite(meta.count)) return fallback('meta');
    const since = Math.max(0, Number(p.since) || 0);
    if (since > buffer.lastSeq) return fallback('ahead');
    const snap = buffer.snapshot({ wanted: p.symbol, since, now: t });
    if (!snap) return fallback(since < buffer.connectSeq - 1 ? 'gap' : 'incomplete');
    counters.localAnswers++;
    return { phase: meta.phase, count: meta.count, seq: snap.seq, quotes: snap.quotes, ticks: snap.ticks };
  }

  // Connection state and counters only: no key, no URL.
  function status() {
    const t = now();
    return {
      state,
      connected: state === 'open',
      healthy: isHealthy(t),
      lastEventAgeMs: lastEventAt ? t - lastEventAt : null,
      lastTickAgeMs: lastTickAt ? t - lastTickAt : null,
      retryInMs: retryAt ? Math.max(0, retryAt - t) : null,
      backoffMs,
      lastSeq: buffer.lastSeq,
      connectSeq: buffer.connectSeq,
      resets: buffer.resets,
      attempts: counters.attempts,
      connects: counters.connects,
      ticks: counters.ticks,
      localAnswers: counters.localAnswers,
      fallbacks: counters.fallbacks,
      lastFallback,
      lastError,
    };
  }

  function close() {
    if (closed) return;
    closed = true;
    state = 'closed';
    clearTimeout(retryTimer);
    retryTimer = null;
    retryAt = 0;
    clearInterval(watchdog);
    abortCurrent('closed');
  }

  run();

  return {
    answer,
    status,
    close,
    seedQuotes: (list, asOf) => buffer.seedQuotes(list, asOf),
    buffer,
  };
}
