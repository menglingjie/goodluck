/* ============================================================
 * 星愿物语 · 3D 流星祈愿动画
 * ------------------------------------------------------------
 * 纯 Canvas 2D + 透视投影的“伪 3D”渲染器（零依赖、断网可用）：
 *   - 真正的三维坐标：星空沿 Z 轴穿行，带景深、视差与闪烁
 *   - 三维贝塞尔曲线：一颗流星从夜空远处划过，俯冲到镜头前
 *   - 5★ 金色流星 / 其余紫色流星，光晕、星屑、冲击波按稀有度调色
 *   - 点击跳过或正常飞行结束后进入爆裂阶段，并回调 onBurst()
 *
 * 用法：
 *   var ctl = MeteorSky.play(canvas, { rarity: 5, onBurst: fn });
 *   ctl.burst(); // 立即进入爆裂（跳过飞行）
 *   ctl.stop();  // 停止并清理（关闭弹层）
 * ============================================================ */
(function () {
  'use strict';

  var TAU = Math.PI * 2;

  var PALETTES = {
    gold: {
      main: '255,209,102',
      bright: '255,246,214',
      deep: '255,150,38',
      accent: '255,228,150',
    },
    purple: {
      main: '186,146,255',
      bright: '244,234,255',
      deep: '118,72,255',
      accent: '210,180,255',
    },
  };

  var STAR_COLORS = [
    { rgb: '198,218,255', sp: 'starBlue' },
    { rgb: '198,218,255', sp: 'starBlue' },
    { rgb: '255,234,200', sp: 'starWarm' },
    { rgb: '220,204,255', sp: 'starViolet' },
  ];

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function rand(a, b) { return a + Math.random() * (b - a); }
  function rgba(rgb, a) { return 'rgba(' + rgb + ',' + a.toFixed(3) + ')'; }
  function nowMs() {
    return (window.performance && window.performance.now) ? window.performance.now() : Date.now();
  }

  /* ---------------- 预渲染发光贴图（比逐帧画径向渐变快得多） ---------------- */
  function makeGlowSprite(rgb) {
    var size = 64;
    var c = document.createElement('canvas');
    c.width = c.height = size;
    var g = c.getContext('2d');
    var half = size / 2;
    var grad = g.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.16, rgba(rgb, 0.95));
    grad.addColorStop(0.42, rgba(rgb, 0.36));
    grad.addColorStop(1, rgba(rgb, 0));
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    return c;
  }

  function makeCloudSprite(rgb) {
    var size = 128;
    var c = document.createElement('canvas');
    c.width = c.height = size;
    var g = c.getContext('2d');
    var half = size / 2;
    var grad = g.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0, rgba(rgb, 0.55));
    grad.addColorStop(0.42, rgba(rgb, 0.2));
    grad.addColorStop(1, rgba(rgb, 0));
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    return c;
  }

  function play(canvas, options) {
    var opts = options || {};
    var rarity = Number(opts.rarity) || 3;
    var isFive = rarity >= 5;
    var pal = isFive ? PALETTES.gold : PALETTES.purple;

    var ctx = null;
    try { ctx = canvas && canvas.getContext ? canvas.getContext('2d') : null; } catch (e) { ctx = null; }
    if (!ctx) {
      // 极端兜底：没有 Canvas 时按普通节奏揭晓
      var fb = 0;
      var fallback = function () { fb = setTimeout(function () { if (opts.onBurst) opts.onBurst(); }, 600); };
      fallback();
      return {
        burst: function () { if (fb) { clearTimeout(fb); fb = 0; } if (opts.onBurst) opts.onBurst(); },
        stop: function () { if (fb) { clearTimeout(fb); fb = 0; } },
      };
    }

    var delay = 0.24;                              // 星空先淡入
    var flightDur = isFive ? 1.55 : (rarity === 4 ? 1.15 : 1.05);
    var burstDur = isFive ? 0.95 : 0.62;
    var trailLife = isFive ? 0.38 : 0.32;
    var flightRate = isFive ? 155 : (rarity === 4 ? 120 : 100);
    var maxFlightParticles = isFive ? 200 : (rarity === 4 ? 150 : 120);
    var burstCount = isFive ? 210 : (rarity === 4 ? 150 : 115);
    var maxStars = 240;

    /* ---------------- 贴图 ---------------- */
    var sprites = {
      white: makeGlowSprite('255,255,255'),
      bright: makeGlowSprite(pal.bright),
      main: makeGlowSprite(pal.main),
      deep: makeGlowSprite(pal.deep),
      accent: makeGlowSprite(pal.accent),
      starBlue: makeGlowSprite('190,214,255'),
      starWarm: makeGlowSprite('255,232,196'),
      starViolet: makeGlowSprite('214,196,255'),
    };
    var flightColors = ['main', 'main', 'main', 'bright', 'deep'];
    var burstColors = ['main', 'main', 'main', 'main', 'bright', 'bright', 'deep', 'accent'];

    var clouds = [
      { sprite: makeCloudSprite(pal.deep), x: 0.82, y: 0.12, r: 0.72, a: 0.34, sp: 0.13, ph: 0.4 },
      { sprite: makeCloudSprite('86,98,255'), x: 0.12, y: 0.86, r: 0.82, a: 0.3, sp: 0.1, ph: 2.2 },
      { sprite: makeCloudSprite(pal.main), x: 0.5, y: 0.5, r: 0.56, a: 0.16, sp: 0.16, ph: 4.1 },
    ];

    /* ---------------- 状态 ---------------- */
    var W = 1, H = 1, dpr = 1, cx = 0, cy = 0, ox = 0, oy = 0, f = 1, minSide = 1;
    var stars = [];
    var particles = [];
    var trail = [];
    var shockwaves = [];
    var rays = [];
    var path = null;
    var currentHead = null;
    var currentU = 0;
    var emitAcc = 0;
    var startTime = nowMs();
    var lastFrame = startTime;
    var flightEnded = false;
    var bursting = false;
    var stopped = false;
    var burstTime = 0;
    var burstOrigin = null;
    var burstScreen = { x: 0, y: 0 };
    var shakeSeed = Math.random() * 100;
    var rafId = 0;
    var whooshFired = false;

    /* ---------------- 布局 / 三维投影 ---------------- */
    function makePath() {
      function fromScreen(nx, ny, z) {
        return {
          x: ((nx * W) - cx) * z / f,
          y: -((ny * H) - cy) * z / f,
          z: z,
        };
      }
      // 从画面右上角远处划过夜空，俯冲加速到画面中央近景
      return [
        fromScreen(0.98, -0.03, 132),
        fromScreen(0.85, 0.15, 68),
        fromScreen(0.64, 0.36, 32),
        fromScreen(0.50, 0.50, 16),
      ];
    }

    function layout() {
      var rect = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : null;
      W = Math.max(1, Math.round((rect && rect.width) || window.innerWidth || 1));
      H = Math.max(1, Math.round((rect && rect.height) || window.innerHeight || 1));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      cx = W / 2;
      cy = H / 2;
      ox = cx;
      oy = cy;
      minSide = Math.min(W, H);
      f = minSide * 0.9;
      path = makePath();
      initStars();
    }

    function project(x, y, z) {
      if (z < 2.2) return null;
      var s = f / z;
      return { x: ox + x * s, y: oy - y * s, s: s, z: z };
    }

    function bezier(u, out) {
      var v = 1 - u;
      var a = v * v * v;
      var b = 3 * v * v * u;
      var c = 3 * v * u * u;
      var d = u * u * u;
      out = out || {};
      out.x = a * path[0].x + b * path[1].x + c * path[2].x + d * path[3].x;
      out.y = a * path[0].y + b * path[1].y + c * path[2].y + d * path[3].y;
      out.z = a * path[0].z + b * path[1].z + c * path[2].z + d * path[3].z;
      return out;
    }

    /* ---------------- 三维星空 ---------------- */
    function makeStar(initial) {
      var z = initial ? rand(4, 138) : rand(122, 138);
      var sx = rand(-0.06, 1.06) * W;
      var sy = rand(-0.06, 1.06) * H;
      var sc = STAR_COLORS[(Math.random() * STAR_COLORS.length) | 0];
      return {
        x: (sx - cx) * z / f,
        y: -(sy - cy) * z / f,
        z: z,
        size: 0.05 + Math.pow(Math.random(), 2.4) * 0.2,
        vz: rand(3.5, 12),
        base: rand(0.45, 0.95),
        phase: rand(0, TAU),
        tw: rand(0.7, 2.4),
        color: sc.rgb,
        spriteKey: sc.sp,
        flare: Math.random() < 0.09,
      };
    }

    function initStars() {
      var count = Math.min(maxStars, Math.max(80, Math.round((W * H) / 5600)));
      stars = [];
      for (var i = 0; i < count; i++) stars.push(makeStar(true));
    }

    /* ---------------- 粒子 ---------------- */
    function spawnFlightSpark(h) {
      if (particles.length >= maxFlightParticles) return;
      var theta = Math.random() * TAU;
      var sp = rand(0.5, 3.2);
      particles.push({
        x: h.x + rand(-0.35, 0.35),
        y: h.y + rand(-0.35, 0.35),
        z: h.z + rand(-0.8, 1.4),
        vx: Math.cos(theta) * sp,
        vy: Math.sin(theta) * sp * 0.85 + rand(-0.2, 0.7),
        vz: rand(-1.3, 1.3),
        ox: 0, oy: 0, oz: 0,
        life: 0,
        maxLife: rand(0.35, isFive ? 0.95 : 0.8),
        size: rand(0.18, 0.5) * (isFive ? 1.15 : 1),
        color: flightColors[(Math.random() * flightColors.length) | 0],
        drag: rand(0.8, 1.8),
        grav: rand(-0.6, 1.6),
        twinkle: Math.random() < 0.45,
        phase: rand(0, TAU),
        streak: false,
      });
    }

    function spawnBurst(h) {
      for (var i = 0; i < burstCount; i++) {
        var theta = Math.random() * TAU;
        var cosPhi = rand(-1, 1);
        var sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
        var dx = Math.cos(theta) * sinPhi;
        var dy = Math.sin(theta) * sinPhi;
        var dz = cosPhi;
        var speed = rand(3.2, isFive ? 15 : 12) * (Math.random() < 0.18 ? 1.35 : 1);
        var streak = Math.random() < 0.4;
        var ck = burstColors[(Math.random() * burstColors.length) | 0];
        particles.push({
          x: h.x + dx * 0.3,
          y: h.y + dy * 0.3,
          z: h.z + rand(-0.4, 0.6),
          vx: dx * speed,
          vy: dy * speed + rand(-0.4, 0.8),
          vz: dz * speed * 0.5 + rand(-0.6, 1.4),
          ox: 0, oy: 0, oz: 0,
          life: 0,
          maxLife: rand(0.45, isFive ? 1.3 : 1.0),
          size: rand(0.16, streak ? 0.36 : 0.62) * (isFive ? 1.18 : 1),
          color: ck,
          drag: rand(1.2, 2.4),
          grav: rand(1.2, 3.6),
          twinkle: Math.random() < 0.35,
          phase: rand(0, TAU),
          streak: streak,
        });
      }

      // 5★ 额外来一圈慢慢飘落的星尘
      if (isFive) {
        for (var d = 0; d < 34; d++) {
          var ang = rand(0, TAU);
          var rad = rand(0.5, 3.2);
          particles.push({
            x: h.x + Math.cos(ang) * rad,
            y: h.y + Math.sin(ang) * rad,
            z: h.z + rand(-1, 2.5),
            vx: Math.cos(ang) * rand(0.2, 1.1),
            vy: Math.sin(ang) * rand(0.2, 1.1) - rand(0.2, 0.8),
            vz: rand(-0.4, 0.6),
            ox: 0, oy: 0, oz: 0,
            life: 0,
            maxLife: rand(0.9, 1.45),
            size: rand(0.14, 0.34),
            color: burstColors[(Math.random() * burstColors.length) | 0],
            drag: 0.7,
            grav: rand(-0.4, 0.4),
            twinkle: true,
            phase: rand(0, TAU),
            streak: false,
          });
        }
      }

      // 冲击波光环（3D 倾斜椭圆）
      shockwaves.push({ start: burstTime, dur: isFive ? 0.85 : 0.62, maxR: minSide * (isFive ? 0.8 : 0.62), delay: 0, width: isFive ? 12 : 8 });
      shockwaves.push({ start: burstTime, dur: isFive ? 0.95 : 0.7, maxR: minSide * (isFive ? 1.05 : 0.82), delay: 0.09, width: 5 });
      if (isFive) {
        shockwaves.push({ start: burstTime, dur: 1.1, maxR: minSide * 1.3, delay: 0.2, width: 3 });
      }

      // 放射光柱
      var rayCount = isFive ? 22 : 16;
      for (var r = 0; r < rayCount; r++) {
        rays.push({
          angle: (r / rayCount) * TAU + rand(-0.12, 0.12),
          len: rand(0.55, 1.25),
          width: rand(1.2, 3.4) * (isFive ? 1.2 : 1),
          delay: rand(0, 0.07),
          color: Math.random() < 0.45 ? 'bright' : 'main',
        });
      }
    }

    function triggerBurst(t) {
      if (bursting) return;
      bursting = true;
      burstTime = t;
      burstOrigin = bezier(1);
      spawnBurst(burstOrigin);
      if (opts.onBurst) {
        try { opts.onBurst(); } catch (e) { console.error(e); }
      }
    }

    function burstNow() {
      if (bursting || stopped) return;
      // 跳过飞行：清掉还在半空的尾迹，直接在中央爆开
      trail.length = 0;
      currentHead = null;
      flightEnded = true;
      triggerBurst((nowMs() - startTime) / 1000);
    }

    function stop() {
      if (stopped) return;
      stopped = true;
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      window.removeEventListener('resize', onResize);
    }

    /* ---------------- 逐帧更新 ---------------- */
    function update(t, dt) {
      var burstAge = bursting ? t - burstTime : -1;

      // 镜头缓慢漂移；爆裂瞬间震动
      if (burstAge >= 0) {
        var damp = Math.max(0, 1 - burstAge / 0.45);
        var amp = (isFive ? 16 : 10) * damp * damp;
        ox = cx + Math.sin(burstAge * 78 + shakeSeed) * amp;
        oy = cy + Math.cos(burstAge * 64 + shakeSeed * 1.7) * amp * 0.8;
      } else {
        ox = cx + Math.sin(t * 0.7 + 1.3) * 2.2;
        oy = cy + Math.cos(t * 0.55 + 0.4) * 1.6;
      }

      // 星空沿 Z 轴靠近，飞出画面后从远处重生
      for (var i = 0; i < stars.length; i++) {
        var s = stars[i];
        s.z -= s.vz * dt;
        var pr = s.z > 2.2 ? project(s.x, s.y, s.z) : null;
        if (!pr || s.z < 2.2 || pr.x < -70 || pr.x > W + 70 || pr.y < -70 || pr.y > H + 70) {
          stars[i] = makeStar(false);
        }
      }

      // 流星飞行
      if (!flightEnded) {
        var u = (t - delay) / flightDur;
        if (u >= 1) {
          currentHead = bezier(1);
          trail.push({ x: currentHead.x, y: currentHead.y, z: currentHead.z, t: t });
          flightEnded = true;
          triggerBurst(t);
          if (stopped) return;
        } else if (u > 0) {
          if (!whooshFired) {
            whooshFired = true;
            if (opts.onWhoosh) {
              try { opts.onWhoosh(); } catch (err) { /* ignore */ }
            }
          }
          var e = Math.pow(u, 1.35);
          currentU = u;
          currentHead = bezier(e, currentHead || {});
          trail.push({ x: currentHead.x, y: currentHead.y, z: currentHead.z, t: t });

          // 沿途抛洒三维星屑
          emitAcc += flightRate * dt * (0.55 + e * 0.85);
          var guard = 0;
          while (emitAcc >= 1 && guard++ < 12) {
            emitAcc -= 1;
            spawnFlightSpark(currentHead);
          }
          if (emitAcc > 1) emitAcc = 0;
        }
      }

      // 尾迹按时间裁剪
      while (trail.length && (t - trail[0].t) > trailLife) trail.shift();

      // 粒子积分（带阻力与三维重力）
      for (var j = particles.length - 1; j >= 0; j--) {
        var p = particles[j];
        p.ox = p.x; p.oy = p.y; p.oz = p.z;
        p.life += dt;
        if (p.life >= p.maxLife) { particles.splice(j, 1); continue; }
        var drag = Math.exp(-p.drag * dt);
        p.vx *= drag;
        p.vz *= drag;
        p.vy -= p.grav * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        if (p.z < 1.5) particles.splice(j, 1);
      }

      // 爆裂结束后自动收尾
      if (bursting && (t - burstTime) > burstDur + 0.55) stop();
    }

    /* ---------------- 绘制 ---------------- */
    function drawSprite(key, x, y, r) {
      var sp = sprites[key] || sprites.white;
      if (!sp || !(r > 0)) return;
      ctx.drawImage(sp, x - r, y - r, r * 2, r * 2);
    }

    function drawClouds(t, fade, pulse) {
      var R = Math.max(W, H);
      ctx.globalCompositeOperation = 'lighter';
      for (var i = 0; i < clouds.length; i++) {
        var c = clouds[i];
        var x = (c.x + Math.sin(t * c.sp + c.ph) * 0.03) * W;
        var y = (c.y + Math.cos(t * c.sp * 0.8 + c.ph) * 0.035) * H;
        var r = c.r * R * (1 + pulse * 0.15);
        ctx.globalAlpha = clamp(c.a * fade * (1 + pulse * 1.5), 0, 1);
        ctx.drawImage(c.sprite, x - r, y - r, r * 2, r * 2);
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    }

    function drawStars(t, fade) {
      ctx.globalCompositeOperation = 'lighter';
      for (var i = 0; i < stars.length; i++) {
        var s = stars[i];
        var pr = project(s.x, s.y, s.z);
        if (!pr) continue;
        var rad = clamp(s.size * pr.s, 0.28, 5.2);
        var nearFade = clamp((s.z - 2) / 8, 0, 1);
        var farFade = clamp((138 - s.z) / 16, 0, 1);
        var tw = 0.58 + 0.42 * Math.sin(t * s.tw + s.phase);
        var a = s.base * tw * nearFade * farFade * fade;
        if (a <= 0.015) continue;

        if (rad < 1.15) {
          ctx.fillStyle = rgba(s.color, a);
          ctx.beginPath();
          ctx.arc(pr.x, pr.y, rad, 0, TAU);
          ctx.fill();
        } else {
          var gr = rad * 3.4;
          ctx.globalAlpha = Math.min(1, a);
          drawSprite(s.spriteKey, pr.x, pr.y, gr);
          ctx.globalAlpha = 1;
        }

        if (s.flare && rad > 0.9) {
          var fl = rad * 5.2;
          var fa = a * 0.5;
          ctx.strokeStyle = rgba(s.color, fa);
          ctx.lineWidth = Math.max(0.6, rad * 0.24);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(pr.x - fl, pr.y); ctx.lineTo(pr.x + fl, pr.y);
          ctx.moveTo(pr.x, pr.y - fl); ctx.lineTo(pr.x, pr.y + fl);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    }

    function drawTrail(t, fade) {
      if (!trail.length) return;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      var baseW = isFive ? 0.36 : 0.3;

      for (var i = 0; i < trail.length - 1; i++) {
        var p0 = trail[i], p1 = trail[i + 1];
        var a0 = project(p0.x, p0.y, p0.z);
        var a1 = project(p1.x, p1.y, p1.z);
        if (!a0 || !a1) continue;
        var age = t - p1.t;
        if (age > trailLife) continue;
        var k = 1 - age / trailLife;
        k = clamp(k, 0, 1);
        var s = (a0.s + a1.s) * 0.5;
        var w = baseW * s * (0.32 + 0.68 * k);

        // 外层辉光
        ctx.strokeStyle = rgba(pal.main, 0.11 * k * fade);
        ctx.lineWidth = Math.max(2, w * 3.4);
        ctx.beginPath(); ctx.moveTo(a0.x, a0.y); ctx.lineTo(a1.x, a1.y); ctx.stroke();
        // 中层光带
        ctx.strokeStyle = rgba(pal.accent, 0.42 * k * fade);
        ctx.lineWidth = Math.max(1.4, w * 1.55);
        ctx.beginPath(); ctx.moveTo(a0.x, a0.y); ctx.lineTo(a1.x, a1.y); ctx.stroke();
        // 白热核心
        ctx.strokeStyle = rgba(pal.bright, 0.92 * k * fade);
        ctx.lineWidth = Math.max(0.9, w * 0.6);
        ctx.beginPath(); ctx.moveTo(a0.x, a0.y); ctx.lineTo(a1.x, a1.y); ctx.stroke();

        // 立体光雾
        if (i % 2 === 0 && k > 0.15) {
          var gr = Math.max(3, w * 4.2);
          ctx.globalAlpha = clamp(0.13 * k * fade, 0, 1);
          drawSprite('main', a1.x, a1.y, gr);
          ctx.globalAlpha = 1;
        }
      }
    }

    function drawRay(x, y, angle, len, width, colorKey, alpha) {
      var dx = Math.cos(angle), dy = Math.sin(angle);
      var g = ctx.createLinearGradient(x - dx * len, y - dy * len, x + dx * len, y + dy * len);
      g.addColorStop(0, rgba(pal[colorKey], 0));
      g.addColorStop(0.5, rgba(pal.bright, alpha));
      g.addColorStop(1, rgba(pal[colorKey], 0));
      ctx.strokeStyle = g;
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x - dx * len, y - dy * len);
      ctx.lineTo(x + dx * len, y + dy * len);
      ctx.stroke();
    }

    function drawHead(t, fade) {
      if (!currentHead || flightEnded) return;
      var pr = project(currentHead.x, currentHead.y, currentHead.z);
      if (!pr) return;
      var baseR = clamp(1.35 * pr.s, 6, isFive ? 100 : 84);
      var breath = 0.94 + 0.08 * Math.sin(t * 24);
      var R = baseR * breath;

      // 头部光晕三层叠加
      ctx.globalAlpha = clamp(0.5 * fade, 0, 1);
      drawSprite('main', pr.x, pr.y, R * 3.7);
      ctx.globalAlpha = clamp(0.82 * fade, 0, 1);
      drawSprite('bright', pr.x, pr.y, R * 1.95);
      ctx.globalAlpha = clamp(fade, 0, 1);
      drawSprite('white', pr.x, pr.y, R * 0.98);
      ctx.globalAlpha = 1;

      // 十字星芒
      var len = R * (isFive ? 6.4 : 5.2) * (0.86 + 0.14 * Math.sin(t * 18));
      var rot = 0.32 + Math.sin(t * 2.3) * 0.14;
      drawRay(pr.x, pr.y, rot, len, Math.max(1.4, R * 0.2), 'bright', 0.9 * fade);
      drawRay(pr.x, pr.y, rot + Math.PI / 2, len, Math.max(1.4, R * 0.2), 'bright', 0.9 * fade);
      drawRay(pr.x, pr.y, rot + Math.PI / 4, len * 0.56, Math.max(1, R * 0.12), 'main', 0.65 * fade);
      drawRay(pr.x, pr.y, rot - Math.PI / 4, len * 0.56, Math.max(1, R * 0.12), 'main', 0.65 * fade);
      if (isFive) {
        drawRay(pr.x, pr.y, rot + Math.PI / 8, len * 0.36, Math.max(0.8, R * 0.08), 'accent', 0.55 * fade);
        drawRay(pr.x, pr.y, rot - Math.PI / 8, len * 0.36, Math.max(0.8, R * 0.08), 'accent', 0.55 * fade);
      }

      // 头部周围环绕的星屑（3D 轨道感）
      var ahead = project(currentHead.x + 0.5, currentHead.y + 0.2, currentHead.z);
      var tilt = ahead ? Math.atan2(ahead.y - pr.y, ahead.x - pr.x) : 0.6;
      ctx.save();
      ctx.translate(pr.x, pr.y);
      ctx.rotate(tilt + 0.9);
      for (var k = 0; k < 6; k++) {
        var ang = t * 5.2 + k * (TAU / 6);
        var ex = Math.cos(ang) * R * 1.55;
        var ey = Math.sin(ang) * R * 0.5;
        var sz = R * (0.12 + 0.05 * Math.sin(ang + 1));
        ctx.globalAlpha = clamp((0.55 + 0.4 * Math.sin(ang * 2 + k)) * fade, 0, 1);
        drawSprite(k % 2 ? 'bright' : 'main', ex, ey, sz * 2.2);
      }
      ctx.restore();
      ctx.globalAlpha = 1;
    }

    function drawParticles(t, fade) {
      ctx.lineCap = 'round';
      for (var i = 0; i < particles.length; i++) {
        var p = particles[i];
        var k = 1 - p.life / p.maxLife;
        if (k <= 0) continue;
        var pr = project(p.x, p.y, p.z);
        if (!pr) continue;
        var tw = p.twinkle ? (0.6 + 0.4 * Math.sin(t * 26 + p.phase)) : 1;
        var alpha = Math.pow(k, 1.25) * tw * fade;
        if (alpha < 0.02) continue;

        // 拖尾星屑：画一条带景深粗细的短线
        if (p.streak) {
          var old = project(p.ox, p.oy, p.oz);
          if (old) {
            var a2 = Math.pow(k, 1.5) * fade * 0.8;
            ctx.strokeStyle = rgba(pal[p.color], clamp(a2, 0, 1));
            ctx.lineWidth = clamp(p.size * pr.s * 0.7, 1, 6);
            ctx.beginPath();
            ctx.moveTo(old.x, old.y);
            ctx.lineTo(pr.x, pr.y);
            ctx.stroke();
          }
        }

        var gr = clamp(p.size * pr.s * 2.4, 1.2, 110);
        ctx.globalAlpha = clamp(alpha, 0, 1);
        drawSprite(p.color, pr.x, pr.y, gr);

        var core = p.size * pr.s;
        if (core > 3.5) {
          var cr = Math.min(20, core * 0.8);
          ctx.globalAlpha = clamp(alpha * 0.95, 0, 1);
          drawSprite('white', pr.x, pr.y, cr);
        }
      }
      ctx.globalAlpha = 1;
    }

    function drawBurstFx(t, age, fade) {
      burstScreen = project(burstOrigin.x, burstOrigin.y, burstOrigin.z) || burstScreen;

      // 中央残光
      var glowK = Math.max(0, 1 - age / (isFive ? 0.8 : 0.52));
      if (glowK > 0) {
        var midR = minSide * (0.26 + (1 - glowK) * 0.42);
        ctx.globalAlpha = clamp(0.48 * glowK * glowK * fade, 0, 1);
        drawSprite('main', burstScreen.x, burstScreen.y, midR);
        ctx.globalAlpha = clamp(0.86 * glowK * glowK * glowK * fade, 0, 1);
        drawSprite('white', burstScreen.x, burstScreen.y, midR * 0.48);
        ctx.globalAlpha = 1;
      }

      // 放射光柱
      var r1 = minSide * 0.78;
      for (var r = 0; r < rays.length; r++) {
        var ray = rays[r];
        var rp = (age - ray.delay) / (isFive ? 0.55 : 0.42);
        if (rp <= 0 || rp >= 1) continue;
        var re = 1 - Math.pow(1 - rp, 2.5);
        var rAlpha = Math.pow(1 - rp, 1.8) * 0.72 * fade;
        var inner = minSide * 0.03 + re * r1 * 0.18;
        var outer = inner + re * r1 * ray.len;
        var dx = Math.cos(ray.angle), dy = Math.sin(ray.angle);
        var x0 = burstScreen.x + dx * inner, y0 = burstScreen.y + dy * inner;
        var x1 = burstScreen.x + dx * outer, y1 = burstScreen.y + dy * outer;
        var g = ctx.createLinearGradient(x0, y0, x1, y1);
        g.addColorStop(0, rgba(pal.bright, clamp(rAlpha, 0, 1)));
        g.addColorStop(0.5, rgba(pal[ray.color], clamp(rAlpha * 0.55, 0, 1)));
        g.addColorStop(1, rgba(pal[ray.color], 0));
        ctx.strokeStyle = g;
        ctx.lineWidth = Math.max(0.8, ray.width * (1 - rp * 0.55));
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }

      // 冲击波光环（3D 俯视椭圆）
      for (var i = 0; i < shockwaves.length; i++) {
        var sw = shockwaves[i];
        var p = (age - sw.delay) / sw.dur;
        if (p <= 0 || p >= 1) continue;
        var e = 1 - Math.pow(1 - p, 3);
        var R = sw.maxR * e;
        var a = Math.pow(1 - p, 2) * 0.85 * fade;
        ctx.save();
        ctx.translate(burstScreen.x, burstScreen.y);
        ctx.scale(1, 0.78);
        ctx.strokeStyle = rgba(pal.main, clamp(a, 0, 1));
        ctx.lineWidth = Math.max(0.8, sw.width * (1 - p) + 0.6);
        ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU); ctx.stroke();
        ctx.strokeStyle = rgba(pal.bright, clamp(a * 0.65, 0, 1));
        ctx.lineWidth = Math.max(0.6, sw.width * 0.35 * (1 - p));
        ctx.beginPath(); ctx.arc(0, 0, R * 0.965, 0, TAU); ctx.stroke();
        ctx.restore();
      }
    }

    function render(t) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      var fade = clamp(t / 0.32, 0, 1);
      fade = fade * fade * (3 - 2 * fade);
      var burstAge = bursting ? t - burstTime : -1;
      var pulse = 0;
      if (burstAge >= 0) {
        pulse = Math.max(0, 1 - burstAge / 0.55);
        pulse = pulse * pulse;
      }

      drawClouds(t, fade, pulse);
      drawStars(t, fade);

      ctx.globalCompositeOperation = 'lighter';
      if (burstAge >= 0) drawBurstFx(t, burstAge, fade);
      drawTrail(t, fade);
      drawParticles(t, fade);
      drawHead(t, fade);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
    }

    function frame(now) {
      if (stopped) return;
      rafId = requestAnimationFrame(frame);
      var dt = (now - lastFrame) / 1000;
      if (!(dt > 0)) dt = 0.016;
      dt = Math.min(dt, 0.05);
      lastFrame = now;
      var t = (now - startTime) / 1000;
      update(t, dt);
      if (stopped) return;
      render(t);
    }

    function onResize() {
      layout();
    }

    layout();
    window.addEventListener('resize', onResize);
    startTime = nowMs();
    lastFrame = startTime;
    // 首帧先把完整的星空画出来
    update(0, 0.016);
    render(0);
    rafId = requestAnimationFrame(frame);

    return {
      burst: burstNow,
      stop: stop,
    };
  }

  window.MeteorSky = { play: play };
})();
