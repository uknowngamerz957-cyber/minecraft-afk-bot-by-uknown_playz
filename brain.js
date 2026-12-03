// brain.js - compact 24/7 6-stage survival brain with gear, skills & 30s AI advisor
const { Movements, goals } = require('mineflayer-pathfinder');
const { Vec3 } = require('vec3');
const gear = require('./gear');
const S = require('./skills');

let startEvery30SecAdvisor = null;
try { ({ startEvery30SecAdvisor } = require('./ai_advisor')); } catch (_) {}

const LOGS = ['oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'mangrove_log', 'cherry_log', 'pale_oak_log'];
const IRON_ORES = ['iron_ore', 'deepslate_iron_ore'];
const DIA_ORES = ['diamond_ore', 'deepslate_diamond_ore'];
const COAL_ORES = ['coal_ore', 'deepslate_coal_ore'];
const HOUSE_MATS = ['cobblestone', 'cobbled_deepslate', 'stone', 'oak_log', 'birch_log', 'spruce_log', 'dirt'];
const SCAFFOLD = ['dirt', 'cobblestone', 'cobbled_deepslate', 'andesite', 'diorite', 'granite'];
const HOSTILES = ['zombie', 'skeleton', 'creeper', 'spider', 'cave_spider', 'witch', 'enderman', 'husk', 'stray', 'drowned', 'phantom', 'pillager', 'vindicator', 'slime', 'blaze', 'ghast', 'zombie_villager', 'silverfish', 'bogged', 'breeze'];
const COST = S.COST || {
  wooden_pickaxe: { planks: 3, sticks: 2 }, stone_pickaxe: { cobble: 3, sticks: 2 }, stone_axe: { cobble: 3, sticks: 2 }, stone_sword: { cobble: 2, sticks: 1 },
  iron_pickaxe: { iron: 3, sticks: 2 }, iron_axe: { iron: 3, sticks: 2 }, iron_sword: { iron: 2, sticks: 1 },
  iron_helmet: { iron: 5 }, iron_chestplate: { iron: 8 }, iron_leggings: { iron: 7 }, iron_boots: { iron: 4 },
  diamond_pickaxe: { diamond: 3, sticks: 2 }, diamond_axe: { diamond: 3, sticks: 2 }, diamond_sword: { diamond: 2, sticks: 1 },
  diamond_helmet: { diamond: 5 }, diamond_chestplate: { diamond: 8 }, diamond_leggings: { diamond: 7 }, diamond_boots: { diamond: 4 },
  furnace: { cobble: 8 },
};

function startBrain(bot, cfg = {}, log = console.log) {
  const movements = new Movements(bot);
  movements.canDig = true;
  movements.allow1by1towers = true;
  movements.scafoldingBlocks = SCAFFOLD.map((n) => bot.registry?.itemsByName?.[n]).filter(Boolean).map((i) => i.id);
  bot.pathfinder.setMovements(movements);
  bot.pathfinder.thinkTimeout = 1500;

  const badMap = new Map();
  const state = {
    combat: false, digging: false, stopped: false, rescue: false, waiting: false, houseMatsDone: false, lastAliveAt: Date.now(),
    badBlocks: {
      has: (k) => { const e = badMap.get(k); if (!e) return false; if (Date.now() > e) { badMap.delete(k); return false; } return true; },
      add: (k) => badMap.set(k, Date.now() + 20000),
      prune: () => { const n = Date.now(); for (const [k, e] of badMap) if (n > e) badMap.delete(k); },
    },
  };
  const ctx = { bot, log, movements, state };
  const timers = [], ignore = new Map(), fightStart = new Map(), hits = new Map();
  let enemy = null, followId = null, lastAttack = 0, lastHealth = bot.health;

  const stopCtrl = () => { for (const c of ['forward', 'back', 'left', 'right', 'jump']) { try { bot.setControlState(c, false); } catch (_) {} } };
  const isHostile = (e) => !!(e && e.position && e !== bot.entity && e.type !== 'player' && (e.type === 'hostile' || HOSTILES.includes(e.name)));

  const nearestMob = (maxD) => {
    const me = bot.entity?.position;
    if (!me) return null;
    const now = Date.now();
    let best = null, bd = maxD;
    for (const e of Object.values(bot.entities)) {
      if (!isHostile(e) || (ignore.get(e.id) || 0) > now || Math.abs(e.position.y - me.y) > 8) continue;
      const d = me.distanceTo(e.position);
      if (d <= bd) { best = e; bd = d; }
    }
    return best;
  };

  const nearestPlayer = (maxD) => {
    const me = bot.entity?.position;
    if (!me) return null;
    let best = null, bd = maxD;
    for (const e of Object.values(bot.entities)) {
      if (!e || e.type !== 'player' || e === bot.entity || e.username === bot.username) continue;
      const d = me.distanceTo(e.position);
      if (d <= bd) { best = e; bd = d; }
    }
    return best;
  };

  bot.on('health', () => {
    try {
      state.lastAliveAt = Date.now();
      if (bot.health < lastHealth) {
        gear.eatIfNeeded(bot).catch(() => {});
        const p = nearestPlayer(6);
        if (p && !nearestMob(4)) {
          const now = Date.now(), list = (hits.get(p.username) || []).filter((t) => now - t < 10000);
          list.push(now); hits.set(p.username, list);
          if (list.length >= (cfg.hitsToFight || 2) || enemy?.name === p.username) enemy = { name: p.username, until: now + 60000 };
        }
      }
    } catch (_) {}
    lastHealth = bot.health;
  });

  bot.on('respawn', () => {
    state.combat = state.digging = state.rescue = state.waiting = false;
    state.lastAliveAt = Date.now(); stopCtrl(); try { bot.pathfinder.setGoal(null); } catch (_) {}
  });

  const flee = (from) => {
    state.combat = true;
    if (followId !== 'flee:' + from.id) {
      stopCtrl(); followId = 'flee:' + from.id;
      try { bot.setControlState('sprint', true); } catch (_) {}
      const p = bot.entity.position, dx = p.x - from.position.x, dz = p.z - from.position.z, len = Math.hypot(dx, dz) || 1;
      bot.pathfinder.setGoal(new goals.GoalXZ(p.x + (dx / len) * 22, p.z + (dz / len) * 22));
    }
  };

  const fight = (target) => {
    state.combat = true;
    if (gear.isEating()) return;
    gear.equipBestWeapon(bot).catch(() => {});
    const dist = bot.entity.position.distanceTo(target.position), now = Date.now();
    if (dist > 4.2) {
      if (followId !== 'chase:' + target.id) { stopCtrl(); followId = 'chase:' + target.id; bot.pathfinder.setGoal(new goals.GoalFollow(target, 2), true); }
      try { bot.setControlState('sprint', true); } catch (_) {}
      return;
    }
    if (followId !== 'melee:' + target.id) { bot.pathfinder.setGoal(null); followId = 'melee:' + target.id; }
    try { bot.lookAt(target.position.offset(0, (target.height || 1.6) * 0.85, 0), false).catch(() => {}); } catch (_) {}
    try { bot.setControlState('forward', dist > 2.2); bot.setControlState('sprint', dist > 2.2); bot.setControlState('back', dist < 1.3); } catch (_) {}
    if (dist < 3.4 && now - lastAttack > gear.weaponCooldown(bot) + 15) { lastAttack = now; try { bot.attack(target); } catch (_) {} }
  };

  const combatTick = () => {
    if (state.stopped || !bot.entity || gear.isEating()) return;
    const now = Date.now(), lowHp = bot.health !== undefined && bot.health <= 8;
    if (enemy && now > enemy.until) enemy = null;
    if (enemy) {
      const target = bot.players[enemy.name]?.entity;
      if (target && bot.entity.position.distanceTo(target.position) < 35) return (gear.hasIronArmor(bot) && gear.bestWeapon(bot) && bot.health > 6) ? fight(target) : flee(target);
      enemy = null;
    }
    const creeper = nearestMob(7);
    if (creeper?.name === 'creeper') return flee(creeper);
    const mob = nearestMob(10);
    if (mob) {
      if (lowHp) return flee(mob);
      if (!fightStart.has(mob.id)) fightStart.set(mob.id, now);
      if (now - fightStart.get(mob.id) > 15000) { ignore.set(mob.id, now + 20000); fightStart.delete(mob.id); return; }
      return fight(mob);
    }
    if (state.combat) { state.combat = false; followId = null; stopCtrl(); try { bot.setControlState('sprint', false); } catch (_) {} bot.pathfinder.setGoal(null); }
  };

  async function climbOut() {
    if (!bot.entity || state.digging) return false;
    const base = bot.entity.position.floored(), above = bot.blockAt(base.offset(0, 2, 0));
    if (above && above.boundingBox === 'block' && !/bedrock|chest|furnace|crafting_table|water|lava/.test(above.name)) {
      try { state.digging = true; await bot.dig(above, true); } catch (_) {} finally { state.digging = false; }
    }
    const scName = SCAFFOLD.find((n) => S.itemCount(bot, n) > 0), below = bot.blockAt(base.offset(0, -1, 0));
    if (scName && below && below.boundingBox === 'block') {
      const item = bot.inventory.items().find((i) => i.name === scName);
      if (item) {
        try { await bot.equip(item, 'hand'); bot.setControlState('jump', true); await S.sleep(80); await bot.placeBlock(below, new Vec3(0, 1, 0)); bot.setControlState('jump', false); await S.sleep(80); return true; }
        catch (_) { bot.setControlState('jump', false); }
      }
    }
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      for (const dy of [1, 2]) {
        const w = bot.blockAt(base.offset(dx, dy, dz));
        if (w && w.boundingBox === 'block' && !/bedrock|chest|furnace|crafting_table|water|lava/.test(w.name)) {
          try { state.digging = true; await bot.dig(w, true); } catch (_) {} finally { state.digging = false; }
        }
      }
      try { await bot.lookAt(base.offset(dx + 0.5, 1.5, dz + 0.5), false); } catch (_) {}
      bot.setControlState('forward', true); bot.setControlState('sprint', true); bot.setControlState('jump', true);
      await S.sleep(320); stopCtrl(); bot.setControlState('sprint', false);
      if (bot.entity.position.y > base.y + 0.4 || bot.entity.position.distanceTo(base.offset(0.5, 0, 0.5)) > 1.2) return true;
    }
    return false;
  }

  timers.push(setInterval(combatTick, 200));
  timers.push(setInterval(() => { gear.eatIfNeeded(bot).catch(() => {}); }, 600));
  timers.push(setInterval(() => { gear.equipBestArmor(bot).catch(() => {}); }, 2500));
  timers.push(setInterval(() => {
    if (state.stopped) return;
    if (bot.entity && bot.health > 0) state.lastAliveAt = Date.now();
    else if (Date.now() - state.lastAliveAt > 20000) { state.digging = state.rescue = state.waiting = false; stopCtrl(); try { bot.pathfinder.setGoal(null); } catch (_) {} }
  }, 5000));

  let lastPos = null, lastMoveAt = Date.now(), stuckCount = 0;
  timers.push(setInterval(async () => {
    try {
      if (!bot.entity || state.stopped || bot.health <= 0 || state.rescue) return;
      const now = Date.now(), p = bot.entity.position;
      if (!lastPos || p.distanceTo(lastPos) > 0.6) { lastPos = p.clone(); lastMoveAt = now; stuckCount = 0; return; }
      if (state.waiting || gear.isEating()) { lastMoveAt = now; return; }
      const inW = S.isInWater?.(bot), onL = S.isOnLeaves?.(bot);
      if (now - lastMoveAt < (inW || onL ? 2200 : 3500)) return;
      stuckCount++; lastMoveAt = Date.now(); state.rescue = true; state.digging = false;
      bot.pathfinder.setGoal(null); stopCtrl();
      if (inW && S.escapeWater) await S.escapeWater(ctx);
      else if (onL && S.descendFromLeaves) await S.descendFromLeaves(ctx);
      else { await climbOut(); if (S.wiggle) await S.wiggle(ctx); if (stuckCount >= 2 && !state.combat) await S.explore(ctx, 32); }
    } catch (e) { if (e?.message !== 'STOPPED') log(`unstuck error: ${e?.message}`); }
    finally { state.rescue = false; }
  }, 1200));

  timers.push(setInterval(() => {
    const now = Date.now();
    for (const [id, t] of ignore) if (t < now) ignore.delete(id);
    state.badBlocks.prune();
  }, 20000));

  const advisor = typeof startEvery30SecAdvisor === 'function' ? startEvery30SecAdvisor(bot, log, { intervalMs: 30000 }) : null;
  const have = (n) => S.itemCount(bot, n);
  const logsWorth = () => S.countWhere(bot, S.isLog) + Math.floor(S.countWhere(bot, S.isPlanks) / 4);
  const stonePool = () => S.countWhere(bot, S.isCobble) + have('stone');
  const rawOrCookedFood = () => gear.foodCount(bot) + have('beef') + have('porkchop') + have('mutton') + have('chicken') + have('rabbit');
  const hasFurnace = () => have('furnace') > 0 || !!(bot.registry?.blocksByName?.furnace && bot.findBlock({ matching: bot.registry.blocksByName.furnace.id, maxDistance: 24 }));
  const missingTier = (tier, prefix) => {
    const m = [];
    if (S.toolTier(bot, 'pickaxe') < tier) m.push(`${prefix}_pickaxe`);
    if (S.toolTier(bot, 'axe') < tier) m.push(`${prefix}_axe`);
    if (S.toolTier(bot, 'sword') < tier) m.push(`${prefix}_sword`);
    for (const piece of ['helmet', 'chestplate', 'leggings', 'boots']) if (!S.hasArmorPiece(bot, piece, tier)) m.push(`${prefix}_${piece}`);
    return m;
  };
  const prep = async (b = 4) => { await S.lootChests?.(ctx, 48, 4).catch(() => {}); await S.craftBreadFromHay?.(ctx, b).catch(() => {}); };

  const STAGES = [
    {
      name: '1. wood + wooden pickaxe',
      done: () => S.toolTier(bot, 'pickaxe') >= 1,
      run: async () => {
        await prep(4);
        if (logsWorth() < 6) await S.collect(ctx, LOGS, 8, logsWorth, { canDig: true, maxAbove: 8, maxDistance: 64 });
        if (logsWorth() < 3) { await S.explore(ctx, 40); return false; }
        const ok = await S.craftTool(ctx, 'wooden_pickaxe');
        await S.craftAllAvailable?.(ctx).catch(() => {}); await gear.equipBestWeapon(bot);
        return ok || S.toolTier(bot, 'pickaxe') >= 1;
      },
    },
    {
      name: '2. 32 stone + stone axe, sword, pickaxe',
      done: () => S.toolTier(bot, 'axe') >= 2 && S.toolTier(bot, 'sword') >= 2 && S.toolTier(bot, 'pickaxe') >= 2,
      run: async () => {
        await prep(4);
        if (stonePool() < 32) await S.collect(ctx, ['stone', 'cobblestone', 'cobbled_deepslate'], 32, stonePool, { maxDistance: 56 });
        for (const [k, t] of [['pickaxe', 'stone_pickaxe'], ['axe', 'stone_axe'], ['sword', 'stone_sword']]) if (S.toolTier(bot, k) < 2) await S.craftTool(ctx, t);
        await S.craftAllAvailable?.(ctx).catch(() => {}); await gear.equipBestWeapon(bot);
        return S.toolTier(bot, 'axe') >= 2 && S.toolTier(bot, 'sword') >= 2 && S.toolTier(bot, 'pickaxe') >= 2;
      },
    },
    {
      name: '3. food + furnace + cook food',
      done: () => gear.foodCount(bot) >= 4 && hasFurnace(),
      run: async () => {
        await prep(6);
        if (rawOrCookedFood() < 4) await S.hunt(ctx, 4);
        if (have('furnace') === 0) {
          if (stonePool() < 8) await S.collect(ctx, ['stone', 'cobblestone', 'cobbled_deepslate'], 8, stonePool, { maxDistance: 48 });
          await S.craftTool(ctx, 'furnace');
        }
        await S.cookMeat(ctx);
        return gear.foodCount(bot) >= 4 && hasFurnace();
      },
    },
    {
      name: '4. find iron + iron gear',
      done: () => missingTier(3, 'iron').length === 0,
      run: async () => {
        await prep(4);
        const missing = missingTier(3, 'iron'), need = missing.reduce((s, n) => s + (COST[n]?.iron || 0), 0), stock = () => have('raw_iron') + have('iron_ingot');
        if (stock() < need) {
          if (have('coal') + have('charcoal') < 4 && S.countWhere(bot, S.isLog) < 8) await S.collect(ctx, COAL_ORES, 4, () => have('coal'), { maxDistance: 56 });
          await S.collect(ctx, IRON_ORES, need, stock, { maxDistance: 84 });
        }
        if (have('raw_iron') > 0) await S.smelt(ctx, 'raw_iron', 'iron_ingot', have('raw_iron'));
        for (const n of missing) if (have('iron_ingot') >= (COST[n]?.iron || 0)) await S.craftTool(ctx, n);
        await S.craftAllAvailable?.(ctx).catch(() => {}); await gear.equipBestArmor(bot); await gear.equipBestWeapon(bot);
        return missingTier(3, 'iron').length === 0;
      },
    },
    {
      name: '5. collect house materials',
      done: () => state.houseMatsDone || S.countWhere(bot, (n) => HOUSE_MATS.includes(n)) >= 48,
      run: async () => {
        await prep(4);
        const hm = () => S.countWhere(bot, (n) => HOUSE_MATS.includes(n));
        if (hm() < 48) await S.collect(ctx, ['stone', 'cobblestone', 'cobbled_deepslate', 'dirt'], 48, hm, { canDig: true, maxDistance: 56 });
        if (hm() >= 48) { state.houseMatsDone = true; return true; }
        return false;
      },
    },
    {
      name: '6. diamond gear',
      done: () => missingTier(4, 'diamond').length === 0,
      run: async () => {
        if (S.toolTier(bot, 'pickaxe') < 3) return false;
        await prep(4);
        const missing = missingTier(4, 'diamond'), need = missing.reduce((s, n) => s + (COST[n]?.diamond || 0), 0);
        if (have('diamond') < need) await S.collect(ctx, DIA_ORES, need, () => have('diamond'), { maxDistance: 96 });
        for (const n of missing) if (have('diamond') >= (COST[n]?.diamond || 0)) await S.craftTool(ctx, n);
        await S.craftAllAvailable?.(ctx).catch(() => {}); await gear.equipBestArmor(bot); await gear.equipBestWeapon(bot);
        return missingTier(4, 'diamond').length === 0;
      },
    },
  ];

  let currentStage = STAGES[0].name;
  async function mainLoop() {
    try { if (bot.waitForChunksToLoad) await Promise.race([bot.waitForChunksToLoad(), S.sleep(4000)]); } catch (_) {}
    await S.sleep(100);
    log('24/7 6-stage brain started');
    while (!state.stopped) {
      try {
        if (!bot.entity || bot.health <= 0) { await S.sleep(600); continue; }
        const stage = STAGES.find((s) => !s.done());
        if (!stage) {
          log('All 6 stages complete — patrolling 24/7');
          await gear.equipBestArmor(bot).catch(() => {}); await gear.equipBestWeapon(bot).catch(() => {});
          await S.explore(ctx, 24).catch(() => {}); await S.sleep(3000); continue;
        }
        currentStage = stage.name;
        log(`Stage: ${stage.name}`);
        if (!(await stage.run())) { await climbOut(); await S.explore(ctx, 36); }
      } catch (e) {
        if (e?.message === 'STOPPED') return;
        log(`24/7 recovered: ${e?.message || e}`);
        state.digging = state.rescue = state.waiting = false;
        stopCtrl(); await S.sleep(800);
      }
    }
  }

  timers.push(setInterval(() => {
    try { log(`status | stage=${currentStage} | hp=${bot.health} food=${bot.food} | logs=${S.countWhere(bot, S.isLog)} stone=${stonePool()} iron=${have('iron_ingot') + have('raw_iron')} dia=${have('diamond')}`); } catch (_) {}
  }, 15000));

  mainLoop();
  return { stop() { state.stopped = true; advisor?.stop?.(); for (const t of timers) clearInterval(t); } };
}

module.exports = { startBrain };
