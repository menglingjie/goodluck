'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Gacha = require('../js/gacha.js');

function loadData() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'data.js'), 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(src, sandbox, { filename: 'js/data.js' });
  return sandbox.window.GAME_DATA;
}

// 可复现的伪随机数
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const data = loadData();
const config = data.gacha;
const pool = Gacha.buildPool(data.cards, data.banner);

test('卡池分组正确', () => {
  assert.equal(pool.featuredFive.length, 1);
  assert.equal(pool.featuredFive[0].id, 'shuanghua');
  assert.equal(pool.standardFive.length, 4);
  assert.equal(pool.featuredFour.length, 3);
  assert.equal(pool.standardFour.length, 3);
  assert.equal(pool.three.length, 8);
});

test('5★ 硬保底：前 89 抽不出，第 90 抽必出', () => {
  let pity = Gacha.emptyPity();
  const rng = () => 0.999; // 永远不触发概率
  for (let i = 1; i <= 89; i++) {
    const res = Gacha.rollOne(pity, config, pool, rng);
    assert.notEqual(res.rarity, 5, `第 ${i} 抽不应出 5★`);
    pity = res.pity;
    assert.equal(pity.five, i);
  }
  const res90 = Gacha.rollOne(pity, config, pool, rng);
  assert.equal(res90.rarity, 5);
  assert.equal(res90.pity.five, 0);
  assert.equal(res90.pity.four, 0);
});

test('4★ 保底：10 抽内必出 4★ 或以上', () => {
  let pity = Gacha.emptyPity();
  const rng = () => 0.999;
  const results = Gacha.pullMany(pity, 10, config, pool, rng).results;
  for (let i = 0; i < 9; i++) assert.equal(results[i].rarity, 3);
  assert.equal(results[9].rarity, 4);
});

test('4★ 软保底与概率曲线', () => {
  assert.ok(Math.abs(Gacha.rateAtPull(9, config.four) - 0.561) < 1e-9);
  assert.equal(Gacha.rateAtPull(10, config.four), 1);
  assert.ok(Math.abs(Gacha.rateAtPull(74, config.five) - 0.066) < 1e-9);
  assert.equal(Gacha.rateAtPull(90, config.five), 1);
  assert.equal(Gacha.rateAtPull(73, config.five), 0.006);
});

test('歪了之后下次 5★ 必为 UP（大保底）', () => {
  // 先垫到第 90 抽，用 rng=0.999 一定歪
  let pity = { five: 89, four: 0, guaranteeFive: false, guaranteeFour: false };
  const rng = () => 0.999;
  const lost = Gacha.rollOne(pity, config, pool, rng);
  assert.equal(lost.rarity, 5);
  assert.equal(lost.up, false);
  assert.equal(lost.pity.guaranteeFive, true);
  assert.ok(pool.standardFive.some((c) => c.id === lost.card.id));

  // 下一次 5★ 必为 UP
  const guaranteed = Gacha.rollOne(lost.pity, config, pool, rng, { forceFive: true });
  assert.equal(guaranteed.rarity, 5);
  assert.equal(guaranteed.up, true);
  assert.equal(guaranteed.card.id, 'shuanghua');
  assert.equal(guaranteed.pity.guaranteeFive, false);
});

test('新手首次祈愿必得当期 UP 5★', () => {
  const rng = () => 0.999;
  const res = Gacha.pullMany(Gacha.emptyPity(), 10, config, pool, rng, { firstFiveFeatured: true });
  assert.equal(res.results[0].rarity, 5);
  assert.equal(res.results[0].up, true);
  assert.equal(res.results[0].card.id, 'shuanghua');
  assert.equal(res.results.length, 10);
  // 首抽 5★ 已满足“10 抽内必有 4★ 或以上”，其余 9 抽在 rng=0.999 下为 3★
  assert.ok(res.results.some((r) => r.rarity >= 4));
  assert.ok(res.results.slice(1).every((r) => r.rarity === 3));
  // 首抽 5★ 重置了保底计数，下一抽重新计数
  assert.equal(res.pity.five, 9);
  assert.equal(res.pity.four, 9);
});

test('长程模拟：概率、保底间隔、UP 占比符合预期', () => {
  const rng = mulberry32(20261225);
  let pity = Gacha.emptyPity();
  const N = 300000;
  let fiveCount = 0, fiveUp = 0, fourPlusCount = 0, fourUp = 0;
  let sinceFive = 0, sinceFourPlus = 0, maxFiveGap = 0, maxFourGap = 0;

  for (let i = 0; i < N; i++) {
    const res = Gacha.rollOne(pity, config, pool, rng);
    pity = res.pity;
    sinceFive += 1;
    sinceFourPlus += 1;
    if (res.rarity === 5) {
      fiveCount += 1;
      if (res.up) fiveUp += 1;
      maxFiveGap = Math.max(maxFiveGap, sinceFive);
      sinceFive = 0;
    }
    if (res.rarity >= 4) {
      fourPlusCount += 1;
      if (res.rarity === 4 && res.up) fourUp += 1;
      maxFourGap = Math.max(maxFourGap, sinceFourPlus);
      sinceFourPlus = 0;
    }
  }

  const fiveRate = fiveCount / N;
  const fourRate = fourPlusCount / N;
  assert.ok(fiveRate > 0.015 && fiveRate < 0.017, `5★ 综合概率约 1.6%，实际 ${(fiveRate * 100).toFixed(3)}%`);
  assert.ok(fourRate > 0.12 && fourRate < 0.15, `4★+ 综合概率应在 13% 左右，实际 ${(fourRate * 100).toFixed(3)}%`);
  assert.ok(maxFiveGap <= 90, `5★ 最大间隔 ${maxFiveGap} 不应超过 90`);
  assert.ok(maxFourGap <= 10, `4★+ 最大间隔 ${maxFourGap} 不应超过 10`);
  const fiveUpShare = fiveUp / fiveCount;
  assert.ok(Math.abs(fiveUpShare - 2 / 3) < 0.02, `5★ UP 占比应约 66.7%，实际 ${(fiveUpShare * 100).toFixed(2)}%`);
  const fourUpShare = fourUp / (fourPlusCount - fiveCount);
  assert.ok(Math.abs(fourUpShare - 2 / 3) < 0.02, `4★ UP 占比应约 66.7%，实际 ${(fourUpShare * 100).toFixed(2)}%`);
});

test('连续十连每批必出 4★ 或以上', () => {
  const rng = mulberry32(7);
  let pity = Gacha.emptyPity();
  for (let b = 0; b < 300; b++) {
    const res = Gacha.pullMany(pity, 10, config, pool, rng);
    assert.ok(res.results.some((r) => r.rarity >= 4), `第 ${b} 批十连没有 4★+`);
    pity = res.pity;
  }
});

test('卡池配置异常时有兜底不会崩溃', () => {
  const weird = Gacha.buildPool(data.cards, { featuredFive: ['not-a-card'], featuredFour: [] });
  assert.ok(weird.featuredFive.length > 0);
  assert.ok(weird.standardFive.length > 0);
  const res = Gacha.pullMany(Gacha.emptyPity(), 10, config, weird, mulberry32(1), { firstFiveFeatured: true });
  assert.equal(res.results.length, 10);
  assert.equal(res.results[0].rarity, 5);
});
