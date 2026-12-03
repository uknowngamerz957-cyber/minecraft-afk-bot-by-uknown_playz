// index.js - 24/7 mineflayer entry with throttle backoff & alt account rotation on ban
const mineflayer = require('mineflayer');
const { pathfinder } = require('mineflayer-pathfinder');
const { startBrain } = require('./brain');

const ALT_USERNAMES = [
  'Ukndf',
  'RANDOM_GAMMES',
  'FreefireLofver',
  'Hillfighter001',
];

const cfg = {
  host: process.env.MC_HOST || 'privatesmp-14sP.aternos.me',
  port: Number(process.env.MC_PORT || 25565),
  usernames: process.env.MC_USERNAMES
    ? process.env.MC_USERNAMES.split(',').map((s) => s.trim()).filter(Boolean)
    : ALT_USERNAMES,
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
let altIndex = 0;
let currentUsername = cfg.usernames[0] || 'Ukndf';
let isConnecting = false;
let shuttingDown = false;
const bannedNames = new Set();

function pickNextUsername(rotateBecauseBan = false) {
  const pool = cfg.usernames.length ? cfg.usernames : ALT_USERNAMES;
  if (rotateBecauseBan) {
    bannedNames.add(currentUsername);
    log(`Account "${currentUsername}" marked as banned/blocked. Switching to next alt...`);
  }

  for (let i = 0; i < pool.length; i++) {
    const idx = (altIndex + (rotateBecauseBan ? 1 : 0) + i) % pool.length;
    const candidate = pool[idx];
    if (!bannedNames.has(candidate)) {
      altIndex = idx;
      currentUsername = candidate;
      return currentUsername;
    }
  }

  // Agar sab names try ho chuke hain toh reset karke agla rotate karo
  bannedNames.clear();
  altIndex = (altIndex + 1) % pool.length;
  currentUsername = pool[altIndex];
  log(`All listed accounts tried once; cycling back to "${currentUsername}".`);
  return currentUsername;
}

function isBanMessage(text = '') {
  return /\bban\b|\bbanned\b|\byou are banned\b|\bpermanently banned\b|\bblacklist\b|\bblacklisted\b/i.test(text);
}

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

function scheduleReconnect(reason = '', rotateOnBan = false) {
  if (shuttingDown || reconnectTimer) return;

  if (rotateOnBan) {
    pickNextUsername(true);
    reconnectAttempt = 0;
  } else {
    reconnectAttempt += 1;
  }

  const isThrottled = /throttled|wait before reconnecting|too many connections/i.test(reason);
  const baseMs = rotateOnBan ? 5000 : isThrottled ? 15000 : 6000;
  const delayMs = Math.min(baseMs * Math.pow(1.35, Math.min(reconnectAttempt, 5)), 60000);
  const seconds = Math.round(delayMs / 1000);

  log(`Rejoining as "${currentUsername}" in ${seconds}s...`);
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
  log(`Connecting ${currentUsername} to ${cfg.host}:${cfg.port} (version: ${cfg.version}) ...`);

  let bot;
  try {
    bot = mineflayer.createBot({
      host: cfg.host,
      port: cfg.port,
      username: currentUsername,
      version: cfg.version,
      auth: cfg.auth,
      hideErrors: false,
    });
  } catch (err) {
    isConnecting = false;
    const msg = err && err.message ? err.message : String(err);
    log(`Create bot failed: ${msg}`);
    scheduleReconnect(msg, false);
    return;
  }

  activeBot = bot;
  try {
    bot.loadPlugin(pathfinder);
  } catch (err) {
    log(`Pathfinder plugin warning: ${err && err.message ? err.message : err}`);
  }

  let handledClose = false;
  const onClose = (reason, banned = false) => {
    if (handledClose) return;
    handledClose = true;
    isConnecting = false;
    if (activeBrain && typeof activeBrain.stop === 'function') {
      try { activeBrain.stop(); } catch (_) {}
      activeBrain = null;
    }
    scheduleReconnect(reason, banned);
  };

  bot._client.on('connect', () => {
    log('TCP connected to server');
  });

  bot.once('spawn', () => {
    isConnecting = false;
    reconnectAttempt = 0;
    log(`Spawned as "${currentUsername}" at ${bot.entity && bot.entity.position ? bot.entity.position.floored().toString() : 'unknown'}`);

    if (!activeBrain && !shuttingDown) {
      try {
        activeBrain = startBrain(bot, { ...cfg, username: currentUsername }, (m) => console.log(`[brain] ${m}`));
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
    onClose(text, isBanMessage(text));
  });

  bot.on('error', (err) => {
    const msg = err && err.message ? err.message : String(err || 'error');
    log(`Error: ${msg}`);
    if (/throttled|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket closed/i.test(msg)) {
      onClose(msg, isBanMessage(msg));
    }
  });

  bot.on('end', (reason) => {
    const text = typeof reason === 'string' ? reason : 'end';
    onClose(text, isBanMessage(text));
  });
}

process.on('uncaughtException', (err) => {
  const msg = err && err.message ? err.message : String(err);
  log(`Uncaught exception: ${msg}`);
  if (!shuttingDown) {
    isConnecting = false;
    scheduleReconnect(msg, isBanMessage(msg));
  }
});

process.on('unhandledRejection', (reason) => {
  const msg = reason && reason.message ? reason.message : String(reason);
  log(`Unhandled rejection: ${msg}`);
});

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
