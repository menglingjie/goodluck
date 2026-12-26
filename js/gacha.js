/* ============================================================
 * 星愿物语 · 抽卡核心逻辑（纯函数，不依赖浏览器，可单元测试）
 * 规则参考常见二次元抽卡：
 *  - 5★ 基础 0.6%，74 抽起概率提升，90 抽必出
 *  - 4★ 基础 5.1%，第 9 抽起概率提升，10 抽内必出 4★ 或以上
 *  - UP 5★ 占 5★ 的 50%，歪了下次 5★ 必为 UP（大保底）
 *  - UP 4★ 同理
 * ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.Gacha = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function pick(arr, rng) {
    return arr[Math.min(arr.length - 1, Math.floor(rng() * arr.length))];
  }

  /**
   * 计算第 pullNumber 抽（距上次同类或其以上稀有度的第几抽）的出率
   */
  function rateAtPull(pullNumber, spec) {
    if (pullNumber >= spec.hardPity) return 1;
    if (spec.softPityStart && pullNumber >= spec.softPityStart) {
      const extra = pullNumber - spec.softPityStart + 1;
      return Math.min(1, spec.baseRate + extra * spec.softPityStep);
    }
    return spec.baseRate;
  }

  /**
   * 根据卡牌列表和当期卡池，构建各稀有度/UP 分组
   */
  function buildPool(cards, banner) {
    const featuredFiveIds = new Set((banner && banner.featuredFive) || []);
    const featuredFourIds = new Set((banner && banner.featuredFour) || []);
    const pool = { featuredFive: [], standardFive: [], featuredFour: [], standardFour: [], three: [] };

    (cards || []).forEach(function (card) {
      if (card.rarity === 5) {
        (featuredFiveIds.has(card.id) ? pool.featuredFive : pool.standardFive).push(card);
      } else if (card.rarity === 4) {
        (featuredFourIds.has(card.id) ? pool.featuredFour : pool.standardFour).push(card);
      } else if (card.rarity === 3) {
        pool.three.push(card);
      }
    });

    // 配置兜底：避免卡池写错时抽卡崩溃
    if (!pool.featuredFive.length) pool.featuredFive = pool.standardFive.slice();
    if (!pool.standardFive.length) pool.standardFive = pool.featuredFive.slice();
    if (!pool.featuredFour.length) pool.featuredFour = pool.standardFour.slice();
    if (!pool.standardFour.length) pool.standardFour = pool.featuredFour.slice();

    return pool;
  }

  function emptyPity() {
    return { five: 0, four: 0, guaranteeFive: false, guaranteeFour: false };
  }

  /**
   * 单抽
   * @param {object} pity   { five, four, guaranteeFive, guaranteeFour }
   * @param {object} config GAME_DATA.gacha
   * @param {object} pool   buildPool() 的结果
   * @param {function} rng  随机数函数，默认 Math.random
   * @param {object} opts   { forceFive: bool, forceFeaturedFive: bool }
   */
  function rollOne(pity, config, pool, rng, opts) {
    rng = rng || Math.random;
    opts = opts || {};
    var p = {
      five: pity.five || 0,
      four: pity.four || 0,
      guaranteeFive: !!pity.guaranteeFive,
      guaranteeFour: !!pity.guaranteeFour,
    };

    // ---------- 5★ 判定 ----------
    var fiveRate = opts.forceFive ? 1 : rateAtPull(p.five + 1, config.five);
    if (opts.forceFive || rng() < fiveRate) {
      var fiveCard;
      var fiveUp;
      var upFiveChance = config.featuredFiveChance == null ? 0.5 : config.featuredFiveChance;
      if (opts.forceFeaturedFive) {
        fiveCard = pick(pool.featuredFive, rng);
        fiveUp = pool.featuredFive.indexOf(fiveCard) !== -1;
        p.guaranteeFive = false;
      } else if (p.guaranteeFive) {
        fiveCard = pick(pool.featuredFive, rng);
        fiveUp = true;
        p.guaranteeFive = false;
      } else if (rng() < upFiveChance) {
        fiveCard = pick(pool.featuredFive, rng);
        fiveUp = true;
        p.guaranteeFive = false;
      } else {
        fiveCard = pick(pool.standardFive, rng);
        fiveUp = false;
        p.guaranteeFive = true;
      }
      p.five = 0;
      p.four = 0; // 5★ 也满足“10 抽内必出 4★ 或以上”
      return { card: fiveCard, rarity: 5, up: fiveUp, pity: p };
    }

    // ---------- 4★ 判定 ----------
    var fourRate = rateAtPull(p.four + 1, config.four);
    if (rng() < fourRate) {
      var fourCard;
      var fourUp;
      var upFourChance = config.featuredFourChance == null ? 0.5 : config.featuredFourChance;
      if (p.guaranteeFour) {
        fourCard = pick(pool.featuredFour, rng);
        fourUp = true;
        p.guaranteeFour = false;
      } else if (rng() < upFourChance) {
        fourCard = pick(pool.featuredFour, rng);
        fourUp = true;
        p.guaranteeFour = false;
      } else {
        fourCard = pick(pool.standardFour, rng);
        fourUp = false;
        p.guaranteeFour = true;
      }
      p.four = 0;
      p.five += 1;
      return { card: fourCard, rarity: 4, up: fourUp, pity: p };
    }

    // ---------- 3★ ----------
    p.four += 1;
    p.five += 1;
    return { card: pick(pool.three, rng), rarity: 3, up: false, pity: p };
  }

  /**
   * 连续抽 count 次
   * @param {object} opts { firstFiveFeatured: bool } 新手首次必得 UP 5★
   */
  function pullMany(pity, count, config, pool, rng, opts) {
    rng = rng || Math.random;
    opts = opts || {};
    var p = {
      five: pity.five || 0,
      four: pity.four || 0,
      guaranteeFive: !!pity.guaranteeFive,
      guaranteeFour: !!pity.guaranteeFour,
    };
    var results = [];
    for (var i = 0; i < count; i++) {
      var rollOpts = {};
      if (i === 0 && opts.firstFiveFeatured) {
        rollOpts.forceFive = true;
        rollOpts.forceFeaturedFive = true;
      }
      var res = rollOne(p, config, pool, rng, rollOpts);
      results.push({ card: res.card, rarity: res.rarity, up: res.up });
      p = res.pity;
    }
    return { results: results, pity: p };
  }

  return {
    pick: pick,
    rateAtPull: rateAtPull,
    buildPool: buildPool,
    emptyPity: emptyPity,
    rollOne: rollOne,
    pullMany: pullMany,
  };
});
