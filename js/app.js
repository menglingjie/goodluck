/* ============================================================
 * 星愿物语 · 主程序（界面与交互）
 * ============================================================ */
(function () {
  'use strict';

  var G = window.Gacha;
  var S = window.Store;
  var Api = window.Api;
  var DATA = window.GAME_DATA;

  var state = null;
  var currentTab = 'wish';
  var currentFilter = 'all';
  var pullOverlay = null;
  var pullMeteor = null;
  var pullTimer = null;
  var skillOverlay = null;
  var skillCtl = null;
  var skillRevealTimer = null;
  var audioCtx = null;
  var noiseBuffer = null;
  var lastEventSig = '';
  var syncBusy = false;
  var syncAgain = false;
  var syncLoopStarted = false;
  var prevCurrency = { primogems: null, starlight: null, wishCoins: null };

  var ELEMENT_KEYS = { '火': 'fire', '水': 'water', '风': 'wind', '雷': 'thunder', '草': 'grass', '冰': 'ice', '岩': 'rock' };
  var REDUCE_MOTION = false;
  try { REDUCE_MOTION = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { /* ignore */ }

  /* ============================================================
   * 基础工具
   * ============================================================ */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function formatNum(n) { try { return Number(n || 0).toLocaleString('zh-CN'); } catch (e) { return String(n || 0); } }
  function elementKey(el) { return ELEMENT_KEYS[el] || 'rock'; }
  function starsText(rarity) { var s = ''; for (var i = 0; i < rarity; i++) s += '★'; return s; }
  function findCard(id) {
    for (var i = 0; i < (DATA.cards || []).length; i++) if (DATA.cards[i].id === id) return DATA.cards[i];
    return null;
  }
  function featuredFiveCard() {
    var banner = DATA.banner || {};
    return findCard((banner.featuredFive || [])[0]) || (DATA.cards || []).filter(function (c) { return c.rarity === 5; })[0] || (DATA.cards || [])[0] || null;
  }
  function fmtDateTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function formatDuration(ms) {
    if (ms <= 0) return '00:00:00';
    var total = Math.floor(ms / 1000);
    var d = Math.floor(total / 86400);
    var h = Math.floor((total % 86400) / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    return (d > 0 ? d + '天 ' : '') + pad2(h) + ':' + pad2(m) + ':' + pad2(s);
  }
  function getCardArt(card) {
    var custom = S.getArt(card.id);
    if (custom) return { type: 'img', src: custom, custom: true };
    if (card.image) return { type: 'img', src: card.image, custom: false };
    return { type: 'emoji', emoji: card.emoji || '✨', custom: false };
  }

  /* ============================================================
   * 音效（Web Audio 合成，无需音频文件）
   * ============================================================ */
  function getAudioCtx() {
    if (!state || !state.settings.sound) return null;
    try {
      if (!audioCtx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        audioCtx = new AC();
      }
      if (audioCtx.state === 'suspended') audioCtx.resume();
      return audioCtx;
    } catch (e) { return null; }
  }
  function tone(freq, start, dur, type, vol) {
    var ctx = getAudioCtx();
    if (!ctx) return;
    try {
      var t0 = ctx.currentTime + start;
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(vol || 0.04, t0 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.03);
    } catch (e) { /* ignore */ }
  }
  function getNoiseBuffer(ctx) {
    if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) return noiseBuffer;
    var len = Math.floor(ctx.sampleRate * 1.2);
    var buf = ctx.createBuffer(1, len, ctx.sampleRate);
    var data = buf.getChannelData(0);
    for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    noiseBuffer = buf;
    return buf;
  }
  function glide(f0, f1, start, dur, type, vol) {
    var ctx = getAudioCtx();
    if (!ctx) return;
    try {
      var t0 = ctx.currentTime + start;
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(Math.max(20, f0), t0);
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(vol || 0.04, t0 + Math.min(0.08, dur * 0.25));
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.03);
    } catch (e) { /* ignore */ }
  }
  function noiseSweep(start, dur, vol, f0, f1, q, type) {
    var ctx = getAudioCtx();
    if (!ctx) return;
    try {
      var t0 = ctx.currentTime + start;
      var src = ctx.createBufferSource();
      src.buffer = getNoiseBuffer(ctx);
      src.loop = true;
      var filt = ctx.createBiquadFilter();
      filt.type = type || 'bandpass';
      filt.Q.value = q || 1;
      filt.frequency.setValueAtTime(Math.max(20, f0), t0);
      filt.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);
      var gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(vol, t0 + Math.min(0.1, dur * 0.3));
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(filt);
      filt.connect(gain);
      gain.connect(ctx.destination);
      src.start(t0);
      src.stop(t0 + dur + 0.05);
    } catch (e) { /* ignore */ }
  }
  function sfx(name, opt) {
    if (!state || !state.settings.sound) return;
    switch (name) {
      case 'click': tone(680, 0, 0.07, 'triangle', 0.025); break;
      case 'claim':
        tone(660, 0, 0.12, 'sine', 0.045);
        tone(880, 0.09, 0.18, 'sine', 0.045);
        break;
      case 'three': tone(440, 0, 0.16, 'sine', 0.04); break;
      case 'four':
        tone(523, 0, 0.16, 'triangle', 0.05);
        tone(784, 0.1, 0.24, 'triangle', 0.05);
        break;
      case 'five':
        [523, 659, 784, 1046, 1318].forEach(function (f, i) { tone(f, i * 0.07, 0.36, 'triangle', 0.055); });
        tone(1568, 0.42, 0.7, 'sine', 0.045);
        tone(2093, 0.55, 0.85, 'sine', 0.026);
        break;
      case 'charge':
        tone(220, 0, 0.95, 'sine', 0.03);
        tone(330, 0.16, 0.8, 'sine', 0.024);
        break;
      case 'wishCharge':
        glide(98, 196, 0, 0.95, 'sine', 0.045);
        glide(147, 294, 0.08, 0.88, 'triangle', 0.02);
        noiseSweep(0.05, 0.9, 0.032, 320, 2600, 1.4, 'bandpass');
        [784, 1046, 1318, 1568].forEach(function (f, i) { tone(f, 0.45 + i * 0.1, 0.24, 'sine', 0.018); });
        break;
      case 'wishWhoosh':
        noiseSweep(0, 0.95, 0.085, 520, 3600, 1.1, 'bandpass');
        noiseSweep(0.04, 0.5, 0.03, 2600, 6200, 2.2, 'bandpass');
        glide(190, 760, 0, 0.3, 'triangle', 0.03);
        break;
      case 'wishBoom':
        glide(105, 36, 0, 0.95, 'sine', 0.2);
        glide(210, 70, 0, 0.45, 'triangle', 0.06);
        noiseSweep(0, 0.6, 0.16, 2600, 140, 0.7, 'lowpass');
        noiseSweep(0.02, 0.65, 0.035, 5200, 9000, 0.9, 'highpass');
        break;
      case 'skillCharge':
        glide(140, 380, 0, 0.85, 'sine', 0.04);
        glide(210, 520, 0.05, 0.8, 'triangle', 0.02);
        noiseSweep(0.05, 0.78, 0.025, 280, 2400, 1.6, 'bandpass');
        [659, 784, 988, 1175].forEach(function (f, i) { tone(f, 0.36 + i * 0.09, 0.22, 'sine', 0.018); });
        break;
      case 'skillBurst':
        glide(110, 38, 0, 0.95, 'sine', 0.2);
        glide(230, 74, 0, 0.42, 'triangle', 0.055);
        noiseSweep(0, 0.55, 0.14, 2800, 160, 0.7, 'lowpass');
        noiseSweep(0.02, 0.6, 0.03, 5400, 9000, 0.9, 'highpass');
        (opt >= 5 ? [523, 659, 784, 1046, 1318, 1568] : [440, 554, 659, 880]).forEach(function (f, i) {
          tone(f, 0.05 + i * 0.06, opt >= 5 ? 0.42 : 0.36, 'triangle', opt >= 5 ? 0.05 : 0.045);
        });
        break;
      case 'deny':
        tone(220, 0, 0.11, 'square', 0.022);
        tone(165, 0.1, 0.16, 'square', 0.022);
        break;
    }
  }

  /* ============================================================
   * 提示与弹窗
   * ============================================================ */
  function toast(msg, type, duration) {
    var root = $('#toast-root');
    if (!root) return;
    var el = document.createElement('div');
    el.className = 'toast ' + (type || 'info');
    el.textContent = msg;
    root.appendChild(el);
    while (root.children.length > 3) root.removeChild(root.firstChild);
    setTimeout(function () {
      el.classList.add('out');
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 320);
    }, duration || 2400);
  }

  function openModal(html, opts) {
    opts = opts || {};
    var root = $('#modal-root');
    var backdropCls = opts.locked ? 'modal-backdrop locked' : 'modal-backdrop';
    var backdropAttr = opts.locked ? '' : ' data-action="close-modal"';
    root.innerHTML = '<div class="' + backdropCls + '"' + backdropAttr + '>' +
      '<div class="modal' + (opts.sheet ? ' sheet' : '') + '" role="dialog" aria-modal="true">' + html + '</div></div>';
    document.body.classList.add('no-scroll');
  }
  function closeModal() {
    var root = $('#modal-root');
    if (!root || !root.innerHTML) return;
    root.innerHTML = '';
    if (!pullOverlay && !skillOverlay) document.body.classList.remove('no-scroll');
  }

  /* ============================================================
   * 星空背景
   * ============================================================ */
  function initStars() {
    var canvas = document.getElementById('stars');
    if (!canvas || !canvas.getContext) return;
    var ctx = canvas.getContext('2d');
    var w = 0, h = 0, dpr = 1, stars = [], shooting = [];
    var lastShot = 0;

    function resize() {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var count = Math.min(140, Math.max(50, Math.round((w * h) / 11000)));
      stars = [];
      for (var i = 0; i < count; i++) {
        stars.push({
          x: Math.random() * w,
          y: Math.random() * h,
          r: Math.random() * 1.35 + 0.35,
          sp: Math.random() * 0.0022 + 0.0007,
          ph: Math.random() * Math.PI * 2,
          warm: Math.random() < 0.25,
        });
      }
    }

    function spawnShooting() {
      shooting.push({
        x: Math.random() * w * 0.75,
        y: Math.random() * h * 0.35,
        vx: 5.5 + Math.random() * 3.5,
        vy: 2.2 + Math.random() * 1.4,
        life: 1,
      });
    }

    function draw(t) {
      ctx.clearRect(0, 0, w, h);
      for (var i = 0; i < stars.length; i++) {
        var s = stars[i];
        var tw = REDUCE_MOTION ? 0.7 : 0.38 + 0.62 * Math.abs(Math.sin(t * s.sp + s.ph));
        ctx.globalAlpha = tw * 0.85;
        ctx.fillStyle = s.warm ? '#ffe7ad' : '#cfe0ff';
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      if (!REDUCE_MOTION) {
        if (t - lastShot > 2400) {
          lastShot = t;
          if (Math.random() < 0.75) spawnShooting();
        }
        for (var j = shooting.length - 1; j >= 0; j--) {
          var sh = shooting[j];
          sh.x += sh.vx;
          sh.y += sh.vy;
          sh.life -= 0.016;
          if (sh.life <= 0 || sh.x > w + 60 || sh.y > h + 60) { shooting.splice(j, 1); continue; }
          var tailX = sh.x - sh.vx * 9;
          var tailY = sh.y - sh.vy * 9;
          var grad = ctx.createLinearGradient(sh.x, sh.y, tailX, tailY);
          grad.addColorStop(0, 'rgba(255,255,255,' + Math.max(0, sh.life) + ')');
          grad.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.strokeStyle = grad;
          ctx.lineWidth = 1.7;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(sh.x, sh.y);
          ctx.lineTo(tailX, tailY);
          ctx.stroke();
        }
      }
      window.requestAnimationFrame(draw);
    }

    window.addEventListener('resize', resize);
    resize();
    window.requestAnimationFrame(draw);
  }

  /* ============================================================
   * 顶部栏 / 导航 / 倒计时
   * ============================================================ */
  function bump(el) {
    if (!el) return;
    el.classList.remove('bump');
    void el.offsetWidth;
    el.classList.add('bump');
    setTimeout(function () { el.classList.remove('bump'); }, 500);
  }

  function updateHeader() {
    var gemEl = $('#primogem-count');
    var starEl = $('#starlight-count');
    var coinEl = $('#wishcoin-count');
    if (!gemEl || !starEl || !coinEl || !state) return;
    if (prevCurrency.primogems !== null && prevCurrency.primogems !== state.primogems) bump(gemEl.parentNode);
    if (prevCurrency.starlight !== null && prevCurrency.starlight !== state.starlight) bump(starEl.parentNode);
    if (prevCurrency.wishCoins !== null && prevCurrency.wishCoins !== state.wishCoins) bump(coinEl.parentNode);
    prevCurrency.primogems = state.primogems;
    prevCurrency.starlight = state.starlight;
    prevCurrency.wishCoins = state.wishCoins;
    gemEl.textContent = formatNum(state.primogems);
    starEl.textContent = formatNum(state.starlight);
    coinEl.textContent = formatNum(state.wishCoins);
  }

  function renderNav() {
    $$('.tab').forEach(function (btn) {
      btn.classList.toggle('active', btn.dataset.tab === currentTab);
    });
  }

  function flashTab(tab) {
    var btn = $('.tab[data-tab="' + tab + '"]');
    if (!btn) return;
    btn.classList.remove('attention');
    void btn.offsetWidth;
    btn.classList.add('attention');
    setTimeout(function () { btn.classList.remove('attention'); }, 1600);
  }

  function updateCountdowns() {
    var now = Date.now();
    $$('[data-until]').forEach(function (el) {
      var until = Number(el.dataset.until);
      if (!until) return;
      var ms = until - now;
      el.textContent = ms > 0 ? formatDuration(ms) : (el.dataset.done || '已结束');
    });
    var resetHour = DATA.gacha.resetHour;
    var resetAt = S.nextResetTime(now, resetHour);
    $$('[data-reset]').forEach(function (el) {
      el.textContent = formatDuration(resetAt - now);
    });
  }

  function eventSig(now) {
    var t = now == null ? Date.now() : now;
    return (DATA.events || []).map(function (e) { return e.id + ':' + S.eventStatus(e, t); }).join('|');
  }

  /* ============================================================
   * 祈愿页
   * ============================================================ */
  function viewWish() {
    var g = DATA.gacha;
    var banner = DATA.banner || {};
    var featured = featuredFiveCard() || {};
    var art = getCardArt(featured);
    var ek = elementKey(featured.element);
    var cost1 = g.costPerPull;
    var cost10 = cost1 * 10;
    var pity = state.pity;
    var fiveLeft = Math.max(0, g.five.hardPity - pity.five);
    var fourLeft = Math.max(0, g.four.hardPity - pity.four);
    var featuredName = featured.name || 'UP';
    var subtitle = banner.subtitle || ('5★ ' + featuredName + ' 概率 UP');
    var bigImg = art.type === 'img'
      ? '<img class="banner-art" src="' + esc(art.src) + '" alt="' + esc(featuredName) + '" onerror="this.remove()">'
      : '';
    var newbie = state.totalPulls === 0 && g.firstPullFeaturedFive;
    var fivePct = Math.min(100, (pity.five / g.five.hardPity) * 100);
    var fourPct = Math.min(100, (pity.four / g.four.hardPity) * 100);
    var exchangeHint = state.starlight > 0 ? '兑换 +' + state.starlight * g.starlightToPrimogems : '兑换原石';

    return '' +
      '<section class="banner el-' + ek + '">' +
        '<span class="banner-spark b1">✦</span><span class="banner-spark b2">✦</span><span class="banner-spark b3">✦</span>' +
        '<div class="banner-art-wrap">' +
          '<span class="banner-fallback">' + esc(featured.emoji || '✦') + '</span>' +
          bigImg +
        '</div>' +
        '<div class="banner-shade"></div>' +
        '<div class="banner-info">' +
          '<div class="banner-top">' +
            '<span class="banner-tag">' + esc(banner.tag || '限定祈愿') + '</span>' +
            '<h1 class="banner-name">' + esc(banner.name || '星海祈愿') + '</h1>' +
            '<div class="banner-sub">' + esc(subtitle) + '</div>' +
          '</div>' +
          '<div class="banner-char">' +
            '<span class="stars r5">' + starsText(5) + '</span>' +
            '<b>' + esc(featuredName) + '</b>' +
            '<small>' + esc(featured.title || '') + '</small>' +
          '</div>' +
        '</div>' +
      '</section>' +
      (newbie ? '<div class="newbie-tip">✨ 新手祝福：第一次祈愿必得 5★「' + esc(featuredName) + '」！</div>' : '') +
      '<div class="pull-buttons">' +
        '<button class="btn-pull" type="button" data-action="pull" data-count="1">' +
          '<b>祈愿 1 次</b><small><svg class="ico tiny"><use href="#i-gem"/></svg> ×' + cost1 + '</small>' +
        '</button>' +
        '<button class="btn-pull primary" type="button" data-action="pull" data-count="10">' +
          '<b>祈愿 10 次</b><small><svg class="ico tiny"><use href="#i-gem"/></svg> ×' + cost10 + '</small>' +
        '</button>' +
      '</div>' +
      '<section class="panel pity-panel">' +
        '<div class="panel-head"><h3>祈愿进度</h3><button class="link-btn" type="button" data-action="rates">概率公示 ›</button></div>' +
        '<div class="pity-grid">' +
          '<div class="pity-box">' +
            '<div class="pity-top"><span class="rarity-mark r5">5★</span><span>已累计 <b>' + pity.five + '</b> 抽 · 还差 <b>' + fiveLeft + '</b> 抽保底</span></div>' +
            '<div class="bar gold"><i style="width:' + fivePct + '%"></i></div>' +
            '<div class="pity-note">' + (pity.guaranteeFive
              ? '大保底：下次 5★ 必为「' + esc(featuredName) + '」'
              : '小保底：下次 5★ 有 50% 概率为「' + esc(featuredName) + '」') + '</div>' +
          '</div>' +
          '<div class="pity-box">' +
            '<div class="pity-top"><span class="rarity-mark r4">4★</span><span>已累计 <b>' + pity.four + '</b> 抽 · 还差 <b>' + fourLeft + '</b> 抽保底</span></div>' +
            '<div class="bar purple"><i style="width:' + fourPct + '%"></i></div>' +
            '<div class="pity-note">' + (pity.guaranteeFour ? '大保底：下次 4★ 必为 UP 卡牌' : '每 10 抽必出 4★ 或以上卡牌') + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="pity-foot">' +
          '<div class="starlight-row">' +
            '<span>星辉 <b>' + state.starlight + '</b></span>' +
            '<button class="btn tiny" type="button" data-action="exchange"' + (state.starlight > 0 ? '' : ' disabled') + '>' + exchangeHint + '</button>' +
          '</div>' +
          '<button class="link-btn" type="button" data-action="history">祈愿记录 ›</button>' +
        '</div>' +
      '</section>';
  }

  /* ============================================================
   * 图鉴页
   * ============================================================ */
  function cardTileHtml(card) {
    var info = state.collection[card.id];
    var owned = S.isCardOwned(state, card.id);
    var ek = elementKey(card.element);
    if (!owned) {
      return '<button class="gcard locked r' + card.rarity + '" type="button" data-action="card" data-id="' + esc(card.id) + '">' +
        '<div class="gcard-art el-' + ek + '">' +
          '<span class="art-fallback">' + esc(card.emoji || '✨') + '</span>' +
          '<span class="lock-mark">🔒</span>' +
          '<span class="gcard-stars">' + starsText(card.rarity) + '</span>' +
        '</div>' +
        '<div class="gcard-name">？？？</div>' +
      '</button>';
    }
    var art = getCardArt(card);
    var img = art.type === 'img'
      ? '<img src="' + esc(art.src) + '" alt="' + esc(card.name) + '" loading="lazy" onerror="this.remove()">'
      : '';
    var count = S.copyCount(state, card.id);
    var fullCards = S.fullCardCount(state, card.id);
    var canSkill = S.canActivateSkill(card);
    var need = S.synthesisConfig(DATA).copiesRequired;
    var canSynth = canSkill && count >= need;
    var used = canSkill ? S.skillUsedCount(state, card.id) : 0;
    var badge = '';
    if (fullCards > 0) badge = '<span class="gcard-wish-done full" title="满命卡待发动 ×' + fullCards + '">满</span>';
    else if (canSynth) badge = '<span class="gcard-wish-done synth" title="可合成满命卡">合</span>';
    else if (used > 0) badge = '<span class="gcard-wish-done partial" title="已发动技能 ' + used + ' 次">✦</span>';
    return '<button class="gcard owned r' + card.rarity + '" type="button" data-action="card" data-id="' + esc(card.id) + '">' +
      '<div class="gcard-art el-' + ek + '">' +
        '<span class="art-fallback">' + esc(card.emoji || '✨') + '</span>' +
        img +
        '<span class="element-dot">' + esc(card.element || '') + '</span>' +
        (count > 1 ? '<span class="gcard-count">×' + count + '</span>' : '') +
        badge +
        '<span class="gcard-stars">' + starsText(card.rarity) + '</span>' +
      '</div>' +
      '<div class="gcard-name">' + esc(card.name) + '</div>' +
    '</button>';
  }

  function viewCollection() {
    var cards = DATA.cards || [];
    var total = cards.length;
    var ownedCount = cards.filter(function (c) { return S.isCardOwned(state, c.id); }).length;
    var wishDone = 0;
    var pendingFull = 0;
    var canSynthCount = 0;
    var need = S.synthesisConfig(DATA).copiesRequired;
    cards.forEach(function (c) {
      if (!S.canActivateSkill(c)) return;
      wishDone += S.skillUsedCount(state, c.id);
      var fc = S.fullCardCount(state, c.id);
      pendingFull += fc;
      if (S.copyCount(state, c.id) >= need) canSynthCount += 1;
    });
    var wishText = '✦ 技能已发动 ' + wishDone + ' 次' +
      (pendingFull > 0 ? ' · 满命卡 ' + pendingFull : '') +
      (canSynthCount > 0 ? ' · 可合成 ' + canSynthCount : '');
    var by = { 5: [0, 0], 4: [0, 0], 3: [0, 0] };
    cards.forEach(function (c) {
      if (!by[c.rarity]) by[c.rarity] = [0, 0];
      by[c.rarity][1] += 1;
      if (S.isCardOwned(state, c.id)) by[c.rarity][0] += 1;
    });
    var filters = [
      { id: 'all', label: '全部' },
      { id: '5', label: '5★' },
      { id: '4', label: '4★' },
      { id: '3', label: '3★' },
    ];
    var filtered = cards.filter(function (c) { return currentFilter === 'all' || String(c.rarity) === currentFilter; });
    filtered = filtered.slice().sort(function (a, b) { return b.rarity - a.rarity; });
    var chips = filters.map(function (f) {
      return '<button class="chip-btn' + (currentFilter === f.id ? ' active' : '') + '" type="button" data-action="filter" data-rarity="' + f.id + '">' + f.label + '</button>';
    }).join('');
    var grid = filtered.map(cardTileHtml).join('') || '<div class="empty">这个分类下还没有卡牌</div>';
    return '' +
      '<section class="panel coll-head">' +
        '<div class="coll-title-row"><h2>星卡图鉴</h2><span>已收集 <b>' + ownedCount + '</b> / ' + total + '</span></div>' +
        '<div class="bar rainbow"><i style="width:' + (total ? (ownedCount / total) * 100 : 0) + '%"></i></div>' +
        '<div class="coll-rarities">' +
          '<span class="r5">5★ ' + by[5][0] + '/' + by[5][1] + '</span>' +
          '<span class="r4">4★ ' + by[4][0] + '/' + by[4][1] + '</span>' +
          '<span class="r3">3★ ' + by[3][0] + '/' + by[3][1] + '</span>' +
          '<span class="wish-stat">' + wishText + '</span>' +
        '</div>' +
      '</section>' +
      '<div class="chips-row">' + chips + '</div>' +
      '<div class="card-grid">' + grid + '</div>' +
      '<p class="grid-hint">💡 点开已拥有的卡片，可以更换专属卡面；4★ / 5★ 卡牌消耗副本发动技能，集满 ' + need + ' 张同卡可合成满命卡！</p>';
  }

  /* ============================================================
   * 委托页
   * ============================================================ */
  var WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  function weekdayLabel(days) {
    if (!days || !days.length) return '';
    var uniq = [];
    days.forEach(function (d) { if (uniq.indexOf(d) === -1) uniq.push(d); });
    uniq.sort(function (a, b) { return a - b; });
    if (uniq.length === 7) return '每天';
    if (uniq.length === 2 && uniq[0] === 0 && uniq[1] === 6) return '周末';
    var runs = [];
    var start = uniq[0], prev = uniq[0];
    for (var i = 1; i < uniq.length; i++) {
      if (uniq[i] === prev + 1) { prev = uniq[i]; continue; }
      runs.push([start, prev]);
      start = prev = uniq[i];
    }
    runs.push([start, prev]);
    return runs.map(function (r) {
      return r[0] === r[1] ? WEEKDAY_NAMES[r[0]] : WEEKDAY_NAMES[r[0]] + '至' + WEEKDAY_NAMES[r[1]];
    }).join('、');
  }

  function taskItemHtml(t, done, confirmed, mult) {
    var reward = t.reward * mult;
    var days = S.taskWeekdays(t);
    var daysHtml = days ? '<span class="task-days">' + esc(weekdayLabel(days)) + '</span>' : '';
    var rewardHtml = '<span class="task-reward">' + (mult > 1 ? '<s>+' + t.reward + '</s> ' : '') + '+' + reward + ' <small>原石</small></span>';
    var actionHtml;
    if (done) {
      actionHtml = '<span class="task-done">✓ 已领取</span>';
    } else if (confirmed) {
      actionHtml = '<span class="task-confirmed">✓ 家长已确认</span>' +
        '<button class="btn tiny gold" type="button" data-action="task" data-id="' + esc(t.id) + '">领取奖励</button>';
    } else {
      actionHtml = '<span class="task-wait">待家长确认</span>';
    }
    return '<div class="task-item' + (done ? ' done' : '') + '">' +
      '<div class="task-icon">' + esc(t.icon || '⭐') + '</div>' +
      '<div class="task-main">' +
        '<div class="task-name">' + esc(t.name) + daysHtml + '</div>' +
        '<div class="task-desc">' + esc(t.desc || '') + '</div>' +
      '</div>' +
      '<div class="task-side">' + rewardHtml + actionHtml +
      '</div>' +
    '</div>';
  }

  function checkinCardHtml(ci) {
    if (!ci || !ci.enabled) return '';
    var cfg = ci.config;
    var reward = ci.claimReward;
    var statusBadge = ci.checkedToday
      ? '今日已签到'
      : ci.broken
        ? '连签中断'
        : (ci.streak > 0 ? '连签 ' + ci.streak + ' 天' : '新的一天');
    var streakLine;
    if (ci.broken) {
      streakLine = '已漏签 <b>' + ci.missedDays + '</b> 天 · 上次连签 <b>' + ci.streak + '</b> 天';
    } else if (ci.checkedToday) {
      streakLine = '已连续签到 <b>' + ci.streak + '</b> 天 · 明天签到可得 <b>+' + ci.tomorrowReward + '</b> 原石';
    } else if (ci.streak > 0) {
      streakLine = '已连续签到 <b>' + ci.streak + '</b> 天 · 今天签到可得 <b>+' + reward + '</b> 原石';
    } else {
      streakLine = '今天签到可得 <b>+' + reward + '</b> 原石';
    }
    var warnHtml = '';
    var repairHtml = '';
    if (ci.broken) {
      var repairNote;
      if (ci.missedDays > 0) {
        repairNote = ci.canRepair
          ? '使用 <b>' + ci.missedDays + '</b> 张补签卡可补签漏签的 ' + ci.missedDays + ' 天，恢复连签并领取 <b>+' + ci.repairRewardsTotal + '</b> 原石；'
          : '需要 <b>' + ci.missedDays + '</b> 张补签卡才能补签（当前有 ' + ci.makeupCards + ' 张）；';
      } else {
        repairNote = '';
      }
      warnHtml = '<div class="checkin-warn">⚠️ 连签中断啦！' + repairNote +
        '直接签到会从 <b>+' + cfg.initialReward + '</b> 原石重新开始连签。</div>';
      if (ci.canRepair) {
        repairHtml = '<button class="btn soft checkin-repair" type="button" data-action="repair-checkin">🎫 使用 ' + ci.missedDays + ' 张补签卡补签</button>';
      }
    }
    var btnLabel = ci.checkedToday ? '今日已签到 ✓' : '签到领取 +' + reward + ' 原石';
    var btnClass = 'btn big checkin-btn ' + (ci.checkedToday ? 'soft' : 'gold');
    return '<section class="panel checkin-card' + (ci.broken ? ' broken' : '') + (ci.checkedToday ? ' done' : '') + '">' +
      '<div class="checkin-head">' +
        '<div><h3>✦ 每日连签奖励</h3><span class="checkin-sub">连续签到奖励每日指数递增 · ' + cfg.rampDays + ' 天达到最高单日 +' + cfg.maxReward + ' 原石</span></div>' +
        '<span class="checkin-badge">' + statusBadge + '</span>' +
      '</div>' +
      '<div class="checkin-reward-row">' +
        '<div class="checkin-reward-main"><span>今日签到奖励</span><b>+' + reward + ' <small>原石</small></b></div>' +
        '<div class="checkin-reward-meta">' +
          '<span>初始 +' + cfg.initialReward + ' · ' + cfg.rampDays + ' 天指数爬坡 · 最高 +' + cfg.maxReward + '</span>' +
          '<span>补签卡 <b>' + ci.makeupCards + '</b> 张</span>' +
        '</div>' +
      '</div>' +
      '<div class="checkin-streak-line">' + streakLine + '</div>' +
      warnHtml +
      '<div class="checkin-actions">' +
        '<button class="' + btnClass + '" type="button" data-action="checkin"' + (ci.canClaim ? '' : ' disabled') + '>' + btnLabel + '</button>' +
        repairHtml +
      '</div>' +
    '</section>';
  }

  function viewTasks(now) {
    var ci = S.checkinStatus(state, DATA, now);
    var tasks = DATA.tasks || [];
    if (ci.enabled) tasks = tasks.filter(function (t) { return t.id !== 'checkin'; });
    tasks = tasks.filter(function (t) { return S.taskActiveOnDay(t, DATA, now); });
    var mult = S.weekendMultiplier(DATA, now);
    var doneMap = state.tasks.done || {};
    var confirmMap = state.tasks.confirmed || {};
    var doneCount = tasks.filter(function (t) { return !!doneMap[t.id]; }).length;
    var confirmedCount = tasks.filter(function (t) { return !!confirmMap[t.id] && !doneMap[t.id]; }).length;
    var totalReward = tasks.reduce(function (sum, t) { return sum + t.reward * mult; }, 0);
    var name = state.name || '小旅行者';
    var h = new Date(now).getHours();
    var greet = h < 5 ? '夜深啦' : h < 11 ? '早上好' : h < 14 ? '中午好' : h < 18 ? '下午好' : '晚上好';
    var resetHour = DATA.gacha.resetHour;
    var items = tasks.map(function (t) { return taskItemHtml(t, !!doneMap[t.id], !!confirmMap[t.id], mult); }).join('');
    if (!items) items = '<div class="empty">今天没有委托任务，好好休息吧～</div>';
    var lead = Api.mode === 'remote'
      ? '完成任务后请家长在后台逐项确认，确认后就能领取原石啦～'
      : '每日任务需要连接家庭服务器，由家长在后台逐项确认后才能领取奖励。';
    return '' +
      '<section class="panel task-summary">' +
        '<div class="greet">' + greet + '，<b>' + esc(name) + '</b>！' + (mult > 1 ? '<span class="tag double">周末双倍生效中 ×2</span>' : '') + '</div>' +
        '<p class="task-lead">' + lead + '</p>' +
        '<div class="task-progress-row"><span>今日委托进度' + (confirmedCount ? ' · 已确认待领取 ' + confirmedCount + ' 项' : '') + '</span><b>' + doneCount + ' / ' + tasks.length + '</b></div>' +
        '<div class="bar gold"><i style="width:' + (tasks.length ? (doneCount / tasks.length) * 100 : 0) + '%"></i></div>' +
        '<div class="reset-row">🕓 每日 ' + pad2(resetHour) + ':00 刷新 · 距离刷新 <b data-reset>--:--:--</b></div>' +
        '<div class="task-total">今日全部完成可得 <b>' + totalReward + '</b> 原石</div>' +
      '</section>' +
      checkinCardHtml(ci) +
      '<div class="task-list">' + items + '</div>';
  }

  /* ============================================================
   * 活动页
   * ============================================================ */
  function loginEventHtml(ev, now) {
    var resetHour = DATA.gacha.resetHour;
    var status = S.eventStatus(ev, now);
    var claim = S.getEventClaim(state, ev.id);
    var rewards = ev.rewards || [];
    var today = S.dayKey(now, resetHour);
    var claimedAll = claim.nextIndex >= rewards.length;
    var claimedToday = claim.lastDay === today;
    var canClaim = status === 'active' && !claimedAll && !claimedToday;
    var total = rewards.reduce(function (s, r) { return s + (r.primogems || 0); }, 0);

    var cells = rewards.map(function (r, i) {
      var cls = '';
      if (i < claim.nextIndex) cls = 'claimed';
      else if (status === 'active' && i === claim.nextIndex) cls = claimedToday ? 'today-done' : 'next';
      return '<div class="reward-day ' + cls + '">' +
        '<span class="day-label">第' + (i + 1) + '天</span>' +
        '<span class="day-gem"><svg class="ico tiny"><use href="#i-gem"/></svg></span>' +
        '<span class="day-amount">' + (r.primogems || 0) + '</span>' +
        (i < claim.nextIndex ? '<span class="day-check">✓</span>' : '') +
      '</div>';
    }).join('');

    var statusLabel = status === 'active' ? '进行中' : status === 'upcoming' ? '即将开始' : '已结束';
    var timeHtml;
    if (status === 'upcoming') {
      timeHtml = '⏳ 距离开始还有 <b data-until="' + Date.parse(ev.start) + '">--</b>';
    } else if (status === 'active') {
      timeHtml = '⏳ 活动剩余 ' + (ev.end
        ? '<b data-until="' + Date.parse(ev.end) + '" data-done="已结束">--</b>'
        : '<b>长期开放</b>');
    } else {
      timeHtml = '活动已结束，感谢参与！';
    }

    var btnLabel, btnDisabled = !canClaim;
    if (status === 'upcoming') btnLabel = '活动还未开始';
    else if (status === 'ended') btnLabel = '活动已结束';
    else if (claimedAll) btnLabel = '已领取全部奖励 🎉';
    else if (claimedToday) btnLabel = '今日已领取，明天再来';
    else btnLabel = '领取第 ' + (claim.nextIndex + 1) + ' 天奖励 · +' + (rewards[claim.nextIndex].primogems || 0) + ' 原石';

    var range = (ev.start ? fmtDateTime(ev.start) : '') + (ev.start && ev.end ? ' ~ ' : '') + (ev.end ? fmtDateTime(ev.end) : '');

    return '<section class="panel event-card ' + status + '">' +
      '<div class="event-top"><span class="event-badge">' + esc(ev.badge || '限时活动') + '</span><span class="event-status">' + statusLabel + '</span></div>' +
      '<h2 class="event-name">' + esc(ev.name) + '</h2>' +
      '<p class="event-desc">' + esc(ev.desc || '') + '</p>' +
      '<div class="event-time">' + timeHtml + '</div>' +
      '<div class="event-rewards" style="grid-template-columns:repeat(' + rewards.length + ', minmax(0, 1fr))">' + cells + '</div>' +
      '<button class="btn primary big event-claim" type="button" data-action="claim-event" data-id="' + esc(ev.id) + '"' + (btnDisabled ? ' disabled' : '') + '>' + btnLabel + '</button>' +
      '<div class="event-foot">' + (range ? '活动时间：' + range + ' · ' : '') + '每日 ' + pad2(resetHour) + ':00 后可领取一次 · 共可得 ' + total + ' 原石</div>' +
    '</section>';
  }

  function weekendEventHtml(ev, now) {
    var days = ev.weekendDays || [0, 6];
    var weekday = S.gameWeekday(now, DATA.gacha.resetHour);
    var activeToday = days.indexOf(weekday) !== -1 && S.eventStatus(ev, now) === 'active';
    var labels = ['日', '一', '二', '三', '四', '五', '六'];
    var order = [1, 2, 3, 4, 5, 6, 0];
    var dayHtml = order.map(function (d) {
      return '<span class="weekday' + (days.indexOf(d) !== -1 ? ' on' : '') + (d === weekday ? ' today' : '') + '">周' + labels[d] + '</span>';
    }).join('');
    return '<section class="panel event-card weekend' + (activeToday ? ' active' : '') + '">' +
      '<div class="event-top"><span class="event-badge">' + esc(ev.badge || '每周活动') + '</span><span class="event-status">' + (activeToday ? '今日生效中 ×2' : '等待周末') + '</span></div>' +
      '<h2 class="event-name">' + esc(ev.name) + '</h2>' +
      '<p class="event-desc">' + esc(ev.desc || '') + '</p>' +
      '<div class="weekend-days">' + dayHtml + '</div>' +
      '<div class="event-foot">周末完成每日委托，原石奖励翻倍（每日 ' + pad2(DATA.gacha.resetHour) + ':00 刷新后生效）</div>' +
    '</section>';
  }

  function viewEvents(now) {
    var events = DATA.events || [];
    var loginEvents = events.filter(function (e) { return e.type === 'login'; });
    var bonusEvents = events.filter(function (e) { return e.type === 'weekendBonus'; });
    var parts = ['<p class="page-intro">🎁 限时免费送原石活动都在这里，记得每天来看看哦！</p>'];
    loginEvents.forEach(function (ev) { parts.push(loginEventHtml(ev, now)); });
    bonusEvents.forEach(function (ev) { parts.push(weekendEventHtml(ev, now)); });
    if (!loginEvents.length && !bonusEvents.length) {
      parts.push('<div class="panel empty">暂时没有进行中的活动，敬请期待～</div>');
    }
    return parts.join('');
  }

  /* ============================================================
   * 设置页
   * ============================================================ */
  function viewSettings() {
    var cards = DATA.cards || [];
    var owned = cards.filter(function (c) { return S.isCardOwned(state, c.id); }).length;
    var fiveCards = cards.filter(function (c) { return c.rarity === 5; });
    var fiveOwned = fiveCards.filter(function (c) { return S.isCardOwned(state, c.id); }).length;
    var remote = Api.mode === 'remote';
    var serverInfo = remote
      ? (Api.creds ? '已连接家庭服务器 · 玩家 ID：' + esc(Api.creds.id) : '已连接服务器 · 等待创建玩家')
      : '本地离线模式（未连接服务器）';
    var name = state.name || '小旅行者';
    return '' +
      '<section class="panel profile-panel">' +
        '<div class="avatar">' + esc(name.charAt(0) || '旅') + '</div>' +
        '<div class="profile-info">' +
          '<label class="field-label" for="name-input">旅行者名字</label>' +
          '<div class="name-row">' +
            '<input id="name-input" class="text-input" maxlength="12" value="' + esc(name) + '" autocomplete="off">' +
            '<button class="btn tiny" type="button" data-action="save-name">保存</button>' +
          '</div>' +
        '</div>' +
      '</section>' +

      '<div class="stat-grid">' +
        '<div class="stat"><b>' + state.totalPulls + '</b><span>累计祈愿</span></div>' +
        '<div class="stat"><b>' + owned + '/' + cards.length + '</b><span>图鉴收集</span></div>' +
        '<div class="stat"><b>' + fiveOwned + '/' + fiveCards.length + '</b><span>5★ 收集</span></div>' +
        '<div class="stat"><b>' + state.starlight + '</b><span>星辉</span></div>' +
      '</div>' +

      '<section class="panel list-panel">' +
        '<div class="setting-row">' +
          '<div><b>游戏音效</b><small>祈愿和领取奖励时的提示音</small></div>' +
          '<label class="switch"><input type="checkbox" id="sound-toggle"' + (state.settings.sound ? ' checked' : '') + '><span class="slider"></span></label>' +
        '</div>' +
        '<div class="setting-row">' +
          '<div><b>存档同步</b><small>' + serverInfo + '</small></div>' +
          '<span class="status-dot' + (remote ? ' on' : '') + '"></span>' +
        '</div>' +
      '</section>' +

      '<h3 class="section-title">存档管理</h3>' +
      '<section class="panel save-panel">' +
        '<p class="hint">进度会自动保存。换设备时可以导出存档再导入（自定义卡面也会一起导出）。</p>' +
        '<div class="btn-row">' +
          '<button class="btn soft" type="button" data-action="export">📤 导出存档</button>' +
          '<label class="btn soft" for="import-file">📥 导入存档</label>' +
          '<input id="import-file" class="visually-hidden" type="file" accept="application/json,.json">' +
        '</div>' +
        '<button class="btn danger soft" type="button" data-action="reset">🗑 重置游戏</button>' +
      '</section>' +

      '<section class="panel about-panel">' +
        '<p>✦ 本游戏是家人一起制作的小小作品，<b>没有任何付费内容</b>，所有原石都通过完成任务和活动免费获得。</p>' +
        '<p>✦ 抽卡概率公开透明，可在「祈愿」页查看概率公示。</p>' +
        '<p>✦ 家长可以在运维端管理卡牌、卡池和任务活动，也可以给小朋友赠送原石。</p>' +
        (remote ? '<a class="btn soft admin-link" href="/admin" target="_blank" rel="noopener">🛠 进入运维端（家长）</a>' : '<p class="hint">提示：在电脑上运行 <code>node server.js</code> 后，用手机/平板访问电脑的局域网地址，即可多设备同步并启用运维端。</p>') +
      '</section>' +
      '<p class="version">星愿物语 v1.0 · 愿每一颗星都听见你的愿望</p>';
  }

  /* ============================================================
   * 渲染
   * ============================================================ */
  function renderView() {
    var viewEl = document.getElementById('view');
    if (!viewEl) return;
    var now = Date.now();
    var html;
    if (currentTab === 'wish') html = viewWish();
    else if (currentTab === 'collection') html = viewCollection();
    else if (currentTab === 'tasks') html = viewTasks(now);
    else if (currentTab === 'events') html = viewEvents(now);
    else html = viewSettings();
    viewEl.innerHTML = html;
    updateCountdowns();
  }

  function renderAll() {
    if (!state) return;
    updateHeader();
    renderNav();
    renderView();
  }

  function switchTab(tab) {
    if (!tab) return;
    if (tab === currentTab) {
      try { window.scrollTo({ top: 0, behavior: REDUCE_MOTION ? 'auto' : 'smooth' }); } catch (e) {}
      return;
    }
    currentTab = tab;
    sfx('click');
    renderNav();
    renderView();
    try { window.scrollTo(0, 0); } catch (e) {}
  }

  /* ============================================================
   * 祈愿逻辑与结果动画
   * ============================================================ */
  function handlePull(count) {
    var cost = count * DATA.gacha.costPerPull;
    if (state.primogems < cost) {
      sfx('deny');
      toast('原石不足啦！还差 ' + (cost - state.primogems) + ' 原石，去「委托」或「活动」免费领取吧～', 'warn', 3200);
      flashTab('tasks');
      return;
    }
    var pool = G.buildPool(DATA.cards, DATA.banner);
    var opts = {};
    if (state.totalPulls === 0 && DATA.gacha.firstPullFeaturedFive) opts.firstFiveFeatured = true;
    var pulled = G.pullMany(state.pity, count, DATA.gacha, pool, Math.random, opts);
    state.primogems -= cost;
    state.pity = pulled.pity;
    var enriched = S.applyPullResults(state, DATA, pulled.results);
    S.save(state);
    queueSync();
    updateHeader();
    showPullOverlay(enriched);
  }

  function resultCardHtml(item, index, count) {
    var card = item.card;
    var art = getCardArt(card);
    var img = art.type === 'img'
      ? '<img src="' + esc(art.src) + '" alt="' + esc(card.name) + '" onerror="this.remove()">'
      : '';
    var badge;
    if (item.isNew) badge = '<span class="res-badge new">NEW</span>';
    else if (item.dupStarlight > 0) badge = '<span class="res-badge dup">+' + item.dupStarlight + ' 星辉</span>';
    else badge = '<span class="res-badge dup">已拥有 ×' + item.count + '</span>';
    var delay = (count > 1 ? 70 : 40) + index * (count > 1 ? 68 : 0);
    var dir = index % 2 === 0 ? 1 : -1;
    var spin = count > 1 ? dir * (150 + (index % 3) * 28) : 220;
    var roll = dir * (count > 1 ? 8 + (index % 4) * 3 : 12);
    return '<div class="result-card r' + card.rarity + '" style="--delay:' + delay + 'ms;--spin:' + spin + 'deg;--roll:' + roll + 'deg">' +
      '<div class="result-art card-art el-' + elementKey(card.element) + '">' +
        '<span class="art-fallback">' + esc(card.emoji || '✨') + '</span>' + img +
        (item.up && card.rarity >= 4 ? '<span class="res-up">UP</span>' : '') +
        '<span class="gcard-stars">' + starsText(card.rarity) + '</span>' +
      '</div>' +
      '<div class="result-name">' + esc(card.name) + '</div>' +
      badge +
    '</div>';
  }

  function showPullOverlay(items) {
    var maxRarity = 3;
    items.forEach(function (it) { if (it.rarity > maxRarity) maxRarity = it.rarity; });
    var count = items.length;
    var overlay = document.createElement('div');
    overlay.className = 'pull-overlay rarity-' + maxRarity + ' count-' + count;
    var introText = maxRarity === 5 ? '金色流星划过夜空…' : '紫色流星划过夜空…';
    overlay.innerHTML = '' +
      '<canvas class="pull-sky" aria-hidden="true"></canvas>' +
      '<div class="pull-intro">' +
        '<div class="pull-intro-text">' + introText + '</div>' +
        '<div class="pull-skip">轻触屏幕跳过</div>' +
      '</div>' +
      '<div class="pull-results hidden">' +
        '<div class="pull-results-title">祈愿结果</div>' +
        '<div class="result-grid' + (count > 1 ? ' multi' : ' single') + '">' + items.map(function (it, i) { return resultCardHtml(it, i, count); }).join('') + '</div>' +
        '<button class="btn primary pull-confirm" type="button">收下星愿</button>' +
      '</div>' +
      '<div class="pull-flash" aria-hidden="true"></div>';
    document.body.appendChild(overlay);
    document.body.classList.add('no-scroll');
    pullOverlay = overlay;

    var intro = overlay.querySelector('.pull-intro');
    var results = overlay.querySelector('.pull-results');

    function bindResultTilt() {
      var grid = overlay.querySelector('.result-grid');
      if (!grid || REDUCE_MOTION) return;
      if (!window.matchMedia || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
      grid.addEventListener('pointermove', function (e) {
        if (e.pointerType && e.pointerType !== 'mouse') return;
        var arts = grid.querySelectorAll('.result-art');
        for (var i = 0; i < arts.length; i++) {
          var art = arts[i];
          var r = art.getBoundingClientRect();
          if (!r.width || !r.height) continue;
          var nx = (e.clientX - (r.left + r.width / 2)) / (r.width * 1.5);
          var ny = (e.clientY - (r.top + r.height / 2)) / (r.height * 1.5);
          nx = Math.max(-1, Math.min(1, nx));
          ny = Math.max(-1, Math.min(1, ny));
          art.style.setProperty('--ry', (nx * 16).toFixed(2) + 'deg');
          art.style.setProperty('--rx', (-ny * 13).toFixed(2) + 'deg');
        }
      });
      grid.addEventListener('pointerleave', function () {
        var arts = grid.querySelectorAll('.result-art');
        for (var i = 0; i < arts.length; i++) {
          arts[i].style.setProperty('--ry', '0deg');
          arts[i].style.setProperty('--rx', '0deg');
        }
      });
    }

    function prepareCardReveal() {
      var grid = overlay.querySelector('.result-grid');
      if (!grid) return;
      var cards = grid.querySelectorAll('.result-card');
      var vw = window.innerWidth || 390;
      var vh = window.innerHeight || 800;
      var centerX = vw / 2;
      var centerY = vh / 2;
      for (var i = 0; i < cards.length; i++) {
        var card = cards[i];
        var art = card.querySelector('.result-art') || card;
        var r = art.getBoundingClientRect();
        var sx = 0, sy = 0;
        if (count > 1) {
          sx = (centerX - (r.left + r.width / 2)) * 0.82;
          sy = (centerY - (r.top + r.height / 2)) * 0.82;
        }
        card.style.setProperty('--sx', sx.toFixed(1) + 'px');
        card.style.setProperty('--sy', sy.toFixed(1) + 'px');
      }
      // 强制回流，让卡片起始位置生效后再启动飞出动画
      void grid.offsetWidth;
      if (results) results.classList.add('play');
    }

    function reveal() {
      if (!overlay.isConnected || overlay.dataset.revealed) return;
      overlay.dataset.revealed = '1';
      if (pullTimer) { clearTimeout(pullTimer); pullTimer = null; }
      // 若流星还在飞行（玩家点击跳过），立刻在中央爆开
      if (pullMeteor) pullMeteor.burst();
      if (intro) intro.classList.add('gone');
      if (results) results.classList.remove('hidden');
      overlay.classList.add('bursting');
      prepareCardReveal();
      sfx('wishBoom');
      sfx(maxRarity === 5 ? 'five' : maxRarity === 4 ? 'four' : 'three');
      bindResultTilt();
    }

    overlay.addEventListener('click', function (e) {
      if (e.target.closest('.pull-confirm')) {
        closePullOverlay();
        return;
      }
      if (!overlay.dataset.revealed) reveal();
    });

    var skyCanvas = overlay.querySelector('.pull-sky');
    var started3d = false;
    if (!REDUCE_MOTION && window.Meteor3D && window.Meteor3D.supported()) {
      try {
        pullMeteor = window.Meteor3D.play(skyCanvas, {
          rarity: maxRarity,
          onWhoosh: function () { sfx('wishWhoosh'); },
          onBurst: reveal,
        });
        started3d = !!pullMeteor;
      } catch (e) {
        console.warn('Meteor3D 启动失败，降级到 2D 动画', e);
        pullMeteor = null;
      }
    }
    if (started3d) {
      overlay.classList.add('fx3d');
      // 极端情况下的兜底（例如页面被切到后台导致动画暂停）
      pullTimer = setTimeout(reveal, 12000);
    } else if (!REDUCE_MOTION && window.MeteorSky) {
      // WebGL2 不可用时，降级到 Canvas 2D 的 3D 投影版流星
      if (skyCanvas && skyCanvas.parentNode) {
        var freshCanvas = skyCanvas.cloneNode(false);
        skyCanvas.parentNode.replaceChild(freshCanvas, skyCanvas);
        skyCanvas = freshCanvas;
      }
      pullMeteor = window.MeteorSky.play(skyCanvas, {
        rarity: maxRarity,
        onWhoosh: function () { sfx('wishWhoosh'); },
        onBurst: reveal,
      });
      pullTimer = setTimeout(reveal, 4500);
    } else {
      pullTimer = setTimeout(reveal, REDUCE_MOTION ? 500 : 1250);
    }
    sfx('wishCharge');
  }

  function closePullOverlay() {
    if (pullTimer) { clearTimeout(pullTimer); pullTimer = null; }
    if (pullMeteor) { pullMeteor.stop(); pullMeteor = null; }
    if (pullOverlay) {
      if (pullOverlay.parentNode) pullOverlay.parentNode.removeChild(pullOverlay);
      pullOverlay = null;
    }
    document.body.classList.remove('no-scroll');
    sfx('click');
    renderAll();
  }

  /* ============================================================
   * 概率公示 / 祈愿记录 / 卡片详情
   * ============================================================ */
  function openRatesModal() {
    var g = DATA.gacha;
    var syn = S.synthesisConfig(DATA);
    var pool = G.buildPool(DATA.cards, DATA.banner);
    function names(arr) {
      return arr.length ? arr.map(function (c) { return esc(c.name); }).join('、') : '无';
    }
    var html = '<div class="rates-modal">' +
      '<button class="modal-close" type="button" data-action="close-modal" aria-label="关闭">✕</button>' +
      '<h2 class="modal-title">概率公示</h2>' +
      '<div class="rates-body">' +
        '<h4>✦ 5★ 祈愿</h4>' +
        '<ul>' +
          '<li>基础概率 <b>' + (g.five.baseRate * 100).toFixed(2) + '%</b>（含保底综合概率约 1.60%）。</li>' +
          '<li>第 <b>' + g.five.softPityStart + '</b> 抽起概率大幅提升，第 <b>' + g.five.hardPity + '</b> 抽必出 5★。</li>' +
          '<li>当期 UP 5★ 占 5★ 的 <b>' + Math.round((g.featuredFiveChance || 0.5) * 100) + '%</b>；若本次未抽到 UP 5★，下次 5★ 必为 UP 5★（大保底）。</li>' +
          (g.firstPullFeaturedFive ? '<li>新手祝福：第一次祈愿必定获得当期 UP 5★。</li>' : '') +
        '</ul>' +
        '<h4>✦ 4★ 祈愿</h4>' +
        '<ul>' +
          '<li>基础概率 <b>' + (g.four.baseRate * 100).toFixed(2) + '%</b>，每 <b>' + g.four.hardPity + '</b> 抽必出 4★ 或以上。</li>' +
          '<li>当期 UP 4★ 占 4★ 的 <b>' + Math.round((g.featuredFourChance || 0.5) * 100) + '%</b>；若本次未抽到 UP 4★，下次 4★ 必为 UP 4★。</li>' +
        '</ul>' +
        '<h4>✦ 其他规则</h4>' +
        '<ul>' +
          '<li>每抽消耗 <b>' + g.costPerPull + '</b> 原石。所有原石都可以通过每日委托和限时活动免费获得，本游戏没有任何付费内容。</li>' +
          '<li>重复获得的卡牌会转化为星辉：5★ +' + g.dupStarlight[5] + '、4★ +' + g.dupStarlight[4] + '、3★ 不转化；1 星辉可兑换 ' + g.starlightToPrimogems + ' 原石。</li>' +
          '<li><b>4★ / 5★</b> 卡牌发动技能会消耗 <b>1 张当前副本</b>，获得该卡牌配置的星愿原石奖励和星愿币奖励；<b>3★ 卡牌不能发动技能</b>。</li>' +
          '<li>同一张卡当前副本集齐 <b>' + syn.copiesRequired + '</b> 张，可在卡片详情合成 1 张<b>满命卡</b>；发动满命技能消耗满命卡，原石与星愿币奖励均按配置倍率 <b>×' + syn.fullMultiplier + '</b> 计算，比逐张发动更划算。</li>' +
        '</ul>' +
        '<h4>✦ 当期卡池「' + esc(DATA.banner.name) + '」</h4>' +
        '<ul class="pool-list">' +
          '<li><span class="rarity-mark r5">5★ UP</span>' + names(pool.featuredFive) + '</li>' +
          '<li><span class="rarity-mark r5">5★ 常驻</span>' + names(pool.standardFive) + '</li>' +
          '<li><span class="rarity-mark r4">4★ UP</span>' + names(pool.featuredFour) + '</li>' +
          '<li><span class="rarity-mark r4">4★ 常驻</span>' + names(pool.standardFour) + '</li>' +
          '<li><span class="rarity-mark r3">3★ 小物</span>' + names(pool.three) + '</li>' +
        '</ul>' +
      '</div>' +
    '</div>';
    openModal(html);
  }

  function openHistoryModal() {
    var list = state.history || [];
    var rows = list.slice(0, 100).map(function (h) {
      var d = new Date(h.t);
      var time = (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
      return '<div class="history-row r' + h.rarity + '">' +
        '<span class="history-time">' + time + '</span>' +
        '<span class="history-name">' + esc(h.name) +
          (h.up ? ' <em class="up-tag">UP</em>' : '') +
          (h.isNew ? ' <em class="new-tag">NEW</em>' : '') +
        '</span>' +
        '<span class="history-stars">' + starsText(h.rarity) + '</span>' +
      '</div>';
    }).join('');
    var html = '<div class="history-modal">' +
      '<button class="modal-close" type="button" data-action="close-modal" aria-label="关闭">✕</button>' +
      '<h2 class="modal-title">祈愿记录</h2>' +
      '<p class="modal-sub">累计祈愿 ' + state.totalPulls + ' 次 · 显示最近 ' + Math.min(list.length, 100) + ' 条</p>' +
      '<div class="history-list">' + (rows || '<div class="empty">还没有祈愿记录，去许下第一个愿望吧！</div>') + '</div>' +
    '</div>';
    openModal(html);
  }

  function openCardModal(cardId) {
    var card = findCard(cardId);
    if (!card) return;
    var owned = S.isCardOwned(state, card.id);
    var ek = elementKey(card.element);
    if (!owned) {
      openModal(
        '<div class="detail r' + card.rarity + '">' +
          '<button class="modal-close" type="button" data-action="close-modal" aria-label="关闭">✕</button>' +
          '<div class="detail-art locked card-art el-' + ek + '">' +
            '<span class="art-fallback">' + esc(card.emoji || '✨') + '</span>' +
            '<span class="lock-mark big">🔒</span>' +
          '</div>' +
          '<div class="detail-body">' +
            '<div class="detail-title-row"><h2>？？？</h2><span class="stars r' + card.rarity + '">' + starsText(card.rarity) + '</span></div>' +
            '<p class="locked-text">这张卡还没有收集到，去「祈愿」和它相遇吧！</p>' +
            '<p class="hint">稀有度：' + card.rarity + '★ · 元素：' + esc(card.element) + '</p>' +
          '</div>' +
        '</div>', { sheet: true });
      return;
    }
    var art = getCardArt(card);
    var img = art.type === 'img'
      ? '<img src="' + esc(art.src) + '" alt="' + esc(card.name) + '" onerror="this.remove()">'
      : '';
    var count = S.copyCount(state, card.id);
    var totalObtained = S.totalObtainedCount(state, card.id);
    var fullCards = S.fullCardCount(state, card.id);
    var canSkill = S.canActivateSkill(card);
    var cfg = S.synthesisConfig(DATA);
    var need = cfg.copiesRequired;
    var mult = cfg.fullMultiplier;
    var canSynth = canSkill && count >= need;
    var usedCount = canSkill ? S.skillUsedCount(state, card.id) : 0;
    var claims = canSkill ? S.getSkillClaims(state, card.id) : [];
    var claimedGems = claims.reduce(function (sum, c) { return sum + (Number(c && c.primogems) || 0); }, 0);
    var claimedCoins = claims.reduce(function (sum, c) { return sum + (Number(c && c.wishCoins) || 0); }, 0);
    var wish = S.cardWish(card);
    var baseGems = S.skillReward(DATA, card);
    var baseCoins = S.skillWishCoins(DATA, card);
    var fullGems = baseGems * mult;
    var fullCoins = baseCoins * mult;
    function rewardText(gems, coins) {
      var parts = [];
      if (gems > 0 || coins === 0) parts.push('+' + formatNum(gems) + ' 原石');
      if (coins > 0) parts.push('+' + formatNum(coins) + ' 星愿币');
      return parts.join(' + ');
    }
    var progressHtml = '';
    if (canSkill) {
      var progress = Math.min(count, need);
      progressHtml =
        '<div class="constellation-progress">' +
          '<div class="constellation-row"><span>命座进度 <b>' + progress + '/' + need + '</b></span>' +
          (fullCards > 0 ? '<em>满命卡 ×' + fullCards + '</em>' : '') + '</div>' +
          '<div class="bar gold"><i style="width:' + (need ? (progress / need) * 100 : 0) + '%"></i></div>' +
        '</div>';
    }
    var historyHtml = usedCount > 0
      ? '<div class="skill-used">' +
          '<span>已发动 ' + usedCount + ' 次</span>' +
          '<em>累计 +' + formatNum(claimedGems) + ' 原石 / +' + formatNum(claimedCoins) + ' 星愿币</em>' +
        '</div>'
      : '';
    var activateHtml = '';
    if (canSkill) {
      if (count > 0) {
        activateHtml +=
          '<button class="btn gold skill-activate" type="button" data-action="activate-skill" data-id="' + esc(card.id) + '">' +
            '<span>✦ 发动技能 · 消耗 1 张副本</span>' +
            '<small>' + rewardText(baseGems, baseCoins) + ' · 当前副本 ×' + count + '</small>' +
          '</button>';
      }
      if (canSynth) {
        activateHtml +=
          '<button class="btn soft skill-activate synth-btn" type="button" data-action="synthesize-full" data-id="' + esc(card.id) + '">' +
            '<span>✦ 合成满命卡</span>' +
            '<small>消耗 ' + need + ' 张副本 · 合成后剩余 ' + (count - need) + ' 张 · 满命发动 ×' + mult + '</small>' +
          '</button>';
      }
      if (fullCards > 0) {
        activateHtml +=
          '<button class="btn gold skill-activate full-btn" type="button" data-action="activate-full-skill" data-id="' + esc(card.id) + '">' +
            '<span>✦ 发动满命技能（×' + mult + '）</span>' +
            '<small>消耗 1 张满命卡 · ' + rewardText(fullGems, fullCoins) + ' · 剩余 ×' + fullCards + '</small>' +
          '</button>';
      }
      if (!activateHtml) {
        activateHtml = '<div class="skill-empty-note">当前没有可用副本，也没有满命卡，继续祈愿获得这张卡吧～</div>';
      }
    }
    var skillHtml = '';
    if (card.skill) {
      if (canSkill) {
        skillHtml = '<div class="detail-skill' + (usedCount > 0 && !activateHtml ? ' done' : '') + '">' +
          '<b>✦ ' + esc(card.skill) + '</b>' +
          (card.skillDesc ? '<p>' + esc(card.skillDesc) + '</p>' : '') +
          '<div class="skill-wish"><span>星愿</span>「' + esc(wish) + '」</div>' +
          progressHtml +
          activateHtml +
          historyHtml +
        '</div>';
      } else {
        skillHtml = '<div class="detail-skill disabled">' +
          '<b>✦ ' + esc(card.skill) + '</b>' +
          (card.skillDesc ? '<p>' + esc(card.skillDesc) + '</p>' : '') +
          '<div class="skill-disabled-note">3★ 卡牌无法发动技能，收集 4★ / 5★ 卡牌来发动星愿吧～</div>' +
        '</div>';
      }
    }
    var html = '<div class="detail r' + card.rarity + '">' +
      '<button class="modal-close" type="button" data-action="close-modal" aria-label="关闭">✕</button>' +
      '<div class="detail-art card-art el-' + ek + '">' +
        '<span class="art-fallback">' + esc(card.emoji || '✨') + '</span>' + img +
        '<span class="detail-el">' + esc(card.element || '') + '</span>' +
        '<span class="detail-stars">' + starsText(card.rarity) + '</span>' +
      '</div>' +
      '<div class="detail-body">' +
        '<div class="detail-title-row"><h2>' + esc(card.name) + '</h2><span class="detail-title">' + esc(card.title || '') + '</span></div>' +
        '<div class="detail-meta">' +
          '<span class="chip">' + esc(card.type || '角色') + '</span>' +
          '<span class="chip">当前副本 ×' + count + '</span>' +
          (totalObtained > count ? '<span class="chip">累计获得 ×' + totalObtained + '</span>' : '') +
          (fullCards > 0 ? '<span class="chip gold">满命卡 ×' + fullCards + '</span>' : '') +
        '</div>' +
        (card.quote ? '<blockquote class="detail-quote">「' + esc(card.quote) + '」</blockquote>' : '') +
        skillHtml +
        '<div class="detail-actions">' +
          '<label class="btn soft" for="art-upload">📷 更换卡面（上传照片 / 画作）</label>' +
          '<input id="art-upload" class="visually-hidden" type="file" accept="image/*" data-art-upload="' + esc(card.id) + '">' +
          (art.custom ? '<button class="btn ghost" type="button" data-action="reset-art" data-id="' + esc(card.id) + '">恢复默认卡面</button>' : '') +
        '</div>' +
        '<p class="hint">上传的图片会自动裁剪成 3:4 卡面并保存在本机，也可以随存档一起导出。</p>' +
      '</div>' +
    '</div>';
    openModal(html, { sheet: true });
  }

  function openSkillResultModal(card, res) {
    var art = getCardArt(card);
    var img = art.type === 'img'
      ? '<img src="' + esc(art.src) + '" alt="' + esc(card.name) + '" onerror="this.remove()">'
      : '';
    var ek = elementKey(card.element);
    var coinRewardHtml = (res.wishCoins || 0) > 0
      ? '<div class="skill-result-coin-reward' + (res.isFull ? ' full' : '') + '">' +
          '<span class="coin-reward-label">星愿币</span>' +
          '<b>+' + formatNum(res.wishCoins) + '</b>' +
          (res.isFull ? '<em>满命 ×' + res.multiplier + '</em>' : '') +
        '</div>'
      : '';
    var rewardHtml = res.primogems > 0
      ? '<div class="skill-result-reward"><svg class="ico tiny"><use href="#i-gem"/></svg><span>+' + formatNum(res.primogems) + ' 原石 已到账</span></div>'
      : '';
    var moreHtml = '';
    if (res.fullCards > 0) {
      moreHtml = '<div class="skill-result-more">还有满命卡 ×' + res.fullCards + '，可以继续发动满命技能</div>';
    } else if (res.remaining > 0) {
      moreHtml = '<div class="skill-result-more">当前还剩 ' + res.remaining + ' 张副本，可以继续发动</div>';
    } else {
      moreHtml = '<div class="skill-result-more done">当前副本已用完，继续祈愿收集吧～</div>';
    }
    var actionsHtml = '';
    if (res.fullCards > 0) {
      actionsHtml += '<button class="btn gold" type="button" data-action="activate-full-skill" data-id="' + esc(card.id) + '">✦ 再发动满命技能（剩余 ×' + res.fullCards + '）</button>';
    }
    if (res.remaining > 0) {
      actionsHtml += '<button class="btn soft" type="button" data-action="activate-skill" data-id="' + esc(card.id) + '">再发动一次（剩余 ' + res.remaining + ' 张副本）</button>';
    }
    var html = '<div class="skill-result r' + card.rarity + (res.isFull ? ' full' : '') + '">' +
      '<button class="modal-close" type="button" data-action="close-modal" aria-label="关闭">✕</button>' +
      '<div class="skill-result-rays" aria-hidden="true"></div>' +
      '<span class="skill-result-spark s1" aria-hidden="true">✦</span>' +
      '<span class="skill-result-spark s2" aria-hidden="true">✦</span>' +
      '<span class="skill-result-spark s3" aria-hidden="true">✦</span>' +
      '<div class="skill-result-eyebrow">' + (res.isFull ? '✦ 满命技能发动 · 星愿成真 ✦' : '✦ 技能发动 · 星愿成真 ✦') + '</div>' +
      '<div class="skill-result-art card-art el-' + ek + '">' +
        '<span class="art-fallback">' + esc(card.emoji || '✨') + '</span>' + img +
        '<span class="gcard-stars">' + starsText(card.rarity) + '</span>' +
      '</div>' +
      '<div class="skill-result-name">' + esc(card.name) + ' <span>· ' + esc(res.skill || '星愿技能') + '</span></div>' +
      '<blockquote class="skill-result-wish">「' + esc(res.wish) + '」</blockquote>' +
      '<div class="skill-result-wish-label">— 星愿已实现 · 累计发动第 ' + res.usedCount + ' 次 —</div>' +
      coinRewardHtml +
      rewardHtml +
      moreHtml +
      '<div class="skill-result-actions">' +
        actionsHtml +
        '<button class="btn primary big" type="button" data-action="close-modal">收下星愿 ✦</button>' +
      '</div>' +
    '</div>';
    openModal(html);
  }

  function cleanupSkillFx() {
    if (skillRevealTimer) { clearTimeout(skillRevealTimer); skillRevealTimer = null; }
    if (skillCtl) {
      try { skillCtl.stop(); } catch (e) { /* ignore */ }
      skillCtl = null;
    }
    if (skillOverlay) {
      if (skillOverlay.parentNode) skillOverlay.parentNode.removeChild(skillOverlay);
      skillOverlay = null;
    }
    var root = $('#modal-root');
    if (!pullOverlay && root && !root.innerHTML) document.body.classList.remove('no-scroll');
  }

  function spawnRewardBurst(parent, card, res) {
    if (!parent || !res) return null;
    var layer = document.createElement('div');
    layer.className = 'wishcoin-burst r' + card.rarity + (res.isFull ? ' full' : '') + (REDUCE_MOTION ? ' reduced' : '');
    var particles = '';
    if (!REDUCE_MOTION) {
      var n = res.isFull ? 30 : 18;
      for (var i = 0; i < n; i++) {
        var angle = (Math.PI * 2 * i) / n + (Math.random() - 0.5) * 0.45;
        var dist = (res.isFull ? 130 : 100) + Math.random() * (res.isFull ? 170 : 110);
        var dx = Math.cos(angle) * dist;
        var dy = Math.sin(angle) * dist;
        var delay = Math.floor(Math.random() * 140);
        var size = 11 + Math.floor(Math.random() * (res.isFull ? 16 : 11));
        particles += '<span class="burst-particle" style="--dx:' + dx.toFixed(0) + 'px;--dy:' + dy.toFixed(0) + 'px;--delay:' + delay + 'ms;--size:' + size + 'px">✦</span>';
      }
    }
    layer.innerHTML =
      '<div class="burst-flash"></div>' +
      '<div class="burst-ring"></div>' +
      '<div class="burst-particles">' + particles + '</div>' +
      '<div class="burst-center">' +
        '<div class="burst-label">' + (res.isFull ? '满命星愿币' : '星愿币') + '</div>' +
        '<div class="burst-amount">+' + formatNum(res.wishCoins || 0) + '</div>' +
        (res.isFull ? '<div class="burst-mult">满命 ×' + res.multiplier + '</div>' : '') +
        ((res.primogems || 0) > 0 ? '<div class="burst-gems">+' + formatNum(res.primogems) + ' 原石</div>' : '') +
      '</div>';
    parent.appendChild(layer);
    var pill = $('#wishcoin-pill');
    if (pill) setTimeout(function () { bump(pill); }, 380);
    setTimeout(function () {
      if (layer.parentNode) layer.parentNode.removeChild(layer);
    }, res.isFull ? 2500 : 1950);
    return layer;
  }

  function showSynthesisEffect(card, res) {
    if (REDUCE_MOTION) {
      toast('满命卡合成成功：' + (card ? card.name : '') + ' ×1', 'success', 2800);
      return;
    }
    var layer = document.createElement('div');
    layer.className = 'synth-effect r' + (card ? card.rarity : 5);
    var particles = '';
    for (var i = 0; i < 20; i++) {
      var angle = (Math.PI * 2 * i) / 20;
      var dist = 90 + Math.random() * 120;
      particles += '<span class="burst-particle" style="--dx:' + (Math.cos(angle) * dist).toFixed(0) + 'px;--dy:' + (Math.sin(angle) * dist).toFixed(0) + 'px;--delay:' + Math.floor(Math.random() * 100) + 'ms;--size:' + (10 + Math.floor(Math.random() * 10)) + 'px">✦</span>';
    }
    layer.innerHTML =
      '<div class="synth-flash"></div>' +
      '<div class="synth-ring"></div>' +
      '<div class="burst-particles">' + particles + '</div>' +
      '<div class="synth-text"><small>✦ 命座满盈 ✦</small><b>' + esc(card ? card.name : '') + '</b><span>满命卡 ×1 合成成功</span></div>';
    document.body.appendChild(layer);
    setTimeout(function () {
      if (layer.parentNode) layer.parentNode.removeChild(layer);
    }, 1700);
  }

  function showSkillActivation(card, res) {
    cleanupSkillFx();
    var can3d = !REDUCE_MOTION && window.Skill3D && window.Skill3D.supported();
    if (!can3d) {
      sfx(card.rarity === 5 ? 'five' : card.rarity === 4 ? 'four' : 'claim');
      openSkillResultModal(card, res);
      return;
    }
    // 先收起旧的结果弹窗，为 3D 演出留出完整舞台
    var modalRoot = $('#modal-root');
    if (modalRoot) modalRoot.innerHTML = '';

    var ek = elementKey(card.element);
    var overlay = document.createElement('div');
    overlay.className = 'skill-overlay r' + card.rarity + ' el-' + ek;
    overlay.innerHTML = '' +
      '<canvas class="skill-canvas" aria-hidden="true"></canvas>' +
      '<div class="skill-fx-caption"><span>✦</span><b>星愿成真 · ' + esc(card.skill || '星愿') + '</b><span>✦</span></div>' +
      '<div class="skill-fx-skip">轻触屏幕跳过</div>' +
      '<div class="skill-fx-flash" aria-hidden="true"></div>';
    document.body.appendChild(overlay);
    document.body.classList.add('no-scroll');
    skillOverlay = overlay;

    var canvas = overlay.querySelector('.skill-canvas');
    var revealed = false;
    var ctl = null;

    function reveal() {
      if (revealed) return;
      revealed = true;
      if (skillRevealTimer) { clearTimeout(skillRevealTimer); skillRevealTimer = null; }
      overlay.classList.add('revealed');
      openSkillResultModal(card, res);
      setTimeout(function () {
        if (skillOverlay === overlay) cleanupSkillFx();
      }, 460);
    }

    try {
      ctl = window.Skill3D.play(canvas, {
        rarity: card.rarity,
        element: ek,
        art: getCardArt(card),
        emoji: card.emoji || '✨',
        onCharge: function () { sfx('skillCharge'); },
        onBurst: function () {
          overlay.classList.add('burst');
          spawnRewardBurst(overlay, card, res);
          sfx('skillBurst', card.rarity);
        },
        onReveal: reveal,
      });
    } catch (err) {
      console.warn('Skill3D 启动失败，降级到 2D 效果', err);
      ctl = null;
    }

    if (!ctl) {
      cleanupSkillFx();
      sfx(card.rarity === 5 ? 'five' : card.rarity === 4 ? 'four' : 'claim');
      openSkillResultModal(card, res);
      return;
    }

    skillCtl = ctl;
    overlay.addEventListener('click', function () {
      if (revealed || !ctl) return;
      try { ctl.skip(); } catch (e) { reveal(); }
    });
    // 兜底：极端情况下（页面切后台等）也保证弹出结果
    skillRevealTimer = setTimeout(reveal, 5000);
  }

  function activateSkill(cardId) {
    var card = findCard(cardId);
    if (!card) return;
    if (!S.canActivateSkill(card)) {
      sfx('deny');
      toast('3★ 卡牌不能发动技能，收集 4★ / 5★ 卡牌来发动星愿吧～', 'warn', 3000);
      return;
    }
    var res = S.activateSkill(state, DATA, cardId, Date.now());
    if (!res) {
      sfx('deny');
      toast('当前没有可用副本啦，继续祈愿获得这张卡吧～', 'warn', 3000);
      return;
    }
    S.save(state);
    queueSync();
    updateHeader();
    renderAll();
    showSkillActivation(card, res);
  }

  function synthesizeFull(cardId) {
    var card = findCard(cardId);
    if (!card) return;
    if (!S.canActivateSkill(card)) {
      sfx('deny');
      toast('3★ 卡牌不能合成满命卡哦', 'warn', 2600);
      return;
    }
    var res = S.synthesizeFullCards(state, DATA, cardId, Date.now());
    if (!res) {
      sfx('deny');
      var need = S.synthesisConfig(DATA).copiesRequired;
      toast('当前副本还不够 ' + need + ' 张，继续祈愿收集吧～', 'warn', 2800);
      return;
    }
    S.save(state);
    queueSync();
    sfx('claim');
    updateHeader();
    renderAll();
    showSynthesisEffect(card, res);
    openCardModal(cardId);
  }

  function activateFullSkill(cardId) {
    var card = findCard(cardId);
    if (!card) return;
    if (!S.canActivateSkill(card)) {
      sfx('deny');
      toast('3★ 卡牌不能发动满命技能哦', 'warn', 2600);
      return;
    }
    var res = S.activateFullSkill(state, DATA, cardId, Date.now());
    if (!res) {
      sfx('deny');
      toast('当前没有满命卡，先集齐副本合成一张满命卡吧～', 'warn', 2800);
      return;
    }
    S.save(state);
    queueSync();
    updateHeader();
    renderAll();
    showSkillActivation(card, res);
  }

  function openWishCoinModal() {
    var balance = Math.max(0, Math.floor(Number(state.wishCoins) || 0));
    var list = Array.isArray(state.wishRedemptions) ? state.wishRedemptions.slice(0, 10) : [];
    var rows = list.map(function (r) {
      var d = new Date(r.at || 0);
      var time = (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
      var done = r.status === 'fulfilled';
      return '<div class="wishcoin-record">' +
        '<span class="wishcoin-record-time">' + time + '</span>' +
        '<b class="wishcoin-record-amount">-' + formatNum(r.amount) + ' 星愿币</b>' +
        '<span class="wishcoin-record-note">' + esc(r.note || '—') + '</span>' +
        '<em class="wishcoin-record-status' + (done ? ' done' : '') + '">' + (done ? '已兑现' : '待线下兑现') + '</em>' +
      '</div>';
    }).join('');
    var html = '<div class="wishcoin-modal">' +
      '<button class="modal-close" type="button" data-action="close-modal" aria-label="关闭">✕</button>' +
      '<h2 class="modal-title">✦ 星愿币</h2>' +
      '<div class="wishcoin-balance"><span>当前余额</span><b>' + formatNum(balance) + '</b><small>星愿币</small></div>' +
      '<p class="hint">发动技能可以获得星愿币。使用后会扣除对应数量并生成兑换记录，请找爸爸妈妈线下兑现奖励哦～</p>' +
      '<label class="field-label" for="wishcoin-use-amount">使用数量</label>' +
      '<input id="wishcoin-use-amount" class="text-input" type="number" min="1" max="' + balance + '" step="1" placeholder="输入要使用的星愿币数量" autocomplete="off">' +
      '<label class="field-label" for="wishcoin-note" style="margin-top:10px">想兑换的奖励（选填）</label>' +
      '<input id="wishcoin-note" class="text-input" maxlength="80" placeholder="例如：20 分钟动画片 / 小零食 / 周末去公园" autocomplete="off">' +
      '<button class="btn primary big" type="button" data-action="use-wishcoins"' + (balance > 0 ? '' : ' disabled') + '>使用星愿币</button>' +
      '<h3 class="section-title">兑换记录</h3>' +
      '<div class="wishcoin-records">' + (rows || '<div class="empty">还没有使用过星愿币</div>') + '</div>' +
    '</div>';
    openModal(html);
  }

  function doUseWishCoins() {
    var amountEl = $('#wishcoin-use-amount');
    var noteEl = $('#wishcoin-note');
    var amount = amountEl ? Number(amountEl.value) : NaN;
    if (!Number.isInteger(amount) || amount < 1) {
      sfx('deny');
      toast('请输入要使用的星愿币数量（正整数）', 'warn', 2800);
      return;
    }
    if (amount > (Number(state.wishCoins) || 0)) {
      sfx('deny');
      toast('星愿币余额不足，最多可以使用 ' + formatNum(state.wishCoins) + ' 枚', 'warn', 2800);
      return;
    }
    var res = S.useWishCoins(state, amount, noteEl ? noteEl.value : '', Date.now());
    if (!res) {
      sfx('deny');
      toast('使用失败，请检查数量是否正确', 'warn', 2800);
      return;
    }
    S.save(state);
    queueSync();
    sfx('claim');
    updateHeader();
    renderAll();
    openWishCoinModal();
    toast('已使用 ' + formatNum(res.amount) + ' 星愿币，记得找爸爸妈妈兑现奖励哦～', 'success', 3400);
  }

  /* ============================================================
   * 操作：领取任务 / 活动 / 兑换 / 改名 / 卡面上传
   * ============================================================ */
  function doCheckin() {
    var res = S.claimCheckin(state, DATA, Date.now());
    if (!res) {
      sfx('deny');
      toast('今天已经签到过了，明天再来吧～', 'warn', 2600);
      return;
    }
    S.save(state);
    queueSync();
    sfx('claim');
    renderAll();
    if (res.broken) {
      toast('连签中断后重新开始：连签第 1 天，+' + res.reward + ' 原石 已到账', 'info', 3200);
    } else {
      toast('连续签到第 ' + res.streak + ' 天！+' + res.reward + ' 原石 已到账', 'success', 2800);
    }
  }

  function doRepairCheckin() {
    var res = S.repairCheckin(state, DATA, Date.now());
    if (!res || !res.ok) {
      sfx('deny');
      var msg = '现在不需要补签';
      if (res && res.error === 'not_enough_cards') msg = '补签卡不足：还差 ' + (res.need - res.have) + ' 张补签卡';
      else if (res && res.error === 'checked_today') msg = '今天已经签到过了，下次中断时再使用补签卡吧';
      else if (res && res.error === 'no_gap') msg = '没有漏签，不需要补签';
      else if (res && res.error === 'disabled') msg = '连签奖励暂未开启';
      toast(msg, 'warn', 3000);
      renderAll();
      return;
    }
    S.save(state);
    queueSync();
    sfx('claim');
    renderAll();
    toast('已补签 ' + res.repairedDays + ' 天（使用 ' + res.cardsUsed + ' 张补签卡），+' + res.reward + ' 原石 已到账！', 'success', 3200);
  }

  function claimTask(taskId) {
    if (!S.taskConfirmed(state, taskId)) {
      sfx('deny');
      toast('请先让家长在后台确认这项任务完成，再领取奖励哦～', 'warn', 3000);
      renderAll();
      return;
    }
    var res = S.completeTask(state, DATA, taskId, Date.now());
    if (!res) return;
    S.save(state);
    queueSync();
    sfx('claim');
    renderAll();
    toast('+' + res.reward + ' 原石 已到账！' + (res.multiplier > 1 ? '（周末双倍）' : ''), 'success');
  }

  function claimEvent(eventId) {
    var ev = null;
    (DATA.events || []).forEach(function (x) { if (x.id === eventId) ev = x; });
    if (!ev) return;
    var res = S.claimLoginEvent(state, DATA, ev, Date.now());
    if (!res) {
      sfx('deny');
      toast('今天已经领取过了，明天再来吧～');
      return;
    }
    S.save(state);
    queueSync();
    sfx('claim');
    renderAll();
    toast('第 ' + (res.dayIndex + 1) + ' 天奖励 +' + (res.reward.primogems || 0) + ' 原石 已到账！', 'success');
  }

  function doExchange() {
    var gems = S.exchangeStarlight(state, DATA);
    if (!gems) return;
    S.save(state);
    queueSync();
    sfx('claim');
    renderAll();
    toast('星辉兑换成功：+' + gems + ' 原石', 'success');
  }

  function saveName() {
    var input = $('#name-input');
    var val = ((input && input.value) || '').trim().slice(0, 12) || '小旅行者';
    state.name = val;
    S.save(state);
    queueSync();
    sfx('claim');
    renderAll();
    toast('名字已保存：' + val, 'success');
  }

  function doResetArt(cardId) {
    S.removeArt(cardId);
    closeModal();
    renderAll();
    sfx('click');
    toast('已恢复默认卡面');
  }

  function handleArtUpload(file, cardId) {
    if (!file) return;
    if (file.type && file.type.indexOf('image/') !== 0) {
      toast('请选择一张图片');
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      var img = new Image();
      img.onload = function () {
        try {
          var W = 600, H = 800;
          var canvas = document.createElement('canvas');
          canvas.width = W;
          canvas.height = H;
          var ctx = canvas.getContext('2d');
          var scale = Math.max(W / img.width, H / img.height);
          var sw = W / scale;
          var sh = H / scale;
          var sx = (img.width - sw) / 2;
          var sy = (img.height - sh) / 2;
          ctx.fillStyle = '#0f1738';
          ctx.fillRect(0, 0, W, H);
          ctx.drawImage(img, sx, sy, sw, sh, 0, 0, W, H);
          var dataUrl = canvas.toDataURL('image/jpeg', 0.82);
          if (S.setArt(cardId, dataUrl)) {
            closeModal();
            renderAll();
            sfx('claim');
            toast('卡面已更换！✨', 'success');
          } else {
            toast('保存失败：浏览器存储空间不足，试试换一张小一点的图片', 'warn', 3200);
          }
        } catch (err) {
          toast('处理图片时出错了，换一张试试');
        }
      };
      img.onerror = function () { toast('这张图片无法读取，换一张试试'); };
      img.src = reader.result;
    };
    reader.onerror = function () { toast('读取图片失败'); };
    reader.readAsDataURL(file);
  }

  /* ============================================================
   * 存档导出 / 导入 / 重置 / 新手引导
   * ============================================================ */
  function exportSave() {
    var payload = {
      app: 'xingyuan',
      version: 1,
      exportedAt: new Date().toISOString(),
      state: state,
      arts: S.exportArts(),
    };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var d = new Date();
    var a = document.createElement('a');
    a.href = url;
    a.download = '星愿物语存档_' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    sfx('claim');
    toast('存档已导出 📤', 'success');
  }

  function handleImport(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var parsed = JSON.parse(reader.result);
        var incoming = parsed && parsed.state && typeof parsed.state === 'object' ? parsed.state : parsed;
        if (!incoming || typeof incoming.primogems !== 'number' || !incoming.pity) throw new Error('bad save');
        state = S.normalize(incoming, DATA);
        if (!state.initialized) state.initialized = true;
        S.ensureDay(state, DATA);
        S.save(state);
        if (parsed && parsed.arts && typeof parsed.arts === 'object') S.importArts(parsed.arts);
        closeModal();
        prevCurrency.primogems = null;
        prevCurrency.starlight = null;
        prevCurrency.wishCoins = null;
        renderAll();
        queueSync();
        sfx('claim');
        toast('存档已导入 ✨', 'success');
      } catch (e) {
        toast('导入失败：这不是有效的存档文件', 'warn', 3000);
      }
    };
    reader.onerror = function () { toast('读取文件失败'); };
    reader.readAsText(file);
  }

  function confirmResetModal() {
    openModal(
      '<div class="confirm-modal">' +
        '<h3>重置游戏</h3>' +
        '<p>确定要重置吗？所有原石、卡牌、图鉴和自定义卡面都会清空，而且无法恢复。</p>' +
        '<p class="hint">建议先导出存档备份。</p>' +
        '<div class="btn-row">' +
          '<button class="btn soft" type="button" data-action="close-modal">再想想</button>' +
          '<button class="btn danger" type="button" data-action="confirm-reset">确认重置</button>' +
        '</div>' +
      '</div>');
  }

  function doReset() {
    S.clearAll();
    state = S.createInitial(DATA);
    S.save(state);
    prevCurrency.primogems = null;
    prevCurrency.starlight = null;
    prevCurrency.wishCoins = null;
    closeModal();
    renderAll();
    showOnboarding();
  }

  function showOnboarding() {
    var g = DATA.gacha;
    var featured = featuredFiveCard();
    var fname = featured ? featured.name : '霜华';
    var canTen = g.startPrimogems >= g.costPerPull * 10;
    openModal(
      '<div class="onboarding">' +
        '<div class="onboard-emblem">✦</div>' +
        '<h1>星愿物语</h1>' +
        '<p class="onboard-sub">欢迎来到属于你的小小星海</p>' +
        '<div class="gift-box">' +
          '<span>初次见面礼</span>' +
          '<b>' + g.startPrimogems + ' <small>原石</small></b>' +
          '<em>' + (canTen ? '可以马上十连祈愿，而且' : '') + '第一次祈愿必得 5★「' + esc(fname) + '」！</em>' +
        '</div>' +
        '<ul class="onboard-tips">' +
          '<li>🎴 在「祈愿」抽取星卡，收集图鉴</li>' +
          '<li>📋 完成每日委托，免费赚原石</li>' +
          '<li>🎁 限时活动每天登录送原石</li>' +
          '<li>📷 上传自己的画作和照片，变成专属卡面</li>' +
        '</ul>' +
        '<label class="field-label" for="onboarding-name">给自己起个名字吧</label>' +
        '<input id="onboarding-name" class="text-input" maxlength="12" placeholder="小旅行者" autocomplete="off">' +
        '<button class="btn primary big" type="button" data-action="start-game">开启星海旅程 ✦</button>' +
      '</div>',
      { locked: true });
  }

  function startGame() {
    var input = $('#onboarding-name');
    var name = ((input && input.value) || '').trim().slice(0, 12) || '小旅行者';
    state.name = name;
    state.initialized = true;
    S.save(state);
    closeModal();
    prevCurrency.primogems = null;
    prevCurrency.starlight = null;
    prevCurrency.wishCoins = null;
    renderAll();
    sfx('claim');
    toast('欢迎你，' + name + '！✦ 初次见面礼已送达', 'success', 3000);
    if (Api.mode === 'remote') {
      if (!Api.creds) {
        Api.register(name, state).then(function () {
          startSyncLoop();
        }).catch(function () {
          toast('暂时连不上服务器，进度先保存在本机', 'warn', 3000);
        });
      } else {
        startSyncLoop();
        queueSync();
      }
    }
  }

  /* ============================================================
   * 服务器同步（多设备 / 运维端赠送原石 / 卡池热更新）
   * ============================================================ */
  function startSyncLoop() {
    if (Api.mode !== 'remote' || syncLoopStarted) return;
    if (!Api.creds) return;
    syncLoopStarted = true;
    runSync();
    setInterval(function () {
      if (document.visibilityState === 'visible') runSync();
    }, 5000);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') runSync();
    });
    window.addEventListener('online', function () { runSync(); });
  }

  function queueSync() {
    if (Api.mode !== 'remote' || !Api.creds || !state || !state.initialized) return;
    runSync();
  }

  function runSync() {
    if (Api.mode !== 'remote' || !Api.creds || !state) return;
    if (syncBusy) { syncAgain = true; return; }
    syncBusy = true;
    Api.sync(state).then(function (data) {
      if (data) handleSyncResponse(data);
    }).catch(function (err) {
      if (err && err.status === 401) {
        // 服务器上没有这个玩家了（比如数据被清空），清除凭证，下次刷新会自动重新注册
        Api.clearPlayer();
      }
    }).then(function () {
      syncBusy = false;
      if (syncAgain) { syncAgain = false; runSync(); }
    });
  }

  function handleSyncResponse(data) {
    var changed = false;
    var taskNotices = [];

    // 家长在运维端逐项确认任务后，服务器在同步响应里下发当天确认结果（以服务器为准）
    if (data.taskConfirm && typeof data.taskConfirm === 'object' && data.taskConfirm.day) {
      var tc = data.taskConfirm;
      if (!state.tasks || typeof state.tasks !== 'object' || Array.isArray(state.tasks) || state.tasks.day !== tc.day) {
        state.tasks = { day: tc.day, done: {}, confirmed: {} };
        changed = true;
      }
      if (!state.tasks.done || typeof state.tasks.done !== 'object' || Array.isArray(state.tasks.done)) state.tasks.done = {};
      if (!state.tasks.confirmed || typeof state.tasks.confirmed !== 'object' || Array.isArray(state.tasks.confirmed)) state.tasks.confirmed = {};
      var nextConfirmed = {};
      var rawConfirmed = tc.confirmed && typeof tc.confirmed === 'object' && !Array.isArray(tc.confirmed) ? tc.confirmed : {};
      Object.keys(rawConfirmed).forEach(function (id) { if (rawConfirmed[id]) nextConfirmed[id] = rawConfirmed[id]; });
      var prevConfirmed = state.tasks.confirmed;
      Object.keys(nextConfirmed).forEach(function (id) {
        if (!prevConfirmed[id]) taskNotices.push(id);
      });
      var sameConfirmed = Object.keys(prevConfirmed).length === Object.keys(nextConfirmed).length &&
        Object.keys(nextConfirmed).every(function (id) { return prevConfirmed[id] === nextConfirmed[id]; });
      if (!sameConfirmed) {
        state.tasks.confirmed = nextConfirmed;
        changed = true;
      }
    }

    var gifts = data.appliedGifts || [];
    var gemTotal = 0;
    var cardTotal = 0;
    gifts.forEach(function (g) {
      if (state.seenGifts.indexOf(g.id) === -1) {
        if (g.kind === 'makeupCard') cardTotal += Number(g.amount) || 0;
        else gemTotal += Number(g.amount) || 0;
        state.seenGifts.push(g.id);
      }
    });
    if (state.seenGifts.length > 400) state.seenGifts = state.seenGifts.slice(-400);
    if (gemTotal > 0) state.primogems += gemTotal;
    if (cardTotal > 0) S.addMakeupCards(state, cardTotal);
    if (gemTotal > 0 || cardTotal > 0) {
      changed = true;
      sfx('claim');
      var parts = [];
      if (gemTotal > 0) parts.push('+' + gemTotal + ' 原石');
      if (cardTotal > 0) parts.push('+' + cardTotal + ' 补签卡');
      toast('🎁 收到运维端的礼物：' + parts.join('、') + ' 已到账！', 'success', 3200);
    }
    if (taskNotices.length) {
      changed = true;
      var taskNames = taskNotices.map(function (id) {
        for (var i = 0; i < (DATA.tasks || []).length; i++) {
          if (DATA.tasks[i].id === id) return DATA.tasks[i].name || id;
        }
        return id;
      });
      toast('✅ 家长已确认任务：' + taskNames.join('、') + '，快去领取奖励吧！', 'success', 3200);
    }
    if (gifts.length) syncAgain = true; // 下一次同步带上回执，告诉服务器礼物已收到
    if (changed) S.save(state);
    if (data.configRev && data.configRev !== Api.configRev) {
      reloadConfig();
    }
    if (changed) {
      renderAll();
      if (document.body.classList.contains('no-scroll') && !$('#modal-root').innerHTML && !pullOverlay) {
        // 没有弹窗时不需要处理；仅保持状态一致
      }
    }
  }

  function reloadConfig() {
    Api.fetchConfig().then(function (cfg) {
      DATA = cfg.config || DATA;
      lastEventSig = eventSig();
      // 如果当前正在看某张卡的详情，配置变化后直接关闭弹窗避免错位
      renderAll();
      toast('✦ 游戏内容已更新', 'info', 2200);
    }).catch(function () { /* ignore */ });
  }

  /* ============================================================
   * 定时器（每秒）
   * ============================================================ */
  function tick() {
    if (!state) return;
    updateCountdowns();
    var now = Date.now();
    var dirty = false;
    if (S.ensureDay(state, DATA, now)) {
      dirty = true;
      S.save(state);
      if (state.initialized) toast('🌅 新的一天开始啦！每日委托已刷新', 'info', 2800);
    }
    var sig = eventSig(now);
    if (sig !== lastEventSig) {
      lastEventSig = sig;
      dirty = true;
    }
    if (dirty) {
      renderAll();
      if (Api.mode === 'remote' && state.initialized) queueSync();
    }
  }

  /* ============================================================
   * 事件绑定
   * ============================================================ */
  function handleAction(action, el, e) {
    switch (action) {
      case 'tab': switchTab(el.dataset.tab); break;
      case 'filter': currentFilter = el.dataset.rarity; sfx('click'); renderView(); break;
      case 'pull': sfx('click'); handlePull(Number(el.dataset.count) || 1); break;
      case 'rates': sfx('click'); openRatesModal(); break;
      case 'history': sfx('click'); openHistoryModal(); break;
      case 'exchange': doExchange(); break;
      case 'card': sfx('click'); openCardModal(el.dataset.id); break;
      case 'activate-skill': activateSkill(el.dataset.id); break;
      case 'synthesize-full': synthesizeFull(el.dataset.id); break;
      case 'activate-full-skill': activateFullSkill(el.dataset.id); break;
      case 'wishcoins': sfx('click'); openWishCoinModal(); break;
      case 'use-wishcoins': doUseWishCoins(); break;
      case 'reset-art': doResetArt(el.dataset.id); break;
      case 'task': claimTask(el.dataset.id); break;
      case 'checkin': doCheckin(); break;
      case 'repair-checkin': doRepairCheckin(); break;
      case 'claim-event': claimEvent(el.dataset.id); break;
      case 'close-modal': sfx('click'); closeModal(); break;
      case 'save-name': saveName(); break;
      case 'export': exportSave(); break;
      case 'reset': sfx('click'); confirmResetModal(); break;
      case 'confirm-reset': doReset(); break;
      case 'start-game': startGame(); break;
    }
  }

  function bindEvents() {
    document.addEventListener('click', function (e) {
      var el = e.target.closest ? e.target.closest('[data-action]') : null;
      if (!el) return;
      var action = el.dataset.action;
      if (action === 'close-modal' && el.classList.contains('modal-backdrop') && e.target !== el) return;
      try { handleAction(action, el, e); } catch (err) { console.error(err); }
    });

    document.addEventListener('change', function (e) {
      var t = e.target;
      if (!t) return;
      if (t.id === 'sound-toggle') {
        if (!state) return;
        state.settings.sound = !!t.checked;
        S.save(state);
        queueSync();
        if (t.checked) sfx('claim');
        return;
      }
      if (t.dataset && t.dataset.artUpload) {
        handleArtUpload(t.files && t.files[0], t.dataset.artUpload);
        t.value = '';
        return;
      }
      if (t.id === 'import-file') {
        handleImport(t.files && t.files[0]);
        t.value = '';
        return;
      }
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        var modalRoot = $('#modal-root');
        if (skillOverlay && skillCtl && modalRoot && !modalRoot.innerHTML) {
          try { skillCtl.skip(); } catch (err) { /* ignore */ }
          return;
        }
        closeModal();
        return;
      }
      if (e.key !== 'Enter' || !e.target) return;
      if (e.target.id === 'onboarding-name') {
        e.preventDefault();
        startGame();
      } else if (e.target.id === 'name-input') {
        e.preventDefault();
        saveName();
      }
    });
  }

  /* ============================================================
   * 启动
   * ============================================================ */
  function boot() {
    initStars();
    bindEvents();
    Api.init().then(function (info) {
      DATA = info.config || window.GAME_DATA;
      return prepareState(info);
    }).catch(function (err) {
      console.error('boot error', err);
      DATA = window.GAME_DATA;
      return prepareState({ mode: 'local', config: DATA, creds: null, state: null });
    }).then(function () {
      S.ensureDay(state, DATA);
      S.save(state);
      lastEventSig = eventSig();
      renderAll();
      updateCountdowns();
      setInterval(tick, 1000);
      if (!state.initialized) {
        showOnboarding();
      } else if (Api.mode === 'remote' && Api.creds) {
        startSyncLoop();
      }
    });
  }

  function prepareState(info) {
    if (info.mode === 'remote') {
      var cached = S.load(DATA);
      if (info.creds && info.state) {
        state = S.normalize(info.state, DATA);
        if (!state.name && info.name) state.name = info.name;
        return;
      }
      state = cached;
      if (info.creds && !info.stateUnavailable) {
        // 服务器上没有这个玩家了：如有旧存档则重新注册
        if (state.initialized) {
          return Api.register(state.name || '小旅行者', state).catch(function () {});
        }
        return;
      }
      if (!info.creds && state.initialized) {
        // 从纯本地版迁移：自动注册到服务器
        return Api.register(state.name || '小旅行者', state).catch(function () {});
      }
      return;
    }
    state = S.load(DATA);
  }

  boot();
})();
