// ai_advisor.js - asks Gemini or ChatGPT every 30s with bot's inventory & asks what to do next

function formatInventory(bot) {
  if (!bot || !bot.inventory) return 'empty';
  const map = new Map();
  for (const item of bot.inventory.items()) {
    if (!item || !item.name) continue;
    map.set(item.name, (map.get(item.name) || 0) + item.count);
  }
  if (!map.size) return 'empty';
  return Array.from(map.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 25)
    .map(([name, count]) => `${name} x${count}`)
    .join(', ');
}

function buildPrompt(bot, extraContext = '') {
  const pos = bot && bot.entity && bot.entity.position
    ? `${bot.entity.position.x.toFixed(1)}, ${bot.entity.position.y.toFixed(1)}, ${bot.entity.position.z.toFixed(1)}`
    : 'unknown';
  const hp = bot && bot.health !== undefined ? bot.health : 20;
  const food = bot && bot.food !== undefined ? bot.food : 20;
  const invText = formatInventory(bot);

  return [
    'You are advising a Minecraft survival bot.',
    `Position: ${pos} | HP: ${hp}/20 | Food: ${food}/20`,
    `Inventory items: ${invText}`,
    extraContext ? `Extra context: ${extraContext}` : '',
    'Tell me concisely what to do next in 1-2 short action steps (collecting, crafting, smelting, chest looting, haybale to bread, fighting/healing with weapons/mace).',
  ]
    .filter(Boolean)
    .join('\n');
}

async function askGemini(prompt, apiKey, model = 'gemini-3.8-flash') {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
    }),
  });
  if (!res.ok) {
    throw new Error(`Gemini HTTP ${res.status}`);
  }
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim();
  if (!text) throw new Error('Empty Gemini response');
  return text;
}

async function askChatGPT(prompt, apiKey, model = 'gpt-5.4') {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: 'You are a concise Minecraft survival bot tactical advisor.' },
        { role: 'user', content: prompt },
      ],
      max_tokens: 120,
    }),
  });
  if (!res.ok) {
    throw new Error(`OpenAI HTTP ${res.status}`);
  }
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error('Empty OpenAI response');
  return text;
}

function fallbackAdvice(bot) {
  const hp = bot && bot.health !== undefined ? bot.health : 20;
  const food = bot && bot.food !== undefined ? bot.food : 20;
  const inv = formatInventory(bot);
  if (hp <= 10 || food <= 10) return `Eat food/heal first (HP=${hp}, Food=${food}). Inv: ${inv}`;
  if (inv === 'empty') return 'Collect wood/logs first, loot nearby chests, or craft basic tools.';
  return `Continue gathering/crafting/smelting with current inventory (${inv}).`;
}

async function askAIAdvisor(bot, opts = {}) {
  const provider = (opts.provider || process.env.AI_PROVIDER || 'auto').toLowerCase();
  const geminiKey = opts.geminiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
  const openaiKey = opts.openaiKey || process.env.OPENAI_API_KEY || '';
  const prompt = buildPrompt(bot, opts.extraContext || '');

  if (typeof fetch !== 'function') {
    return { provider: 'fallback', advice: fallbackAdvice(bot) };
  }

  if ((provider === 'gemini' || provider === 'auto') && geminiKey) {
    try {
      const advice = await askGemini(prompt, geminiKey, opts.geminiModel || process.env.GEMINI_MODEL || 'gemini-3.8-flash');
      return { provider: 'gemini', advice };
    } catch (_) {}
  }

  if ((provider === 'openai' || provider === 'chatgpt' || provider === 'auto') && openaiKey) {
    try {
      const advice = await askChatGPT(prompt, openaiKey, opts.openaiModel || process.env.OPENAI_MODEL || 'gpt-5.4');
      return { provider: 'chatgpt', advice };
    } catch (_) {}
  }

  return { provider: 'fallback', advice: fallbackAdvice(bot) };
}

function startEvery30SecAdvisor(bot, log = console.log, opts = {}) {
  const intervalMs = opts.intervalMs || 30000;
  let busy = false;

  async function tick() {
    if (busy || !bot || !bot.entity) return;
    busy = true;
    try {
      const invSummary = formatInventory(bot);
      log(`[ai-advisor] Inventory: ${invSummary} | Asking what to do next...`);
      const res = await askAIAdvisor(bot, opts);
      log(`[ai-advisor:${res.provider}] Next step: ${res.advice}`);
      if (typeof opts.onAdvice === 'function') opts.onAdvice(res);
    } catch (e) {
      log(`[ai-advisor] error: ${e && e.message ? e.message : e}`);
    } finally {
      busy = false;
    }
  }

  const timer = setInterval(tick, intervalMs);
  return {
    tickNow: tick,
    stop() {
      clearInterval(timer);
    },
  };
}

module.exports = {
  formatInventory,
  buildPrompt,
  askGemini,
  askChatGPT,
  askAIAdvisor,
  startEvery30SecAdvisor,
};
