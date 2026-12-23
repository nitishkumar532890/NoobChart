// Stages the Azure FXCM server modules side by side in a temp directory, the same flat layout
// as the VM install (/opt/noobchart-fxcm), so `./canonical-bars.mjs` style imports resolve the
// way they do in production. Tests import the staged copies, never `azure-fxcm/server.mjs`
// (it starts an HTTP server and spawns the ingestor at load time).
//
// Usage with node:test:
//   import { after } from 'node:test';
//   import { stageServer } from './helpers/stage-server.mjs';
//   const staged = await stageServer();
//   after(() => staged.cleanup());
//   const db = staged.openDb(); // ':memory:' candle store, closed by cleanup()
//
// `repair-candles.mjs` is staged and imported only when it exists. It must not run its CLI on
// import (guard `main()` with an `import.meta.url` vs `process.argv[1]` check).
import { mkdtemp, copyFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// [source relative to the repo root, required]
const SERVER_FILES = Object.freeze([
  ['azure-fxcm/candle-db.mjs', true],
  ['azure-fxcm/repair-candles.mjs', false],
  ['desktop/fxcm/canonical-bars.mjs', true],
  ['desktop/fxcm/calendar-history.mjs', true],
  ['desktop/fxcm/altare-months.mjs', true],
]);

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

export async function stageServer() {
  const dir = await mkdtemp(path.join(tmpdir(), 'nc-fxcm-server-'));
  const staged = new Set();
  const dbs = new Set();
  let cleaned = false;

  async function cleanup() {
    if (cleaned) return;
    cleaned = true;
    for (const db of dbs) {
      try { db.close(); } catch {}
    }
    dbs.clear();
    await rm(dir, { recursive: true, force: true });
  }

  try {
    for (const [rel, required] of SERVER_FILES) {
      const src = path.join(ROOT, rel);
      if (!(await exists(src))) {
        if (required) throw new Error(`stageServer: missing ${rel}`);
        continue;
      }
      const name = path.basename(rel);
      await copyFile(src, path.join(dir, name));
      staged.add(name);
    }

    // Each call uses a fresh directory, so every import is a new module instance.
    const importStaged = name => {
      if (!staged.has(name)) throw new Error(`stageServer: ${name} is not staged`);
      return import(pathToFileURL(path.join(dir, name)).href);
    };

    const [candleDb, canonicalBars, calendarHistory, altareMonths] = await Promise.all([
      importStaged('candle-db.mjs'),
      importStaged('canonical-bars.mjs'),
      importStaged('calendar-history.mjs'),
      importStaged('altare-months.mjs'),
    ]);
    const repair = staged.has('repair-candles.mjs') ? await importStaged('repair-candles.mjs') : null;

    // Opens an in-memory candle store from the staged candle-db. Closed by cleanup().
    function openDb() {
      const db = candleDb.createCandleDB(':memory:');
      dbs.add(db);
      return db;
    }

    return {
      dir,
      files: [...staged],
      candleDb,
      canonicalBars,
      calendarHistory,
      altareMonths,
      repair,
      repairPath: repair ? path.join(dir, 'repair-candles.mjs') : null,
      importStaged,
      openDb,
      cleanup,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
