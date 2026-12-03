// index.js - throttle-safe 24/7 mineflayer entry point with clean reconnects
const mineflayer = require('mineflayer');
const { pathfinder } = require('mineflayer-pathfinder');
const { startBrain } = require('./brain');

const cfg = {
  host: process.env.MC_HOST || 'privatesmp-14sP.aternos.me',
  port: Number(process.env.MC_PORT || 25565),
  username: process.env.MC_USERNAME || 'RANDOM_GAMEER',
  version: process.env.MC_VERSION || '1.21.11',
  auth: process.env.MC_AUTH || 'offline',
  hitsToFight: Number(process.env.HITS_TO_FIGHT || 2),
};

const log = (msg) => {
  console.log(`[bot] ${msg}`);
};

let activeBot = null;
let activeBrain = null;
let reconnectTimer = null;
let reconnectAttempt = 0;
let isConnecting = false;
let shuttingDown = false;

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function teardownCurrentBot() {
  if (activeBrain && typeof activeBrain.stop === 'function') {
    try { activeBrain.stop(); } catch (_) {}
  }
  activeBrain = null;

  if (activeBot) {
    try { activeBot.removeAllListeners(); } catch (_) {}
    try { activeBot.quit('reconnecting'); } catch (_) {}
    try { activeBot.end(); } catch (_) {}
  }
  activeBot = null;
}

function scheduleReconnect(reason = '') {
  if (shuttingDown || reconnectTimer) return;

  reconnectAttempt += 1;
  const isThrottled = /throttled|wait before reconnecting|too many connections/i.test(reason);
  const baseMs = isThrottled ? 15000 : 6000;
  const delayMs = Math.min(baseMs * Math.pow(1.4, Math.min(reconnectAttempt - 1, 5)), 60000);
  const seconds = Math.round(delayMs / 1000);

  log(`Disconnected${reason ? ` (${reason})` : ''}. Rejoining in ${seconds}s (attempt #${reconnectAttempt})...`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectBot();
  }, delayMs);
}

function connectBot() {
  if (shuttingDown || isConnecting) return;
  clearReconnectTimer();
  teardownCurrentBot();

  isConnecting = true;
  log(`Connecting ${cfg.username} to ${cfg.host}:${cfg.port} (version: ${cfg.version}) ...`);

  let bot;
  try {
    bot = mineflayer.createBot({
      host: cfg.host,
      port: cfg.port,
      username: cfg.username,
      version: cfg.version,
      auth: cfg.auth,
      hideErrors: false,
    });
  } catch (err) {
    isConnecting = false;
    log(`Create bot failed: ${err && err.message ? err.message : err}`);
    scheduleReconnect(err && err.message ? err.message : 'create_error');
    return;
  }

  activeBot = bot;
  try {
    bot.loadPlugin(pathfinder);
  } catch (err) {
    log(`Pathfinder plugin warning: ${err && err.message ? err.message : err}`);
  }

  let handledClose = false;
  const onClose = (reason) => {
    if (handledClose) return;
    handledClose = true;
    isConnecting = false;
    if (activeBrain && typeof activeBrain.stop === 'function') {
      try { activeBrain.stop(); } catch (_) {}
      activeBrain = null;
    }
    scheduleReconnect(reason);
  };

  bot._client.on('connect', () => {
    log('TCP connected to server');
  });

  bot.once('spawn', () => {
    isConnecting = false;
    reconnectAttempt = 0;
    log(`Spawned in world at ${bot.entity && bot.entity.position ? bot.entity.position.floored().toString() : 'unknown'}`);

    if (!activeBrain && !shuttingDown) {
      try {
        activeBrain = startBrain(bot, cfg, (m) => console.log(`[brain] ${m}`));
      } catch (err) {
        log(`Brain start error: ${err && err.message ? err.message : err}`);
      }
    }
  });

  bot.on('kicked', (reason) => {
    let text = '';
    try {
      text = typeof reason === 'string' ? reason : JSON.stringify(reason);
    } catch (_) {
      text = String(reason || '');
    }
    log(`Kicked: ${text}`);
    onClose(text);
  });

  bot.on('error', (err) => {
    const msg = err && err.message ? err.message : String(err || 'error');
    log(`Error: ${msg}`);
    if (/throttled|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket closed/i.test(msg)) {
      onClose(msg);
    }
  });

  bot.on('end', (reason) => {
    onClose(typeof reason === 'string' ? reason : 'end');
  });
}

process.on('uncaughtException', (err) => {
  const msg = err && err.message ? err.message : String(err);
  log(`Uncaught exception: ${msg}`);
  if (!shuttingDown) {
    isConnecting = false;
    onCloseGlobal(msg);
  }
});

process.on('unhandledRejection', (reason) => {
  const msg = reason && reason.message ? reason.message : String(reason);
  log(`Unhandled rejection: ${msg}`);
});

function onCloseGlobal(msg) {
  if (activeBrain && typeof activeBrain.stop === 'function') {
    try { activeBrain.stop(); } catch (_) {}
    activeBrain = null;
  }
  scheduleReconnect(msg);
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    shuttingDown = true;
    clearReconnectTimer();
    teardownCurrentBot();
    log('Shutting down cleanly...');
    process.exit(0);
  });
}

connectBot();
