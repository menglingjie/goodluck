#!/usr/bin/env node
/* ============================================================
 * 星愿物语 · 本地服务器（零依赖，只用 Node.js 自带模块）
 * ------------------------------------------------------------
 * 功能：
 *   - 托管前端页面（游戏 + 运维端 /admin）
 *   - 玩家注册、存档同步、后台赠送原石（待领取礼物，下次同步到账）
 *   - 运维端管理卡牌、卡池、任务、活动，上传卡面图片
 * 启动：
 *   node server.js
 *   ADMIN_PASSWORD=你的密码 node server.js
 * ============================================================ */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const vm = require('vm');
const { Store } = require('./js/store.js');

const ROOT = __dirname;
const DEFAULT_PORT = 3000;
const DEFAULT_ADMIN_PASSWORD = 'xingyuan-admin';
const ELEMENTS = ['火', '水', '风', '雷', '草', '冰', '岩'];
const SKILL_WISH_REWARDS = { 5: 160, 4: 80, 3: 0 };
const SKILL_WISH_COINS = { 5: 30000, 4: 3000, 3: 0 };
const DEFAULT_SYNTHESIS = { copiesRequired: 6, fullMultiplier: 10 };
const DEFAULT_CHECKIN = { enabled: true, initialReward: 160, maxReward: 1600, rampDays: 10 };

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

/* ---------------- 默认配置：读取 js/data.js 作为种子 ---------------- */
function loadSeedConfig() {
  const src = fs.readFileSync(path.join(ROOT, 'js', 'data.js'), 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(src, sandbox, { filename: 'js/data.js' });
  if (!sandbox.window.GAME_DATA) throw new Error('js/data.js 没有导出 GAME_DATA');
  return JSON.parse(JSON.stringify(sandbox.window.GAME_DATA));
}

/* ---------------- 数据存储（JSON 文件，写入原子替换） ---------------- */
function createStore(dataDir) {
  const uploadsDir = path.join(dataDir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const dbFile = path.join(dataDir, 'db.json');
  let db;
  const existed = fs.existsSync(dbFile);
  if (existed) {
    try {
      db = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
    } catch (e) {
      const backup = dbFile + '.broken-' + Date.now();
      fs.copyFileSync(dbFile, backup);
      console.error('[warn] data/db.json 解析失败，已备份到 ' + backup + '，使用默认数据启动');
      db = null;
    }
  }
  if (!db || typeof db !== 'object') {
    db = { configRev: 1, config: loadSeedConfig(), players: {}, gifts: [] };
  }
  if (!db.config || typeof db.config !== 'object') db.config = loadSeedConfig();
  if (!db.config.cards) db.config.cards = [];
  if (!db.config.tasks) db.config.tasks = [];
  if (!db.config.events) db.config.events = [];
  if (!db.config.banner) db.config.banner = { id: 'banner', name: '星海祈愿', tag: '限定祈愿', subtitle: '', featuredFive: [], featuredFour: [] };
  db.config.checkin = normalizeCheckinConfig(db.config.checkin);
  if (!db.config.gacha || typeof db.config.gacha !== 'object') db.config.gacha = {};
  db.config.gacha.synthesis = normalizeSynthesisConfig(db.config.gacha.synthesis);
  db.config.cards.forEach((c) => {
    if (!c || typeof c !== 'object') return;
    if (c.wishCoins === undefined || c.wishCoins === null || c.wishCoins === '') {
      c.wishCoins = SKILL_WISH_COINS[c.rarity] || 0;
    }
  });
  if (!db.players || typeof db.players !== 'object') db.players = {};
  if (!Array.isArray(db.gifts)) db.gifts = [];
  if (!db.configRev) db.configRev = 1;

  let saveTimer = null;
  function saveNow() {
    const tmp = dbFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, dbFile);
  }
  function save() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      try { saveNow(); } catch (e) { console.error('[error] 写入 db.json 失败:', e.message); }
    }, 120);
    if (saveTimer.unref) saveTimer.unref();
  }
  function flush() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    saveNow();
  }
  if (!existed) saveNow();

  return { db, uploadsDir, dbFile, save, flush };
}

/* ---------------- 工具函数 ---------------- */
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJson(req, limit) {
  const max = limit || 4 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let aborted = false;
    req.on('data', (c) => {
      if (aborted) return;
      size += c.length;
      if (size > max) {
        aborted = true;
        reject(Object.assign(new Error('请求内容过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (aborted) return;
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(Object.assign(new Error('JSON 格式错误'), { status: 400 }));
      }
    });
    req.on('error', (e) => { if (!aborted) reject(e); });
  });
}

function cleanStr(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max || 200);
}

/** 当前游戏日（按配置的每日刷新时间计算） */
function gameDayNow(config, now) {
  const resetHour = (config && config.gacha && config.gacha.resetHour) || 0;
  return Store.dayKey(now == null ? Date.now() : now, resetHour);
}

/** 任务在指定时间是否对玩家生效（排除已由连签奖励取代的旧 checkin 任务） */
function taskVisibleOnDay(task, config, now) {
  if (!task || !task.id) return false;
  if (task.id === 'checkin' && Store.checkinConfig(config).enabled) return false;
  return Store.taskActiveOnDay(task, config, now);
}

/** 从玩家存档提取当天任务领取/确认状态（供运维端展示） */
function summarizeTaskStatus(state, config, now) {
  const day = gameDayNow(config, now);
  const tasks = state && state.tasks && typeof state.tasks === 'object' ? state.tasks : null;
  const sameDay = !!(tasks && tasks.day === day);
  const done = [];
  const confirmed = [];
  if (sameDay && tasks.done && typeof tasks.done === 'object' && !Array.isArray(tasks.done)) {
    for (const id of Object.keys(tasks.done)) if (tasks.done[id]) done.push(id);
  }
  if (sameDay && tasks.confirmed && typeof tasks.confirmed === 'object' && !Array.isArray(tasks.confirmed)) {
    for (const id of Object.keys(tasks.confirmed)) if (tasks.confirmed[id]) confirmed.push(id);
  }
  return { day, done, confirmed };
}

function findPlayer(db, id, token) {
  if (!id || !token) return null;
  const p = db.players[id];
  if (!p) return null;
  if (p.token !== token) return null;
  return p;
}

function toCheckinInt(v, fallback, min, max) {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  const lo = min === undefined ? 0 : min;
  const hi = max === undefined ? 100000 : max;
  return Math.max(lo, Math.min(hi, Math.floor(n)));
}

function normalizeCheckinConfig(input) {
  const src = input && typeof input === 'object' ? input : {};
  const initialReward = toCheckinInt(src.initialReward, DEFAULT_CHECKIN.initialReward);
  let maxReward = toCheckinInt(src.maxReward, DEFAULT_CHECKIN.maxReward);
  if (maxReward < initialReward) maxReward = initialReward;
  let rampDays;
  if (src.rampDays !== undefined && src.rampDays !== null && src.rampDays !== '') {
    rampDays = toCheckinInt(src.rampDays, DEFAULT_CHECKIN.rampDays, 1, 1000);
  } else if (src.dailyIncrease !== undefined && src.dailyIncrease !== null && src.dailyIncrease !== '') {
    // 旧版线性配置（每天 +dailyIncrease）兼容：折算成等价的指数爬坡天数
    const legacyIncrease = toCheckinInt(src.dailyIncrease, 0);
    rampDays = maxReward > initialReward && legacyIncrease > 0
      ? Math.max(1, Math.min(1000, Math.ceil((maxReward - initialReward) / legacyIncrease)))
      : 1;
  } else {
    rampDays = DEFAULT_CHECKIN.rampDays;
  }
  return { enabled: src.enabled !== false, initialReward, maxReward, rampDays };
}

function toSynthInt(v, fallback, min, max) {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function normalizeSynthesisConfig(input) {
  const src = input && typeof input === 'object' ? input : {};
  return {
    copiesRequired: toSynthInt(src.copiesRequired, DEFAULT_SYNTHESIS.copiesRequired, 2, 100),
    fullMultiplier: toSynthInt(src.fullMultiplier, DEFAULT_SYNTHESIS.fullMultiplier, 1, 1000),
  };
}

function validateSynthesisConfig(input) {
  const src = input && typeof input === 'object' ? input : {};
  const copiesRequired = Number(src.copiesRequired);
  if (!Number.isInteger(copiesRequired) || copiesRequired < 2 || copiesRequired > 100) {
    return { error: '合成所需副本数需为 2~100 的整数' };
  }
  const fullMultiplier = Number(src.fullMultiplier);
  if (!Number.isInteger(fullMultiplier) || fullMultiplier < 1 || fullMultiplier > 1000) {
    return { error: '满命倍率需为 1~1000 的整数' };
  }
  return { synthesis: { copiesRequired, fullMultiplier } };
}

function validateCheckinConfig(input) {
  const src = input && typeof input === 'object' ? input : {};
  const parse = (v) => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= 100000 ? n : null;
  };
  const initialReward = parse(src.initialReward);
  if (initialReward === null) return { error: '初始签到奖励需为 0~100000 的整数原石' };
  const maxReward = parse(src.maxReward);
  if (maxReward === null) return { error: '最高奖励需为 0~100000 的整数原石' };
  if (maxReward < initialReward) return { error: '最高奖励不能低于初始签到奖励' };
  const rampDays = Number(src.rampDays);
  if (!Number.isInteger(rampDays) || rampDays < 1 || rampDays > 1000) {
    return { error: '爬坡天数需为 1~1000 的整数' };
  }
  return {
    checkin: {
      enabled: src.enabled !== false,
      initialReward,
      maxReward,
      rampDays,
    },
  };
}

function playerSummary(p, config, now) {
  const s = p.state || {};
  let pending = 0;
  let pendingMakeup = 0;
  for (const g of p.pendingGifts || []) {
    const amount = Number(g.amount) || 0;
    if (g.kind === 'makeupCard') pendingMakeup += amount;
    else pending += amount;
  }
  const checkin = s.checkin && typeof s.checkin === 'object' ? s.checkin : {};
  const makeupCards = Math.max(0, Math.floor(Number(checkin.makeupCards) || 0)) + pendingMakeup;
  const wishRedemptions = Array.isArray(s.wishRedemptions)
    ? s.wishRedemptions.filter((r) => r && typeof r === 'object').map((r) => ({
        id: typeof r.id === 'string' ? r.id : '',
        at: Math.floor(Number(r.at) || 0),
        amount: Math.max(0, Math.floor(Number(r.amount) || 0)),
        note: typeof r.note === 'string' ? r.note : '',
        status: r.status === 'fulfilled' ? 'fulfilled' : 'pending',
        fulfilledAt: r.status === 'fulfilled' ? Math.floor(Number(r.fulfilledAt) || 0) : null,
      })).slice(0, 20)
    : [];
  return {
    id: p.id,
    name: p.name,
    primogems: (Number(s.primogems) || 0) + pending,
    pendingGift: pending,
    starlight: Number(s.starlight) || 0,
    wishCoins: Math.max(0, Math.floor(Number(s.wishCoins) || 0)),
    wishRedemptions,
    makeupCards,
    pendingMakeupCards: pendingMakeup,
    streak: Math.max(0, Math.floor(Number(checkin.streak) || 0)),
    lastCheckinDay: typeof checkin.lastDay === 'string' ? checkin.lastDay : '',
    totalPulls: Number(s.totalPulls) || 0,
    owned: s.collection ? Object.keys(s.collection).length : 0,
    taskStatus: summarizeTaskStatus(s, config, now),
    createdAt: p.createdAt,
    lastSeenAt: p.lastSeenAt,
    rev: p.rev,
  };
}

/* ---------------- 校验 ---------------- */
function validateCard(input, forCreate) {
  const src = input && typeof input === 'object' ? input : {};
  const id = cleanStr(src.id, 40);
  if (forCreate && !/^[a-zA-Z0-9_-]{2,30}$/.test(id)) {
    return { error: '卡牌 ID 只能包含字母、数字、下划线、短横线，长度 2~30 位' };
  }
  const name = cleanStr(src.name, 40);
  if (!name) return { error: '请填写卡牌名称' };
  if (name.length > 24) return { error: '卡牌名称最多 24 个字' };
  const rarity = Number(src.rarity);
  if ([3, 4, 5].indexOf(rarity) === -1) return { error: '稀有度只能是 3、4 或 5' };
  const element = cleanStr(src.element, 4) || '岩';
  if (ELEMENTS.indexOf(element) === -1) return { error: '元素不合法' };
  const image = cleanStr(src.image, 400);
  if (image && !/^(images\/|\/uploads\/|https?:\/\/)/.test(image)) {
    return { error: '图片地址需以 images/、/uploads/ 或 http(s):// 开头，或留空使用 emoji' };
  }
  const wish = cleanStr(src.wish, 120);
  let wishReward;
  if (src.wishReward === undefined || src.wishReward === null || src.wishReward === '') {
    wishReward = SKILL_WISH_REWARDS[rarity];
  } else {
    wishReward = Number(src.wishReward);
    if (!Number.isInteger(wishReward) || wishReward < 0 || wishReward > 100000) {
      return { error: '技能的星愿奖励需为 0~100000 的整数原石' };
    }
  }
  let wishCoins;
  if (src.wishCoins === undefined || src.wishCoins === null || src.wishCoins === '') {
    wishCoins = SKILL_WISH_COINS[rarity] || 0;
  } else {
    wishCoins = Number(src.wishCoins);
    if (!Number.isInteger(wishCoins) || wishCoins < 0 || wishCoins > 1000000) {
      return { error: '奖励星愿币需为 0~1000000 的整数' };
    }
  }
  if (rarity < 4) wishCoins = 0;
  return {
    card: {
      id,
      name,
      title: cleanStr(src.title, 30),
      rarity,
      element,
      type: cleanStr(src.type, 8) || '角色',
      emoji: cleanStr(src.emoji, 8) || '✨',
      image,
      quote: cleanStr(src.quote, 120),
      skill: cleanStr(src.skill, 30),
      skillDesc: cleanStr(src.skillDesc, 180),
      wish,
      wishReward,
      wishCoins,
    },
  };
}

function validateBanner(db, input) {
  const src = input && typeof input === 'object' ? input : {};
  const cards = db.config.cards;
  const fiveIds = new Set(cards.filter((c) => c.rarity === 5).map((c) => c.id));
  const fourIds = new Set(cards.filter((c) => c.rarity === 4).map((c) => c.id));
  const featuredFive = (Array.isArray(src.featuredFive) ? src.featuredFive : []).filter((id) => fiveIds.has(id));
  const featuredFour = (Array.isArray(src.featuredFour) ? src.featuredFour : []).filter((id) => fourIds.has(id));
  if (!featuredFive.length) return { error: '请至少选择一张 5★ 卡牌作为 UP 角色' };
  const name = cleanStr(src.name, 20);
  if (!name) return { error: '请填写卡池名称' };
  return {
    banner: {
      id: cleanStr(src.id, 30) || 'banner',
      name,
      tag: cleanStr(src.tag, 12) || '限定祈愿',
      subtitle: cleanStr(src.subtitle, 40),
      featuredFive,
      featuredFour,
    },
  };
}

function validateTasks(input) {
  if (!Array.isArray(input)) return { error: '任务数据必须是数组' };
  if (input.length > 30) return { error: '任务数量最多 30 个' };
  const seen = new Set();
  const tasks = [];
  for (const t of input) {
    if (!t || typeof t !== 'object') return { error: '任务格式不正确' };
    const id = cleanStr(t.id, 30);
    if (!/^[a-zA-Z0-9_-]{1,30}$/.test(id)) return { error: '任务 ID 不合法：' + (id || '(空)') };
    if (seen.has(id)) return { error: '任务 ID 重复：' + id };
    seen.add(id);
    const reward = Math.floor(Number(t.reward));
    if (!Number.isFinite(reward) || reward < 0 || reward > 100000) return { error: '任务「' + id + '」的奖励不合法' };
    const name = cleanStr(t.name, 30);
    if (!name) return { error: '任务「' + id + '」缺少名称' };
    let weekdays;
    if (t.weekdays !== undefined && t.weekdays !== null) {
      if (!Array.isArray(t.weekdays)) {
        return { error: '任务「' + id + '」的 weekdays 必须是星期数组（0=周日，6=周六）' };
      }
      const days = [];
      for (const raw of t.weekdays) {
        const d = Number(raw);
        if (!Number.isInteger(d) || d < 0 || d > 6) {
          return { error: '任务「' + id + '」的 weekdays 只能填 0~6 的整数（0=周日，6=周六）' };
        }
        if (days.indexOf(d) === -1) days.push(d);
      }
      days.sort((a, b) => a - b);
      if (days.length) weekdays = days;
    }
    const task = {
      id,
      name,
      desc: cleanStr(t.desc, 60),
      icon: cleanStr(t.icon, 8) || '⭐',
      reward,
    };
    if (weekdays) task.weekdays = weekdays;
    tasks.push(task);
  }
  return { tasks };
}

function validateEvents(input) {
  if (!Array.isArray(input)) return { error: '活动数据必须是数组' };
  if (input.length > 20) return { error: '活动数量最多 20 个' };
  const seen = new Set();
  const events = [];
  for (const e of input) {
    if (!e || typeof e !== 'object') return { error: '活动格式不正确' };
    const id = cleanStr(e.id, 40);
    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(id)) return { error: '活动 ID 不合法：' + (id || '(空)') };
    if (seen.has(id)) return { error: '活动 ID 重复：' + id };
    seen.add(id);
    for (const key of ['start', 'end']) {
      if (e[key] && isNaN(Date.parse(e[key]))) return { error: '活动「' + id + '」的 ' + key + ' 不是合法时间格式' };
    }
    if (e.type === 'login') {
      if (!Array.isArray(e.rewards) || !e.rewards.length) return { error: '签到活动「' + id + '」的 rewards 不能为空' };
      if (e.rewards.length > 31) return { error: '签到奖励最多 31 天' };
      const rewards = e.rewards.map((r) => ({
        primogems: Math.max(0, Math.floor(Number(r && r.primogems) || 0)),
        starlight: Math.max(0, Math.floor(Number(r && r.starlight) || 0)),
      }));
      if (!rewards.some((r) => r.primogems > 0 || r.starlight > 0)) return { error: '签到奖励至少要有原石或星辉' };
      events.push({
        id,
        type: 'login',
        name: cleanStr(e.name, 30) || '签到活动',
        badge: cleanStr(e.badge, 12) || '限时活动',
        desc: cleanStr(e.desc, 200),
        start: e.start || null,
        end: e.end || null,
        rewards,
      });
    } else if (e.type === 'weekendBonus') {
      const days = Array.isArray(e.weekendDays) ? e.weekendDays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6) : [0, 6];
      if (!days.length) return { error: '周末双倍活动需要至少选择一个星期几（0=周日，6=周六）' };
      events.push({
        id,
        type: 'weekendBonus',
        name: cleanStr(e.name, 30) || '周末双倍',
        badge: cleanStr(e.badge, 12) || '每周活动',
        desc: cleanStr(e.desc, 200),
        weekendDays: days,
        active: e.active !== false,
      });
    } else {
      return { error: '活动「' + id + '」的 type 只能是 login 或 weekendBonus' };
    }
  }
  return { events };
}

/* ---------------- 静态文件 ---------------- */
function serveStatic(req, res, pathname, store) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;

  let filePath = null;
  let cacheControl = 'no-cache';

  if (pathname === '/' || pathname === '/index.html') {
    filePath = path.join(ROOT, 'index.html');
  } else if (pathname === '/admin' || pathname === '/admin/' || pathname === '/admin.html') {
    filePath = path.join(ROOT, 'admin.html');
  } else if (pathname === '/favicon.svg') {
    filePath = path.join(ROOT, 'favicon.svg');
  } else if (/^\/(css|js|images)\//.test(pathname)) {
    const rel = path.normalize(pathname.slice(1));
    if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
    filePath = path.join(ROOT, rel);
    if (!filePath.startsWith(ROOT + path.sep)) return false;
    if (pathname.startsWith('/images/')) cacheControl = 'public, max-age=3600';
  } else if (pathname.startsWith('/uploads/')) {
    const name = path.basename(pathname);
    if (!/^[a-zA-Z0-9_.-]+$/.test(name)) return false;
    filePath = path.join(store.uploadsDir, name);
    cacheControl = 'public, max-age=3600';
  } else {
    return false;
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': stat.size,
      'Cache-Control': cacheControl,
    });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(filePath).on('error', () => res.end()).pipe(res);
  });
  return true;
}

/* ---------------- 创建服务器 ---------------- */
function createServer(options) {
  const opts = options || {};
  const dataDir = path.resolve(opts.dataDir || path.join(ROOT, 'data'));
  const adminPassword = opts.adminPassword || DEFAULT_ADMIN_PASSWORD;
  const store = createStore(dataDir);
  const db = store.db;
  const sessions = new Map(); // token -> expireAt

  function issueToken() {
    const token = crypto.randomBytes(24).toString('hex');
    sessions.set(token, Date.now() + 12 * 3600 * 1000);
    return token;
  }
  function isAdmin(req) {
    const auth = req.headers['authorization'] || '';
    const token = auth.indexOf('Bearer ') === 0 ? auth.slice(7) : '';
    if (!token) return false;
    const exp = sessions.get(token);
    if (!exp) return false;
    if (exp < Date.now()) { sessions.delete(token); return false; }
    return true;
  }

  function cleanBannerRefs() {
    const b = db.config.banner;
    const byId = new Map(db.config.cards.map((c) => [c.id, c]));
    b.featuredFive = (b.featuredFive || []).filter((id) => byId.has(id) && byId.get(id).rarity === 5);
    b.featuredFour = (b.featuredFour || []).filter((id) => byId.has(id) && byId.get(id).rarity === 4);
    if (!b.featuredFive.length) {
      const firstFive = db.config.cards.find((c) => c.rarity === 5);
      if (firstFive) b.featuredFive = [firstFive.id];
    }
  }

  function bumpConfig() {
    db.configRev = (db.configRev || 0) + 1;
  }

  async function handleApi(req, res, pathname, url) {
    const method = req.method;

    /* ---------- 公共接口 ---------- */
    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, name: '星愿物语', time: Date.now() });
    }

    if (method === 'GET' && pathname === '/api/config') {
      return sendJson(res, 200, { rev: db.configRev, config: db.config });
    }

    if (method === 'POST' && pathname === '/api/player/register') {
      const body = await readJson(req);
      const state = body.state;
      if (!state || typeof state !== 'object' || Array.isArray(state)) {
        return sendJson(res, 400, { error: '缺少初始存档' });
      }
      const name = cleanStr(body.name, 20) || '小旅行者';
      const id = 'p_' + crypto.randomBytes(6).toString('hex');
      const token = crypto.randomBytes(16).toString('hex');
      const now = Date.now();
      const player = {
        id,
        name,
        token,
        rev: 1,
        state,
        pendingGifts: [],
        createdAt: now,
        lastSeenAt: now,
      };
      db.players[id] = player;
      store.save();
      return sendJson(res, 200, { id, token, rev: player.rev, configRev: db.configRev, state: player.state });
    }

    if (method === 'GET' && pathname === '/api/player/me') {
      const id = url.searchParams.get('id') || '';
      const token = url.searchParams.get('token') || '';
      const player = findPlayer(db, id, token);
      if (!player) return sendJson(res, 404, { error: '玩家不存在或凭证已失效' });
      player.lastSeenAt = Date.now();
      return sendJson(res, 200, {
        rev: player.rev,
        configRev: db.configRev,
        state: player.state,
        name: player.name,
      });
    }

    if (method === 'POST' && pathname === '/api/player/sync') {
      const body = await readJson(req);
      const player = findPlayer(db, body.id, body.token);
      if (!player) return sendJson(res, 401, { error: '玩家不存在或凭证已失效' });
      const submitted = body.state;
      if (!submitted || typeof submitted !== 'object' || Array.isArray(submitted)) {
        return sendJson(res, 400, { error: '存档格式不正确' });
      }
      if (!Array.isArray(player.pendingGifts)) player.pendingGifts = [];

      let giftsChanged = false;
      const ack = Array.isArray(body.ackGifts) ? body.ackGifts : [];
      if (ack.length) {
        const ackSet = new Set(ack);
        const before = player.pendingGifts.length;
        player.pendingGifts = player.pendingGifts.filter((g) => !ackSet.has(g.id));
        if (player.pendingGifts.length !== before) {
          giftsChanged = true;
          const nowAck = Date.now();
          for (const entry of db.gifts) {
            if (entry.playerId === player.id && ackSet.has(entry.id) && !entry.appliedAt) entry.appliedAt = nowAck;
          }
        }
      }

      const pending = player.pendingGifts;
      let giftTotal = 0;
      let makeupTotal = 0;
      for (const g of pending) {
        const amount = Number(g.amount) || 0;
        if (g.kind === 'makeupCard') makeupTotal += amount;
        else giftTotal += amount;
      }
      if (giftTotal > 0) {
        submitted.primogems = (Number(submitted.primogems) || 0) + giftTotal;
      }
      if (makeupTotal > 0) {
        if (!submitted.checkin || typeof submitted.checkin !== 'object' || Array.isArray(submitted.checkin)) {
          submitted.checkin = { streak: 0, lastDay: '', makeupCards: 0, total: 0 };
        }
        submitted.checkin.makeupCards = (Number(submitted.checkin.makeupCards) || 0) + makeupTotal;
      }

      // 保留运维端已标记「已兑现」的星愿币兑换记录，避免玩家旧缓存同步时覆盖状态
      if (Array.isArray(submitted.wishRedemptions) && player.state && Array.isArray(player.state.wishRedemptions)) {
        const fulfilled = new Map();
        for (const r of player.state.wishRedemptions) {
          if (r && r.id && r.status === 'fulfilled') fulfilled.set(r.id, Number(r.fulfilledAt) || Date.now());
        }
        if (fulfilled.size) {
          for (const r of submitted.wishRedemptions) {
            if (r && r.id && fulfilled.has(r.id)) {
              r.status = 'fulfilled';
              r.fulfilledAt = fulfilled.get(r.id);
            }
          }
        }
      }

      // 合并每日任务：游戏日以服务器为准，家长确认结果以服务器为准，避免玩家旧缓存覆盖确认状态
      const syncNow = Date.now();
      const today = gameDayNow(db.config, syncNow);
      if (!submitted.tasks || typeof submitted.tasks !== 'object' || Array.isArray(submitted.tasks)) {
        submitted.tasks = { day: today, done: {}, confirmed: {} };
      }
      const submittedTasks = submitted.tasks;
      if (!submittedTasks.done || typeof submittedTasks.done !== 'object' || Array.isArray(submittedTasks.done)) submittedTasks.done = {};
      if (!submittedTasks.confirmed || typeof submittedTasks.confirmed !== 'object' || Array.isArray(submittedTasks.confirmed)) submittedTasks.confirmed = {};
      if (submittedTasks.day !== today) {
        submittedTasks.day = today;
        submittedTasks.done = {};
      }
      const serverTasks = player.state && player.state.tasks && typeof player.state.tasks === 'object' && !Array.isArray(player.state.tasks)
        ? player.state.tasks : null;
      const mergedConfirmed = {};
      if (serverTasks && serverTasks.day === today && serverTasks.confirmed && typeof serverTasks.confirmed === 'object' && !Array.isArray(serverTasks.confirmed)) {
        for (const taskId of Object.keys(serverTasks.confirmed)) {
          if (serverTasks.confirmed[taskId]) mergedConfirmed[taskId] = serverTasks.confirmed[taskId];
        }
      }
      submittedTasks.confirmed = mergedConfirmed;

      let stateChanged = false;
      try {
        stateChanged = JSON.stringify(submitted) !== JSON.stringify(player.state);
      } catch (e) {
        stateChanged = true;
      }
      if (stateChanged) {
        player.state = submitted;
        player.rev = (player.rev || 1) + 1;
      }
      player.lastSeenAt = syncNow;
      if (stateChanged || giftsChanged) store.save();

      return sendJson(res, 200, {
        rev: player.rev,
        configRev: db.configRev,
        taskConfirm: { day: today, confirmed: mergedConfirmed },
        appliedGifts: pending.map((g) => ({
          id: g.id,
          kind: g.kind || 'primogems',
          amount: g.amount,
          reason: g.reason,
          at: g.at,
        })),
      });
    }

    /* ---------- 运维端登录 ---------- */
    if (method === 'POST' && pathname === '/api/admin/login') {
      const body = await readJson(req);
      const password = String(body.password == null ? '' : body.password);
      const a = Buffer.from(password);
      const b = Buffer.from(adminPassword);
      const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
      if (!ok) return sendJson(res, 401, { error: '密码不正确' });
      const token = issueToken();
      return sendJson(res, 200, { token, expiresInHours: 12 });
    }

    /* ---------- 运维端接口（需要登录） ---------- */
    if (pathname.indexOf('/api/admin/') === 0) {
      if (!isAdmin(req)) return sendJson(res, 401, { error: '未登录或登录已过期，请重新登录' });

      if (method === 'GET' && pathname === '/api/admin/config') {
        return sendJson(res, 200, { rev: db.configRev, config: db.config });
      }

      if (method === 'GET' && pathname === '/api/admin/overview') {
        const now = Date.now();
        const players = Object.values(db.players).map((p) => playerSummary(p, db.config, now)).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
        const totalPulls = players.reduce((sum, p) => sum + p.totalPulls, 0);
        const pendingGiftCount = Object.values(db.players).reduce((sum, p) => sum + (p.pendingGifts ? p.pendingGifts.length : 0), 0);
        const todayTasks = (db.config.tasks || []).filter((t) => taskVisibleOnDay(t, db.config, now)).map((t) => ({
          id: t.id,
          name: t.name,
          desc: t.desc || '',
          icon: t.icon || '⭐',
          reward: t.reward,
        }));
        return sendJson(res, 200, {
          players,
          gifts: db.gifts.slice(0, 80),
          taskDay: gameDayNow(db.config, now),
          todayTasks,
          stats: {
            playerCount: players.length,
            totalPulls,
            cardCount: db.config.cards.length,
            pendingGiftCount,
          },
          configRev: db.configRev,
        });
      }

      if (method === 'POST' && pathname === '/api/admin/gift') {
        const body = await readJson(req);
        const player = db.players[body.playerId];
        if (!player) return sendJson(res, 404, { error: '玩家不存在' });
        const amount = Math.floor(Number(body.amount));
        if (!Number.isFinite(amount) || amount < 1 || amount > 1000000) {
          return sendJson(res, 400, { error: '赠送数量需为 1 ~ 1000000 之间的整数' });
        }
        const gift = {
          id: 'g_' + crypto.randomBytes(5).toString('hex'),
          playerId: player.id,
          playerName: player.name,
          kind: 'primogems',
          amount,
          reason: cleanStr(body.reason, 60),
          at: Date.now(),
          appliedAt: null,
        };
        if (!Array.isArray(player.pendingGifts)) player.pendingGifts = [];
        player.pendingGifts.push({ id: gift.id, kind: 'primogems', amount: gift.amount, reason: gift.reason, at: gift.at });
        db.gifts.unshift(gift);
        if (db.gifts.length > 300) db.gifts.length = 300;
        store.save();
        return sendJson(res, 200, { ok: true, gift, player: playerSummary(player, db.config) });
      }

      if (method === 'POST' && pathname === '/api/admin/makeup-card') {
        const body = await readJson(req);
        const player = db.players[body.playerId];
        if (!player) return sendJson(res, 404, { error: '玩家不存在' });
        const count = Number(body.count);
        if (!Number.isInteger(count) || count < 1 || count > 1000) {
          return sendJson(res, 400, { error: '补签卡数量需为 1 ~ 1000 之间的整数' });
        }
        const gift = {
          id: 'm_' + crypto.randomBytes(5).toString('hex'),
          playerId: player.id,
          playerName: player.name,
          kind: 'makeupCard',
          amount: count,
          reason: cleanStr(body.reason, 60),
          at: Date.now(),
          appliedAt: null,
        };
        if (!Array.isArray(player.pendingGifts)) player.pendingGifts = [];
        player.pendingGifts.push({ id: gift.id, kind: 'makeupCard', amount: count, reason: gift.reason, at: gift.at });
        db.gifts.unshift(gift);
        if (db.gifts.length > 300) db.gifts.length = 300;
        store.save();
        return sendJson(res, 200, { ok: true, gift, player: playerSummary(player, db.config) });
      }

      if (method === 'POST' && pathname === '/api/admin/task-confirm') {
        const body = await readJson(req);
        const player = db.players[body.playerId];
        if (!player) return sendJson(res, 404, { error: '玩家不存在' });
        const taskId = cleanStr(body.taskId, 30);
        const task = (db.config.tasks || []).find((t) => t && t.id === taskId);
        if (!task) return sendJson(res, 404, { error: '任务不存在：' + (taskId || '(空)') });
        const now = Date.now();
        if (!taskVisibleOnDay(task, db.config, now)) {
          return sendJson(res, 400, { error: '任务「' + task.name + '」今天不生效（星期限制或已隐藏）' });
        }
        if (!player.state || typeof player.state !== 'object' || Array.isArray(player.state)) player.state = {};
        Store.ensureDay(player.state, db.config, now);
        const confirmed = body.confirmed !== false;
        if (!confirmed && player.state.tasks.done && player.state.tasks.done[taskId]) {
          return sendJson(res, 400, { error: '任务「' + task.name + '」的奖励已领取，无法取消确认' });
        }
        Store.setTaskConfirmed(player.state, db.config, taskId, confirmed, now);
        player.rev = (player.rev || 1) + 1;
        store.save();
        return sendJson(res, 200, {
          ok: true,
          taskId,
          confirmed,
          player: playerSummary(player, db.config, now),
        });
      }

      if (method === 'PUT' && pathname === '/api/admin/synthesis') {
        const body = await readJson(req);
        const result = validateSynthesisConfig(body);
        if (result.error) return sendJson(res, 400, { error: result.error });
        if (!db.config.gacha || typeof db.config.gacha !== 'object') db.config.gacha = {};
        db.config.gacha.synthesis = result.synthesis;
        bumpConfig();
        store.save();
        return sendJson(res, 200, { ok: true, synthesis: result.synthesis, configRev: db.configRev });
      }

      if (method === 'POST' && pathname === '/api/admin/redemption-fulfill') {
        const body = await readJson(req);
        const player = db.players[body.playerId];
        if (!player) return sendJson(res, 404, { error: '玩家不存在' });
        const state = player.state;
        const list = state && Array.isArray(state.wishRedemptions) ? state.wishRedemptions : [];
        let found = null;
        for (const r of list) {
          if (r && r.id === body.redemptionId) { found = r; break; }
        }
        if (!found) return sendJson(res, 404, { error: '兑换记录不存在' });
        if (found.status !== 'fulfilled') {
          found.status = 'fulfilled';
          found.fulfilledAt = Date.now();
          player.rev = (player.rev || 1) + 1;
          store.save();
        }
        return sendJson(res, 200, { ok: true, redemption: found, player: playerSummary(player, db.config) });
      }

      if (method === 'POST' && pathname === '/api/admin/upload') {
        const body = await readJson(req, 8 * 1024 * 1024);
        const m = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.dataUrl || ''));
        if (!m) return sendJson(res, 400, { error: '仅支持 png / jpg / webp 图片' });
        const buf = Buffer.from(m[2], 'base64');
        if (buf.length > 3 * 1024 * 1024) return sendJson(res, 400, { error: '图片太大（最大 3MB）' });
        const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
        const filename = 'card_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex') + '.' + ext;
        fs.writeFileSync(path.join(store.uploadsDir, filename), buf);
        return sendJson(res, 200, { ok: true, url: '/uploads/' + filename });
      }

      if (method === 'POST' && pathname === '/api/admin/cards') {
        const body = await readJson(req);
        const result = validateCard(body, true);
        if (result.error) return sendJson(res, 400, { error: result.error });
        if (db.config.cards.some((c) => c.id === result.card.id)) {
          return sendJson(res, 400, { error: '卡牌 ID 已存在：' + result.card.id });
        }
        db.config.cards.push(result.card);
        cleanBannerRefs();
        bumpConfig();
        store.save();
        return sendJson(res, 200, { ok: true, card: result.card, configRev: db.configRev });
      }

      const cardMatch = pathname.match(/^\/api\/admin\/cards\/([^/]+)$/);
      if (cardMatch) {
        const cardId = decodeURIComponent(cardMatch[1]);
        const idx = db.config.cards.findIndex((c) => c.id === cardId);
        if (idx === -1) return sendJson(res, 404, { error: '卡牌不存在：' + cardId });
        if (method === 'PUT') {
          const body = await readJson(req);
          const result = validateCard(Object.assign({}, body, { id: cardId }), false);
          if (result.error) return sendJson(res, 400, { error: result.error });
          db.config.cards[idx] = result.card;
          cleanBannerRefs();
          bumpConfig();
          store.save();
          return sendJson(res, 200, { ok: true, card: result.card, configRev: db.configRev });
        }
        if (method === 'DELETE') {
          const removed = db.config.cards.splice(idx, 1)[0];
          cleanBannerRefs();
          bumpConfig();
          store.save();
          return sendJson(res, 200, { ok: true, removed: removed.id, configRev: db.configRev });
        }
      }

      if (method === 'PUT' && pathname === '/api/admin/banner') {
        const body = await readJson(req);
        const result = validateBanner(db, body);
        if (result.error) return sendJson(res, 400, { error: result.error });
        db.config.banner = result.banner;
        bumpConfig();
        store.save();
        return sendJson(res, 200, { ok: true, banner: result.banner, configRev: db.configRev });
      }

      if (method === 'PUT' && pathname === '/api/admin/checkin') {
        const body = await readJson(req);
        const result = validateCheckinConfig(body);
        if (result.error) return sendJson(res, 400, { error: result.error });
        db.config.checkin = result.checkin;
        bumpConfig();
        store.save();
        return sendJson(res, 200, { ok: true, checkin: result.checkin, configRev: db.configRev });
      }

      if (method === 'PUT' && pathname === '/api/admin/tasks') {
        const body = await readJson(req);
        const result = validateTasks(body.tasks);
        if (result.error) return sendJson(res, 400, { error: result.error });
        db.config.tasks = result.tasks;
        bumpConfig();
        store.save();
        return sendJson(res, 200, { ok: true, tasks: result.tasks, configRev: db.configRev });
      }

      if (method === 'PUT' && pathname === '/api/admin/events') {
        const body = await readJson(req);
        const result = validateEvents(body.events);
        if (result.error) return sendJson(res, 400, { error: result.error });
        db.config.events = result.events;
        bumpConfig();
        store.save();
        return sendJson(res, 200, { ok: true, events: result.events, configRev: db.configRev });
      }
    }

    return sendJson(res, 404, { error: '接口不存在' });
  }

  const server = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch (e) {
      res.writeHead(400); res.end('Bad Request'); return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch (e) {
      res.writeHead(400); res.end('Bad Request'); return;
    }

    if (pathname.indexOf('/api/') === 0) {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      handleApi(req, res, pathname, url).catch((err) => {
        const status = err && err.status ? err.status : 500;
        if (status >= 500) console.error('[error]', pathname, err);
        if (!res.headersSent) sendJson(res, status, { error: (err && err.message) || '服务器错误' });
        else try { res.end(); } catch (e) { /* ignore */ }
      });
      return;
    }

    if (pathname.indexOf('/data/') === 0) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('403 Forbidden');
      return;
    }

    const handled = serveStatic(req, res, pathname, store);
    if (!handled) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
    }
  });

  // 定期把在线状态写盘（避免每次轮询都写文件）
  const presenceTimer = setInterval(() => {
    const now = Date.now();
    let dirty = false;
    for (const p of Object.values(db.players)) {
      if (p.lastSeenAt && now - (p._lastSavedSeen || 0) > 25000) {
        p._lastSavedSeen = p.lastSeenAt;
        dirty = true;
      }
    }
    if (dirty) store.save();
  }, 30000);
  if (presenceTimer.unref) presenceTimer.unref();

  server.on('close', () => clearInterval(presenceTimer));

  return { server, store, sessions };
}

function getLanAddresses() {
  const list = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    // 跳过 Docker / 虚拟机等虚拟网桥，避免打印一堆用不到的地址
    if (/^(docker|br-|veth|virbr|vboxnet|podman|cni|flannel|kube|cali|lo)/i.test(name)) continue;
    for (const info of ifaces[name] || []) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (info.address.indexOf('169.254.') === 0) continue;
      list.push({ name: name, address: info.address });
    }
  }
  function score(ip) {
    if (/^192\.168\./.test(ip)) return 0;
    if (/^10\./.test(ip)) return 1;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 2;
    return 3;
  }
  list.sort((a, b) => score(a.address) - score(b.address));
  return list;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || DEFAULT_PORT;
  const host = process.env.HOST || '0.0.0.0';
  const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
  const password = process.env.ADMIN_PASSWORD || DEFAULT_ADMIN_PASSWORD;
  const { server, store } = createServer({ dataDir, adminPassword: password });

  server.listen(port, host, () => {
    const lan = getLanAddresses();
    console.log('');
    console.log('  ✦ 星愿物语 已启动');
    console.log('  ----------------------------------------------');
    console.log('  本机游戏:   http://localhost:' + port);
    lan.slice(0, 4).forEach((item) => {
      console.log('  手机/平板:  http://' + item.address + ':' + port + '   （' + item.name + ' 网卡，需连接同一个 Wi-Fi）');
    });
    if (!lan.length) console.log('  手机/平板:  未检测到局域网地址，请检查电脑网络连接');
    console.log('  运维端:     http://localhost:' + port + '/admin');
    console.log('              手机访问: http://' + ((lan[0] && lan[0].address) || 'localhost') + ':' + port + '/admin');
    if (process.env.ADMIN_PASSWORD) {
      console.log('  运维端密码: 已通过环境变量 ADMIN_PASSWORD 设置');
    } else {
      console.log('  运维端密码: ' + DEFAULT_ADMIN_PASSWORD + '   （建议用 ADMIN_PASSWORD=新密码 node server.js 修改）');
    }
    console.log('  数据目录:   ' + store.dbFile);
    console.log('  ----------------------------------------------');
    console.log('');
  });

  const shutdown = () => {
    try { store.flush(); } catch (e) { /* ignore */ }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createServer, loadSeedConfig, DEFAULT_ADMIN_PASSWORD };
