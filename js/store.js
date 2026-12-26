/* ============================================================
 * 星愿物语 · 存档与游戏状态（localStorage）
 * ============================================================ */
(function (global) {
  'use strict';

  var SAVE_KEY = 'xingyuan_save_v1';
  var ART_PREFIX = 'xingyuan_art_v1:';
  var memoryStore = {};

  /* ---------- 安全读写（隐私模式下回退到内存） ---------- */
  function rawGet(key) {
    try { return global.localStorage.getItem(key); } catch (e) { return memoryStore[key] || null; }
  }
  function rawSet(key, val) {
    try { global.localStorage.setItem(key, val); return true; }
    catch (e) { memoryStore[key] = val; return false; }
  }
  function rawRemove(key) {
    try { global.localStorage.removeItem(key); } catch (e) { /* ignore */ }
    delete memoryStore[key];
  }
  function rawKeys() {
    var keys = [];
    try {
      for (var i = 0; i < global.localStorage.length; i++) keys.push(global.localStorage.key(i));
    } catch (e) { /* ignore */ }
    Object.keys(memoryStore).forEach(function (k) { if (keys.indexOf(k) === -1) keys.push(k); });
    return keys;
  }

  /* ---------- 时间工具 ---------- */
  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  /** 游戏日（凌晨 resetHour 点前算前一天） */
  function dayKey(ts, resetHour) {
    var d = new Date(ts - (resetHour || 0) * 3600 * 1000);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  /** 游戏日星期几（0=周日 ... 6=周六） */
  function gameWeekday(ts, resetHour) {
    return new Date(ts - (resetHour || 0) * 3600 * 1000).getDay();
  }

  /** 下一次刷新时间戳 */
  function nextResetTime(now, resetHour) {
    var d = new Date(now);
    d.setHours(resetHour || 0, 0, 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }

  /** 两个游戏日 key（YYYY-MM-DD）相差的天数：to - from */
  function dayDiff(fromKey, toKey) {
    var a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fromKey || '');
    var b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(toKey || '');
    if (!a || !b) return null;
    var from = Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
    var to = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
    return Math.round((to - from) / 86400000);
  }

  /** 游戏日 key 加减天数 */
  function addDaysToKey(key, delta) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || '');
    if (!m) return key;
    var d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + (delta || 0)));
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }

  /* ---------- 初始状态 ---------- */
  function createInitial(data) {
    var now = Date.now();
    var resetHour = data.gacha.resetHour;
    return {
      version: 2,
      initialized: false,
      name: '',
      createdAt: now,
      primogems: data.gacha.startPrimogems,
      starlight: 0,
      wishCoins: 0,
      wishRedemptions: [],     // [ { id, at, amount, note, status, fulfilledAt } ]
      pity: { five: 0, four: 0, guaranteeFive: false, guaranteeFour: false },
      totalPulls: 0,
      collection: {},          // { cardId: { count, firstAt, totalObtained, fullCards } } count 为当前可用副本数
      skillClaims: {},         // { cardId: [ { at, skill, wish, primogems, wishCoins, multiplier, full } ] } 发动记录
      tasks: { day: dayKey(now, resetHour), done: {}, confirmed: {} },
      eventClaims: {},         // { eventId: { nextIndex, lastDay } }
      checkin: { streak: 0, lastDay: '', makeupCards: 0, total: 0 }, // 连签：连签天数 / 最后签到日 / 补签卡 / 累计签到天数
      history: [],             // 最近祈愿记录
      seenGifts: [],           // 已到账的礼物 ID（用于去重与回执）
      settings: { sound: true },
    };
  }

  function normalizeCollectionEntry(entry, prevVersion, usedClaims) {
    if (!entry || typeof entry !== 'object') return null;
    var count = Math.floor(Number(entry.count));
    if (!isFinite(count) || count < 0) count = 0;
    var fullCards = Math.floor(Number(entry.fullCards));
    if (!isFinite(fullCards) || fullCards < 0) fullCards = 0;
    var totalObtained = Math.floor(Number(entry.totalObtained));
    if (!isFinite(totalObtained)) totalObtained = count;
    var firstAt = Number(entry.firstAt);
    if (!isFinite(firstAt) || firstAt < 0) firstAt = Date.now();
    // 旧版本（v1）：count 是累计获得数，已发动过的副本不消耗 count；
    // 升到 v2 后 count 表示当前可用副本，旧 skillClaims 已发动的副本从 count 中扣除。
    if (prevVersion < 2) {
      totalObtained = count;
      count = Math.max(0, count - (usedClaims || 0));
      fullCards = 0;
    }
    if (totalObtained < count) totalObtained = count;
    if (totalObtained < 1) totalObtained = 1;
    return { count: count, firstAt: firstAt, totalObtained: totalObtained, fullCards: fullCards };
  }

  function normalizeRedemptions(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(function (r) { return r && typeof r === 'object'; }).map(function (r) {
      var at = Math.floor(Number(r.at) || 0);
      var status = r.status === 'fulfilled' ? 'fulfilled' : 'pending';
      return {
        id: typeof r.id === 'string' && r.id ? r.id : 'r_' + at.toString(36),
        at: at,
        amount: Math.max(0, Math.floor(Number(r.amount) || 0)),
        note: typeof r.note === 'string' ? r.note.trim().slice(0, 80) : '',
        status: status,
        fulfilledAt: status === 'fulfilled' ? Math.floor(Number(r.fulfilledAt) || 0) : null,
      };
    });
  }

  function normalize(state, data) {
    var base = createInitial(data);
    if (!state || typeof state !== 'object') return base;
    var prevVersion = Number(state.version) || 1;
    state.initialized = !!state.initialized;
    if (typeof state.name !== 'string') state.name = '';
    if (typeof state.createdAt !== 'number') state.createdAt = base.createdAt;
    if (typeof state.primogems !== 'number' || isNaN(state.primogems)) state.primogems = base.primogems;
    if (typeof state.starlight !== 'number' || isNaN(state.starlight)) state.starlight = 0;
    if (typeof state.totalPulls !== 'number') state.totalPulls = 0;

    var p = state.pity || {};
    state.pity = {
      five: typeof p.five === 'number' ? p.five : 0,
      four: typeof p.four === 'number' ? p.four : 0,
      guaranteeFive: !!p.guaranteeFive,
      guaranteeFour: !!p.guaranteeFour,
    };

    if (!state.skillClaims || typeof state.skillClaims !== 'object' || Array.isArray(state.skillClaims)) {
      state.skillClaims = {};
    } else {
      // 兼容旧存档：单次记录对象迁移为数组
      Object.keys(state.skillClaims).forEach(function (cardId) {
        var v = state.skillClaims[cardId];
        if (Array.isArray(v)) return;
        if (v && typeof v === 'object') state.skillClaims[cardId] = [v];
        else delete state.skillClaims[cardId];
      });
    }

    if (!state.collection || typeof state.collection !== 'object' || Array.isArray(state.collection)) state.collection = {};
    Object.keys(state.collection).forEach(function (cardId) {
      var used = Array.isArray(state.skillClaims[cardId]) ? state.skillClaims[cardId].length : 0;
      var next = normalizeCollectionEntry(state.collection[cardId], prevVersion, used);
      if (next) state.collection[cardId] = next;
      else delete state.collection[cardId];
    });
    state.version = Math.max(2, prevVersion);

    var wishCoins = Math.floor(Number(state.wishCoins));
    if (!isFinite(wishCoins) || wishCoins < 0) wishCoins = 0;
    state.wishCoins = wishCoins;
    state.wishRedemptions = normalizeRedemptions(state.wishRedemptions);
    if (!state.tasks || typeof state.tasks !== 'object' || Array.isArray(state.tasks)) state.tasks = base.tasks;
    ensureTasks(state);
    if (typeof state.tasks.day !== 'string' || !state.tasks.day) state.tasks.day = base.tasks.day;
    if (!state.eventClaims || typeof state.eventClaims !== 'object') state.eventClaims = {};
    ensureCheckin(state);
    if (!Array.isArray(state.history)) state.history = [];
    if (!Array.isArray(state.seenGifts)) state.seenGifts = [];
    if (!state.settings || typeof state.settings !== 'object') state.settings = { sound: true };
    if (typeof state.settings.sound !== 'boolean') state.settings.sound = true;
    return state;
  }

  function load(data) {
    var raw = rawGet(SAVE_KEY);
    if (!raw) return createInitial(data);
    try {
      return normalize(JSON.parse(raw), data);
    } catch (e) {
      return createInitial(data);
    }
  }

  function save(state) {
    return rawSet(SAVE_KEY, JSON.stringify(state));
  }

  function clearAll() {
    rawKeys().forEach(function (key) {
      if (key && (key === SAVE_KEY || key.indexOf(ART_PREFIX) === 0 || key === 'xingyuan_art_v1')) {
        rawRemove(key);
      }
    });
  }

  /* ---------- 自定义卡面 ---------- */
  function getArt(cardId) {
    return rawGet(ART_PREFIX + cardId) || null;
  }
  function setArt(cardId, dataUrl) {
    return rawSet(ART_PREFIX + cardId, dataUrl);
  }
  function removeArt(cardId) {
    rawRemove(ART_PREFIX + cardId);
  }
  function exportArts() {
    var arts = {};
    rawKeys().forEach(function (key) {
      if (key && key.indexOf(ART_PREFIX) === 0) {
        var val = rawGet(key);
        if (val) arts[key.slice(ART_PREFIX.length)] = val;
      }
    });
    return arts;
  }
  function importArts(arts) {
    if (!arts || typeof arts !== 'object') return 0;
    var count = 0;
    Object.keys(arts).forEach(function (id) {
      if (typeof arts[id] === 'string' && arts[id].indexOf('data:image') === 0) {
        if (rawSet(ART_PREFIX + id, arts[id])) count++;
      }
    });
    return count;
  }

  /* ---------- 每日刷新 ---------- */
  function ensureTasks(state) {
    if (!state.tasks || typeof state.tasks !== 'object' || Array.isArray(state.tasks)) {
      state.tasks = { day: '', done: {}, confirmed: {} };
    }
    if (!state.tasks.done || typeof state.tasks.done !== 'object' || Array.isArray(state.tasks.done)) state.tasks.done = {};
    if (!state.tasks.confirmed || typeof state.tasks.confirmed !== 'object' || Array.isArray(state.tasks.confirmed)) state.tasks.confirmed = {};
    return state.tasks;
  }

  function ensureDay(state, data, now) {
    var t = now == null ? Date.now() : now;
    var resetHour = (data && data.gacha && data.gacha.resetHour) || 0;
    var key = dayKey(t, resetHour);
    var tasks = ensureTasks(state);
    if (tasks.day !== key) {
      tasks.day = key;
      tasks.done = {};
      tasks.confirmed = {};
      return true;
    }
    return false;
  }

  /* ---------- 任务系统 ---------- */
  /** 任务生效的星期列表（0=周日 ... 6=周六）；返回 null 表示每天有效 */
  function taskWeekdays(task) {
    if (!task || !Array.isArray(task.weekdays) || !task.weekdays.length) return null;
    var days = [];
    for (var i = 0; i < task.weekdays.length; i++) {
      var d = Number(task.weekdays[i]);
      if (Number.isInteger(d) && d >= 0 && d <= 6 && days.indexOf(d) === -1) days.push(d);
    }
    if (!days.length) return null;
    days.sort(function (a, b) { return a - b; });
    return days;
  }

  /** 任务在指定时间（按每日刷新时间计算游戏日）是否有效 */
  function taskActiveOnDay(task, data, now) {
    var days = taskWeekdays(task);
    if (!days) return true;
    var t = now == null ? Date.now() : now;
    var resetHour = (data && data.gacha && data.gacha.resetHour) || 0;
    return days.indexOf(gameWeekday(t, resetHour)) !== -1;
  }

  function weekendMultiplier(data, now) {
    var t = now == null ? Date.now() : now;
    var weekday = gameWeekday(t, data.gacha.resetHour);
    var mult = 1;
    (data.events || []).forEach(function (ev) {
      if (ev.type !== 'weekendBonus' || ev.active === false) return;
      if (eventStatus(ev, t) !== 'active') return;
      var days = ev.weekendDays || [0, 6];
      if (days.indexOf(weekday) !== -1) mult = Math.max(mult, 2);
    });
    return mult;
  }

  function completeTask(state, data, taskId, now) {
    var t = now == null ? Date.now() : now;
    ensureDay(state, data, t);
    var task = null;
    for (var i = 0; i < data.tasks.length; i++) {
      if (data.tasks[i].id === taskId) { task = data.tasks[i]; break; }
    }
    // 连签奖励开启后，旧版每日委托里的 checkin 任务不再生效，避免重复签到
    if (task && task.id === 'checkin' && checkinConfig(data).enabled) return null;
    if (!task || state.tasks.done[taskId]) return null;
    if (!taskActiveOnDay(task, data, t)) return null;
    // 必须由家长在运维端确认该任务完成后才能领取奖励
    if (!state.tasks.confirmed[taskId]) return null;
    var mult = weekendMultiplier(data, t);
    var reward = task.reward * mult;
    state.tasks.done[taskId] = true;
    state.primogems += reward;
    return { reward: reward, baseReward: task.reward, multiplier: mult, task: task };
  }

  function taskConfirmed(state, taskId) {
    if (!state) return false;
    var tasks = state.tasks;
    return !!(tasks && tasks.confirmed && typeof tasks.confirmed === 'object' && tasks.confirmed[taskId]);
  }

  /** 家长确认/取消确认某任务（运维端调用，按当天有效） */
  function setTaskConfirmed(state, data, taskId, confirmed, now) {
    var t = now == null ? Date.now() : now;
    ensureDay(state, data, t);
    if (confirmed) state.tasks.confirmed[taskId] = t;
    else delete state.tasks.confirmed[taskId];
    return !!confirmed;
  }

  /* ---------- 活动系统 ---------- */
  function eventStatus(ev, now) {
    var t = now == null ? Date.now() : now;
    var start = ev.start ? Date.parse(ev.start) : -Infinity;
    var end = ev.end ? Date.parse(ev.end) : Infinity;
    if (t < start) return 'upcoming';
    if (t > end) return 'ended';
    return 'active';
  }

  function getEventClaim(state, eventId) {
    var c = state.eventClaims[eventId];
    if (!c || typeof c !== 'object') {
      c = { nextIndex: 0, lastDay: '' };
      state.eventClaims[eventId] = c;
    }
    if (typeof c.nextIndex !== 'number') c.nextIndex = 0;
    if (typeof c.lastDay !== 'string') c.lastDay = '';
    return c;
  }

  function canClaimLoginEvent(state, data, ev, now) {
    var t = now == null ? Date.now() : now;
    if (eventStatus(ev, t) !== 'active') return false;
    var claim = getEventClaim(state, ev.id);
    if (claim.nextIndex >= (ev.rewards || []).length) return false;
    return claim.lastDay !== dayKey(t, data.gacha.resetHour);
  }

  function claimLoginEvent(state, data, ev, now) {
    var t = now == null ? Date.now() : now;
    if (!canClaimLoginEvent(state, data, ev, t)) return null;
    var claim = getEventClaim(state, ev.id);
    var reward = ev.rewards[claim.nextIndex];
    claim.nextIndex += 1;
    claim.lastDay = dayKey(t, data.gacha.resetHour);
    state.primogems += reward.primogems || 0;
    state.starlight += reward.starlight || 0;
    return { reward: reward, dayIndex: claim.nextIndex - 1 };
  }

  /* ---------- 连签奖励 ---------- */
  function checkinConfig(data) {
    var src = data && data.checkin && typeof data.checkin === 'object' ? data.checkin : {};
    function intVal(v, fallback, min, max) {
      if (v === undefined || v === null || v === '') return fallback;
      var n = Math.floor(Number(v));
      if (!isFinite(n)) return fallback;
      var lo = min == null ? 0 : min;
      var hi = max == null ? 100000 : max;
      if (n < lo) n = lo;
      if (n > hi) n = hi;
      return n;
    }
    var initialReward = intVal(src.initialReward, 160);
    var maxReward = intVal(src.maxReward, 1600);
    if (maxReward < initialReward) maxReward = initialReward;
    var rampDays;
    if (src.rampDays !== undefined && src.rampDays !== null && src.rampDays !== '') {
      rampDays = intVal(src.rampDays, 10, 1, 1000);
    } else if (src.dailyIncrease !== undefined && src.dailyIncrease !== null && src.dailyIncrease !== '') {
      // 旧版线性配置（每天 +dailyIncrease）兼容：折算成等价的指数爬坡天数
      var legacyIncrease = intVal(src.dailyIncrease, 0);
      rampDays = maxReward > initialReward && legacyIncrease > 0
        ? Math.max(1, Math.min(1000, Math.ceil((maxReward - initialReward) / legacyIncrease)))
        : 1;
    } else {
      rampDays = 10;
    }
    return {
      enabled: src.enabled !== false,
      initialReward: initialReward,
      maxReward: maxReward,
      rampDays: rampDays,
    };
  }

  function ensureCheckin(state) {
    if (!state.checkin || typeof state.checkin !== 'object' || Array.isArray(state.checkin)) {
      state.checkin = { streak: 0, lastDay: '', makeupCards: 0, total: 0 };
    }
    var c = state.checkin;
    c.streak = Math.max(0, Math.floor(Number(c.streak) || 0));
    c.lastDay = typeof c.lastDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.lastDay) ? c.lastDay : '';
    c.makeupCards = Math.max(0, Math.floor(Number(c.makeupCards) || 0));
    c.total = Math.max(0, Math.floor(Number(c.total) || 0));
    return c;
  }

  function checkinReward(data, streakCount) {
    var cfg = checkinConfig(data);
    var n = Math.max(1, Math.floor(Number(streakCount) || 1));
    var base = cfg.initialReward;
    var cap = cfg.maxReward;
    if (base <= 0 || cap <= base) return Math.max(0, base);
    if (n <= 1) return base;
    if (n >= cfg.rampDays) return cap;
    var progress = (n - 1) / (cfg.rampDays - 1);
    var reward = Math.round(base * Math.pow(cap / base, progress));
    return Math.max(base, Math.min(cap, reward));
  }

  function checkinStatus(state, data, now) {
    var t = now == null ? Date.now() : now;
    var cfg = checkinConfig(data);
    var resetHour = (data && data.gacha && data.gacha.resetHour) || 0;
    var c = ensureCheckin(state);
    var today = dayKey(t, resetHour);
    var diff = c.lastDay ? dayDiff(c.lastDay, today) : null;
    var checkedToday = c.lastDay === today;
    var broken = false;
    var missedDays = 0;
    if (c.lastDay && !checkedToday) {
      if (diff === null || diff > 1 || diff < 0) {
        broken = true;
        missedDays = diff !== null && diff > 1 ? diff - 1 : 0;
      }
    }
    var claimStreak;
    if (checkedToday) claimStreak = c.streak;
    else if (!c.lastDay || broken) claimStreak = 1;
    else claimStreak = Math.max(1, c.streak + 1);
    var claimReward = checkinReward(data, claimStreak);
    var repairRewardsTotal = 0;
    var repairStreakAfter = c.streak;
    if (cfg.enabled && broken && missedDays > 0) {
      repairStreakAfter = c.streak + missedDays;
      for (var i = 1; i <= missedDays; i++) repairRewardsTotal += checkinReward(data, c.streak + i);
    }
    var canRepair = cfg.enabled && broken && missedDays > 0 && c.makeupCards >= missedDays;
    return {
      enabled: cfg.enabled,
      config: cfg,
      streak: c.streak,
      lastDay: c.lastDay,
      checkedToday: checkedToday,
      broken: broken,
      missedDays: missedDays,
      makeupCards: c.makeupCards,
      canClaim: cfg.enabled && !checkedToday,
      claimStreak: claimStreak,
      claimReward: claimReward,
      canRepair: canRepair,
      repairNeed: missedDays,
      repairRewardsTotal: repairRewardsTotal,
      repairStreakAfter: repairStreakAfter,
      tomorrowReward: checkinReward(data, Math.max(1, c.streak + 1)),
      total: c.total,
    };
  }

  function claimCheckin(state, data, now) {
    var t = now == null ? Date.now() : now;
    var cfg = checkinConfig(data);
    if (!cfg.enabled) return null;
    var c = ensureCheckin(state);
    var st = checkinStatus(state, data, t);
    if (st.checkedToday) return null;
    var resetHour = (data && data.gacha && data.gacha.resetHour) || 0;
    var previousStreak = c.streak;
    var newStreak = st.broken || !c.lastDay ? 1 : Math.max(1, c.streak + 1);
    var reward = checkinReward(data, newStreak);
    c.streak = newStreak;
    c.lastDay = dayKey(t, resetHour);
    c.total += 1;
    state.primogems = (Number(state.primogems) || 0) + reward;
    return {
      streak: newStreak,
      reward: reward,
      broken: !!st.broken,
      previousStreak: previousStreak,
      maxed: reward >= cfg.maxReward,
      makeupCards: c.makeupCards,
    };
  }

  function repairCheckin(state, data, now) {
    var t = now == null ? Date.now() : now;
    var cfg = checkinConfig(data);
    if (!cfg.enabled) return { ok: false, error: 'disabled' };
    var st = checkinStatus(state, data, t);
    var c = ensureCheckin(state);
    if (st.checkedToday) return { ok: false, error: 'checked_today' };
    if (!st.broken || st.missedDays <= 0) return { ok: false, error: 'no_gap' };
    if (c.makeupCards < st.missedDays) {
      return { ok: false, error: 'not_enough_cards', need: st.missedDays, have: c.makeupCards };
    }
    var resetHour = (data && data.gacha && data.gacha.resetHour) || 0;
    var today = dayKey(t, resetHour);
    var totalReward = 0;
    var startStreak = c.streak;
    for (var i = 0; i < st.missedDays; i++) {
      c.streak += 1;
      var r = checkinReward(data, c.streak);
      totalReward += r;
      state.primogems = (Number(state.primogems) || 0) + r;
    }
    c.makeupCards -= st.missedDays;
    c.total += st.missedDays;
    c.lastDay = addDaysToKey(today, -1);
    return {
      ok: true,
      repairedDays: st.missedDays,
      cardsUsed: st.missedDays,
      reward: totalReward,
      previousStreak: startStreak,
      streak: c.streak,
      lastDay: c.lastDay,
      makeupCards: c.makeupCards,
    };
  }

  function addMakeupCards(state, count) {
    var c = ensureCheckin(state);
    var n = Math.floor(Number(count) || 0);
    if (n > 0) c.makeupCards += n;
    return c.makeupCards;
  }

  /* ---------- 卡牌技能 · 星愿 / 命座合成 / 星愿币 ---------- */
  function findCardById(data, cardId) {
    var cards = (data && data.cards) || [];
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].id === cardId) return cards[i];
    }
    return null;
  }

  function cardWish(card) {
    if (!card) return '';
    var wish = typeof card.wish === 'string' ? card.wish.trim() : '';
    if (wish) return wish;
    var desc = typeof card.skillDesc === 'string' ? card.skillDesc.trim() : '';
    return desc || '愿这份星光一直陪着你。';
  }

  function skillReward(data, card) {
    if (!card || Number(card.rarity) < 4) return 0;
    var raw = card.wishReward;
    if (raw === '' || raw == null) {
      var table = (data && data.gacha && data.gacha.skillWishRewards) || {};
      raw = table[card.rarity];
    }
    var n = Number(raw);
    if (!isFinite(n)) n = card.rarity === 5 ? 160 : 80;
    n = Math.floor(n);
    if (n < 0) return 0;
    return Math.min(100000, n);
  }

  function skillWishCoins(data, card) {
    if (!card || Number(card.rarity) < 4) return 0;
    var raw = card.wishCoins;
    if (raw === '' || raw == null) {
      var table = (data && data.gacha && data.gacha.skillWishCoins) || {};
      raw = table[card.rarity];
    }
    var n = Number(raw);
    if (!isFinite(n)) n = card.rarity === 5 ? 30000 : 3000;
    n = Math.floor(n);
    if (n < 0) return 0;
    return Math.min(1000000, n);
  }

  function synthesisConfig(data) {
    var src = (data && data.gacha && data.gacha.synthesis) || {};
    var copies = Math.floor(Number(src.copiesRequired));
    if (!isFinite(copies) || copies < 2) copies = 6;
    if (copies > 100) copies = 100;
    var mult = Math.floor(Number(src.fullMultiplier));
    if (!isFinite(mult) || mult < 1) mult = 10;
    if (mult > 1000) mult = 1000;
    return { copiesRequired: copies, fullMultiplier: mult };
  }

  function canActivateSkill(card) {
    return !!(card && Number(card.rarity) >= 4);
  }

  function isCardOwned(state, cardId) {
    var info = state && state.collection && state.collection[cardId];
    if (!info || typeof info !== 'object') return false;
    return typeof info.firstAt === 'number' || Number(info.count) > 0 || Number(info.totalObtained) > 0;
  }

  function copyCount(state, cardId) {
    var info = state && state.collection && state.collection[cardId];
    if (!info || typeof info !== 'object') return 0;
    var n = Math.floor(Number(info.count) || 0);
    return n > 0 ? n : 0;
  }

  function fullCardCount(state, cardId) {
    var info = state && state.collection && state.collection[cardId];
    if (!info || typeof info !== 'object') return 0;
    var n = Math.floor(Number(info.fullCards) || 0);
    return n > 0 ? n : 0;
  }

  function totalObtainedCount(state, cardId) {
    var info = state && state.collection && state.collection[cardId];
    if (!info || typeof info !== 'object') return 0;
    var n = Math.floor(Number(info.totalObtained) || 0);
    return n > 0 ? n : copyCount(state, cardId);
  }

  function getSkillClaims(state, cardId) {
    if (!state || !state.skillClaims) return [];
    var v = state.skillClaims[cardId];
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') return [v];
    return [];
  }

  function skillUsedCount(state, cardId) {
    return getSkillClaims(state, cardId).length;
  }

  function isSkillUsed(state, cardId) {
    return skillUsedCount(state, cardId) > 0;
  }

  function pushSkillClaim(state, cardId, claim) {
    if (!state.skillClaims || typeof state.skillClaims !== 'object' || Array.isArray(state.skillClaims)) {
      state.skillClaims = {};
    }
    var claims = getSkillClaims(state, cardId).slice();
    claims.push(claim);
    state.skillClaims[cardId] = claims;
    return claims;
  }

  /** 普通发动技能：消耗 1 张当前副本，获得 1 份原石 + 星愿币 */
  function activateSkill(state, data, cardId, now) {
    if (!state) return null;
    var t = now == null ? Date.now() : now;
    var card = findCardById(data, cardId);
    // 3★ 卡牌不能发动技能
    if (!card || !canActivateSkill(card)) return null;
    var info = state.collection && state.collection[cardId];
    if (!info || typeof info !== 'object') return null;
    var copies = copyCount(state, cardId);
    if (copies < 1) return null;

    var reward = skillReward(data, card);
    var coins = skillWishCoins(data, card);
    var wish = cardWish(card);
    var skill = typeof card.skill === 'string' ? card.skill.trim() : '';

    info.count = copies - 1;
    if (typeof info.firstAt !== 'number') info.firstAt = t;
    if (typeof info.totalObtained !== 'number') info.totalObtained = copies;
    if (typeof info.fullCards !== 'number' || !isFinite(Number(info.fullCards))) info.fullCards = 0;

    var claim = { at: t, skill: skill, wish: wish, primogems: reward, wishCoins: coins, multiplier: 1, full: false };
    var nextClaims = pushSkillClaim(state, cardId, claim);
    state.primogems = (Number(state.primogems) || 0) + reward;
    state.wishCoins = (Number(state.wishCoins) || 0) + coins;
    return {
      card: card,
      skill: skill,
      wish: wish,
      primogems: reward,
      wishCoins: coins,
      multiplier: 1,
      isFull: false,
      at: t,
      usedCount: nextClaims.length,
      remaining: info.count,
      fullCards: Math.max(0, Math.floor(Number(info.fullCards) || 0)),
    };
  }

  /** 消耗 N 张当前副本，合成 1 张满命卡 */
  function synthesizeFullCards(state, data, cardId, now) {
    if (!state) return null;
    var t = now == null ? Date.now() : now;
    var card = findCardById(data, cardId);
    if (!card || !canActivateSkill(card)) return null;
    var info = state.collection && state.collection[cardId];
    if (!info || typeof info !== 'object') return null;
    var cfg = synthesisConfig(data);
    var copies = copyCount(state, cardId);
    if (copies < cfg.copiesRequired) return null;

    info.count = copies - cfg.copiesRequired;
    info.fullCards = Math.max(0, Math.floor(Number(info.fullCards) || 0)) + 1;
    if (typeof info.firstAt !== 'number') info.firstAt = t;
    if (typeof info.totalObtained !== 'number') info.totalObtained = copies;
    return {
      card: card,
      consumed: cfg.copiesRequired,
      fullCards: info.fullCards,
      copiesLeft: info.count,
      at: t,
    };
  }

  /** 消耗 1 张满命卡，按配置倍率发动一次大倍率技能 */
  function activateFullSkill(state, data, cardId, now) {
    if (!state) return null;
    var t = now == null ? Date.now() : now;
    var card = findCardById(data, cardId);
    if (!card || !canActivateSkill(card)) return null;
    var info = state.collection && state.collection[cardId];
    if (!info || typeof info !== 'object') return null;
    var full = fullCardCount(state, cardId);
    if (full < 1) return null;

    var cfg = synthesisConfig(data);
    var mult = cfg.fullMultiplier;
    var baseGems = skillReward(data, card);
    var baseCoins = skillWishCoins(data, card);
    var gems = baseGems * mult;
    var coins = baseCoins * mult;
    var wish = cardWish(card);
    var skill = typeof card.skill === 'string' ? card.skill.trim() : '';

    info.fullCards = full - 1;
    var claim = { at: t, skill: skill, wish: wish, primogems: gems, wishCoins: coins, multiplier: mult, full: true };
    var nextClaims = pushSkillClaim(state, cardId, claim);
    state.primogems = (Number(state.primogems) || 0) + gems;
    state.wishCoins = (Number(state.wishCoins) || 0) + coins;
    return {
      card: card,
      skill: skill,
      wish: wish,
      primogems: gems,
      wishCoins: coins,
      multiplier: mult,
      isFull: true,
      at: t,
      usedCount: nextClaims.length,
      remaining: copyCount(state, cardId),
      fullCards: info.fullCards,
    };
  }

  /** 小朋友使用星愿币：扣除余额并生成线下兑换记录 */
  function useWishCoins(state, amount, note, now) {
    if (!state) return null;
    var n = Number(amount);
    if (!Number.isInteger(n) || n < 1) return null;
    var balance = Math.max(0, Math.floor(Number(state.wishCoins) || 0));
    if (n > balance) return null;
    var t = now == null ? Date.now() : now;
    state.wishCoins = balance - n;
    if (!Array.isArray(state.wishRedemptions)) state.wishRedemptions = [];
    var record = {
      id: 'wc_' + t.toString(36) + '_' + Math.random().toString(36).slice(2, 8),
      at: t,
      amount: n,
      note: typeof note === 'string' ? note.trim().slice(0, 80) : '',
      status: 'pending',
      fulfilledAt: null,
    };
    state.wishRedemptions.unshift(record);
    if (state.wishRedemptions.length > 100) state.wishRedemptions.length = 100;
    return { amount: n, note: record.note, wishCoinsLeft: state.wishCoins, redemption: record };
  }

  function fulfillWishRedemption(state, redemptionId, now) {
    if (!state || !Array.isArray(state.wishRedemptions) || !redemptionId) return null;
    var t = now == null ? Date.now() : now;
    for (var i = 0; i < state.wishRedemptions.length; i++) {
      var r = state.wishRedemptions[i];
      if (r && r.id === redemptionId) {
        if (r.status !== 'fulfilled') {
          r.status = 'fulfilled';
          r.fulfilledAt = t;
        }
        return r;
      }
    }
    return null;
  }

  /* ---------- 祈愿结果结算 ---------- */
  function applyPullResults(state, data, results) {
    var dupStarlight = data.gacha.dupStarlight || { 5: 10, 4: 2, 3: 0 };
    var enriched = results.map(function (res) {
      var card = res.card;
      var prev = state.collection[card.id];
      var isNew = !prev;
      var dupGain = 0;
      if (isNew) {
        state.collection[card.id] = { count: 1, firstAt: Date.now(), totalObtained: 1, fullCards: 0 };
      } else {
        var prevCount = Math.max(0, Math.floor(Number(prev.count) || 0));
        var prevTotal = Math.floor(Number(prev.totalObtained));
        if (!isFinite(prevTotal) || prevTotal < prevCount) prevTotal = prevCount;
        prev.count = prevCount + 1;
        prev.totalObtained = prevTotal + 1;
        if (typeof prev.firstAt !== 'number') prev.firstAt = Date.now();
        if (typeof prev.fullCards !== 'number' || !isFinite(Number(prev.fullCards))) prev.fullCards = 0;
        dupGain = dupStarlight[card.rarity] || 0;
        state.starlight += dupGain;
      }
      state.history.unshift({
        t: Date.now(),
        id: card.id,
        name: card.name,
        rarity: card.rarity,
        up: !!res.up,
        isNew: isNew,
      });
      return {
        card: card,
        rarity: res.rarity,
        up: !!res.up,
        isNew: isNew,
        dupStarlight: dupGain,
        count: state.collection[card.id].count,
      };
    });
    if (state.history.length > 120) state.history.length = 120;
    state.totalPulls += results.length;
    return enriched;
  }

  /* ---------- 星辉兑换 ---------- */
  function exchangeStarlight(state, data) {
    if (state.starlight <= 0) return 0;
    var gems = state.starlight * (data.gacha.starlightToPrimogems || 16);
    state.starlight = 0;
    state.primogems += gems;
    return gems;
  }

  global.Store = {
    SAVE_KEY: SAVE_KEY,
    ART_PREFIX: ART_PREFIX,
    dayKey: dayKey,
    gameWeekday: gameWeekday,
    nextResetTime: nextResetTime,
    dayDiff: dayDiff,
    addDaysToKey: addDaysToKey,
    createInitial: createInitial,
    normalize: normalize,
    load: load,
    save: save,
    clearAll: clearAll,
    getArt: getArt,
    setArt: setArt,
    removeArt: removeArt,
    exportArts: exportArts,
    importArts: importArts,
    ensureDay: ensureDay,
    taskWeekdays: taskWeekdays,
    taskActiveOnDay: taskActiveOnDay,
    weekendMultiplier: weekendMultiplier,
    completeTask: completeTask,
    taskConfirmed: taskConfirmed,
    setTaskConfirmed: setTaskConfirmed,
    eventStatus: eventStatus,
    getEventClaim: getEventClaim,
    canClaimLoginEvent: canClaimLoginEvent,
    claimLoginEvent: claimLoginEvent,
    checkinConfig: checkinConfig,
    ensureCheckin: ensureCheckin,
    checkinReward: checkinReward,
    checkinStatus: checkinStatus,
    claimCheckin: claimCheckin,
    repairCheckin: repairCheckin,
    addMakeupCards: addMakeupCards,
    cardWish: cardWish,
    skillReward: skillReward,
    skillWishCoins: skillWishCoins,
    synthesisConfig: synthesisConfig,
    canActivateSkill: canActivateSkill,
    isCardOwned: isCardOwned,
    copyCount: copyCount,
    fullCardCount: fullCardCount,
    totalObtainedCount: totalObtainedCount,
    getSkillClaims: getSkillClaims,
    skillUsedCount: skillUsedCount,
    isSkillUsed: isSkillUsed,
    activateSkill: activateSkill,
    synthesizeFullCards: synthesizeFullCards,
    activateFullSkill: activateFullSkill,
    useWishCoins: useWishCoins,
    fulfillWishRedemption: fulfillWishRedemption,
    applyPullResults: applyPullResults,
    exchangeStarlight: exchangeStarlight,
  };
})(typeof window !== 'undefined' ? window : this);
