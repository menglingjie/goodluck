'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Store } = require('../js/store.js');

function loadData() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'data.js'), 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(src, sandbox, { filename: 'js/data.js' });
  return sandbox.window.GAME_DATA;
}

const data = loadData();

test('种子数据中 4★ / 5★ 卡牌有技能星愿与奖励，3★ 不可发动', () => {
  assert.ok(data.cards.length > 0);
  assert.ok(data.gacha.skillWishRewards[5] > 0);
  assert.ok(data.gacha.skillWishRewards[4] > 0);
  assert.deepEqual(Store.synthesisConfig(data), { copiesRequired: 6, fullMultiplier: 10 });
  for (const card of data.cards) {
    assert.ok(card.skill, `卡牌 ${card.id} 缺少技能名`);
    if (card.rarity >= 4) {
      assert.ok(card.wish && card.wish.length > 0, `卡牌 ${card.id} 缺少技能星愿`);
      assert.ok(Number.isInteger(card.wishReward) && card.wishReward > 0, `卡牌 ${card.id} 缺少星愿奖励`);
      assert.ok(Number.isInteger(card.wishCoins) && card.wishCoins > 0, `卡牌 ${card.id} 缺少奖励星愿币`);
      assert.equal(Store.canActivateSkill(card), true);
      assert.equal(Store.skillWishCoins(data, card), card.rarity === 5 ? 30000 : 3000);
    } else {
      assert.equal(card.wishCoins, 0);
      assert.equal(Store.canActivateSkill(card), false, `3★ 卡牌 ${card.id} 不应能发动技能`);
      assert.equal(Store.skillReward(data, card), 0);
      assert.equal(Store.skillWishCoins(data, card), 0);
    }
  }
});

test('初始存档与旧存档兼容 skillClaims', () => {
  const initial = Store.createInitial(data);
  assert.deepEqual(initial.skillClaims, {});
  assert.equal(initial.wishCoins, 0);
  assert.deepEqual(initial.wishRedemptions, []);

  const oldSave = { primogems: 100, collection: {}, pity: {} };
  const normalized = Store.normalize(oldSave, data);
  assert.deepEqual(normalized.skillClaims, {});
  assert.equal(normalized.version, 2);
  assert.equal(normalized.wishCoins, 0);
  assert.deepEqual(normalized.wishRedemptions, []);

  // 旧版单次记录对象迁移为数组，并扣除旧版已经发动过的副本数
  const legacySave = {
    primogems: 100,
    collection: { shuanghua: { count: 3, firstAt: 1 } },
    pity: {},
    skillClaims: {
      shuanghua: { at: 1, skill: '霜华之愿', wish: '旧星愿', primogems: 160 },
    },
  };
  const migrated = Store.normalize(legacySave, data);
  assert.ok(Array.isArray(migrated.skillClaims.shuanghua));
  assert.equal(migrated.skillClaims.shuanghua.length, 1);
  assert.equal(Store.skillUsedCount(migrated, 'shuanghua'), 1);
  assert.equal(Store.isSkillUsed(migrated, 'shuanghua'), true);
  assert.equal(Store.copyCount(migrated, 'shuanghua'), 2);
  assert.equal(Store.totalObtainedCount(migrated, 'shuanghua'), 3);
  assert.equal(Store.fullCardCount(migrated, 'shuanghua'), 0);
  // 再次 normalize 不会重复扣除
  Store.normalize(migrated, data);
  assert.equal(Store.copyCount(migrated, 'shuanghua'), 2);
});

test('未拥有的卡牌不能发动技能', () => {
  const state = Store.createInitial(data);
  assert.equal(Store.activateSkill(state, data, 'shuanghua', 1000), null);
  state.collection.shuanghua = { count: 0, firstAt: 1, totalObtained: 1, fullCards: 0 };
  assert.equal(Store.activateSkill(state, data, 'shuanghua', 1000), null);
  assert.equal(state.primogems, data.gacha.startPrimogems);
});

test('普通发动技能消耗 1 张副本并获得原石与星愿币', () => {
  const state = Store.createInitial(data);
  state.collection.shuanghua = { count: 2, firstAt: 1, totalObtained: 2, fullCards: 0 };
  state.collection.dad = { count: 1, firstAt: 1, totalObtained: 1, fullCards: 0 };
  const beforeGems = state.primogems;
  const beforeCoins = state.wishCoins;

  // 第 1 次发动：消耗 1 张副本
  const first = Store.activateSkill(state, data, 'shuanghua', 123456);
  assert.ok(first);
  assert.equal(first.skill, '霜华之愿');
  assert.equal(first.wish, data.cards.find((c) => c.id === 'shuanghua').wish);
  assert.equal(first.primogems, 160);
  assert.equal(first.wishCoins, 30000);
  assert.equal(first.multiplier, 1);
  assert.equal(first.isFull, false);
  assert.equal(first.usedCount, 1);
  assert.equal(first.remaining, 1);
  assert.equal(first.at, 123456);
  assert.equal(Store.copyCount(state, 'shuanghua'), 1);
  assert.equal(state.primogems, beforeGems + 160);
  assert.equal(state.wishCoins, beforeCoins + 30000);
  assert.equal(Store.skillUsedCount(state, 'shuanghua'), 1);
  assert.equal(Store.isSkillUsed(state, 'shuanghua'), true);
  assert.equal(Store.isCardOwned(state, 'shuanghua'), true);

  // 第 2 张副本还能发动一次，副本用完但图鉴仍拥有
  const second = Store.activateSkill(state, data, 'shuanghua', 123457);
  assert.ok(second);
  assert.equal(second.usedCount, 2);
  assert.equal(second.remaining, 0);
  assert.equal(Store.copyCount(state, 'shuanghua'), 0);
  assert.equal(Store.isCardOwned(state, 'shuanghua'), true);
  assert.equal(state.primogems, beforeGems + 320);
  assert.equal(state.wishCoins, beforeCoins + 60000);
  assert.deepEqual(state.skillClaims.shuanghua.map((c) => c.primogems), [160, 160]);
  assert.deepEqual(state.skillClaims.shuanghua.map((c) => c.wishCoins), [30000, 30000]);

  // 副本用完后再发动无效
  assert.equal(Store.activateSkill(state, data, 'shuanghua', 123458), null);
  assert.equal(state.primogems, beforeGems + 320);

  // 其他 4★ / 5★ 卡牌各自按副本数量发动
  const other = Store.activateSkill(state, data, 'dad', 123459);
  assert.ok(other);
  assert.equal(other.primogems, 80);
  assert.equal(other.wishCoins, 3000);
  assert.equal(other.remaining, 0);
  assert.equal(state.primogems, beforeGems + 400);
  assert.equal(state.wishCoins, beforeCoins + 63000);
  assert.equal(Store.activateSkill(state, data, 'dad', 123460), null);
});

test('6 张副本合成满命卡，满命发动奖励按配置倍率加倍', () => {
  const state = Store.createInitial(data);
  state.collection.shuanghua = { count: 8, firstAt: 1, totalObtained: 8, fullCards: 0 };
  const beforeGems = state.primogems;
  const beforeCoins = state.wishCoins;

  assert.equal(Store.activateFullSkill(state, data, 'shuanghua', 1), null);

  const syn = Store.synthesizeFullCards(state, data, 'shuanghua', 2);
  assert.ok(syn);
  assert.equal(syn.consumed, 6);
  assert.equal(syn.fullCards, 1);
  assert.equal(syn.copiesLeft, 2);
  assert.equal(Store.copyCount(state, 'shuanghua'), 2);
  assert.equal(Store.fullCardCount(state, 'shuanghua'), 1);

  const res = Store.activateFullSkill(state, data, 'shuanghua', 3);
  assert.ok(res);
  assert.equal(res.isFull, true);
  assert.equal(res.multiplier, 10);
  assert.equal(res.primogems, 1600);
  assert.equal(res.wishCoins, 300000);
  assert.equal(Store.fullCardCount(state, 'shuanghua'), 0);
  assert.equal(state.primogems, beforeGems + 1600);
  assert.equal(state.wishCoins, beforeCoins + 300000);
  // 满命一次比 6 张分别普通发动 6 次多
  assert.ok(res.primogems > 6 * 160);
  assert.ok(res.wishCoins > 6 * 30000);

  assert.equal(Store.activateFullSkill(state, data, 'shuanghua', 4), null);
  // 剩余 2 张不够再次合成
  assert.equal(Store.synthesizeFullCards(state, data, 'shuanghua', 5), null);

  // 配置可调整合成张数与倍率；4★ 默认星愿币 3000
  const customData = {
    gacha: { synthesis: { copiesRequired: 3, fullMultiplier: 7 }, skillWishCoins: { 4: 3000, 5: 30000 } },
    cards: data.cards,
  };
  state.collection.dad = { count: 3, firstAt: 1, totalObtained: 3, fullCards: 0 };
  assert.equal(Store.synthesizeFullCards(state, customData, 'dad', 6).fullCards, 1);
  const dadRes = Store.activateFullSkill(state, customData, 'dad', 7);
  assert.equal(dadRes.multiplier, 7);
  assert.equal(dadRes.primogems, 80 * 7);
  assert.equal(dadRes.wishCoins, 3000 * 7);

  // 3★ 不能合成满命卡
  state.collection.icecream = { count: 6, firstAt: 1, totalObtained: 6, fullCards: 0 };
  assert.equal(Store.synthesizeFullCards(state, data, 'icecream', 8), null);
});

test('重复抽到卡牌增加当前副本与累计获得，可继续合成', () => {
  const state = Store.createInitial(data);
  const card = data.cards.find((c) => c.id === 'dad');
  const pulls = [];
  for (let i = 0; i < 7; i++) pulls.push({ card, rarity: 4, up: false });
  const res = Store.applyPullResults(state, data, pulls);
  assert.equal(res.length, 7);
  assert.equal(res[0].isNew, true);
  assert.equal(res[6].count, 7);
  assert.equal(Store.copyCount(state, 'dad'), 7);
  assert.equal(Store.totalObtainedCount(state, 'dad'), 7);
  assert.equal(Store.fullCardCount(state, 'dad'), 0);
  assert.ok(state.starlight > 0);
  assert.ok(Store.isCardOwned(state, 'dad'));
  assert.ok(Store.synthesizeFullCards(state, data, 'dad', 1));
  assert.equal(Store.copyCount(state, 'dad'), 1);
  assert.equal(Store.totalObtainedCount(state, 'dad'), 7);
});

test('星愿币使用扣除并生成兑换记录，可标记已兑现', () => {
  const state = Store.createInitial(data);
  state.wishCoins = 5000;
  assert.equal(Store.useWishCoins(state, 0, '', 1), null);
  assert.equal(Store.useWishCoins(state, 5001, '', 2), null);
  assert.equal(Store.useWishCoins(state, 1.5, '', 3), null);
  assert.equal(state.wishCoins, 5000);

  const res = Store.useWishCoins(state, 1200, ' 小零食 ', 4);
  assert.ok(res);
  assert.equal(res.amount, 1200);
  assert.equal(res.note, '小零食');
  assert.equal(res.wishCoinsLeft, 3800);
  assert.equal(state.wishCoins, 3800);
  assert.equal(state.wishRedemptions.length, 1);
  const rec = state.wishRedemptions[0];
  assert.equal(rec.amount, 1200);
  assert.equal(rec.note, '小零食');
  assert.equal(rec.status, 'pending');
  assert.equal(rec.at, 4);

  const done = Store.fulfillWishRedemption(state, rec.id, 55);
  assert.equal(done.status, 'fulfilled');
  assert.equal(done.fulfilledAt, 55);
  assert.equal(Store.fulfillWishRedemption(state, 'missing', 66), null);
});

test('3★ 卡牌不能发动技能', () => {
  const state = Store.createInitial(data);
  state.collection.icecream = { count: 3, firstAt: 1 };
  const before = state.primogems;
  const card = data.cards.find((c) => c.id === 'icecream');
  assert.equal(Store.canActivateSkill(card), false);
  assert.equal(Store.skillReward(data, card), 0);
  assert.equal(Store.activateSkill(state, data, 'icecream', 1), null);
  assert.equal(state.primogems, before);
  assert.equal(Store.skillUsedCount(state, 'icecream'), 0);
  assert.equal(Store.isSkillUsed(state, 'icecream'), false);

  // 即使配置里给 3★ 卡写了高额奖励，也依然不能发动
  const customData = {
    gacha: {},
    cards: [{ id: 'three', rarity: 3, skill: '小技能', skillDesc: '描述', wish: '愿望', wishReward: 999 }],
  };
  state.collection.three = { count: 2, firstAt: 1 };
  assert.equal(Store.canActivateSkill(customData.cards[0]), false);
  assert.equal(Store.skillReward(customData, customData.cards[0]), 0);
  assert.equal(Store.activateSkill(state, customData, 'three', 2), null);
  assert.equal(state.primogems, before);
});

function ts(y, m, d, h) {
  return new Date(y, m - 1, d, h == null ? 10 : h, 0, 0, 0).getTime();
}

test('连签奖励：初始 160，10 天指数增长到最高 1600', () => {
  const state = Store.createInitial(data);
  assert.deepEqual(state.checkin, { streak: 0, lastDay: '', makeupCards: 0, total: 0 });
  assert.equal(Store.checkinReward(data, 1), 160);
  assert.equal(Store.checkinReward(data, 2), 207);
  assert.equal(Store.checkinReward(data, 10), 1600);
  assert.equal(Store.checkinReward(data, 30), 1600);

  const expected = [160, 207, 267, 345, 445, 575, 743, 959, 1239, 1600, 1600];
  let total = 0;
  for (let i = 0; i < expected.length; i++) {
    const now = ts(2026, 12, 1 + i);
    const st = Store.checkinStatus(state, data, now);
    assert.equal(st.enabled, true);
    assert.equal(st.checkedToday, false);
    assert.equal(st.canClaim, true);
    assert.equal(st.claimReward, expected[i]);
    assert.equal(st.streak, i);
    const res = Store.claimCheckin(state, data, now);
    assert.ok(res);
    assert.equal(res.streak, i + 1);
    assert.equal(res.reward, expected[i]);
    assert.equal(res.broken, false);
    total += expected[i];
    assert.equal(state.primogems, data.gacha.startPrimogems + total);
    // 同一天不能重复签到
    assert.equal(Store.claimCheckin(state, data, now), null);
    assert.equal(Store.checkinStatus(state, data, now).checkedToday, true);
    assert.equal(Store.checkinStatus(state, data, now).tomorrowReward, Store.checkinReward(data, i + 2));
  }
  assert.equal(state.checkin.streak, 11);
  assert.equal(state.checkin.total, 11);
});

test('连签配置支持自定义（初始 / 最高奖励 / 爬坡天数）', () => {
  const custom = {
    gacha: { resetHour: 4, startPrimogems: 0 },
    checkin: { enabled: true, initialReward: 50, maxReward: 200, rampDays: 5 },
  };
  assert.deepEqual(Store.checkinConfig(custom), {
    enabled: true,
    initialReward: 50,
    maxReward: 200,
    rampDays: 5,
  });
  assert.equal(Store.checkinReward(custom, 1), 50);
  assert.equal(Store.checkinReward(custom, 2), 71);
  assert.equal(Store.checkinReward(custom, 3), 100);
  assert.equal(Store.checkinReward(custom, 4), 141);
  assert.equal(Store.checkinReward(custom, 5), 200);
  assert.equal(Store.checkinReward(custom, 20), 200);

  // maxReward 小于 initialReward 时兜底为 initialReward
  const weird = { gacha: { resetHour: 4 }, checkin: { initialReward: 200, maxReward: 100, rampDays: 5 } };
  assert.equal(Store.checkinConfig(weird).maxReward, 200);
  assert.equal(Store.checkinReward(weird, 5), 200);

  // 旧版线性配置（每天 +dailyIncrease）兼容折算
  const legacy = { gacha: {}, checkin: { initialReward: 160, dailyIncrease: 40, maxReward: 480 } };
  assert.equal(Store.checkinConfig(legacy).rampDays, 8);
  assert.equal(Store.checkinConfig(legacy).initialReward, 160);
  assert.equal(Store.checkinConfig(legacy).maxReward, 480);

  // 旧配置文件没有 checkin 时使用默认配置
  assert.deepEqual(Store.checkinConfig({ gacha: {} }), {
    enabled: true,
    initialReward: 160,
    maxReward: 1600,
    rampDays: 10,
  });
});

test('连签中断且没有补签卡时，从初始奖励 160 重新开始', () => {
  const state = Store.createInitial(data);
  const d1 = Store.claimCheckin(state, data, ts(2026, 12, 1));
  const d2 = Store.claimCheckin(state, data, ts(2026, 12, 2));
  assert.equal(d1.reward, 160);
  assert.equal(d2.reward, 207);
  assert.equal(state.primogems, data.gacha.startPrimogems + 367);

  // 跳过 12 月 3 日，12 月 4 日打开游戏：连签中断
  const now = ts(2026, 12, 4);
  const st = Store.checkinStatus(state, data, now);
  assert.equal(st.broken, true);
  assert.equal(st.streak, 2);
  assert.equal(st.missedDays, 1);
  assert.equal(st.makeupCards, 0);
  assert.equal(st.canRepair, false);
  assert.equal(st.canClaim, true);
  assert.equal(st.claimReward, 160);
  assert.equal(st.claimStreak, 1);

  const res = Store.claimCheckin(state, data, now);
  assert.ok(res);
  assert.equal(res.broken, true);
  assert.equal(res.streak, 1);
  assert.equal(res.reward, 160);
  assert.equal(res.previousStreak, 2);
  assert.equal(state.checkin.streak, 1);
  assert.equal(state.checkin.lastDay, Store.dayKey(now, data.gacha.resetHour));
  assert.equal(state.primogems, data.gacha.startPrimogems + 527);
});

test('连续漏签多天：补签卡不足不可补签，足够时补齐漏签并继续连签', () => {
  const state = Store.createInitial(data);
  assert.equal(Store.claimCheckin(state, data, ts(2026, 12, 1)).reward, 160);
  assert.equal(Store.claimCheckin(state, data, ts(2026, 12, 2)).reward, 207);

  // 漏掉 12/3、12/4，12/5 打开游戏
  const now = ts(2026, 12, 5);
  let st = Store.checkinStatus(state, data, now);
  assert.equal(st.broken, true);
  assert.equal(st.missedDays, 2);
  assert.equal(st.repairNeed, 2);
  // 漏签第 3 天 = 267，第 4 天 = 345
  assert.equal(st.repairRewardsTotal, 612);
  assert.equal(st.repairStreakAfter, 4);

  // 只有 1 张补签卡：不够补 2 天
  assert.equal(Store.addMakeupCards(state, 1), 1);
  st = Store.checkinStatus(state, data, now);
  assert.equal(st.canRepair, false);
  let repair = Store.repairCheckin(state, data, now);
  assert.equal(repair.ok, false);
  assert.equal(repair.error, 'not_enough_cards');
  assert.equal(repair.need, 2);
  assert.equal(repair.have, 1);
  assert.equal(state.checkin.streak, 2);
  assert.equal(state.checkin.makeupCards, 1);

  // 再赠送 1 张补签卡（共 2 张）即可补签
  assert.equal(Store.addMakeupCards(state, 1), 2);
  st = Store.checkinStatus(state, data, now);
  assert.equal(st.canRepair, true);
  const before = state.primogems;
  repair = Store.repairCheckin(state, data, now);
  assert.equal(repair.ok, true);
  assert.equal(repair.repairedDays, 2);
  assert.equal(repair.cardsUsed, 2);
  assert.equal(repair.reward, 612);
  assert.equal(repair.previousStreak, 2);
  assert.equal(repair.streak, 4);
  assert.equal(repair.lastDay, '2026-12-04');
  assert.equal(repair.makeupCards, 0);
  assert.equal(state.checkin.streak, 4);
  assert.equal(state.checkin.lastDay, '2026-12-04');
  assert.equal(state.checkin.makeupCards, 0);
  assert.equal(state.primogems, before + 612);

  // 补签后当天可以继续签到，奖励按第 5 天指数增长计算 = 445
  st = Store.checkinStatus(state, data, now);
  assert.equal(st.broken, false);
  assert.equal(st.checkedToday, false);
  assert.equal(st.canClaim, true);
  assert.equal(st.claimStreak, 5);
  assert.equal(st.claimReward, 445);
  const claim = Store.claimCheckin(state, data, now);
  assert.ok(claim);
  assert.equal(claim.streak, 5);
  assert.equal(claim.reward, 445);
  assert.equal(claim.broken, false);

  // 已签到后再补签无效
  repair = Store.repairCheckin(state, data, now);
  assert.equal(repair.ok, false);
  assert.equal(repair.error, 'checked_today');
});

test('连签状态跨刷新时间（凌晨 04:00）与旧存档兼容', () => {
  const state = Store.createInitial(data);
  // 12/1 03:30 仍算 11/30 游戏日
  const lateNight = ts(2026, 12, 1, 3);
  const morning = ts(2026, 12, 1, 4);
  assert.equal(Store.dayKey(lateNight, data.gacha.resetHour), '2026-11-30');
  assert.equal(Store.dayKey(morning, data.gacha.resetHour), '2026-12-01');
  const r1 = Store.claimCheckin(state, data, lateNight);
  assert.equal(r1.reward, 160);
  const status = Store.checkinStatus(state, data, morning);
  assert.equal(status.broken, false);
  assert.equal(status.claimStreak, 2);
  assert.equal(status.claimReward, 207);

  // 旧存档没有 checkin 字段时自动补齐
  const oldSave = { primogems: 500, collection: {}, pity: {}, tasks: { day: '2026-12-01', done: {} } };
  const normalized = Store.normalize(oldSave, data);
  assert.deepEqual(normalized.checkin, { streak: 0, lastDay: '', makeupCards: 0, total: 0 });
  assert.equal(typeof normalized.tasks.confirmed, 'object');
  // 异常字段会被清理
  normalized.checkin = { streak: -3, lastDay: 'bad', makeupCards: '2', total: 'x' };
  Store.ensureCheckin(normalized);
  assert.deepEqual(normalized.checkin, { streak: 0, lastDay: '', makeupCards: 2, total: 0 });
  assert.equal(Store.addMakeupCards(normalized, 3), 5);
  assert.equal(Store.addMakeupCards(normalized, -2), 5);
});

test('每日任务支持 weekdays 按星期过滤，并遵守凌晨 04:00 刷新', () => {
  const customData = {
    gacha: { resetHour: 4, startPrimogems: 0 },
    tasks: [
      { id: 'school', name: '上学', reward: 100, weekdays: [1, 2, 3, 4, 5] },
      { id: 'online', name: '上网课', reward: 50, weekdays: [6] },
      { id: 'daily', name: '每天任务', reward: 10 },
      { id: 'weekend', name: '周末任务', reward: 20, weekdays: [0, 6] },
    ],
    checkin: { enabled: false },
  };
  const state = Store.createInitial(customData);
  const friday = ts(2026, 12, 25, 10);
  const saturday = ts(2026, 12, 26, 10);
  const sunday = ts(2026, 12, 27, 10);
  const saturdayEarly = ts(2026, 12, 26, 3); // 凌晨 4 点前仍算周五游戏日

  assert.equal(Store.gameWeekday(friday, 4), 5);
  assert.equal(Store.gameWeekday(saturday, 4), 6);
  assert.equal(Store.gameWeekday(sunday, 4), 0);
  assert.equal(Store.gameWeekday(saturdayEarly, 4), 5);

  assert.deepEqual(Store.taskWeekdays(customData.tasks[0]), [1, 2, 3, 4, 5]);
  assert.equal(Store.taskWeekdays(customData.tasks[2]), null);
  assert.deepEqual(Store.taskWeekdays({ weekdays: [6, 1, 6, 9, 'x'] }), [1, 6]);
  assert.equal(Store.taskWeekdays({ weekdays: [] }), null);

  assert.equal(Store.taskActiveOnDay(customData.tasks[0], customData, friday), true);
  assert.equal(Store.taskActiveOnDay(customData.tasks[1], customData, friday), false);
  assert.equal(Store.taskActiveOnDay(customData.tasks[0], customData, saturday), false);
  assert.equal(Store.taskActiveOnDay(customData.tasks[1], customData, saturday), true);
  assert.equal(Store.taskActiveOnDay(customData.tasks[0], customData, saturdayEarly), true);
  assert.equal(Store.taskActiveOnDay(customData.tasks[1], customData, saturdayEarly), false);
  assert.equal(Store.taskActiveOnDay(customData.tasks[3], customData, sunday), true);
  assert.equal(Store.taskActiveOnDay(customData.tasks[2], customData, sunday), true);

  // 非当天任务不能领取
  assert.equal(Store.completeTask(state, customData, 'online', friday), null);
  assert.equal(state.primogems, 0);
  // 未经过家长确认不能领取
  assert.equal(Store.taskConfirmed(state, 'school'), false);
  assert.equal(Store.completeTask(state, customData, 'school', friday), null);
  assert.equal(state.primogems, 0);
  // 家长单独确认该项任务后可领取
  assert.equal(Store.setTaskConfirmed(state, customData, 'school', true, friday), true);
  assert.equal(Store.taskConfirmed(state, 'school'), true);
  assert.equal(Store.taskConfirmed(state, 'online'), false);
  const school = Store.completeTask(state, customData, 'school', friday);
  assert.ok(school);
  assert.equal(school.reward, 100);
  assert.equal(state.primogems, 100);
  // 同一天不能重复领取
  assert.equal(Store.completeTask(state, customData, 'school', friday), null);

  // 周六：上学不可领，上网课需单独确认后领取
  assert.equal(Store.ensureDay(state, customData, saturday), true);
  assert.equal(Store.taskConfirmed(state, 'school'), false);
  Store.setTaskConfirmed(state, customData, 'school', true, saturday);
  assert.equal(Store.completeTask(state, customData, 'school', saturday), null);
  Store.setTaskConfirmed(state, customData, 'online', true, saturday);
  const online = Store.completeTask(state, customData, 'online', saturday);
  assert.ok(online);
  assert.equal(online.reward, 50);
  assert.equal(state.primogems, 150);
  // 取消确认后也不能领取（换一天重置验证）
  assert.equal(Store.setTaskConfirmed(state, customData, 'online', false, saturday), false);
  assert.equal(Store.taskConfirmed(state, 'online'), false);
});

test('每日任务确认状态按游戏日每日重置', () => {
  const customData = {
    gacha: { resetHour: 4, startPrimogems: 0 },
    tasks: [{ id: 'read', name: '阅读', reward: 80 }],
    checkin: { enabled: false },
  };
  const state = Store.createInitial(customData);
  const day1 = ts(2026, 12, 25, 10);
  const day2 = ts(2026, 12, 26, 10);
  Store.setTaskConfirmed(state, customData, 'read', true, day1);
  assert.equal(Store.taskConfirmed(state, 'read'), true);
  assert.ok(Store.completeTask(state, customData, 'read', day1));
  assert.equal(state.primogems, 80);
  // 第二天刷新后，前一天的确认和领取记录都会清空
  assert.equal(Store.ensureDay(state, customData, day2), true);
  assert.equal(Store.taskConfirmed(state, 'read'), false);
  assert.deepEqual(state.tasks.done, {});
  assert.equal(Store.completeTask(state, customData, 'read', day2), null);
  assert.equal(state.primogems, 80);
});

test('关闭连签奖励时旧 checkin 任务可正常领取，开启时旧任务被屏蔽', () => {
  const customData = {
    gacha: { resetHour: 4, startPrimogems: 0 },
    tasks: [{ id: 'checkin', name: '每日签到', desc: '旧签到', icon: '🌠', reward: 60 }],
    checkin: { enabled: true, initialReward: 160, maxReward: 1600, rampDays: 10 },
  };
  const state = Store.createInitial(customData);
  const now = ts(2026, 12, 1);
  assert.equal(Store.completeTask(state, customData, 'checkin', now), null);
  state.tasks.day = Store.dayKey(now, customData.gacha.resetHour);
  state.tasks.done = {};

  customData.checkin.enabled = false;
  assert.equal(Store.claimCheckin(state, customData, now), null);
  assert.equal(Store.checkinStatus(state, customData, now).canClaim, false);
  assert.equal(Store.completeTask(state, customData, 'checkin', now), null);
  Store.setTaskConfirmed(state, customData, 'checkin', true, now);
  const legacy = Store.completeTask(state, customData, 'checkin', now);
  assert.ok(legacy);
  assert.equal(legacy.reward, 60);
  assert.equal(state.primogems, 60);
});

test('技能星愿与奖励支持自定义和缺省兜底', () => {
  const customData = {
    gacha: { skillWishRewards: { 5: 100, 4: 50, 3: 20 }, skillWishCoins: { 5: 500, 4: 100, 3: 0 } },
    cards: [
      { id: 'old_card', rarity: 4, skill: '旧技能', skillDesc: '旧技能描述里的愿望' },
      { id: 'custom_card', rarity: 5, skill: '自定义', skillDesc: '描述', wish: '自定义星愿', wishReward: 777, wishCoins: 4567 },
      { id: 'zero_card', rarity: 4, skill: '零奖励', skillDesc: '描述', wish: '只要愿望', wishReward: 0, wishCoins: 0 },
    ],
  };
  const state = Store.createInitial(data);
  state.collection.old_card = { count: 1, firstAt: 1, totalObtained: 1, fullCards: 0 };
  state.collection.custom_card = { count: 1, firstAt: 1, totalObtained: 1, fullCards: 0 };
  state.collection.zero_card = { count: 1, firstAt: 1, totalObtained: 1, fullCards: 0 };
  const before = state.primogems;
  const beforeCoins = state.wishCoins;

  const oldRes = Store.activateSkill(state, customData, 'old_card', 1);
  assert.equal(oldRes.wish, '旧技能描述里的愿望');
  assert.equal(oldRes.primogems, 50);
  assert.equal(oldRes.wishCoins, 100);
  const customRes = Store.activateSkill(state, customData, 'custom_card', 2);
  assert.equal(customRes.wish, '自定义星愿');
  assert.equal(customRes.primogems, 777);
  assert.equal(customRes.wishCoins, 4567);
  const zeroRes = Store.activateSkill(state, customData, 'zero_card', 3);
  assert.equal(zeroRes.wish, '只要愿望');
  assert.equal(zeroRes.primogems, 0);
  assert.equal(zeroRes.wishCoins, 0);

  assert.equal(state.primogems, before + 50 + 777);
  assert.equal(state.wishCoins, beforeCoins + 100 + 4567);
  assert.equal(Store.activateSkill(state, customData, 'not_exist', 4), null);
});
