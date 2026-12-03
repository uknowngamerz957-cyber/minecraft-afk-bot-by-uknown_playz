// brain.js - 24/7 resilient 6-stage survival brain with auto-recovery, gear, skills & 30s AI advisor
const { Movements, goals } = require('mineflayer-pathfinder');
const { Vec3 } = require('vec3');
const gear = require('./gear');
const S = require('./skills');

let startEvery30SecAdvisor = null;
try {
  ({ startEvery30SecAdvisor } = require('./ai_advisor'));
} catch (_) {}

const ATTACK_RANGE = 10;
const CREEPER_FLEE_DIST = 7;
const FLEE_HEALTH = 8;

const LOG_NAMES = [
  'oak_log', 'birch_log', 'spruce_log', 'jungle_log',
  'acacia_log', 'dark_oak_log', 'mangrove_log', 'cherry_log', 'pale_oak_log',
];
const IRON_ORES = ['iron_ore', 'deepslate_iron_ore'];
const DIAMOND_ORES = ['diamond_ore', 'deepslate_diamond_ore'];
const COAL_ORES = ['coal_ore', 'deepslate_coal_ore'];
const HOUSE_MAT_NAMES = ['cobblestone', 'cobbled_deepslate', 'stone', 'oak_log', 'birch_log', 'spruce_log', 'dirt'];
const SCAFFOLD_NAMES = ['dirt', 'cobblestone', 'cobbled_deepslate', 'andesite', 'diorite', 'granite'];
const HOSTILE_NAMES = [
  'zombie', 'skeleton', 'creeper', 'spider', 'cave_spider', 'witch', 'enderman',
  'husk', 'stray', 'drowned', 'phantom', 'pillager', 'vindicator', 'slime',
  'blaze', 'ghast', 'zombie_villager', 'silverfish', 'bogged', 'breeze',
];

const FALLBACK_COST = {
  wooden_pickaxe: { planks: 3, sticks: 2 },
  wooden_axe: { planks: 3, sticks: 2 },
  wooden_sword: { planks: 2, sticks: 1 },
  stone_pickaxe: { cobble: 3, sticks: 2 },
  stone_axe: { cobble: 3, sticks: 2 },
  stone_sword: { cobble: 2, sticks: 1 },
  iron_pickaxe: { iron: 3, sticks: 2 },
  iron_axe: { iron: 3, sticks: 2 },
  iron_sword: { iron: 2, sticks: 1 },
  iron_helmet: { iron: 5 },
  iron_chestplate: { iron: 8 },
  iron_leggings: { iron: 7 },
  iron_boots: { iron: 4 },
  diamond_pickaxe: { diamond: 3, sticks: 2 },
  diamond_axe: { diamond: 3, sticks: 2 },
  diamond_sword: { diamond: 2, sticks: 1 },
  diamond_helmet: { diamond: 5 },
  diamond_chestplate: { diamond: 8 },
  diamond_leggings: { diamond: 7 },
  diamond_boots: { diamond: 4 },
  furnace: { cobble: 8 },
};

function createBadBlocks(ttlMs = 20000) {
  const map = new Map();
  return {
    has(k) {
      const exp = map.get(k);
      if (!exp) return false;
      if (Date.now() > exp) {
        map.delete(k);
        return false;
      }
      return true;
    },
    add(k) {
      map.set(k, Date.now() + ttlMs);
    },
    prune() {
      const now = Date.now();
      for (const [k, exp] of map) {
        if (now > exp) map.delete(k);
      }
    },
  };
}

function startBrain(bot, cfg = {}, log = console.log) {
  const movements = new Movements(bot);
  movements.canDig = true;
  movements.allow1by1towers = true;
  movements.scafoldingBlocks = SCAFFOLD_NAMES
    .map((n) => bot.registry && bot.registry.itemsByName && bot.registry.itemsByName[n])
    .filter(Boolean)
    .map((i) => i.id);

  bot.pathfinder.setMovements(movements);
  bot.pathfinder.thinkTimeout = 1500;

  const state = {
    combat: false,
    digging: false,
    stopped: false,
    badBlocks: createBadBlocks(20000),
    rescue: false,
    waiting: false,
    houseMatsDone: false,
    aiAdvice: '',
    lastAliveAt: Date.now(),
  };
  const ctx = { bot, log, movements, state };
  const costMap = S.COST || FALLBACK_COST;

  const HITS_TO_FIGHT = cfg.hitsToFight || 2;
  const timers = [];
  const ignore = new Map();
  const fightStart = new Map();
  const hits = new Map();
  let enemy = null;
  let followId = null;
  let lastAttack = 0;
  let lastHealth = bot.health;

  function stopControls() {
    for (const c of ['forward', 'back', 'left', 'right', 'jump']) {
      try { bot.setControlState(c, false); } catch (_) {}
    }
  }

  function isHostile(e) {
    if (!e || !e.position || e === bot.entity) return false;
    if (e.type === 'player') return false;
    return e.type === 'hostile' || HOSTILE_NAMES.includes(e.name);
  }

  function nearestHostile(maxDist) {
    const me = bot.entity && bot.entity.position;
    if (!me) return null;
    const now = Date.now();
    let best = null;
    let bestD = maxDist;
    for (const e of Object.values(bot.entities)) {
      if (!isHostile(e)) continue;
      if ((ignore.get(e.id) || 0) > now) continue;
      if (Math.abs(e.position.y - me.y) > 8) continue;
      const d = me.distanceTo(e.position);
      if (d <= bestD) {
        best = e;
        bestD = d;
      }
    }
    return best;
  }

  function nearestPlayer(maxDist) {
    const me = bot.entity && bot.entity.position;
    if (!me) return null;
    let best = null;
    let bestD = maxDist;
    for (const e of Object.values(bot.entities)) {
      if (!e || e.type !== 'player' || e === bot.entity || e.username === bot.username) continue;
      const d = me.distanceTo(e.position);
      if (d <= bestD) {
        best = e;
        bestD = d;
      }
    }
    return best;
  }

  bot.on('health', () => {
    try {
      state.lastAliveAt = Date.now();
      if (bot.health < lastHealth) {
        gear.eatIfNeeded(bot).catch(() => {});
        const attacker = nearestPlayer(6);
        if (attacker && !nearestHostile(4)) {
          const now = Date.now();
          const list = (hits.get(attacker.username) || []).filter((t) => now - t < 10000);
          list.push(now);
          hits.set(attacker.username, list);
          if (list.length >= HITS_TO_FIGHT || (enemy && enemy.name === attacker.username)) {
            enemy = { name: attacker.username, until: now + 60000 };
          }
        }
      }
    } catch (_) {}
    lastHealth = bot.health;
  });

  bot.on('respawn', () => {
    state.combat = false;
    state.digging = false;
    state.rescue = false;
    state.waiting = false;
    state.lastAliveAt = Date.now();
    stopControls();
    try { bot.pathfinder.setGoal(null); } catch (_) {}
  });

  function aimAt(targetVec) {
    if (!bot || !bot.entity || !targetVec) return;
    try { bot.lookAt(targetVec, false).catch(() => {}); } catch (_) {}
  }

  function flee(from) {
    state.combat = true;
    if (followId !== 'flee:' + from.id) {
      stopControls();
      followId = 'flee:' + from.id;
      try { bot.setControlState('sprint', true); } catch (_) {}
      const p = bot.entity.position;
      const dx = p.x - from.position.x;
      const dz = p.z - from.position.z;
      const len = Math.hypot(dx, dz) || 1;
      bot.pathfinder.setGoal(new goals.GoalXZ(p.x + (dx / len) * 22, p.z + (dz / len) * 22));
    }
  }

  function fight(target) {
    state.combat = true;
    if (gear.isEating()) return;
    gear.equipBestWeapon(bot).catch(() => {});
    const dist = bot.entity.position.distanceTo(target.position);
    const now = Date.now();

    if (dist > 4.2) {
      if (followId !== 'chase:' + target.id) {
        stopControls();
        followId = 'chase:' + target.id;
        bot.pathfinder.setGoal(new goals.GoalFollow(target, 2), true);
      }
      try { bot.setControlState('sprint', true); } catch (_) {}
      return;
    }

    if (followId !== 'melee:' + target.id) {
      bot.pathfinder.setGoal(null);
      followId = 'melee:' + target.id;
    }

    aimAt(target.position.offset(0, (target.height || 1.6) * 0.85, 0));
    try {
      bot.setControlState('forward', dist > 2.2);
      bot.setControlState('sprint', dist > 2.2);
      bot.setControlState('back', dist < 1.3);
    } catch (_) {}

    if (dist < 3.4 && now - lastAttack > gear.weaponCooldown(bot) + 15) {
      lastAttack = now;
      try { bot.attack(target); } catch (_) {}
    }
  }

  function combatTick() {
    if (state.stopped || !bot.entity) return;
    if (gear.isEating()) return;
    const now = Date.now();
    const lowHealth = bot.health !== undefined && bot.health <= FLEE_HEALTH;

    if (enemy && now > enemy.until) enemy = null;
    if (enemy) {
      const rec = bot.players[enemy.name];
      const target = rec && rec.entity;
      if (target && bot.entity.position.distanceTo(target.position) < 35) {
        const ready = gear.hasIronArmor(bot) && gear.bestWeapon(bot) && bot.health > 6;
        return ready ? fight(target) : flee(target);
      }
      enemy = null;
    }

    const creeper = nearestHostile(CREEPER_FLEE_DIST);
    if (creeper && creeper.name === 'creeper') return flee(creeper);

    const mob = nearestHostile(ATTACK_RANGE);
    if (mob) {
      if (lowHealth) return flee(mob);
      if (!fightStart.has(mob.id)) fightStart.set(mob.id, now);
      if (now - fightStart.get(mob.id) > 15000) {
        ignore.set(mob.id, now + 20000);
        fightStart.delete(mob.id);
        return;
      }
      return fight(mob);
    }

    if (state.combat) {
      state.combat = false;
      followId = null;
      stopControls();
      try { bot.setControlState('sprint', false); } catch (_) {}
      bot.pathfinder.setGoal(null);
    }
  }

  async function climbOutOfHole() {
    if (!bot.entity || state.digging) return false;
    const base = bot.entity.position.floored();
    const above = bot.blockAt(base.offset(0, 2, 0));
    if (above && above.boundingBox === 'block' && !/bedrock|chest|furnace|crafting_table|water|lava/.test(above.name)) {
      try {
        state.digging = true;
        await bot.dig(above, true);
      } catch (_) {} finally {
        state.digging = false;
      }
    }

    const scaffoldName = SCAFFOLD_NAMES.find((n) => S.itemCount(bot, n) > 0);
    const below = bot.blockAt(base.offset(0, -1, 0));
    if (scaffoldName && below && below.boundingBox === 'block') {
      const item = bot.inventory.items().find((i) => i.name === scaffoldName);
      if (item) {
        try {
          await bot.equip(item, 'hand');
          bot.setControlState('jump', true);
          await S.sleep(80);
          await bot.placeBlock(below, new Vec3(0, 1, 0));
          bot.setControlState('jump', false);
          await S.sleep(80);
          return true;
        } catch (_) {
          bot.setControlState('jump', false);
        }
      }
    }

    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      for (const dy of [1, 2]) {
        const wall = bot.blockAt(base.offset(dx, dy, dz));
        if (wall && wall.boundingBox === 'block' && !/bedrock|chest|furnace|crafting_table|water|lava/.test(wall.name)) {
          try {
            state.digging = true;
            await bot.dig(wall, true);
          } catch (_) {} finally {
            state.digging = false;
          }
        }
      }
      aimAt(base.offset(dx + 0.5, 1.5, dz + 0.5));
      bot.setControlState('forward', true);
      bot.setControlState('sprint', true);
      bot.setControlState('jump', true);
      await S.sleep(320);
      stopControls();
      bot.setControlState('sprint', false);
      if (bot.entity.position.y > base.y + 0.4 || bot.entity.position.distanceTo(base.offset(0.5, 0, 0.5)) > 1.2) {
        return true;
      }
    }
    return false;
  }

  timers.push(setInterval(combatTick, 200));
  timers.push(setInterval(() => { gear.eatIfNeeded(bot).catch(() => {}); }, 600));
  timers.push(setInterval(() => { gear.equipBestArmor(bot).catch(() => {}); }, 2500));

  // 24/7 anti-freeze & keep-alive guard
  timers.push(setInterval(() => {
    try {
      if (state.stopped) return;
      if (bot.entity && bot.health > 0) {
        state.lastAliveAt = Date.now();
      } else if (Date.now() - state.lastAliveAt > 20000) {
        state.digging = false;
        state.rescue = false;
        state.waiting = false;
        stopControls();
        try { bot.pathfinder.setGoal(null); } catch (_) {}
      }
    } catch (_) {}
  }, 5000));

  let lastPos = null;
  let lastMoveAt = Date.now();
  let stuckCount = 0;

  timers.push(setInterval(async () => {
    try {
      if (!bot.entity || state.stopped || bot.health <= 0 || state.rescue) return;
      const now = Date.now();
      const p = bot.entity.position;
      if (!lastPos || p.distanceTo(lastPos) > 0.6) {
        lastPos = p.clone();
        lastMoveAt = now;
        stuckCount = 0;
        return;
      }
      if (state.waiting || gear.isEating()) {
        lastMoveAt = now;
        return;
      }
      const inWater = typeof S.isInWater === 'function' && S.isInWater(bot);
      const onLeaves = typeof S.isOnLeaves === 'function' && S.isOnLeaves(bot);
      const limit = inWater || onLeaves ? 2200 : 3500;
      if (now - lastMoveAt < limit) return;

      stuckCount++;
      lastMoveAt = Date.now();
      state.rescue = true;
      state.digging = false;
      bot.pathfinder.setGoal(null);
      stopControls();

      if
