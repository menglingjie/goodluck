'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer, loadSeedConfig, DEFAULT_ADMIN_PASSWORD } = require('../server.js');

const ADMIN_PASSWORD = 'test-admin-pass';

async function startServer() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xingyuan-test-'));
  const { server, store } = createServer({ dataDir, adminPassword: ADMIN_PASSWORD });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = 'http://127.0.0.1:' + port;
  const stop = async () => {
    await new Promise((resolve) => server.close(resolve));
    try { store.flush(); } catch (e) { /* ignore */ }
    fs.rmSync(dataDir, { recursive: true, force: true });
  };
  return { base, server, store, dataDir, stop };
}

async function req(base, method, urlPath, body, headers) {
  const opts = { method, headers: Object.assign({}, headers || {}) };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(base + urlPath, opts);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* not json */ }
  return { status: res.status, json, text, headers: res.headers };
}

function makeState(overrides) {
  return Object.assign({
    version: 1,
    initialized: true,
    name: '小星',
    createdAt: Date.now(),
    primogems: 1600,
    starlight: 0,
    pity: { five: 0, four: 0, guaranteeFive: false, guaranteeFour: false },
    totalPulls: 0,
    collection: {},
    tasks: { day: '2026-12-25', done: {} },
    eventClaims: {},
    history: [],
    seenGifts: [],
    settings: { sound: true },
  }, overrides || {});
}

async function adminLogin(base) {
  const res = await req(base, 'POST', '/api/admin/login', { password: ADMIN_PASSWORD });
  assert.equal(res.status, 200);
  return { Authorization: 'Bearer ' + res.json.token };
}

test('基础接口、静态资源与权限隔离', async () => {
  const s = await startServer();
  try {
    const health = await req(s.base, 'GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);

    const cfg = await req(s.base, 'GET', '/api/config');
    assert.equal(cfg.status, 200);
    assert.equal(cfg.json.rev, 1);
    assert.equal(cfg.json.config.cards.length, loadSeedConfig().cards.length);

    const home = await req(s.base, 'GET', '/');
    assert.equal(home.status, 200);
    assert.match(home.text, /星愿物语/);
    const adminPage = await req(s.base, 'GET', '/admin');
    assert.equal(adminPage.status, 200);
    assert.match(adminPage.text, /运维端/);

    // 数据库和服务器源码不能通过静态服务访问
    const db = await req(s.base, 'GET', '/data/db.json');
    assert.equal(db.status, 403);
    const srv = await req(s.base, 'GET', '/server.js');
    assert.equal(srv.status, 404);
    const trav = await req(s.base, 'GET', '/js/..%2f..%2fserver.js');
    assert.ok(trav.status === 404 || trav.status === 403);

    // 未登录不能访问运维端接口
    const noAuth = await req(s.base, 'GET', '/api/admin/overview');
    assert.equal(noAuth.status, 401);
    const badPwd = await req(s.base, 'POST', '/api/admin/login', { password: 'wrong' });
    assert.equal(badPwd.status, 401);
  } finally {
    await s.stop();
  }
});

test('玩家注册、存档同步与运维端赠送原石（完整到账流程）', async () => {
  const s = await startServer();
  try {
    const reg = await req(s.base, 'POST', '/api/player/register', { name: '小星', state: makeState() });
    assert.equal(reg.status, 200);
    const { id, token } = reg.json;
    assert.ok(id && token);

    // 正常同步
    let sync = await req(s.base, 'POST', '/api/player/sync', { id, token, state: makeState({ primogems: 1400 }), ackGifts: [] });
    assert.equal(sync.status, 200);
    assert.equal(sync.json.appliedGifts.length, 0);
    const revAfterSync = sync.json.rev;

    // 错误 token 被拒绝
    const bad = await req(s.base, 'POST', '/api/player/sync', { id, token: 'wrong', state: makeState(), ackGifts: [] });
    assert.equal(bad.status, 401);

    // 运维端赠送 160 原石
    const auth = await adminLogin(s.base);
    const giftRes = await req(s.base, 'POST', '/api/admin/gift', { playerId: id, amount: 160, reason: '生日礼物' }, auth);
    assert.equal(giftRes.status, 200);
    const giftId = giftRes.json.gift.id;
    assert.equal(giftRes.json.player.pendingGift, 160);
    assert.equal(giftRes.json.player.primogems, 1400 + 160);

    // 运维端概览可见待领取礼物
    const overview = await req(s.base, 'GET', '/api/admin/overview', undefined, auth);
    assert.equal(overview.status, 200);
    assert.equal(overview.json.players.length, 1);
    assert.equal(overview.json.players[0].primogems, 1560);
    assert.equal(overview.json.gifts[0].appliedAt, null);
    assert.equal(overview.json.stats.pendingGiftCount, 1);

    // 玩家同步：服务器把礼物加进提交的存档并返回待确认礼物
    sync = await req(s.base, 'POST', '/api/player/sync', { id, token, state: makeState({ primogems: 1400 }), ackGifts: [] });
    assert.equal(sync.status, 200);
    assert.equal(sync.json.appliedGifts.length, 1);
    assert.equal(sync.json.appliedGifts[0].id, giftId);
    assert.equal(sync.json.appliedGifts[0].amount, 160);
    assert.ok(sync.json.rev > revAfterSync);
    // 模拟客户端把礼物加到本地并记录，下一次同步带上回执
    sync = await req(s.base, 'POST', '/api/player/sync', { id, token, state: makeState({ primogems: 1560, seenGifts: [giftId] }), ackGifts: [giftId] });
    assert.equal(sync.status, 200);
    assert.equal(sync.json.appliedGifts.length, 0);

    // 再次同步不会重复加钱
    sync = await req(s.base, 'POST', '/api/player/sync', { id, token, state: makeState({ primogems: 1560, seenGifts: [giftId] }), ackGifts: [giftId] });
    assert.equal(sync.json.appliedGifts.length, 0);

    const overview2 = await req(s.base, 'GET', '/api/admin/overview', undefined, auth);
    assert.equal(overview2.json.players[0].primogems, 1560);
    assert.equal(overview2.json.players[0].pendingGift, 0);
    assert.ok(overview2.json.gifts[0].appliedAt > 0);

    // 响应丢失容错：礼物未回执前，每次同步都会返回；回执后才消失
    const gift2 = await req(s.base, 'POST', '/api/admin/gift', { playerId: id, amount: 320, reason: '周末奖励' }, auth);
    const g2 = gift2.json.gift.id;
    sync = await req(s.base, 'POST', '/api/player/sync', { id, token, state: makeState({ primogems: 1560, seenGifts: [giftId] }), ackGifts: [giftId] });
    assert.equal(sync.json.appliedGifts.length, 1);
    assert.equal(sync.json.appliedGifts[0].id, g2);
    // 模拟“响应丢了”，客户端没收到，再次同步仍应返回该礼物
    sync = await req(s.base, 'POST', '/api/player/sync', { id, token, state: makeState({ primogems: 1560, seenGifts: [giftId] }), ackGifts: [giftId] });
    assert.equal(sync.json.appliedGifts.length, 1);
    assert.equal(sync.json.appliedGifts[0].id, g2);

    // 非法数量被拒绝
    const badGift = await req(s.base, 'POST', '/api/admin/gift', { playerId: id, amount: -5 }, auth);
    assert.equal(badGift.status, 400);
    const hugeGift = await req(s.base, 'POST', '/api/admin/gift', { playerId: id, amount: 99999999 }, auth);
    assert.equal(hugeGift.status, 400);
    const noPlayer = await req(s.base, 'POST', '/api/admin/gift', { playerId: 'p_nope', amount: 160 }, auth);
    assert.equal(noPlayer.status, 404);

    // 玩家查询自己
    const me = await req(s.base, 'GET', '/api/player/me?id=' + encodeURIComponent(id) + '&token=' + encodeURIComponent(token));
    assert.equal(me.status, 200);
    assert.equal(me.json.configRev, 1);
  } finally {
    await s.stop();
  }
});

test('运维端管理卡牌、卡池、任务、活动与图片上传', async () => {
  const s = await startServer();
  try {
    const auth = await adminLogin(s.base);
    const configRes = await req(s.base, 'GET', '/api/admin/config', undefined, auth);
    assert.equal(configRes.status, 200);
    const originalCount = configRes.json.config.cards.length;

    // 新建卡牌
    const newCard = {
      id: 'test_card', name: '测试卡', title: '运维端测试', rarity: 5, element: '火', type: '角色',
      emoji: '🔥', image: '', quote: '测试台词', skill: '测试技能', skillDesc: '技能描述',
      wish: '测试星愿',
    };
    let res = await req(s.base, 'POST', '/api/admin/cards', newCard, auth);
    assert.equal(res.status, 200);
    assert.equal(res.json.configRev, 2);
    assert.equal(res.json.card.wish, '测试星愿');
    // 不填星愿奖励时按稀有度给默认值（5★ = 160 原石 / 30000 星愿币）
    assert.equal(res.json.card.wishReward, 160);
    assert.equal(res.json.card.wishCoins, 30000);

    // 重复 ID 拒绝
    res = await req(s.base, 'POST', '/api/admin/cards', newCard, auth);
    assert.equal(res.status, 400);
    // 非法字段拒绝
    res = await req(s.base, 'POST', '/api/admin/cards', Object.assign({}, newCard, { id: 'bad id!', rarity: 5 }), auth);
    assert.equal(res.status, 400);
    res = await req(s.base, 'POST', '/api/admin/cards', Object.assign({}, newCard, { id: 'x1', rarity: 6 }), auth);
    assert.equal(res.status, 400);
    res = await req(s.base, 'POST', '/api/admin/cards', Object.assign({}, newCard, { id: 'x2', image: 'javascript:alert(1)' }), auth);
    assert.equal(res.status, 400);
    res = await req(s.base, 'POST', '/api/admin/cards', Object.assign({}, newCard, { id: 'x3', wishReward: -1 }), auth);
    assert.equal(res.status, 400);
    res = await req(s.base, 'POST', '/api/admin/cards', Object.assign({}, newCard, { id: 'x4', wishReward: 1.5 }), auth);
    assert.equal(res.status, 400);
    res = await req(s.base, 'POST', '/api/admin/cards', Object.assign({}, newCard, { id: 'x5', wishCoins: -1 }), auth);
    assert.equal(res.status, 400);
    res = await req(s.base, 'POST', '/api/admin/cards', Object.assign({}, newCard, { id: 'x6', wishCoins: 1000001 }), auth);
    assert.equal(res.status, 400);
    res = await req(s.base, 'POST', '/api/admin/cards', Object.assign({}, newCard, { id: 'x7', wishCoins: 1.5 }), auth);
    assert.equal(res.status, 400);
    // 3★ 即使填了星愿币也会归 0
    res = await req(s.base, 'POST', '/api/admin/cards', Object.assign({}, newCard, { id: 'x8', rarity: 3, wishCoins: 999 }), auth);
    assert.equal(res.status, 200);
    assert.equal(res.json.card.wishCoins, 0);
    await req(s.base, 'DELETE', '/api/admin/cards/x8', undefined, auth);

    // 上传图片并设置到卡牌
    const png1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const up = await req(s.base, 'POST', '/api/admin/upload', { dataUrl: png1x1 }, auth);
    assert.equal(up.status, 200);
    assert.match(up.json.url, /^\/uploads\/card_.*\.png$/);
    const img = await fetch(s.base + up.json.url);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/png');
    // 非法上传拒绝
    const badUp = await req(s.base, 'POST', '/api/admin/upload', { dataUrl: 'data:text/html;base64,PHNjcmlwdD4=' }, auth);
    assert.equal(badUp.status, 400);

    // 更新卡牌
    res = await req(s.base, 'PUT', '/api/admin/cards/test_card', Object.assign({}, newCard, { name: '改名卡', image: up.json.url, wishReward: 120, wishCoins: 45678 }), auth);
    assert.equal(res.status, 200);
    assert.equal(res.json.card.name, '改名卡');
    assert.equal(res.json.card.image, up.json.url);
    assert.equal(res.json.card.wishReward, 120);
    assert.equal(res.json.card.wishCoins, 45678);

    // 公共配置已更新且 rev 增长（初始 1 → 新建+更新共 +4，含 3★ 测试卡新建/删除）
    const pub = await req(s.base, 'GET', '/api/config');
    assert.equal(pub.json.config.cards.length, originalCount + 1);
    assert.equal(pub.json.rev, 5);
    assert.equal(pub.json.config.cards.find((c) => c.id === 'test_card').name, '改名卡');

    // 卡池设置：将新卡设为 UP 5★，只保留 1 张 5★，同时选 2 张 4★
    const banner = {
      name: '测试卡池', tag: '限定祈愿', subtitle: '5★ 测试卡 UP',
      featuredFive: ['test_card'], featuredFour: ['dad', 'mom'],
    };
    res = await req(s.base, 'PUT', '/api/admin/banner', banner, auth);
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.banner.featuredFive, ['test_card']);
    assert.deepEqual(res.json.banner.featuredFour, ['dad', 'mom']);
    // 没有 5★ UP 被拒绝
    res = await req(s.base, 'PUT', '/api/admin/banner', { name: 'x', featuredFive: [] }, auth);
    assert.equal(res.status, 400);
    // 不存在的卡会被过滤掉
    res = await req(s.base, 'PUT', '/api/admin/banner', { name: '有效', featuredFive: ['nope', 'test_card'], featuredFour: ['nope'] }, auth);
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.banner.featuredFive, ['test_card']);
    assert.deepEqual(res.json.banner.featuredFour, []);

    // 删除卡牌：自动从 UP 中移除，并补位第一张 5★ 防止卡池无 UP
    res = await req(s.base, 'DELETE', '/api/admin/cards/test_card', undefined, auth);
    assert.equal(res.status, 200);
    const cfgAfter = await req(s.base, 'GET', '/api/config');
    assert.equal(cfgAfter.json.config.cards.length, originalCount);
    assert.ok(cfgAfter.json.config.banner.featuredFive.length >= 1);
    assert.ok(!cfgAfter.json.config.banner.featuredFive.includes('test_card'));

    // 任务编辑校验
    const tasks = cfgAfter.json.config.tasks.slice();
    tasks[0].reward = 99;
    res = await req(s.base, 'PUT', '/api/admin/tasks', { tasks }, auth);
    assert.equal(res.status, 200);
    assert.equal(res.json.tasks[0].reward, 99);
    res = await req(s.base, 'PUT', '/api/admin/tasks', { tasks: [{ id: 'bad id!', reward: 10 }] }, auth);
    assert.equal(res.status, 400);
    res = await req(s.base, 'PUT', '/api/admin/tasks', { tasks: [{ id: 'ok', name: '任务', reward: -1 }] }, auth);
    assert.equal(res.status, 400);
    res = await req(s.base, 'PUT', '/api/admin/tasks', { tasks: 'not-array' }, auth);
    assert.equal(res.status, 400);

    // 任务 weekdays 星期过滤：去重排序，空数组视为每天有效
    tasks[0].weekdays = [5, 1, 2, 3, 4, 5];
    tasks.push({ id: 'online', name: '上网课', desc: '周六', icon: '💻', reward: 160, weekdays: [6] });
    tasks.push({ id: 'daily', name: '每天任务', desc: '', icon: '⭐', reward: 80, weekdays: [] });
    res = await req(s.base, 'PUT', '/api/admin/tasks', { tasks }, auth);
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.tasks[0].weekdays, [1, 2, 3, 4, 5]);
    assert.deepEqual(res.json.tasks.find((t) => t.id === 'online').weekdays, [6]);
    assert.equal(res.json.tasks.find((t) => t.id === 'daily').weekdays, undefined);
    res = await req(s.base, 'PUT', '/api/admin/tasks', { tasks: [{ id: 'bad_days', name: '任务', reward: 10, weekdays: [7] }] }, auth);
    assert.equal(res.status, 400);
    res = await req(s.base, 'PUT', '/api/admin/tasks', { tasks: [{ id: 'bad_days2', name: '任务', reward: 10, weekdays: '1,2' }] }, auth);
    assert.equal(res.status, 400);
    res = await req(s.base, 'PUT', '/api/admin/tasks', { tasks: [{ id: 'bad_days3', name: '任务', reward: 10, weekdays: [1.5] }] }, auth);
    assert.equal(res.status, 400);

    // 活动编辑校验
    const events = [
      { id: 'evt_sign', type: 'login', name: '测试签到', desc: '每天送', start: '2026-12-01T04:00:00+08:00', end: '2027-01-01T04:00:00+08:00', rewards: [{ primogems: 160 }, { primogems: 320 }] },
      { id: 'evt_weekend', type: 'weekendBonus', name: '周末双倍', desc: '周末翻倍', weekendDays: [0, 6], active: true },
    ];
    res = await req(s.base, 'PUT', '/api/admin/events', { events }, auth);
    assert.equal(res.status, 200);
    assert.equal(res.json.events.length, 2);
    res = await req(s.base, 'PUT', '/api/admin/events', { events: [{ id: 'e1', type: 'login', rewards: [] }] }, auth);
    assert.equal(res.status, 400);
    res = await req(s.base, 'PUT', '/api/admin/events', { events: [{ id: 'e2', type: 'unknown' }] }, auth);
    assert.equal(res.status, 400);
    res = await req(s.base, 'PUT', '/api/admin/events', { events: [{ id: 'e3', type: 'login', start: 'not-a-date', rewards: [{ primogems: 1 }] }] }, auth);
    assert.equal(res.status, 400);

    // 数据持久化到 db.json
    s.store.flush();
    const dbJson = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'db.json'), 'utf8'));
    assert.equal(dbJson.config.tasks[0].reward, 99);
    assert.equal(dbJson.config.events.length, 2);
    assert.equal(dbJson.gifts.length, 0);
  } finally {
    await s.stop();
  }
});

test('家长逐项确认每日任务后玩家才能领取，确认结果同步且不被旧存档覆盖', async () => {
  const s = await startServer();
  try {
    const reg = await req(s.base, 'POST', '/api/player/register', { name: '小星', state: makeState() });
    assert.equal(reg.status, 200);
    const { id, token } = reg.json;
    const auth = await adminLogin(s.base);

    let overview = await req(s.base, 'GET', '/api/admin/overview', undefined, auth);
    assert.equal(overview.status, 200);
    const taskDay = overview.json.taskDay;
    const tasks = overview.json.todayTasks;
    assert.ok(tasks.length >= 2);
    const taskA = tasks[0].id;
    const taskB = tasks[1].id;
    let player = overview.json.players.find((p) => p.id === id);
    assert.ok(player);
    assert.deepEqual(player.taskStatus.day, taskDay);
    assert.deepEqual(player.taskStatus.confirmed, []);
    assert.deepEqual(player.taskStatus.done, []);

    // 未登录不能确认
    let res = await req(s.base, 'POST', '/api/admin/task-confirm', { playerId: id, taskId: taskA, confirmed: true });
    assert.equal(res.status, 401);

    // 单独确认第一项任务
    res = await req(s.base, 'POST', '/api/admin/task-confirm', { playerId: id, taskId: taskA, confirmed: true }, auth);
    assert.equal(res.status, 200);
    assert.equal(res.json.confirmed, true);
    assert.deepEqual(res.json.player.taskStatus.confirmed, [taskA]);

    // 不存在或不存在的任务被拒绝
    res = await req(s.base, 'POST', '/api/admin/task-confirm', { playerId: id, taskId: 'no_such_task', confirmed: true }, auth);
    assert.equal(res.status, 404);
    res = await req(s.base, 'POST', '/api/admin/task-confirm', { playerId: 'p_nope', taskId: taskA, confirmed: true }, auth);
    assert.equal(res.status, 404);

    // 玩家用旧缓存（confirmed 为空）同步不会覆盖服务器上的家长确认，并会收到确认结果
    const staleState = makeState({ tasks: { day: taskDay, done: {}, confirmed: {} } });
    res = await req(s.base, 'POST', '/api/player/sync', { id, token, state: staleState, ackGifts: [] });
    assert.equal(res.status, 200);
    assert.equal(res.json.taskConfirm.day, taskDay);
    assert.ok(res.json.taskConfirm.confirmed[taskA]);
    assert.ok(!res.json.taskConfirm.confirmed[taskB]);

    overview = await req(s.base, 'GET', '/api/admin/overview', undefined, auth);
    player = overview.json.players.find((p) => p.id === id);
    assert.deepEqual(player.taskStatus.confirmed, [taskA]);

    // 再确认第二项、取消第一项，逐项独立控制
    res = await req(s.base, 'POST', '/api/admin/task-confirm', { playerId: id, taskId: taskB, confirmed: true }, auth);
    assert.equal(res.status, 200);
    res = await req(s.base, 'POST', '/api/admin/task-confirm', { playerId: id, taskId: taskA, confirmed: false }, auth);
    assert.equal(res.status, 200);
    res = await req(s.base, 'POST', '/api/player/sync', { id, token, state: makeState({ tasks: { day: taskDay, done: {}, confirmed: {} } }), ackGifts: [] });
    assert.equal(res.status, 200);
    assert.ok(!res.json.taskConfirm.confirmed[taskA]);
    assert.ok(res.json.taskConfirm.confirmed[taskB]);

    // 已领取奖励的任务不能再取消确认
    const claimedState = makeState({ tasks: { day: taskDay, done: { [taskB]: true }, confirmed: {} } });
    res = await req(s.base, 'POST', '/api/player/sync', { id, token, state: claimedState, ackGifts: [] });
    assert.equal(res.status, 200);
    res = await req(s.base, 'POST', '/api/admin/task-confirm', { playerId: id, taskId: taskB, confirmed: false }, auth);
    assert.equal(res.status, 400);

    // 今天不生效的星期任务（非当天）不能确认
    const cfgRes = await req(s.base, 'GET', '/api/admin/config', undefined, auth);
    const cfgTasks = cfgRes.json.config.tasks.slice();
    const todayWeekday = new Date(taskDay + 'T12:00:00').getDay();
    const otherWeekday = (todayWeekday + 1) % 7;
    cfgTasks.push({ id: 'only_other_day', name: '其他星期任务', desc: '', icon: '⭐', reward: 10, weekdays: [otherWeekday] });
    res = await req(s.base, 'PUT', '/api/admin/tasks', { tasks: cfgTasks }, auth);
    assert.equal(res.status, 200);
    res = await req(s.base, 'POST', '/api/admin/task-confirm', { playerId: id, taskId: 'only_other_day', confirmed: true }, auth);
    assert.equal(res.status, 400);
  } finally {
    await s.stop();
  }
});

test('重启后数据保留（db.json 持久化）', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xingyuan-persist-'));
  let first = createServer({ dataDir, adminPassword: ADMIN_PASSWORD });
  await new Promise((resolve) => first.server.listen(0, '127.0.0.1', resolve));
  let base = 'http://127.0.0.1:' + first.server.address().port;

  const reg = await req(base, 'POST', '/api/player/register', { name: '持久化', state: makeState() });
  const { id, token } = reg.json;
  const auth = await adminLogin(base);
  await req(base, 'POST', '/api/admin/gift', { playerId: id, amount: 800, reason: '测试' }, auth);
  first.store.flush();
  await new Promise((resolve) => first.server.close(resolve));

  const second = createServer({ dataDir, adminPassword: ADMIN_PASSWORD });
  await new Promise((resolve) => second.server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + second.server.address().port;

  const me = await req(base, 'GET', '/api/player/me?id=' + encodeURIComponent(id) + '&token=' + encodeURIComponent(token));
  assert.equal(me.status, 200);
  const sync = await req(base, 'POST', '/api/player/sync', { id, token, state: makeState(), ackGifts: [] });
  assert.equal(sync.json.appliedGifts.length, 1);
  assert.equal(sync.json.appliedGifts[0].amount, 800);

  second.store.flush();
  await new Promise((resolve) => second.server.close(resolve));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('运维端可修改连签奖励三项配置（指数爬坡）并校验', async () => {
  const s = await startServer();
  try {
    const cfg = await req(s.base, 'GET', '/api/config');
    assert.deepEqual(cfg.json.config.checkin, {
      enabled: true,
      initialReward: 160,
      maxReward: 1600,
      rampDays: 10,
    });

    const auth = await adminLogin(s.base);
    let res = await req(s.base, 'PUT', '/api/admin/checkin', {
      enabled: true,
      initialReward: 200,
      maxReward: 1000,
      rampDays: 7,
    }, auth);
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.checkin, {
      enabled: true,
      initialReward: 200,
      maxReward: 1000,
      rampDays: 7,
    });
    assert.equal(res.json.configRev, 2);

    const pub = await req(s.base, 'GET', '/api/config');
    assert.equal(pub.json.rev, 2);
    assert.deepEqual(pub.json.config.checkin, res.json.checkin);

    const invalidBodies = [
      { initialReward: -1, maxReward: 100, rampDays: 10 },
      { initialReward: 100, maxReward: 99, rampDays: 10 },
      { initialReward: 1.5, maxReward: 100, rampDays: 10 },
      { initialReward: 100, maxReward: 100001, rampDays: 10 },
      { initialReward: 'abc', maxReward: 100, rampDays: 10 },
      { initialReward: 100, maxReward: 200, rampDays: 0 },
      { initialReward: 100, maxReward: 200, rampDays: 1001 },
      { initialReward: 100, maxReward: 200, rampDays: 1.5 },
      { initialReward: 100, maxReward: 200, rampDays: 'abc' },
      { initialReward: 100, maxReward: 200 },
    ];
    for (const body of invalidBodies) {
      res = await req(s.base, 'PUT', '/api/admin/checkin', body, auth);
      assert.equal(res.status, 400, JSON.stringify(body));
    }

    res = await req(s.base, 'PUT', '/api/admin/checkin', {
      enabled: false,
      initialReward: 80,
      maxReward: 320,
      rampDays: 5,
    }, auth);
    assert.equal(res.status, 200);
    assert.equal(res.json.checkin.enabled, false);

    // 未登录不能修改
    res = await req(s.base, 'PUT', '/api/admin/checkin', { initialReward: 1, maxReward: 1, rampDays: 1 });
    assert.equal(res.status, 401);

    // 持久化到 db.json
    s.store.flush();
    const dbJson = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'db.json'), 'utf8'));
    assert.deepEqual(dbJson.config.checkin, {
      enabled: false,
      initialReward: 80,
      maxReward: 320,
      rampDays: 5,
    });
  } finally {
    await s.stop();
  }
});

test('运维端赠送补签卡、玩家同步到账并可在存档中保存', async () => {
  const s = await startServer();
  try {
    const reg = await req(s.base, 'POST', '/api/player/register', { name: '小星', state: makeState() });
    assert.equal(reg.status, 200);
    const { id, token } = reg.json;
    const auth = await adminLogin(s.base);

    // 非法数量与不存在玩家
    let res = await req(s.base, 'POST', '/api/admin/makeup-card', { playerId: id, count: 0 }, auth);
    assert.equal(res.status, 400);
    res = await req(s.base, 'POST', '/api/admin/makeup-card', { playerId: id, count: 1001 }, auth);
    assert.equal(res.status, 400);
    res = await req(s.base, 'POST', '/api/admin/makeup-card', { playerId: id, count: 1.5 }, auth);
    assert.equal(res.status, 400);
    res = await req(s.base, 'POST', '/api/admin/makeup-card', { playerId: 'p_nope', count: 1 }, auth);
    assert.equal(res.status, 404);

    // 赠送 2 张补签卡
    res = await req(s.base, 'POST', '/api/admin/makeup-card', { playerId: id, count: 2, reason: '补签奖励' }, auth);
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.gift.kind, 'makeupCard');
    assert.equal(res.json.gift.amount, 2);
    assert.equal(res.json.player.pendingMakeupCards, 2);
    assert.equal(res.json.player.makeupCards, 2);
    const giftId = res.json.gift.id;

    // 运维端概览显示补签卡与待领取
    let overview = await req(s.base, 'GET', '/api/admin/overview', undefined, auth);
    assert.equal(overview.json.players[0].makeupCards, 2);
    assert.equal(overview.json.players[0].pendingMakeupCards, 2);
    assert.equal(overview.json.gifts[0].kind, 'makeupCard');
    assert.equal(overview.json.gifts[0].appliedAt, null);

    // 玩家同步：服务器返回补签卡礼物
    let sync = await req(s.base, 'POST', '/api/player/sync', { id, token, state: makeState(), ackGifts: [] });
    assert.equal(sync.status, 200);
    assert.equal(sync.json.appliedGifts.length, 1);
    assert.equal(sync.json.appliedGifts[0].id, giftId);
    assert.equal(sync.json.appliedGifts[0].kind, 'makeupCard');
    assert.equal(sync.json.appliedGifts[0].amount, 2);

    // 客户端把补签卡加入本地存档并回执
    const stateWithCards = makeState({
      checkin: { streak: 2, lastDay: '2026-12-20', makeupCards: 2, total: 2 },
      seenGifts: [giftId],
    });
    sync = await req(s.base, 'POST', '/api/player/sync', { id, token, state: stateWithCards, ackGifts: [giftId] });
    assert.equal(sync.status, 200);
    assert.equal(sync.json.appliedGifts.length, 0);

    overview = await req(s.base, 'GET', '/api/admin/overview', undefined, auth);
    assert.equal(overview.json.players[0].makeupCards, 2);
    assert.equal(overview.json.players[0].pendingMakeupCards, 0);
    assert.equal(overview.json.players[0].streak, 2);
    assert.ok(overview.json.gifts[0].appliedAt > 0);

    // 发送原石礼物时不会把补签卡数量算成原石
    const pg = await req(s.base, 'POST', '/api/admin/gift', { playerId: id, amount: 160, reason: '测试' }, auth);
    assert.equal(pg.status, 200);
    assert.equal(pg.json.gift.kind, 'primogems');
    sync = await req(s.base, 'POST', '/api/player/sync', { id, token, state: stateWithCards, ackGifts: [giftId] });
    assert.equal(sync.status, 200);
    assert.equal(sync.json.appliedGifts.length, 1);
    assert.equal(sync.json.appliedGifts[0].kind, 'primogems');
    assert.equal(sync.json.appliedGifts[0].amount, 160);

    // 持久化检查
    s.store.flush();
    const dbJson = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'db.json'), 'utf8'));
    assert.equal(dbJson.players[id].state.checkin.makeupCards, 2);
    assert.ok(dbJson.gifts.some((g) => g.kind === 'makeupCard' && g.amount === 2));
    assert.ok(dbJson.gifts.some((g) => g.kind === 'primogems' && g.amount === 160));
  } finally {
    await s.stop();
  }
});

test('命座合成配置、星愿币余额与兑换记录同步/兑现', async () => {
  const s = await startServer();
  try {
    const cfg = await req(s.base, 'GET', '/api/config');
    assert.deepEqual(cfg.json.config.gacha.synthesis, { copiesRequired: 6, fullMultiplier: 10 });
    const auth = await adminLogin(s.base);

    let res = await req(s.base, 'PUT', '/api/admin/synthesis', { copiesRequired: 4, fullMultiplier: 8 }, auth);
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.synthesis, { copiesRequired: 4, fullMultiplier: 8 });
    assert.equal(res.json.configRev, 2);

    const pub = await req(s.base, 'GET', '/api/config');
    assert.deepEqual(pub.json.config.gacha.synthesis, { copiesRequired: 4, fullMultiplier: 8 });

    const invalid = [
      { copiesRequired: 1, fullMultiplier: 10 },
      { copiesRequired: 101, fullMultiplier: 10 },
      { copiesRequired: 6, fullMultiplier: 0 },
      { copiesRequired: 6, fullMultiplier: 1001 },
      { copiesRequired: 1.5, fullMultiplier: 10 },
      { copiesRequired: 6, fullMultiplier: 2.5 },
      { copiesRequired: 'abc', fullMultiplier: 10 },
    ];
    for (const body of invalid) {
      res = await req(s.base, 'PUT', '/api/admin/synthesis', body, auth);
      assert.equal(res.status, 400, JSON.stringify(body));
    }
    res = await req(s.base, 'PUT', '/api/admin/synthesis', { copiesRequired: 4, fullMultiplier: 8 });
    assert.equal(res.status, 401);

    // 玩家存档带星愿币与一条待兑现兑换记录
    const state = makeState({
      wishCoins: 60000,
      wishRedemptions: [
        { id: 'wc_1', at: 111, amount: 10000, note: '小零食', status: 'pending', fulfilledAt: null },
      ],
    });
    const reg = await req(s.base, 'POST', '/api/player/register', { name: '小星', state });
    assert.equal(reg.status, 200);
    const { id, token } = reg.json;

    let overview = await req(s.base, 'GET', '/api/admin/overview', undefined, auth);
    assert.equal(overview.json.players[0].wishCoins, 60000);
    assert.equal(overview.json.players[0].wishRedemptions.length, 1);
    assert.equal(overview.json.players[0].wishRedemptions[0].status, 'pending');
    assert.equal(overview.json.players[0].wishRedemptions[0].note, '小零食');

    // 运维端标记已兑现
    res = await req(s.base, 'POST', '/api/admin/redemption-fulfill', { playerId: id, redemptionId: 'wc_1' }, auth);
    assert.equal(res.status, 200);
    assert.equal(res.json.redemption.status, 'fulfilled');
    assert.ok(res.json.redemption.fulfilledAt > 0);
    res = await req(s.base, 'POST', '/api/admin/redemption-fulfill', { playerId: id, redemptionId: 'nope' }, auth);
    assert.equal(res.status, 404);

    // 玩家用旧缓存（pending）再次同步时，服务器保留已兑现状态
    const stale = makeState({
      wishCoins: 50000,
      wishRedemptions: [
        { id: 'wc_1', at: 111, amount: 10000, note: '小零食', status: 'pending', fulfilledAt: null },
      ],
    });
    const sync = await req(s.base, 'POST', '/api/player/sync', { id, token, state: stale, ackGifts: [] });
    assert.equal(sync.status, 200);
    overview = await req(s.base, 'GET', '/api/admin/overview', undefined, auth);
    assert.equal(overview.json.players[0].wishCoins, 50000);
    assert.equal(overview.json.players[0].wishRedemptions[0].status, 'fulfilled');
    assert.ok(overview.json.players[0].wishRedemptions[0].fulfilledAt > 0);

    // 配置持久化
    s.store.flush();
    const dbJson = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'db.json'), 'utf8'));
    assert.deepEqual(dbJson.config.gacha.synthesis, { copiesRequired: 4, fullMultiplier: 8 });
  } finally {
    await s.stop();
  }
});

test('默认密码常量存在（供 README 文档引用）', () => {
  assert.equal(typeof DEFAULT_ADMIN_PASSWORD, 'string');
  assert.ok(DEFAULT_ADMIN_PASSWORD.length >= 6);
});
