// index.js - clean 24/7 mineflayer entry with config/env IP, throttle backoff, alt rotation & web view
const fs = require('fs');
const path = require('path');
const http = require('http');
const mineflayer = require('mineflayer');
const { pathfinder } = require('mineflayer-pathfinder');
const { startBrain } = require('./brain');

let mineflayerViewer = null;
try {
  ({ mineflayer: mineflayerViewer } = require('prismarine-viewer'));
} catch (_) {}

let fileCfg = {};
const candidatePaths = [
  path.join(__dirname, 'config.json'),
  path.join(process.cwd(), 'config.json'),
  path.join(__dirname, '..', 'config.json'),
];
const foundCfgPath = candidatePaths.find((p) => fs.existsSync(p));

if (foundCfgPath) {
  try {
    fileCfg = JSON.parse(fs.readFileSync(foundCfgPath, 'utf8'));
    console.log(`[bot] Loaded config from: ${foundCfgPath}`);
  } catch (err) {
    console.log(`[bot] config.json read warning (${foundCfgPath}): ${err.message}`);
  }
}

const ALT_USERNAMES = [
  'Ukndf',
  'RANDOM_GAMMES',
  'FreefireLofver',
  'Hillfighter001',
];

const rawHost = String(fileCfg.host || fileCfg.ip || process.env.MC_HOST || '').trim();
const cleanHost = rawHost.replace(/:\d+$/, '');

const cfg = {
  host: cleanHost,
  port: Number(fileCfg.port ?? process.env.MC_PORT ?? 25565),
  usernames: Array.isArray(fileCfg.usernames) && fileCfg.usernames.length
    ? fileCfg.usernames
    : process.env.MC_USERNAMES
      ? process.env.MC_USERNAMES.split(',').map((s) => s.trim()).filter(Boolean)
      : ALT_USERNAMES,
  version: String(fileCfg.version || process.env.MC_VERSION || '1.21.11').trim(),
  auth: String(fileCfg.auth || process.env.MC_AUTH || 'offline').trim(),
  hitsToFight: Number(fileCfg.hitsToFight ?? process.env.HITS_TO_FIGHT ?? 2),
  viewerPort: Number(fileCfg.viewerPort ?? process.env.VIEWER_PORT ?? 3007),
  viewerFirstPerson: fileCfg.viewerFirstPerson !== undefined
    ? Boolean(fileCfg.viewerFirstPerson)
    : process.env.VIEWER_FIRST_PERSON !== undefined
      ? process.env.VIEWER_FIRST_PERSON === 'true'
      : true,
  webPort: Number(fileCfg.webPort ?? process.env.WEB_PORT ?? 3008),
  chatPrefix: String(fileCfg.chatPrefix || process.env.MC_CHAT_PREFIX || '!').trim(),
  allowedChatUsers: Array.isArray(fileCfg.allowedChatUsers) ? fileCfg.allowedChatUsers : [],
};

const log = (msg) => {
  console.log(`[bot] ${msg}`);
};

let activeBot = null;
let activeBrain = null;
let reconnectTimer = null;
let reconnectAttempt = 0;
let altIndex = 0;
let isConnecting = false;
let shuttingDown = false;
let viewerStarted = false;
let startedAt = Date.now();
let lastSpawnAt = null;
let currentUsername = cfg.usernames[0] || 'Ukndf';

const bannedNames = new Set();
const recentLogs = [];

function pushLog(line) {
  recentLogs.push(`[${new Date().toISOString().slice(11, 19)}] ${line}`);
  if (recentLogs.length > 120) recentLogs.shift();
}

const origConsoleLog = console.log.bind(console);
console.log = (...args) => {
  const text = args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ');
  pushLog(text);
  origConsoleLog(...args);
};

function formatDuration(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${h}h ${m}m ${s}s`;
}

function getBotSnapshot() {
  const b = activeBot;
  const pos = b && b.entity && b.entity.position
    ? `${b.entity.position.x.toFixed(1)}, ${b.entity.position.y.toFixed(1)}, ${b.entity.position.z.toFixed(1)}`
    : 'not spawned';

  const invItems = b && b.inventory
    ? b.inventory.items().map((i) => `${i.name} x${i.count}`)
    : [];

  return {
    connected: !!(b && b.entity),
    isConnecting,
    shuttingDown,
    username: currentUsername,
    altsPool: cfg.usernames,
    bannedAlts: Array.from(bannedNames),
    server: cfg.host ? `${cfg.host}:${cfg.port}` : 'not set',
    version: cfg.version,
    auth: cfg.auth,
    position: pos,
    hp: b && b.health !== undefined ? b.health : null,
    food: b && b.food !== undefined ? b.food : null,
    reconnectAttempt,
    uptime: formatDuration(Date.now() - startedAt),
    lastSpawnAgo: lastSpawnAt ? formatDuration(Date.now() - lastSpawnAt) : 'never',
    inventory: invItems.length ? invItems.join(', ') : 'empty',
    viewer3DUrl: viewerStarted
      ? `http://localhost:${cfg.viewerPort}`
      : '3D viewer not active (run npm i prismarine-viewer locally)',
    logs: recentLogs,
  };
}

function startLiveWebScreen() {
  const server = http.createServer((req, res) => {
    const snap = getBotSnapshot();

    if (req.url === '/api/state') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(snap, null, 2));
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Bot Live Screen - ${snap.username}</title>
  <meta http-equiv="refresh" content="2" />
  <style>
    body { font-family: monospace; background: #0f1117; color: #e6edf3; padding: 20px; }
    .card { background: #161b22; border: 1px solid #30363d; border-radius: 8px; padding: 14px; margin-bottom: 14px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 10px; }
    pre { white-space: pre-wrap; word-break: break-word; max-height: 460px; overflow: auto; }
    a { color: #58a6ff; }
    .ok { color: #3fb950; }
    .warn { color: #d29922; }
  </style>
</head>
<body>
  <h2>Bot Live Monitor</h2>
  <div class="card grid">
    <div><b>Bot:</b> ${snap.username} <span class="${snap.connected ? 'ok' : 'warn'}">(${snap.connected ? 'ONLINE' : 'OFFLINE'})</span></div>
    <div><b>Target Server:</b> ${snap.server} (${snap.version})</div>
    <div><b>Pos:</b> ${snap.position}</div>
    <div><b>HP / Food:</b> ${snap.hp ?? '-'} / ${snap.food ?? '-'}</div>
    <div><b>Uptime:</b> ${snap.uptime} | <b>Last Spawn:</b> ${snap.lastSpawnAgo}</div>
    <div><b>Banned Alts:</b> ${snap.bannedAlts.length ? snap.bannedAlts.join(', ') : 'none'}</div>
  </div>
  <div class="card">
    <div><b>Inventory:</b> ${snap.inventory}</div>
    <div style="margin-top:6px;"><b>3D Viewer:</b> ${viewerStarted ? `<a href="http://localhost:${cfg.viewerPort}" target="_blank">http://localhost:${cfg.viewerPort}</a>` : snap.viewer3DUrl}</div>
    <div style="margin-top:6px;"><b>JSON API:</b> <a href="/api/state" target="_blank">/api/state</a></div>
  </div>
  <div class="card">
    <b>Live Logs</b>
    <pre>${snap.logs.join('\n').replace(/</g, '&lt;')}</pre>
  </div>
</body>
</html>`);
  });

  server.on('error', (err) => {
    origConsoleLog(`[web] Web screen warning: ${err.message}`);
  });

  server.listen(cfg.webPort, '0.0.0.0', () => {
    origConsoleLog(`[web] Live bot screen running at http://localhost:${cfg.webPort}`);
  });
}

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

  bannedNames.clear();
  altIndex = (altIndex + 1) % pool.length;
  currentUsername = pool[altIndex];
  log(`All listed accounts cycled once; trying "${currentUsername}" again.`);
  return currentUsername;
}

function isBanMessage(text = '') {
  return /\bban\b|\bbanned\b|\byou are banned\b|\bpermanently banned\b|\bblacklist\b|\bblacklisted\b|\bsuspended\b/i.test(text);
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

  log(`Rejoining "${currentUsername}" -> ${cfg.host || '<no-host>'}:${cfg.port} in ${seconds}s...`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectBot();
  }, delayMs);
}

function handleChatCommand(bot, username, message) {
  if (!username || username === bot.username) return;
  if (cfg.allowedChatUsers.length && !cfg.allowedChatUsers.includes(username)) return;
  if (!message.startsWith(cfg.chatPrefix)) return;

  const args = message.slice(cfg.chatPrefix.length).trim().split(/\s+/);
  const cmd = (args.shift() || '').toLowerCase();
  const pos = bot.entity && bot.entity.position
    ? `${bot.entity.position.x.toFixed(0)}, ${bot.entity.position.y.toFixed(0)}, ${bot.entity.position.z.toFixed(0)}`
    : 'unknown';

  try {
    if (cmd === 'status' || cmd === 'ping') {
      bot.chat(`HP:${bot.health ?? '?'} Food:${bot.food ?? '?'} Pos:(${pos}) Alt:${currentUsername}`);
    } else if (cmd === 'pos') {
      bot.chat(`Position: ${pos}`);
    } else if (cmd === 'alt') {
      pickNextUsername(false);
      bot.chat(`Switching alt to ${currentUsername}...`);
      teardownCurrentBot();
      isConnecting = false;
      scheduleReconnect('manual alt switch', false);
    } else if (cmd === 'reconnect') {
      bot.chat('Reconnecting now...');
      teardownCurrentBot();
      isConnecting = false;
      scheduleReconnect('manual reconnect', false);
    }
  } catch (_) {}
}

function connectBot() {
  if (shuttingDown || isConnecting) return;
  clearReconnectTimer();
  teardownCurrentBot();

  if (!cfg.host) {
    log('No host configured in config.json or MC_HOST. Set "host" in config.json and restart.');
    return;
  }

  isConnecting = true;
  log(`Target server: ${cfg.host}:${cfg.port} | Connecting ${currentUsername} (v${cfg.version}, auth=${cfg.auth})...`);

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

  bot.once('login', () => {
    log(`Logged in as "${currentUsername}"`);
  });

  bot.once('spawn', () => {
    isConnecting = false;
    reconnectAttempt = 0;
    lastSpawnAt = Date.now();
    const posStr = bot.entity && bot.entity.position ? bot.entity.position.floored().toString() : 'unknown';
    log(`Spawned as "${currentUsername}" on ${cfg.host}:${cfg.port} at ${posStr}`);

    if (!viewerStarted && typeof mineflayerViewer === 'function') {
      try {
        mineflayerViewer(bot, {
          port: cfg.viewerPort,
          firstPerson: cfg.viewerFirstPerson,
        });
        viewerStarted = true;
        log(`3D viewer started at http://localhost:${cfg.viewerPort}`);
      } catch (err) {
        log(`3D viewer warning: ${err && err.message ? err.message : err}`);
      }
    }

    if (!activeBrain && !shuttingDown) {
      try {
        activeBrain = startBrain(bot, { ...cfg, username: currentUsername }, (m) => console.log(`[brain] ${m}`));
      } catch (err) {
        log(`Brain start error: ${err && err.message ? err.message : err}`);
      }
    }
  });

  bot.on('death', () => {
    log(`Bot "${currentUsername}" died; waiting for respawn...`);
  });

  bot.on('respawn', () => {
    log(`Bot "${currentUsername}" respawned.`);
  });

  bot.on('chat', (username, message) => {
    handleChatCommand(bot, username, message);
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

startLiveWebScreen();
connectBot();
