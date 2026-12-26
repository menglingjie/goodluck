/* ============================================================
 * 星愿物语 · 运维端脚本（家长后台）
 * ============================================================ */
(function () {
  'use strict';

  var Api = window.Api;

  var overview = null;
  var config = null;
  var configRev = 0;
  var currentTab = 'players';
  var cardFilter = 'all';
  var refreshTimer = null;
  var editingCard = null; // { isNew, originalId }

  var ELEMENTS = ['火', '水', '风', '雷', '草', '冰', '岩'];
  var ELEMENT_KEYS = { '火': 'fire', '水': 'water', '风': 'wind', '雷': 'thunder', '草': 'grass', '冰': 'ice', '岩': 'rock' };

  /* ---------------- 工具 ---------------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function fmt(n) { try { return Number(n || 0).toLocaleString('zh-CN'); } catch (e) { return String(n || 0); } }
  function starsText(n) { var s = ''; for (var i = 0; i < n; i++) s += '★'; return s; }
  function elementKey(el) { return ELEMENT_KEYS[el] || 'rock'; }
  function fmtDateTime(ts) {
    var d = new Date(ts);
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function relTime(ts) {
    if (!ts) return '未知';
    var diff = Date.now() - ts;
    if (diff < 0) return '刚刚';
    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
    if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
    if (diff < 7 * 86400000) return Math.floor(diff / 86400000) + ' 天前';
    return fmtDateTime(ts);
  }

  function adminToast(msg, type, duration) {
    var root = document.getElementById('admin-toast-root');
    if (!root) return;
    var el = document.createElement('div');
    el.className = 'a-toast ' + (type || 'info');
    el.textContent = msg;
    root.appendChild(el);
    while (root.children.length > 3) root.removeChild(root.firstChild);
    setTimeout(function () {
      el.classList.add('out');
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 300);
    }, duration || 2600);
  }

  /* ---------------- 登录 / 退出 ---------------- */
  function showLogin(message) {
    stopRefresh();
    document.getElementById('admin-view').classList.add('hidden');
    document.getElementById('login-view').classList.remove('hidden');
    closeAdminModal();
    var err = document.getElementById('login-error');
    if (err) err.textContent = message || '';
    var input = document.getElementById('login-password');
    if (input) {
      input.value = '';
      setTimeout(function () { try { input.focus(); } catch (e) { /* ignore */ } }, 80);
    }
  }

  function doLogin() {
    var input = document.getElementById('login-password');
    var btn = document.getElementById('login-btn');
    var pwd = input ? input.value : '';
    var errEl = document.getElementById('login-error');
    if (!pwd) { if (errEl) errEl.textContent = '请输入运维密码'; return; }
    if (btn) { btn.disabled = true; btn.textContent = '登录中…'; }
    if (errEl) errEl.textContent = '';
    Api.adminLogin(pwd).then(function () {
      if (input) input.value = '';
      return enterAdmin();
    }).catch(function (e) {
      if (errEl) errEl.textContent = (e && e.message) || '登录失败';
    }).then(function () {
      if (btn) { btn.disabled = false; btn.textContent = '登 录'; }
    });
  }

  function enterAdmin() {
    document.getElementById('login-view').classList.add('hidden');
    document.getElementById('admin-view').classList.remove('hidden');
    return loadConfig().then(function () {
      return loadOverview();
    }).then(function () {
      startRefresh();
    });
  }

  function startRefresh() {
    stopRefresh();
    refreshTimer = setInterval(function () {
      if (document.visibilityState !== 'visible') return;
      if (currentTab === 'players') {
        loadOverview().catch(function () { /* ignore */ });
      }
    }, 4000);
  }
  function stopRefresh() {
    if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
  }

  /* ---------------- 数据加载 ---------------- */
  function loadConfig() {
    return Api.adminFetch('/config').then(function (data) {
      config = data.config;
      configRev = data.rev;
    });
  }

  function loadOverview() {
    return Api.adminFetch('/overview').then(function (data) {
      overview = data;
      if (currentTab === 'players') {
        var active = document.activeElement;
        var typing = active && active.closest && active.closest('#panel-players') && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA');
        if (!typing) renderPlayers();
      }
    });
  }

  /* ---------------- 标签切换 ---------------- */
  function switchAdminTab(tab) {
    currentTab = tab;
    $$('#admin-tabs button').forEach(function (b) {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    ['players', 'cards', 'banner', 'config'].forEach(function (name) {
      document.getElementById('panel-' + name).classList.toggle('hidden', name !== tab);
    });
    if (tab === 'players') {
      if (overview) renderPlayers();
      else showPanelLoading('players');
      loadOverview().catch(showError);
    } else if (tab === 'cards') {
      showPanelLoading('cards');
      loadConfig().then(renderCards).catch(showError);
    } else if (tab === 'banner') {
      showPanelLoading('banner');
      loadConfig().then(renderBanner).catch(showError);
    } else if (tab === 'config') {
      showPanelLoading('config');
      loadConfig().then(renderConfig).catch(showError);
    }
  }

  function showPanelLoading(panel) {
    var el = document.getElementById('panel-' + panel);
    if (el) el.innerHTML = '<div class="a-card"><div class="empty">加载中…</div></div>';
  }
  function showError(e) {
    adminToast((e && e.message) || '加载失败', 'error');
  }

  /* ---------------- 玩家与赠送 ---------------- */
  function renderPlayers() {
    var el = document.getElementById('panel-players');
    if (!el) return;
    if (!overview) { el.innerHTML = '<div class="a-card"><div class="empty">加载中…</div></div>'; return; }
    var s = overview.stats || {};
    var players = overview.players || [];
    var gifts = overview.gifts || [];

    var playerHtml = players.length ? players.map(playerRowHtml).join('')
      : '<div class="empty">还没有玩家。让小朋友先在游戏里完成新手引导，玩家就会出现在这里。</div>';

    var giftHtml = gifts.length ? '<div class="gift-log">' + gifts.map(giftRowHtml).join('') + '</div>'
      : '<div class="empty">还没有赠送记录</div>';

    var redemptionItems = [];
    players.forEach(function (p) {
      (p.wishRedemptions || []).forEach(function (r) {
        if (r && r.id) redemptionItems.push({ p: p, r: r });
      });
    });
    redemptionItems.sort(function (a, b) { return (b.r.at || 0) - (a.r.at || 0); });
    var redemptionHtml = redemptionItems.length
      ? '<div class="gift-log">' + redemptionItems.slice(0, 50).map(function (item) {
          return redemptionRowHtml(item.p, item.r);
        }).join('') + '</div>'
      : '<div class="empty">还没有小朋友使用星愿币，兑换记录会显示在这里</div>';

    el.innerHTML =
      '<div class="stat-row">' +
        '<div class="a-stat"><span>玩家数量</span><b>' + fmt(s.playerCount) + '</b></div>' +
        '<div class="a-stat"><span>累计祈愿</span><b>' + fmt(s.totalPulls) + '</b></div>' +
        '<div class="a-stat"><span>卡牌数量</span><b>' + fmt(s.cardCount) + '</b></div>' +
        '<div class="a-stat"><span>待领取礼物</span><b>' + fmt(s.pendingGiftCount) + '</b></div>' +
      '</div>' +
      '<div class="a-card">' +
        '<div class="a-card-head"><h2>玩家列表</h2><span class="a-muted">每 4 秒自动刷新 · 赠送后玩家下次同步自动到账</span></div>' +
        playerHtml +
      '</div>' +
      '<div class="a-card">' +
        '<div class="a-card-head"><h2>星愿币兑换记录</h2><span class="a-muted">小朋友使用星愿币后在这里显示；线下给完奖励记得点「已兑现」</span></div>' +
        redemptionHtml +
      '</div>' +
      '<div class="a-card">' +
        '<div class="a-card-head"><h2>赠送记录</h2><span class="a-muted">最近 ' + gifts.length + ' 条</span></div>' +
        giftHtml +
      '</div>';
  }

  function taskConfirmHtml(p) {
    var tasks = (overview && overview.todayTasks) || [];
    var ts = p.taskStatus || {};
    var done = ts.done || [];
    var confirmed = ts.confirmed || [];
    var dayLabel = overview && overview.taskDay ? overview.taskDay.slice(5) : '';
    var items = tasks.length ? tasks.map(function (t) {
      var isDone = done.indexOf(t.id) !== -1;
      var isConfirmed = confirmed.indexOf(t.id) !== -1;
      var actionHtml;
      if (isDone) {
        actionHtml = '<span class="gift-status ok">已领取</span>';
      } else if (isConfirmed) {
        actionHtml = '<span class="gift-status ok">已确认 · 待领取</span>' +
          '<button type="button" class="a-btn small" data-task-confirm="0" data-player-id="' + esc(p.id) + '" data-task-id="' + esc(t.id) + '">取消确认</button>';
      } else {
        actionHtml = '<button type="button" class="a-btn small gold" data-task-confirm="1" data-player-id="' + esc(p.id) + '" data-task-id="' + esc(t.id) + '">确认完成</button>';
      }
      return '<div class="task-check-row' + (isDone ? ' done' : '') + '">' +
        '<span class="task-check-icon">' + esc(t.icon || '⭐') + '</span>' +
        '<span class="task-check-main"><b>' + esc(t.name) + '</b>' + (t.desc ? '<small>' + esc(t.desc) + '</small>' : '') + '</span>' +
        '<span class="task-check-reward">+' + fmt(t.reward) + ' 原石</span>' +
        '<span class="task-check-actions">' + actionHtml + '</span>' +
      '</div>';
    }).join('') : '<div class="empty small">今天没有可确认的任务</div>';
    return '<div class="task-confirm-box">' +
      '<div class="task-confirm-head">' +
        '<span>📋 今日任务确认' + (dayLabel ? '（' + esc(dayLabel) + '）' : '') + '</span>' +
        '<small class="a-muted">每项任务需单独确认；确认后孩子才能领取对应奖励</small>' +
      '</div>' +
      '<div class="task-confirm-list">' + items + '</div>' +
    '</div>';
  }

  function playerRowHtml(p) {
    return '<div class="player-row" data-player-id="' + esc(p.id) + '">' +
      '<div class="player-avatar">' + esc((p.name || '?').charAt(0)) + '</div>' +
      '<div class="player-info">' +
        '<div class="player-name">' + esc(p.name) + ' <span class="a-muted">ID ' + esc(p.id) + '</span></div>' +
        '<div class="player-meta">' +
          '<span>原石 <b>' + fmt(p.primogems) + '</b>' + (p.pendingGift ? '<em class="tag-wait">含待领取 +' + fmt(p.pendingGift) + '</em>' : '') + '</span>' +
          '<span>星愿币 <b>' + fmt(p.wishCoins) + '</b></span>' +
          '<span>连签 <b>' + fmt(p.streak) + '</b> 天</span>' +
          '<span>补签卡 <b>' + fmt(p.makeupCards) + '</b> 张' + (p.pendingMakeupCards ? '<em class="tag-wait">含待领取 +' + fmt(p.pendingMakeupCards) + '</em>' : '') + '</span>' +
          '<span>累计祈愿 ' + fmt(p.totalPulls) + '</span>' +
          '<span>图鉴 ' + fmt(p.owned) + '</span>' +
          '<span>最近活跃 ' + relTime(p.lastSeenAt) + '</span>' +
        '</div>' +
      '</div>' +
      taskConfirmHtml(p) +
      '<div class="gift-form">' +
        '<div class="quick-amounts">' +
          '<button type="button" class="a-chip" data-quick="160">+160</button>' +
          '<button type="button" class="a-chip" data-quick="320">+320</button>' +
          '<button type="button" class="a-chip" data-quick="800">+800</button>' +
          '<button type="button" class="a-chip" data-quick="1600">+1600</button>' +
        '</div>' +
        '<input type="number" class="a-input gift-amount" min="1" max="1000000" step="1" value="160" aria-label="赠送原石数量">' +
        '<input type="text" class="a-input gift-reason" maxlength="60" placeholder="原因（选填，如：生日礼物）" aria-label="赠送原因">' +
        '<button type="button" class="a-btn gold" data-gift-btn>赠送原石</button>' +
      '</div>' +
      '<div class="gift-form makeup-form">' +
        '<span class="makeup-label">🎫 补签卡</span>' +
        '<input type="number" class="a-input makeup-count" min="1" max="1000" step="1" value="1" aria-label="赠送补签卡数量">' +
        '<input type="text" class="a-input makeup-reason" maxlength="60" placeholder="补签卡赠送原因（选填，如：补签奖励）" aria-label="赠送补签卡原因">' +
        '<button type="button" class="a-btn" data-makeup-btn>赠送补签卡</button>' +
      '</div>' +
    '</div>';
  }

  function redemptionRowHtml(p, r) {
    var done = r.status === 'fulfilled';
    return '<div class="gift-row">' +
      '<span class="gift-time">' + fmtDateTime(r.at) + '</span>' +
      '<span class="gift-player">' + esc(p.name) + '</span>' +
      '<b class="gift-amount">-' + fmt(r.amount) + ' 星愿币</b>' +
      '<span class="gift-reason">' + esc(r.note || '—') + '</span>' +
      (done
        ? '<span class="gift-status ok">已兑现</span>'
        : '<button type="button" class="a-btn small" data-fulfill-redemption="' + esc(r.id) + '" data-player-id="' + esc(p.id) + '">已兑现</button>') +
    '</div>';
  }

  function submitFulfillRedemption(playerId, redemptionId, btn) {
    if (btn) { btn.disabled = true; btn.textContent = '处理中…'; }
    Api.adminFetch('/redemption-fulfill', {
      method: 'POST',
      body: { playerId: playerId, redemptionId: redemptionId },
    }).then(function () {
      adminToast('已标记为线下兑现', 'success');
      return loadOverview().then(renderPlayers);
    }).catch(function (e) {
      adminToast((e && e.message) || '操作失败', 'error');
      if (btn) { btn.disabled = false; btn.textContent = '已兑现'; }
    });
  }

  function giftRowHtml(g) {
    var isMakeup = g.kind === 'makeupCard';
    return '<div class="gift-row">' +
      '<span class="gift-time">' + fmtDateTime(g.at) + '</span>' +
      '<span class="gift-player">' + esc(g.playerName) + '</span>' +
      '<b class="gift-amount' + (isMakeup ? ' makeup' : '') + '">+' + fmt(g.amount) + (isMakeup ? ' 张补签卡' : ' 原石') + '</b>' +
      '<span class="gift-reason">' + esc(g.reason || '—') + '</span>' +
      '<span class="gift-status ' + (g.appliedAt ? 'ok' : 'wait') + '">' + (g.appliedAt ? '已到账' : '待领取') + '</span>' +
    '</div>';
  }

  function submitGift(row, btn) {
    var playerId = row.dataset.playerId;
    var amountEl = row.querySelector('.gift-amount');
    var reasonEl = row.querySelector('.gift-reason');
    var amount = Math.floor(Number(amountEl && amountEl.value));
    if (!Number.isFinite(amount) || amount < 1 || amount > 1000000) {
      adminToast('请输入 1 ~ 1000000 之间的整数', 'error');
      return;
    }
    var reason = reasonEl ? reasonEl.value.trim() : '';
    var oldText = btn.textContent;
    btn.disabled = true;
    btn.textContent = '赠送中…';
    Api.adminFetch('/gift', { method: 'POST', body: { playerId: playerId, amount: amount, reason: reason } }).then(function (res) {
      adminToast('已赠送 +' + fmt(amount) + ' 原石给「' + ((res.player && res.player.name) || '玩家') + '」，下次同步自动到账', 'success', 3200);
      return loadOverview().then(renderPlayers);
    }).catch(function (e) {
      adminToast((e && e.message) || '赠送失败', 'error');
      btn.disabled = false;
      btn.textContent = oldText;
    });
  }

  function submitTaskConfirm(btn) {
    var playerId = btn.dataset.playerId;
    var taskId = btn.dataset.taskId;
    var confirmed = btn.dataset.taskConfirm === '1';
    var oldText = btn.textContent;
    btn.disabled = true;
    btn.textContent = '处理中…';
    Api.adminFetch('/task-confirm', {
      method: 'POST',
      body: { playerId: playerId, taskId: taskId, confirmed: confirmed },
    }).then(function () {
      adminToast(confirmed ? '已确认该任务完成，孩子端同步后即可领取奖励' : '已取消该任务的确认', 'success', 3000);
      return loadOverview().then(renderPlayers);
    }).catch(function (e) {
      adminToast((e && e.message) || '操作失败', 'error');
      btn.disabled = false;
      btn.textContent = oldText;
    });
  }

  function submitMakeupGift(row, btn) {
    var playerId = row.dataset.playerId;
    var countEl = row.querySelector('.makeup-count');
    var reasonEl = row.querySelector('.makeup-reason');
    var count = Number(countEl ? countEl.value.trim() : '');
    if (!Number.isInteger(count) || count < 1 || count > 1000) {
      adminToast('补签卡数量需为 1 ~ 1000 之间的整数', 'error');
      return;
    }
    var reason = reasonEl ? reasonEl.value.trim() : '';
    var oldText = btn.textContent;
    btn.disabled = true;
    btn.textContent = '赠送中…';
    Api.adminFetch('/makeup-card', { method: 'POST', body: { playerId: playerId, count: count, reason: reason } }).then(function (res) {
      adminToast('已赠送 ' + fmt(count) + ' 张补签卡给「' + ((res.player && res.player.name) || '玩家') + '」，下次同步自动到账', 'success', 3200);
      return loadOverview().then(renderPlayers);
    }).catch(function (e) {
      adminToast((e && e.message) || '赠送失败', 'error');
      btn.disabled = false;
      btn.textContent = oldText;
    });
  }

  /* ---------------- 卡牌管理 ---------------- */
  function renderCards() {
    var el = document.getElementById('panel-cards');
    if (!el) return;
    if (!config) { el.innerHTML = '<div class="a-card"><div class="empty">加载中…</div></div>'; return; }
    var banner = config.banner || {};
    var upFive = banner.featuredFive || [];
    var upFour = banner.featuredFour || [];
    var cards = (config.cards || []).filter(function (c) {
      return cardFilter === 'all' || String(c.rarity) === cardFilter;
    });
    var grid = cards.map(function (c) { return cardAdminTileHtml(c, upFive, upFour); }).join('');
    el.innerHTML =
      '<div class="a-card">' +
        '<div class="a-card-head">' +
          '<h2>卡牌管理 <span class="a-muted">共 ' + (config.cards || []).length + ' 张 · 当前显示 ' + cards.length + ' 张</span></h2>' +
          '<div class="head-actions">' +
            '<select id="card-filter" class="a-input small" aria-label="按稀有度筛选">' +
              '<option value="all"' + (cardFilter === 'all' ? ' selected' : '') + '>全部稀有度</option>' +
              '<option value="5"' + (cardFilter === '5' ? ' selected' : '') + '>5★</option>' +
              '<option value="4"' + (cardFilter === '4' ? ' selected' : '') + '>4★</option>' +
              '<option value="3"' + (cardFilter === '3' ? ' selected' : '') + '>3★</option>' +
            '</select>' +
            '<button class="a-btn gold" type="button" id="new-card-btn">＋ 新建卡牌</button>' +
          '</div>' +
        '</div>' +
        '<div class="card-admin-grid">' + (grid || '<div class="empty">这个稀有度下暂无卡牌</div>') + '</div>' +
        '<p class="a-muted small" style="margin:12px 2px 0">提示：设置卡池 UP 请到「卡池设置」；修改卡牌稀有度或删除卡牌时，UP 列表会自动清理。</p>' +
      '</div>';
  }

  function cardAdminTileHtml(c, upFive, upFour) {
    var isUp = upFive.indexOf(c.id) !== -1 || upFour.indexOf(c.id) !== -1;
    var img = c.image
      ? '<img src="' + esc(c.image) + '" alt="" loading="lazy" onerror="this.remove()"><span class="a-tile-emoji">' + esc(c.emoji || '✨') + '</span>'
      : '<span class="a-tile-emoji">' + esc(c.emoji || '✨') + '</span>';
    var rewardText = c.rarity >= 4
      ? ' · 星愿 +' + fmt(c.wishReward == null ? defaultWishReward(c.rarity) : c.wishReward) + ' 原石 / +' + fmt(c.wishCoins == null ? defaultWishCoins(c.rarity) : c.wishCoins) + ' 星愿币'
      : ' · 3★ 不可发动技能';
    return '<div class="a-card-tile">' +
      '<div class="a-tile-art r' + c.rarity + ' el-' + elementKey(c.element) + '">' + img + '</div>' +
      '<div class="a-tile-info">' +
        '<b>' + esc(c.name) + ' <span style="color:var(--gold);font-weight:400;font-size:11px">' + starsText(c.rarity) + '</span></b>' +
        '<small>' + esc(c.id) + ' · ' + esc(c.element) + ' · ' + esc(c.type || '') + '</small>' +
        '<small class="a-muted">' + (isUp ? '✦ 当前 UP' : '常驻卡池') + rewardText + '</small>' +
      '</div>' +
      '<div class="a-tile-actions">' +
        '<button class="a-btn small" type="button" data-edit-card="' + esc(c.id) + '">编辑</button>' +
        '<button class="a-btn small danger" type="button" data-delete-card="' + esc(c.id) + '">删除</button>' +
      '</div>' +
    '</div>';
  }

  function defaultWishReward(rarity) {
    return rarity === 5 ? 160 : rarity === 4 ? 80 : 0;
  }

  function defaultWishCoins(rarity) {
    return rarity === 5 ? 30000 : rarity === 4 ? 3000 : 0;
  }

  function openCardEditor(card, isNew) {
    editingCard = { isNew: !!isNew, originalId: card ? card.id : '' };
    var c = card || {
      id: '', name: '', title: '', rarity: 5, element: '冰', type: '角色',
      emoji: '✨', image: '', quote: '', skill: '', skillDesc: '', wish: '', wishReward: 160, wishCoins: 30000,
    };
    var wishReward = c.rarity < 4 ? 0 : (c.wishReward == null || c.wishReward === '' ? defaultWishReward(c.rarity) : c.wishReward);
    var wishCoins = c.rarity < 4 ? 0 : (c.wishCoins == null || c.wishCoins === '' ? defaultWishCoins(c.rarity) : c.wishCoins);
    var rarityOpts = [5, 4, 3].map(function (n) {
      return '<option value="' + n + '"' + (c.rarity === n ? ' selected' : '') + '>' + n + '★</option>';
    }).join('');
    var elementOpts = ELEMENTS.map(function (e) {
      return '<option value="' + e + '"' + (c.element === e ? ' selected' : '') + '>' + e + '</option>';
    }).join('');

    var root = document.getElementById('admin-modal-root');
    root.innerHTML =
      '<div class="a-modal-backdrop" id="a-modal-backdrop">' +
        '<div class="a-modal" role="dialog" aria-modal="true">' +
          '<button class="a-modal-close" type="button" data-close-admin-modal aria-label="关闭">✕</button>' +
          '<h2>' + (isNew ? '新建卡牌' : '编辑卡牌 · ' + esc(c.name)) + '</h2>' +
          '<div class="card-edit-layout">' +
            '<div class="card-edit-preview">' +
              '<div class="a-tile-art r5 el-ice" id="cf-preview"></div>' +
              '<label class="a-btn small" for="cf-file">📷 上传卡面</label>' +
              '<input id="cf-file" type="file" accept="image/*" class="hidden-input">' +
              '<button type="button" class="a-btn small ghost" id="cf-clear-img">清除图片</button>' +
              '<p class="a-muted small">上传后自动裁剪为 600×800 并保存；图片为空时用 emoji 当卡面。</p>' +
            '</div>' +
            '<div class="card-edit-form">' +
              '<div class="form-grid">' +
                '<label>卡牌 ID<input class="a-input" id="cf-id" maxlength="30" value="' + esc(c.id) + '" placeholder="英文/数字，如 my_card"' + (isNew ? '' : ' disabled') + '></label>' +
                '<label>名称<input class="a-input" id="cf-name" maxlength="24" value="' + esc(c.name) + '"></label>' +
                '<label>称号<input class="a-input" id="cf-title" maxlength="30" value="' + esc(c.title || '') + '"></label>' +
                '<label>稀有度<select class="a-input" id="cf-rarity">' + rarityOpts + '</select></label>' +
                '<label>元素<select class="a-input" id="cf-element">' + elementOpts + '</select></label>' +
                '<label>类型<input class="a-input" id="cf-type" maxlength="8" value="' + esc(c.type || '') + '" placeholder="角色 / 家人 / 伙伴 / 小物"></label>' +
                '<label>默认 emoji<input class="a-input" id="cf-emoji" maxlength="8" value="' + esc(c.emoji || '') + '" placeholder="✨"></label>' +
                '<label class="span2">图片地址<input class="a-input" id="cf-image" maxlength="300" value="' + esc(c.image || '') + '" placeholder="留空使用 emoji；或 /uploads/xxx.jpg / images/xxx.svg"></label>' +
                '<label class="span2">台词<textarea class="a-input" id="cf-quote" rows="2" maxlength="120">' + esc(c.quote || '') + '</textarea></label>' +
                '<label>技能名<input class="a-input" id="cf-skill" maxlength="30" value="' + esc(c.skill || '') + '"></label>' +
                '<label>技能描述<input class="a-input" id="cf-skillDesc" maxlength="180" value="' + esc(c.skillDesc || '') + '"></label>' +
                '<label class="span2">技能星愿（发动技能时实现，留空则沿用技能描述）<textarea class="a-input" id="cf-wish" rows="2" maxlength="120">' + esc(c.wish || '') + '</textarea></label>' +
                '<label>星愿奖励（原石，仅 4★ / 5★ 可发动，普通发动每张副本一次）<input class="a-input" id="cf-wishReward" type="number" min="0" max="100000" step="1" value="' + esc(wishReward) + '"></label>' +
                '<label>奖励星愿币（普通发动获得，满命发动按配置倍率相乘）<input class="a-input" id="cf-wishCoins" type="number" min="0" max="1000000" step="1" value="' + esc(wishCoins) + '"></label>' +
              '</div>' +
              '<div class="a-modal-actions">' +
                '<button class="a-btn ghost" type="button" data-close-admin-modal>取消</button>' +
                '<button class="a-btn gold" type="button" id="cf-save">' + (isNew ? '创建卡牌' : '保存修改') + '</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';
    updateCardPreview();
  }

  function closeAdminModal() {
    var root = document.getElementById('admin-modal-root');
    if (root) root.innerHTML = '';
    editingCard = null;
  }

  function updateCardPreview() {
    var preview = document.getElementById('cf-preview');
    var rarityEl = document.getElementById('cf-rarity');
    var elementEl = document.getElementById('cf-element');
    if (!preview || !rarityEl || !elementEl) return;
    var emojiEl = document.getElementById('cf-emoji');
    var imageEl = document.getElementById('cf-image');
    var emoji = (emojiEl && emojiEl.value.trim()) || '✨';
    var img = imageEl ? imageEl.value.trim() : '';
    preview.className = 'a-tile-art r' + rarityEl.value + ' el-' + elementKey(elementEl.value);
    if (img) {
      preview.innerHTML = '<img src="' + esc(img) + '" alt="" onerror="this.remove()"><span class="a-tile-emoji">' + esc(emoji) + '</span>';
    } else {
      preview.innerHTML = '<span class="a-tile-emoji">' + esc(emoji) + '</span>';
    }
  }

  function uploadCardImage(file) {
    if (!file) return;
    if (file.type && file.type.indexOf('image/') !== 0) {
      adminToast('请选择一张图片文件', 'error');
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      var img = new Image();
      img.onload = function () {
        try {
          var W = 600, H = 800;
          var canvas = document.createElement('canvas');
          canvas.width = W; canvas.height = H;
          var ctx = canvas.getContext('2d');
          var scale = Math.max(W / img.width, H / img.height);
          var sw = W / scale;
          var sh = H / scale;
          var sx = (img.width - sw) / 2;
          var sy = (img.height - sh) / 2;
          ctx.fillStyle = '#0f1738';
          ctx.fillRect(0, 0, W, H);
          ctx.drawImage(img, sx, sy, sw, sh, 0, 0, W, H);
          var dataUrl = canvas.toDataURL('image/jpeg', 0.84);
          adminToast('正在上传卡面…');
          Api.adminFetch('/upload', { method: 'POST', body: { dataUrl: dataUrl } }).then(function (res) {
            var imageEl = document.getElementById('cf-image');
            if (imageEl) {
              imageEl.value = res.url;
              updateCardPreview();
            }
            adminToast('卡面已上传', 'success');
          }).catch(function (e) {
            adminToast((e && e.message) || '上传失败', 'error');
          });
        } catch (e) {
          adminToast('图片处理失败，换一张试试', 'error');
        }
      };
      img.onerror = function () { adminToast('无法读取这张图片', 'error'); };
      img.src = reader.result;
    };
    reader.onerror = function () { adminToast('读取图片失败', 'error'); };
    reader.readAsDataURL(file);
  }

  function saveCard() {
    if (!editingCard) return;
    function val(id) {
      var el = document.getElementById(id);
      return el ? el.value.trim() : '';
    }
    var isNew = editingCard.isNew;
    var rarity = Number(val('cf-rarity'));
    var wishRewardRaw = val('cf-wishReward');
    var wishReward = wishRewardRaw === '' ? defaultWishReward(rarity) : Number(wishRewardRaw);
    if (!Number.isInteger(wishReward) || wishReward < 0 || wishReward > 100000) {
      adminToast('星愿奖励需为 0~100000 的整数原石', 'error');
      return;
    }
    var wishCoinsRaw = val('cf-wishCoins');
    var wishCoins = wishCoinsRaw === '' ? defaultWishCoins(rarity) : Number(wishCoinsRaw);
    if (!Number.isInteger(wishCoins) || wishCoins < 0 || wishCoins > 1000000) {
      adminToast('奖励星愿币需为 0~1000000 的整数', 'error');
      return;
    }
    if (rarity < 4) { wishReward = 0; wishCoins = 0; }
    var card = {
      id: isNew ? val('cf-id') : editingCard.originalId,
      name: val('cf-name'),
      title: val('cf-title'),
      rarity: rarity,
      element: val('cf-element'),
      type: val('cf-type') || '角色',
      emoji: val('cf-emoji') || '✨',
      image: val('cf-image'),
      quote: val('cf-quote'),
      skill: val('cf-skill'),
      skillDesc: val('cf-skillDesc'),
      wish: val('cf-wish'),
      wishReward: wishReward,
      wishCoins: wishCoins,
    };
    if (!card.name) { adminToast('请填写卡牌名称', 'error'); return; }
    if (isNew && !/^[a-zA-Z0-9_-]{2,30}$/.test(card.id)) {
      adminToast('卡牌 ID 只能包含字母、数字、下划线、短横线，长度 2~30', 'error');
      return;
    }
    var btn = document.getElementById('cf-save');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    var req = isNew
      ? Api.adminFetch('/cards', { method: 'POST', body: card })
      : Api.adminFetch('/cards/' + encodeURIComponent(card.id), { method: 'PUT', body: card });
    req.then(function () {
      closeAdminModal();
      adminToast(isNew ? '卡牌已创建' : '卡牌已保存', 'success');
      return loadConfig().then(renderCards);
    }).catch(function (e) {
      adminToast((e && e.message) || '保存失败', 'error');
      if (btn) { btn.disabled = false; btn.textContent = isNew ? '创建卡牌' : '保存修改'; }
    });
  }

  function deleteCard(id) {
    var card = null;
    ((config && config.cards) || []).forEach(function (c) { if (c.id === id) card = c; });
    if (!card) return;
    if (!window.confirm('确定删除卡牌「' + card.name + '」(' + id + ') 吗？\n删除后它会从卡池与图鉴中移除，同时从 UP 列表自动清理。')) return;
    Api.adminFetch('/cards/' + encodeURIComponent(id), { method: 'DELETE' }).then(function () {
      adminToast('已删除卡牌：' + card.name, 'success');
      return loadConfig().then(renderCards);
    }).catch(function (e) {
      adminToast((e && e.message) || '删除失败', 'error');
    });
  }

  /* ---------------- 卡池设置 ---------------- */
  function upItemHtml(c, selected) {
    var checked = selected.indexOf(c.id) !== -1;
    return '<label class="up-item' + (checked ? ' checked' : '') + '">' +
      '<input type="checkbox" data-up-' + c.rarity + ' value="' + esc(c.id) + '"' + (checked ? ' checked' : '') + '>' +
      '<span><b>' + esc(c.name) + '</b> <span style="color:var(--gold);font-size:10px">' + starsText(c.rarity) + '</span>' +
      '<small>' + esc(c.id) + ' · ' + esc(c.element) + ' · ' + esc(c.type || '') + '</small></span>' +
    '</label>';
  }

  function renderBanner() {
    var el = document.getElementById('panel-banner');
    if (!el) return;
    if (!config) { el.innerHTML = '<div class="a-card"><div class="empty">加载中…</div></div>'; return; }
    var b = config.banner || {};
    var fives = (config.cards || []).filter(function (c) { return c.rarity === 5; });
    var fours = (config.cards || []).filter(function (c) { return c.rarity === 4; });
    var upFive = b.featuredFive || [];
    var upFour = b.featuredFour || [];

    el.innerHTML =
      '<div class="a-card">' +
        '<div class="a-card-head"><h2>当期卡池设置</h2><span class="a-muted">保存后玩家端约 5 秒内自动刷新</span></div>' +
        '<div class="form-grid banner-form">' +
          '<label>卡池名称<input class="a-input" id="bf-name" maxlength="20" value="' + esc(b.name || '') + '" placeholder="冬日星霜"></label>' +
          '<label>角标<input class="a-input" id="bf-tag" maxlength="12" value="' + esc(b.tag || '') + '" placeholder="限定祈愿"></label>' +
          '<label class="span2">副标题<input class="a-input" id="bf-subtitle" maxlength="40" value="' + esc(b.subtitle || '') + '" placeholder="例如：5★ 霜华 概率 UP（留空则自动生成）"></label>' +
        '</div>' +
        '<h3>UP 5★ 角色 <span class="a-muted">至少选 1 张；按卡牌列表顺序取第一张作为祈愿页立绘展示</span></h3>' +
        '<div class="up-grid">' + (fives.map(function (c) { return upItemHtml(c, upFive); }).join('') || '<div class="empty">还没有 5★ 卡牌，请先去「卡牌管理」创建</div>') + '</div>' +
        '<h3>UP 4★ 卡牌 <span class="a-muted">可多选；不选则不会出现 UP 4★</span></h3>' +
        '<div class="up-grid">' + (fours.map(function (c) { return upItemHtml(c, upFour); }).join('') || '<div class="empty">还没有 4★ 卡牌</div>') + '</div>' +
        '<div class="a-modal-actions"><button class="a-btn gold" type="button" id="banner-save">保存卡池设置</button></div>' +
      '</div>';
  }

  function saveBanner() {
    var nameEl = document.getElementById('bf-name');
    var tagEl = document.getElementById('bf-tag');
    var subEl = document.getElementById('bf-subtitle');
    var name = nameEl ? nameEl.value.trim() : '';
    if (!name) { adminToast('请填写卡池名称', 'error'); return; }
    var featuredFive = $$('#panel-banner input[data-up-5]:checked').map(function (el) { return el.value; });
    var featuredFour = $$('#panel-banner input[data-up-4]:checked').map(function (el) { return el.value; });
    if (!featuredFive.length) { adminToast('请至少选择一张 UP 5★', 'error'); return; }
    var banner = {
      id: (config.banner && config.banner.id) || 'banner',
      name: name,
      tag: (tagEl && tagEl.value.trim()) || '限定祈愿',
      subtitle: (subEl && subEl.value.trim()) || '',
      featuredFive: featuredFive,
      featuredFour: featuredFour,
    };
    var btn = document.getElementById('banner-save');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    Api.adminFetch('/banner', { method: 'PUT', body: banner }).then(function () {
      adminToast('卡池设置已保存，玩家端稍后自动刷新', 'success');
      return loadConfig().then(renderBanner);
    }).catch(function (e) {
      adminToast((e && e.message) || '保存失败', 'error');
      if (btn) { btn.disabled = false; btn.textContent = '保存卡池设置'; }
    });
  }

  /* ---------------- 任务与活动（JSON 编辑） ---------------- */
  function renderConfig() {
    var el = document.getElementById('panel-config');
    if (!el) return;
    if (!config) { el.innerHTML = '<div class="a-card"><div class="empty">加载中…</div></div>'; return; }
    var ci = config.checkin || {};
    var ciEnabled = ci.enabled !== false;
    var ciInitial = ci.initialReward == null ? 160 : ci.initialReward;
    var ciMax = ci.maxReward == null ? 1600 : ci.maxReward;
    var ciRamp = ci.rampDays == null ? 10 : ci.rampDays;
    var syn = (config.gacha && config.gacha.synthesis) || {};
    var synCopies = syn.copiesRequired == null ? 6 : syn.copiesRequired;
    var synMult = syn.fullMultiplier == null ? 10 : syn.fullMultiplier;
    el.innerHTML =
      '<div class="a-card">' +
        '<div class="a-card-head"><h2>命座合成设置</h2><span class="a-muted">6 张同卡合成 1 张满命卡；满命发动技能奖励 = 基础奖励 × 倍率</span></div>' +
        '<div class="form-grid checkin-form">' +
          '<label>合成所需副本数<input class="a-input" id="syn-copies" type="number" min="2" max="100" step="1" value="' + esc(synCopies) + '"></label>' +
          '<label>满命倍率（×）<input class="a-input" id="syn-mult" type="number" min="1" max="1000" step="1" value="' + esc(synMult) + '"></label>' +
        '</div>' +
        '<p class="a-muted small" style="margin:0 0 12px;line-height:1.8">' +
          '• 普通发动技能消耗 1 张当前副本，获得「奖励原石 + 奖励星愿币」。<br>' +
          '• 当前副本集满后可合成「满命卡」，发动满命卡时原石与星愿币奖励均按此倍率相乘。<br>' +
          '• 例：6 张分别普通发动 = 6 倍基础奖励；满命发动 = 配置倍率 × 基础奖励，默认为 10 倍。' +
        '</p>' +
        '<div class="a-modal-actions"><button class="a-btn gold" type="button" id="synthesis-save">保存命座合成设置</button></div>' +
      '</div>' +
      '<div class="a-card">' +
        '<div class="a-card-head"><h2>连签奖励设置</h2><span class="a-muted">初始奖励、最高奖励、爬坡天数都可修改 · 每天按指数增长 · 保存后玩家端约 5 秒内自动刷新</span></div>' +
        '<div class="form-grid checkin-form">' +
          '<label>初始签到奖励（原石）<input class="a-input" id="ci-initial" type="number" min="0" max="100000" step="1" value="' + esc(ciInitial) + '"></label>' +
          '<label>最高单日奖励（原石）<input class="a-input" id="ci-max" type="number" min="0" max="100000" step="1" value="' + esc(ciMax) + '"></label>' +
          '<label>爬坡天数（天）<input class="a-input" id="ci-ramp" type="number" min="1" max="1000" step="1" value="' + esc(ciRamp) + '"></label>' +
          '<label class="checkin-enable-label"><span>连签奖励开关</span><span class="checkin-checkbox-row"><input type="checkbox" id="ci-enabled"' + (ciEnabled ? ' checked' : '') + '> 开启连签奖励</span></label>' +
        '</div>' +
        '<p class="a-muted small" style="margin:0 0 12px;line-height:1.8">' +
          '• 第 1 天签到领取「初始签到奖励」，之后每天按指数增长（每日倍率 = (最高奖励 ÷ 初始奖励) ^ (1 ÷ (爬坡天数 - 1))），到「爬坡天数」当天达到「最高单日奖励」，之后保持不变。<br>' +
          '• 连签中断后，玩家可用补签卡补签漏签天数并继续连签；没有补签就直接签到，会从初始奖励重新开始计算。<br>' +
          '• 开启后，每日委托 JSON 里的 <code>checkin</code> 任务会自动隐藏，避免重复签到；关闭后若任务列表里还有它则恢复显示。' +
        '</p>' +
        '<div class="a-modal-actions"><button class="a-btn gold" type="button" id="checkin-save">保存连签设置</button></div>' +
      '</div>' +
      '<div class="a-card">' +
        '<div class="a-card-head"><h2>每日委托任务</h2><span class="a-muted">JSON 数组；字段：id、name、desc、icon、reward（原石）、weekdays（可选，星期 0=周日…6=周六）</span></div>' +
        '<textarea id="tasks-editor" class="a-textarea" rows="16" spellcheck="false">' + esc(JSON.stringify(config.tasks || [], null, 2)) + '</textarea>' +
        '<div class="a-modal-actions"><button class="a-btn gold" type="button" id="tasks-save">保存任务</button></div>' +
      '</div>' +
      '<div class="a-card">' +
        '<div class="a-card-head"><h2>限时活动</h2><span class="a-muted">JSON 数组；type = login 限时签到 / weekendBonus 周末双倍</span></div>' +
        '<textarea id="events-editor" class="a-textarea" rows="20" spellcheck="false">' + esc(JSON.stringify(config.events || [], null, 2)) + '</textarea>' +
        '<div class="a-modal-actions"><button class="a-btn gold" type="button" id="events-save">保存活动</button></div>' +
      '</div>' +
      '<div class="a-card">' +
        '<div class="a-card-head"><h2>格式说明</h2></div>' +
        '<p class="a-muted small" style="margin:0;line-height:1.9">' +
          '• 连签奖励：初始签到奖励、最高单日奖励均为非负整数原石，爬坡天数为 1~1000 的整数；奖励每天按指数递增，到达爬坡天数当天封顶；不填补签卡时中断会从初始奖励重新开始。<br>' +
          '• 任务：<code>reward</code> 为整数原石；<code>icon</code> 可填 emoji（如 📖）；<code>weekdays</code> 可选，填星期数组（0=周日，1=周一 … 6=周六），如周一到周五填 <code>[1,2,3,4,5]</code>、仅周六填 <code>[6]</code>，不填或空数组表示每天有效。<br>' +
          '• 签到活动：<code>start</code> / <code>end</code> 为 ISO 时间，如 <code>2026-12-24T04:00:00+08:00</code>；<code>rewards</code> 为每日奖励数组，每天可领取一项（按顺序）并送 160 等原石。<br>' +
          '• 周末双倍：<code>weekendDays</code> 填星期（0=周日，6=周六），<code>active: true</code> 开启。<br>' +
          '• 保存后玩家端约 5 秒内自动刷新，任务/活动修改即时生效。' +
        '</p>' +
      '</div>';
  }

  function saveSynthesis() {
    var copiesEl = document.getElementById('syn-copies');
    var multEl = document.getElementById('syn-mult');
    var copiesRequired = Number(copiesEl ? copiesEl.value.trim() : '');
    var fullMultiplier = Number(multEl ? multEl.value.trim() : '');
    if (!Number.isInteger(copiesRequired) || copiesRequired < 2 || copiesRequired > 100) {
      adminToast('合成所需副本数需为 2~100 的整数', 'error');
      return;
    }
    if (!Number.isInteger(fullMultiplier) || fullMultiplier < 1 || fullMultiplier > 1000) {
      adminToast('满命倍率需为 1~1000 的整数', 'error');
      return;
    }
    var btn = document.getElementById('synthesis-save');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    Api.adminFetch('/synthesis', {
      method: 'PUT',
      body: { copiesRequired: copiesRequired, fullMultiplier: fullMultiplier },
    }).then(function () {
      adminToast('命座合成设置已保存，玩家端稍后自动刷新', 'success');
      return loadConfig().then(renderConfig);
    }).catch(function (e) {
      adminToast((e && e.message) || '保存失败', 'error');
      if (btn) { btn.disabled = false; btn.textContent = '保存命座合成设置'; }
    });
  }

  function saveCheckin() {
    function numVal(id) {
      var input = document.getElementById(id);
      if (!input || input.value.trim() === '') return NaN;
      return Number(input.value.trim());
    }
    var initialReward = numVal('ci-initial');
    var maxReward = numVal('ci-max');
    var rampDays = numVal('ci-ramp');
    if (!Number.isInteger(initialReward) || initialReward < 0 || initialReward > 100000) {
      adminToast('初始签到奖励需为 0~100000 的整数原石', 'error');
      return;
    }
    if (!Number.isInteger(maxReward) || maxReward < 0 || maxReward > 100000) {
      adminToast('最高单日奖励需为 0~100000 的整数原石', 'error');
      return;
    }
    if (maxReward < initialReward) {
      adminToast('最高单日奖励不能低于初始签到奖励', 'error');
      return;
    }
    if (!Number.isInteger(rampDays) || rampDays < 1 || rampDays > 1000) {
      adminToast('爬坡天数需为 1~1000 的整数', 'error');
      return;
    }
    var enabledEl = document.getElementById('ci-enabled');
    var btn = document.getElementById('checkin-save');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    Api.adminFetch('/checkin', {
      method: 'PUT',
      body: { enabled: !!(enabledEl && enabledEl.checked), initialReward: initialReward, maxReward: maxReward, rampDays: rampDays },
    }).then(function () {
      adminToast('连签奖励设置已保存，玩家端稍后自动刷新', 'success');
      return loadConfig().then(renderConfig);
    }).catch(function (e) {
      adminToast((e && e.message) || '保存失败', 'error');
      if (btn) { btn.disabled = false; btn.textContent = '保存连签设置'; }
    });
  }

  function saveTasks() {
    var editor = document.getElementById('tasks-editor');
    var parsed;
    try { parsed = JSON.parse(editor.value); } catch (e) { adminToast('任务 JSON 格式错误：' + e.message, 'error'); return; }
    var btn = document.getElementById('tasks-save');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    Api.adminFetch('/tasks', { method: 'PUT', body: { tasks: parsed } }).then(function (res) {
      adminToast('任务已保存，共 ' + res.tasks.length + ' 个', 'success');
      return loadConfig().then(renderConfig);
    }).catch(function (e) {
      adminToast((e && e.message) || '保存失败', 'error');
      if (btn) { btn.disabled = false; btn.textContent = '保存任务'; }
    });
  }

  function saveEvents() {
    var editor = document.getElementById('events-editor');
    var parsed;
    try { parsed = JSON.parse(editor.value); } catch (e) { adminToast('活动 JSON 格式错误：' + e.message, 'error'); return; }
    var btn = document.getElementById('events-save');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    Api.adminFetch('/events', { method: 'PUT', body: { events: parsed } }).then(function (res) {
      adminToast('活动已保存，共 ' + res.events.length + ' 个', 'success');
      return loadConfig().then(renderConfig);
    }).catch(function (e) {
      adminToast((e && e.message) || '保存失败', 'error');
      if (btn) { btn.disabled = false; btn.textContent = '保存活动'; }
    });
  }

  /* ---------------- 事件绑定 ---------------- */
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;

    if (t.id === 'a-modal-backdrop') {
      if (e.target === t) closeAdminModal();
      return;
    }
    if (t.closest('[data-close-admin-modal]')) {
      closeAdminModal();
      return;
    }

    if (t.closest('#login-btn')) { doLogin(); return; }

    if (t.closest('#logout-btn')) {
      Api.adminSetToken('');
      showLogin('');
      return;
    }

    var tabBtn = t.closest('#admin-tabs button');
    if (tabBtn) {
      switchAdminTab(tabBtn.dataset.tab);
      return;
    }

    if (t.closest('#new-card-btn')) { openCardEditor(null, true); return; }

    var editBtn = t.closest('[data-edit-card]');
    if (editBtn) {
      var id = editBtn.dataset.editCard;
      var card = null;
      ((config && config.cards) || []).forEach(function (c) { if (c.id === id) card = c; });
      if (card) openCardEditor(card, false);
      return;
    }

    var delBtn = t.closest('[data-delete-card]');
    if (delBtn) { deleteCard(delBtn.dataset.deleteCard); return; }

    if (t.closest('#cf-clear-img')) {
      var imgEl = document.getElementById('cf-image');
      if (imgEl) { imgEl.value = ''; updateCardPreview(); }
      return;
    }
    if (t.closest('#cf-save')) { saveCard(); return; }
    if (t.closest('#banner-save')) { saveBanner(); return; }
    if (t.closest('#synthesis-save')) { saveSynthesis(); return; }
    if (t.closest('#checkin-save')) { saveCheckin(); return; }
    if (t.closest('#tasks-save')) { saveTasks(); return; }
    if (t.closest('#events-save')) { saveEvents(); return; }

    var taskConfirmBtn = t.closest('[data-task-confirm]');
    if (taskConfirmBtn) {
      submitTaskConfirm(taskConfirmBtn);
      return;
    }

    var fulfillBtn = t.closest('[data-fulfill-redemption]');
    if (fulfillBtn) {
      submitFulfillRedemption(fulfillBtn.dataset.playerId, fulfillBtn.dataset.fulfillRedemption, fulfillBtn);
      return;
    }

    var quick = t.closest('[data-quick]');
    if (quick) {
      var form = quick.closest('.gift-form');
      var amountInput = form ? form.querySelector('.gift-amount') : null;
      if (amountInput) amountInput.value = quick.dataset.quick;
      return;
    }

    var giftBtn = t.closest('[data-gift-btn]');
    if (giftBtn) {
      var row = giftBtn.closest('.player-row');
      if (row) submitGift(row, giftBtn);
      return;
    }

    var makeupBtn = t.closest('[data-makeup-btn]');
    if (makeupBtn) {
      var makeupRow = makeupBtn.closest('.player-row');
      if (makeupRow) submitMakeupGift(makeupRow, makeupBtn);
      return;
    }
  });

  document.addEventListener('change', function (e) {
    var t = e.target;
    if (!t) return;

    if (t.id === 'card-filter') {
      cardFilter = t.value;
      renderCards();
      return;
    }

    if (t.id === 'cf-file') {
      uploadCardImage(t.files && t.files[0]);
      t.value = '';
      return;
    }

    if (t.id && t.id.indexOf('cf-') === 0) {
      if (t.closest('.up-item')) {
        var label = t.closest('.up-item');
        if (label) label.classList.toggle('checked', !!t.checked);
      }
      updateCardPreview();
      return;
    }

    if (t.closest('#panel-banner') && t.type === 'checkbox') {
      var upLabel = t.closest('.up-item');
      if (upLabel) upLabel.classList.toggle('checked', !!t.checked);
    }
  });

  document.addEventListener('input', function (e) {
    var t = e.target;
    if (!t || !t.id) return;
    if (t.id.indexOf('cf-') === 0 && t.type !== 'file') updateCardPreview();
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { closeAdminModal(); return; }
    if (e.key !== 'Enter' || !e.target) return;
    if (e.target.id === 'login-password') { e.preventDefault(); doLogin(); }
  });

  window.addEventListener('admin-unauthorized', function () {
    var adminView = document.getElementById('admin-view');
    if (adminView && !adminView.classList.contains('hidden')) {
      showLogin('登录已过期，请重新登录');
    }
  });

  /* ---------------- 启动 ---------------- */
  function boot() {
    if (!Api || typeof Api.adminLogin !== 'function') {
      showLogin('接口脚本未加载');
      return;
    }
    if (Api.adminToken()) {
      enterAdmin().catch(function (e) {
        if (e && e.status === 401) {
          showLogin('登录已过期，请重新登录');
        } else {
          adminToast((e && e.message) || '无法连接服务器', 'error');
          showLogin('');
        }
      });
    } else {
      showLogin('');
    }
  }

  boot();
})();
