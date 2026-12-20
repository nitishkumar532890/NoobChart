import { spawn } from 'node:child_process';

const DATA_FEED_PORT = Number(process.env.FEED_PORT || 8081);
const WORKER_PORT = Number(process.env.WORKER_PORT || 8082);
const WEB_PORT = Number(process.env.PORT || 8080);
const DATA_FEED_URL = process.env.DATA_FEED_URL || `http://127.0.0.1:${DATA_FEED_PORT}`;
const SYNC_WORKER_URL = process.env.SYNC_WORKER_URL || `http://127.0.0.1:${WORKER_PORT}`;

const children = new Set();
let shuttingDown = false;

function launch(name, extraEnv) {
  const maxMem = Math.max(128, Number(process.env.NODE_MEM_MB || 512));
  const child = spawn(process.execPath, [`--max-old-space-size=${maxMem}`, 'server.mjs'], {
    env: {
      ...process.env,
      NODE_ENV: process.env.NODE_ENV || 'production',
      NOOBCHART_TELEGRAM_ENABLED: process.env.NOOBCHART_TELEGRAM_ENABLED || '0',
      ...extraEnv,
    },
    stdio: 'inherit',
  });
  children.add(child);
  child.on('exit', (code, signal) => {
    children.delete(child);
    if (!shuttingDown) {
      console.error(`[cluster] ${name} exited (${signal || code}); restarting in 1s`);
      setTimeout(() => {
        if (!shuttingDown) launch(name, extraEnv);
      }, 1000);
    }
  });
  return child;
}

launch('feed', { PORT: String(DATA_FEED_PORT), NOOBCHART_FEED_ONLY: '1', NODE_ROLE: 'feed' });
setTimeout(() => {
  if (!shuttingDown) {
    launch('worker', {
      PORT: String(WORKER_PORT),
      NOOBCHART_WORKER_ONLY: '1',
      NODE_ROLE: 'worker',
      DATA_FEED_URL,
      WARM_TARGET_URL: `http://127.0.0.1:${WEB_PORT}`,
    });
    launch('web', {
      PORT: String(WEB_PORT),
      NODE_ROLE: 'web',
      DATA_FEED_URL,
      SYNC_WORKER_URL,
      NOOBCHART_DISABLE_FALLBACK_BRIDGE: '1',
    });
  }
}, 400);

function shutdown() {
  shuttingDown = true;
  for (const c of children) {
    try { c.kill('SIGTERM'); } catch {}
  }
  setTimeout(() => process.exit(0), 500);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
