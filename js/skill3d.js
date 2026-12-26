/* ============================================================
 * 星愿物语 · 卡牌技能发动 3D 演出「星愿成真」
 * ------------------------------------------------------------
 * 基于本地打包的 Three.js（js/vendor/three.bundle.min.js）：
 *   ① 蓄势：元素法阵展开，星屑螺旋汇聚，3D 卡牌翻转入场
 *   ② 爆发：闪光、冲击波、星芒与 Bloom 泛光、全屏色散
 *   ③ 成真：卡牌悬浮、陀螺星环环绕、余韵星尘飘散
 * 接口：
 *   var ctl = Skill3D.play(canvas, {
 *     rarity, element, art, emoji,
 *     onCharge(), onBurst(), onReveal()
 *   });
 *   ctl.skip(); // 跳过演出：立刻触发 onBurst + onReveal
 *   ctl.stop(); // 停止并释放 WebGL 资源（不触发回调）
 * 若创建 WebGL 失败，play() 返回 null，由调用方降级到 2D 结果弹窗。
 * ============================================================ */
(function () {
  'use strict';

  if (!window.THREE) return;
  var T = window.THREE;
  var TAU = Math.PI * 2;

  var clamp = T.MathUtils.clamp;
  function smooth(a, b, x) {
    x = clamp((x - a) / (b - a), 0, 1);
    return x * x * (3 - 2 * x);
  }
  function easeOutCubic(x) { x = clamp(x, 0, 1); return 1 - Math.pow(1 - x, 3); }
  function easeOutBack(x) {
    x = clamp(x, 0, 1);
    var c1 = 1.70158, c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
  }
  function rand(a, b) { return a + Math.random() * (b - a); }
  function arr(c, mul) {
    mul = mul == null ? 1 : mul;
    return [c.r * mul, c.g * mul, c.b * mul];
  }
  function hexToRgb(hex) {
    var h = String(hex || '').replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    if (!isFinite(n)) return [255, 255, 255];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  /* ---------------- 能力检测 / 画质档位 ---------------- */
  var supportedCache = null;
  function supported() {
    if (supportedCache !== null) return supportedCache;
    try {
      var c = document.createElement('canvas');
      var gl = c.getContext('webgl2');
      if (!gl) { supportedCache = false; return false; }
      var lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
      supportedCache = true;
      return true;
    } catch (e) { supportedCache = false; return false; }
  }

  function detectQuality() {
    try {
      var w = window.innerWidth || 1000, h = window.innerHeight || 700;
      var cores = navigator.hardwareConcurrency || 4;
      var mem = navigator.deviceMemory || 4;
      var touch = ('ontouchstart' in window) || (navigator.maxTouchPoints || 0) > 0;
      var small = Math.min(w, h) < 620;
      if (small || touch || cores <= 4 || mem <= 2) return 'medium';
      return 'high';
    } catch (e) { return 'medium'; }
  }

  /* ---------------- 配色 ---------------- */
  var ELEMENT_COLORS = {
    fire: { main: '#ff8a5c', bright: '#ffe9d6', deep: '#c9273b' },
    water: { main: '#5fc8ff', bright: '#e8f7ff', deep: '#1f52ea' },
    wind: { main: '#7ff0c2', bright: '#effff8', deep: '#129e85' },
    thunder: { main: '#b98cff', bright: '#f3e9ff', deep: '#5a2ce0' },
    grass: { main: '#b4ee7e', bright: '#f3ffe6', deep: '#2a8f45' },
    ice: { main: '#aeeeff', bright: '#f3fdff', deep: '#2f7ee8' },
    rock: { main: '#ffd07a', bright: '#fff6df', deep: '#b86a1e' },
  };

  function makePalette(element, isFive) {
    var ec = ELEMENT_COLORS[element] || ELEMENT_COLORS.rock;
    var mainHex = isFive ? '#ffd166' : '#c39bff';
    var brightHex = isFive ? '#fff6d6' : '#f3e6ff';
    var deepHex = isFive ? '#ff9422' : '#6d3cf0';
    return {
      main: new T.Color(mainHex),
      bright: new T.Color(brightHex),
      deep: new T.Color(deepHex),
      white: new T.Color('#ffffff'),
      elMain: new T.Color(ec.main),
      elBright: new T.Color(ec.bright),
      elDeep: new T.Color(ec.deep),
      css: {
        main: mainHex, bright: brightHex, deep: deepHex,
        elMain: ec.main, elBright: ec.bright, elDeep: ec.deep,
      },
    };
  }

  /* ============================================================
   * 贴图生成
   * ============================================================ */
  function makeGlowTexture() {
    var s = 128, c = document.createElement('canvas');
    c.width = c.height = s;
    var g = c.getContext('2d');
    var gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.14, 'rgba(255,255,255,0.92)');
    gr.addColorStop(0.34, 'rgba(255,255,255,0.42)');
    gr.addColorStop(0.64, 'rgba(255,255,255,0.1)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, s, s);
    var t = new T.CanvasTexture(c);
    t.colorSpace = T.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  }

  function makeNebulaTexture(pal, qualityName) {
    var w = qualityName === 'medium' ? 768 : 1024;
    var h = w / 2;
    var c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    var g = c.getContext('2d');

    var bg = g.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#01030a');
    bg.addColorStop(0.5, '#04071a');
    bg.addColorStop(1, '#050417');
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);

    var rgb = {
      elMain: hexToRgb(pal.css.elMain),
      elBright: hexToRgb(pal.css.elBright),
      elDeep: hexToRgb(pal.css.elDeep),
      main: hexToRgb(pal.css.main),
      deep: hexToRgb(pal.css.deep),
    };
    var blobCols = [
      rgb.elDeep, rgb.elMain, rgb.elMain, rgb.main, rgb.deep,
      [44, 62, 200], [82, 56, 226], [30, 106, 200], [188, 76, 170],
    ];
    function blob(x, y, r, col, alpha) {
      for (var k = -1; k <= 1; k++) {
        var gx = x + k * w;
        var grad = g.createRadialGradient(gx, y, 0, gx, y, r);
        grad.addColorStop(0, 'rgba(' + col[0] + ',' + col[1] + ',' + col[2] + ',' + alpha + ')');
        grad.addColorStop(0.45, 'rgba(' + col[0] + ',' + col[1] + ',' + col[2] + ',' + (alpha * 0.42) + ')');
        grad.addColorStop(1, 'rgba(' + col[0] + ',' + col[1] + ',' + col[2] + ',0)');
        g.fillStyle = grad;
        g.fillRect(gx - r, y - r, r * 2, r * 2);
      }
    }

    g.globalCompositeOperation = 'lighter';
    var blobs = qualityName === 'medium' ? 12 : 18;
    for (var i = 0; i < blobs; i++) {
      blob(
        Math.random() * w,
        h * (0.18 + Math.random() * 0.64),
        90 + Math.random() * 240,
        blobCols[(Math.random() * blobCols.length) | 0],
        0.028 + Math.random() * 0.054
      );
    }
    // 斜贯夜空的银河带
    for (var j = 0; j < 110; j++) {
      var tt = j / 110;
      var bx = tt * w + (Math.random() - 0.5) * 70;
      var by = h * 0.5 + Math.sin(tt * TAU * 0.9 + 0.7) * h * 0.16 + (Math.random() - 0.5) * h * 0.22;
      blob((bx + w) % w, by, 12 + Math.random() * 48, blobCols[(Math.random() * blobCols.length) | 0], 0.016 + Math.random() * 0.034);
    }
    // 星点
    var starCount = qualityName === 'medium' ? 240 : 420;
    for (var s = 0; s < starCount; s++) {
      var sx = Math.random() * w, sy = Math.random() * h;
      var rad = Math.random() < 0.88 ? 0.5 + Math.random() * 0.9 : 1.1 + Math.random() * 1.2;
      var a = 0.2 + Math.random() * 0.55;
      var tint = Math.random() < 0.22 ? [255, 232, 190] : (Math.random() < 0.35 ? [200, 214, 255] : [235, 240, 255]);
      g.fillStyle = 'rgba(' + tint[0] + ',' + tint[1] + ',' + tint[2] + ',' + a + ')';
      g.beginPath();
      g.arc(sx, sy, rad, 0, TAU);
      g.fill();
    }
    // 两极压暗
    g.globalCompositeOperation = 'source-over';
    var vg = g.createLinearGradient(0, 0, 0, h);
    vg.addColorStop(0, 'rgba(2,4,12,0.9)');
    vg.addColorStop(0.2, 'rgba(2,4,12,0)');
    vg.addColorStop(0.8, 'rgba(2,4,12,0)');
    vg.addColorStop(1, 'rgba(2,4,12,0.92)');
    g.fillStyle = vg;
    g.fillRect(0, 0, w, h);

    var tex = new T.CanvasTexture(c);
    tex.colorSpace = T.SRGBColorSpace;
    tex.wrapS = T.RepeatWrapping;
    tex.wrapT = T.ClampToEdgeWrapping;
    tex.minFilter = T.LinearFilter;
    tex.magFilter = T.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }

  function roundRectPath(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }

  // 把卡面绘制到 Canvas 上，再贴到 3D 卡牌平面
  function makeCardTexture(art, emoji, pal, rarity) {
    var W = 512, H = 682;
    var c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    var g = c.getContext('2d');
    var tex = new T.CanvasTexture(c);
    tex.colorSpace = T.SRGBColorSpace;
    try { tex.anisotropy = 4; } catch (e) { /* ignore */ }

    var img = null;
    var css = pal.css;
    var emojiText = emoji || '✨';

    function drawEmoji() {
      g.save();
      var rg = g.createRadialGradient(W / 2, H * 0.43, 12, W / 2, H * 0.43, 235);
      rg.addColorStop(0, 'rgba(255,255,255,0.36)');
      rg.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = rg;
      g.fillRect(0, 0, W, H);
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = '230px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
      g.shadowColor = 'rgba(0,0,0,0.45)';
      g.shadowBlur = 22;
      g.shadowOffsetY = 10;
      g.fillText(emojiText, W / 2, H * 0.43);
      g.restore();
    }

    function draw() {
      g.clearRect(0, 0, W, H);
      g.save();
      roundRectPath(g, 10, 10, W - 20, H - 20, 42);
      g.clip();

      var bg = g.createLinearGradient(0, 0, W * 0.35, H);
      bg.addColorStop(0, css.elMain);
      bg.addColorStop(0.16, css.elMain);
      bg.addColorStop(0.52, css.elDeep);
      bg.addColorStop(1, '#0a1032');
      g.fillStyle = bg;
      g.fillRect(0, 0, W, H);

      var hi = g.createRadialGradient(W * 0.3, H * 0.14, 10, W * 0.3, H * 0.14, 360);
      hi.addColorStop(0, 'rgba(255,255,255,0.09)');
      hi.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = hi;
      g.fillRect(0, 0, W, H);

      if (img && img.naturalWidth) {
        var sc = Math.max(W / img.naturalWidth, H / img.naturalHeight);
        var dw = img.naturalWidth * sc, dh = img.naturalHeight * sc;
        g.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
      } else {
        drawEmoji();
      }

      // 底部暗角，让星星更清楚
      var shade = g.createLinearGradient(0, H * 0.5, 0, H);
      shade.addColorStop(0, 'rgba(4,7,20,0)');
      shade.addColorStop(1, 'rgba(4,7,20,0.9)');
      g.fillStyle = shade;
      g.fillRect(0, H * 0.48, W, H * 0.52);

      // 斜向高光
      g.save();
      g.globalCompositeOperation = 'lighter';
      var glare = g.createLinearGradient(0, 0, W, H * 0.72);
      glare.addColorStop(0.24, 'rgba(255,255,255,0)');
      glare.addColorStop(0.42, 'rgba(255,255,255,0.22)');
      glare.addColorStop(0.56, 'rgba(255,255,255,0)');
      g.fillStyle = glare;
      g.fillRect(0, 0, W, H);
      g.restore();

      // 星级
      g.save();
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = 'bold 42px "PingFang SC","Microsoft YaHei",sans-serif';
      g.shadowColor = css.main;
      g.shadowBlur = 16;
      g.fillStyle = css.main;
      var stars = '';
      for (var i = 0; i < rarity; i++) stars += '★';
      g.fillText(stars, W / 2, H - 64);
      g.restore();
      g.restore();

      // 外框
      roundRectPath(g, 12, 12, W - 24, H - 24, 40);
      g.lineWidth = 9;
      g.strokeStyle = css.main;
      g.stroke();
      roundRectPath(g, 26, 26, W - 52, H - 52, 30);
      g.lineWidth = 2.5;
      g.strokeStyle = 'rgba(255,255,255,0.42)';
      g.stroke();

      // 四角星点
      g.save();
      g.fillStyle = css.bright;
      g.shadowColor = css.main;
      g.shadowBlur = 12;
      var pts = [[46, 46], [W - 46, 46], [46, H - 46], [W - 46, H - 46]];
      for (var p = 0; p < pts.length; p++) {
        g.beginPath();
        g.arc(pts[p][0], pts[p][1], 4, 0, TAU);
        g.fill();
      }
      g.restore();

      tex.needsUpdate = true;
    }

    draw();
    if (art && art.type === 'img' && art.src) {
      var im = new Image();
      im.onload = function () { img = im; draw(); };
      im.onerror = function () { img = null; };
      im.src = art.src;
    }
    return tex;
  }

  /* ============================================================
   * GLSL 着色器
   * ============================================================ */
  var UV_VERT = `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `;

  var STAR_VERT = `
    uniform float uTime;
    uniform float uScale;
    attribute vec3 aColor;
    attribute float aSize;
    attribute float aPhase;
    attribute float aFlare;
    varying vec3 vColor;
    varying float vTw;
    varying float vFlare;
    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * mv;
      float dist = max(1.0, -mv.z);
      gl_PointSize = clamp(aSize * uScale / dist, 1.0, 40.0);
      vColor = aColor;
      vFlare = aFlare;
      vTw = 0.62 + 0.38 * sin(uTime * (0.8 + aPhase * 2.2) + aPhase * 37.0);
    }
  `;
  var STAR_FRAG = `
    precision highp float;
    uniform float uBright;
    varying vec3 vColor;
    varying float vTw;
    varying float vFlare;
    void main() {
      vec2 q = gl_PointCoord - 0.5;
      float d = length(q);
      if (d > 0.5) discard;
      float core = pow(1.0 - smoothstep(0.0, 0.5, d), 2.2);
      float spikes = 0.0;
      if (vFlare > 0.5) {
        float sx = (1.0 - smoothstep(0.0, 0.5, abs(q.y) * 28.0)) * (1.0 - smoothstep(0.0, 0.5, abs(q.x)));
        float sy = (1.0 - smoothstep(0.0, 0.5, abs(q.x) * 28.0)) * (1.0 - smoothstep(0.0, 0.5, abs(q.y)));
        spikes = (sx + sy) * 0.7;
      }
      float a = core * 1.15 + spikes;
      gl_FragColor = vec4(vColor * a * vTw * uBright * 1.45, 1.0);
    }
  `;

  var POINT_VERT = `
    uniform float uTime;
    uniform float uScale;
    attribute vec3 aColor;
    attribute float aSize;
    attribute float aAlpha;
    attribute float aPhase;
    varying vec3 vColor;
    varying float vAlpha;
    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * mv;
      float dist = max(0.8, -mv.z);
      gl_PointSize = clamp(aSize * uScale / dist, 1.0, 120.0);
      float tw = 0.72 + 0.28 * sin(uTime * 16.0 + aPhase);
      vColor = aColor;
      vAlpha = aAlpha * tw;
    }
  `;
  var POINT_FRAG = `
    precision highp float;
    varying vec3 vColor;
    varying float vAlpha;
    void main() {
      vec2 q = gl_PointCoord - 0.5;
      float d = length(q);
      if (d > 0.5) discard;
      float halo = pow(1.0 - smoothstep(0.0, 0.5, d), 2.2);
      float core = pow(1.0 - smoothstep(0.0, 0.22, d), 2.0);
      vec3 col = vColor * (halo * 1.15 + core * 1.9) + vec3(core) * 0.55;
      gl_FragColor = vec4(col * vAlpha, 1.0);
    }
  `;

  var SEAL_FRAG = `
    precision highp float;
    uniform float uTime;
    uniform float uOpacity;
    uniform vec3 uColorA;
    uniform vec3 uColorB;
    varying vec2 vUv;
    const float TAU = 6.2831853;
    float ring(float r, float rad, float w) {
      return 1.0 - smoothstep(0.0, w, abs(r - rad));
    }
    float band(float r, float a, float b, float f) {
      return smoothstep(a - f, a + f, r) * (1.0 - smoothstep(b - f, b + f, r));
    }
    void main() {
      vec2 p = (vUv - 0.5) * 2.0;
      float r = length(p);
      if (r > 1.0) discard;
      float ang = atan(p.y, p.x);
      float a01 = ang / TAU + 0.5;
      float t = uTime;
      float lines = 0.0;

      // 外圈
      lines += ring(r, 0.945, 0.006) * 0.95;
      lines += ring(r, 0.905, 0.003) * 0.55;
      float tOut = abs(fract((a01 + t * 0.012) * 72.0 + 0.5) - 0.5);
      lines += (1.0 - smoothstep(0.05, 0.2, tOut)) * band(r, 0.83, 0.885, 0.004) * 0.85;

      // 中圈（反向旋转）
      lines += ring(r, 0.74, 0.007) * 0.85;
      lines += ring(r, 0.70, 0.0035) * 0.6;
      float seg = step(0.32, fract((a01 - t * 0.024) * 12.0));
      lines += ring(r, 0.645, 0.014) * seg * 0.78;
      lines += ring(r, 0.60, 0.0035) * 0.5;

      // 内圈刻度
      float tIn = abs(fract((a01 - t * 0.018) * 48.0 + 0.5) - 0.5);
      lines += (1.0 - smoothstep(0.04, 0.18, tIn)) * band(r, 0.50, 0.56, 0.004) * 0.68;

      // 中心旋转几何
      float c1 = cos(t * 0.09), s1 = sin(t * 0.09);
      vec2 q1 = vec2(c1 * p.x - s1 * p.y, s1 * p.x + c1 * p.y);
      float diamond = abs(abs(q1.x) + abs(q1.y) - 0.34);
      lines += (1.0 - smoothstep(0.0, 0.015, diamond)) * 0.75;
      float c2 = cos(-t * 0.065), s2 = sin(-t * 0.065);
      vec2 q2 = vec2(c2 * p.x - s2 * p.y, s2 * p.x + c2 * p.y);
      float square = abs(max(abs(q2.x), abs(q2.y)) - 0.22);
      lines += (1.0 - smoothstep(0.0, 0.012, square)) * 0.68;
      lines += ring(r, 0.45, 0.0055) * 0.72;
      lines += ring(r, 0.10, 0.006) * 0.9;
      lines += ring(r, 0.045, 0.02) * 1.55;

      // 四角星芒
      float starField = pow(abs(q1.x) + 0.001, 0.62) + pow(abs(q1.y) + 0.001, 0.62);
      float starLine = abs(starField - pow(0.47, 0.62));
      lines += (1.0 - smoothstep(0.0, 0.016, starLine)) * band(r, 0.07, 0.48, 0.02) * 0.58;

      float pulse = 0.82 + 0.18 * sin(t * 2.6);
      float edgeFade = 1.0 - smoothstep(0.95, 1.0, r);
      vec3 col = mix(uColorA, uColorB, clamp(lines * 0.5 + (1.0 - r) * 0.4, 0.0, 1.0));
      float alpha = lines * 1.5 * edgeFade * pulse;
      gl_FragColor = vec4(col * alpha * uOpacity * 1.1, 1.0);
    }
  `;

  var SHOCK_FRAG = `
    precision highp float;
    uniform float uProgress;
    uniform float uOpacity;
    uniform vec3 uColor;
    varying vec2 vUv;
    void main() {
      vec2 p = (vUv - 0.5) * 2.0;
      float r = length(p);
      float R = mix(0.04, 0.98, 1.0 - pow(max(0.0, 1.0 - uProgress), 2.6));
      float ring = 1.0 - smoothstep(0.0, 0.032, abs(r - R));
      float halo = (1.0 - smoothstep(0.0, 0.2, abs(r - R))) * 0.2;
      float fade = pow(max(1.0 - uProgress, 0.0), 1.5) * uOpacity;
      float a = (ring + halo) * fade * (1.0 - smoothstep(0.95, 1.0, r));
      gl_FragColor = vec4(uColor * a * 1.6, 1.0);
    }
  `;

  var RAYS_FRAG = `
    precision highp float;
    uniform float uTime;
    uniform float uIntensity;
    uniform vec3 uColorA;
    uniform vec3 uColorB;
    varying vec2 vUv;
    void main() {
      vec2 p = vUv * 2.0 - 1.0;
      float r = length(p);
      if (r > 1.0) discard;
      float ang = atan(p.y, p.x);
      float rays = 0.0;
      rays += pow(abs(cos(ang * 5.0 + uTime * 0.55)), 10.0) * 0.55;
      rays += pow(abs(cos(ang * 9.0 - uTime * 0.34 + 0.7)), 18.0) * 0.34;
      rays += pow(abs(sin(ang * 14.0 + uTime * 0.22)), 26.0) * 0.22;
      float fall = pow(max(0.0, 1.0 - r), 1.75);
      float a = rays * fall;
      float core = pow(max(0.0, 1.0 - r * 2.1), 2.6);
      vec3 col = mix(uColorA, uColorB, clamp(a * 1.4 + core, 0.0, 1.0));
      float alpha = a * 1.5 + core * 0.85;
      gl_FragColor = vec4(col * alpha * uIntensity * 1.35, 1.0);
    }
  `;

  var CINE_FRAG = `
    precision highp float;
    uniform sampler2D tDiffuse;
    uniform float uRadial;
    uniform float uAberration;
    uniform float uFlash;
    uniform float uVignette;
    uniform vec3 uFlashColor;
    varying vec2 vUv;
    void main() {
      vec2 c = vUv - 0.5;
      float dist = length(c);
      vec3 col = vec3(0.0);
      if (uRadial > 0.004) {
        for (int i = 0; i < 8; i++) {
          float f = 1.0 - uRadial * 0.085 * float(i);
          vec2 uv = 0.5 + c * f;
          float ab = uAberration * 0.012 * dist;
          col.r += texture2D(tDiffuse, 0.5 + c * f * (1.0 + ab)).r;
          col.g += texture2D(tDiffuse, uv).g;
          col.b += texture2D(tDiffuse, 0.5 + c * f * (1.0 - ab)).b;
        }
        col /= 8.0;
      } else {
        float ab = uAberration * 0.01 * dist;
        col.r = texture2D(tDiffuse, 0.5 + c * (1.0 + ab)).r;
        col.g = texture2D(tDiffuse, vUv).g;
        col.b = texture2D(tDiffuse, 0.5 + c * (1.0 - ab)).b;
      }
      float vig = 1.0 - smoothstep(0.3, 1.02, dist);
      col *= mix(1.0, vig, uVignette);
      col += uFlashColor * uFlash * (0.42 + 0.72 * (1.0 - smoothstep(0.0, 0.78, dist)));
      gl_FragColor = vec4(col, 1.0);
    }
  `;

  /* ============================================================
   * play()
   * ============================================================ */
  function play(canvas, options) {
    if (!canvas || !supported()) return null;
    var opts = options || {};
    var rarity = Number(opts.rarity) >= 5 ? 5 : 4;
    var isFive = rarity >= 5;
    var pal = makePalette(opts.element, isFive);
    var qualityName = opts.quality || detectQuality();
    var Q = qualityName === 'medium' ? {
      name: 'medium', maxDpr: 1.5, maxPixels: 1200000,
      stars: 420, maxParticles: 460, burst: 170, gatherRate: 95,
      dustMax: 26,
    } : {
      name: 'high', maxDpr: 2, maxPixels: 2200000,
      stars: 820, maxParticles: 900, burst: 300, gatherRate: 150,
      dustMax: 46,
    };

    var renderer;
    try {
      renderer = new T.WebGLRenderer({
        canvas: canvas, antialias: false, alpha: false,
        powerPreference: 'high-performance', stencil: false, depth: true,
      });
    } catch (e) {
      return null;
    }
    renderer.outputColorSpace = T.SRGBColorSpace;
    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.setClearColor(0x03050f, 1);

    var scene = new T.Scene();
    var camera = new T.PerspectiveCamera(48, 1, 0.1, 220);

    var textures = [];
    var materialsToDispose = [];
    var geometriesToDispose = [];
    function trackMat(m) { materialsToDispose.push(m); return m; }
    function trackGeo(g) { geometriesToDispose.push(g); return g; }
    function trackTex(t) { textures.push(t); return t; }

    /* ---------------- 贴图 ---------------- */
    var glowTex = trackTex(makeGlowTexture());
    var nebulaTex = trackTex(makeNebulaTexture(pal, qualityName));
    var cardTex = trackTex(makeCardTexture(opts.art, opts.emoji, pal, rarity));

    /* ---------------- 星空穹顶 ---------------- */
    var skyMat = trackMat(new T.MeshBasicMaterial({
      map: nebulaTex, side: T.BackSide, depthWrite: false, depthTest: false,
    }));
    var skyMesh = new T.Mesh(trackGeo(new T.SphereGeometry(140, 32, 16)), skyMat);
    skyMesh.renderOrder = -10;
    skyMesh.frustumCulled = false;
    scene.add(skyMesh);

    /* ---------------- 三维星场 ---------------- */
    var starUniforms = { uTime: { value: 0 }, uScale: { value: 600 }, uBright: { value: 1 } };
    var starMat = trackMat(new T.ShaderMaterial({
      uniforms: starUniforms, vertexShader: STAR_VERT, fragmentShader: STAR_FRAG,
      transparent: true, depthTest: false, depthWrite: false, blending: T.AdditiveBlending,
    }));
    var starGeo = trackGeo(new T.BufferGeometry());
    (function buildStars() {
      var n = Q.stars;
      var pos = new Float32Array(n * 3);
      var col = new Float32Array(n * 3);
      var size = new Float32Array(n);
      var phase = new Float32Array(n);
      var flare = new Float32Array(n);
      var starCols = [
        arr(new T.Color('#c6dcff')), arr(new T.Color('#d9c8ff')),
        arr(new T.Color('#fff0cf')), arr(pal.elBright), arr(pal.bright),
      ];
      for (var i = 0; i < n; i++) {
        var u = Math.random() * 2 - 1;
        var th = Math.random() * TAU;
        var s = Math.sqrt(1 - u * u);
        var rad = 48 + Math.pow(Math.random(), 0.7) * 130;
        pos[i * 3] = Math.cos(th) * s * rad;
        pos[i * 3 + 1] = u * rad * 0.85;
        pos[i * 3 + 2] = Math.sin(th) * s * rad;
        var c = starCols[(Math.random() * starCols.length) | 0];
        var bright = 0.55 + Math.random() * 0.55;
        col[i * 3] = c[0] * bright;
        col[i * 3 + 1] = c[1] * bright;
        col[i * 3 + 2] = c[2] * bright;
        var fl = Math.random() < 0.065 ? 1 : 0;
        flare[i] = fl;
        size[i] = fl ? 0.46 + Math.random() * 0.34 : 0.13 + Math.pow(Math.random(), 2.0) * 0.34;
        phase[i] = Math.random();
      }
      starGeo.setAttribute('position', new T.BufferAttribute(pos, 3));
      starGeo.setAttribute('aColor', new T.BufferAttribute(col, 3));
      starGeo.setAttribute('aSize', new T.BufferAttribute(size, 1));
      starGeo.setAttribute('aPhase', new T.BufferAttribute(phase, 1));
      starGeo.setAttribute('aFlare', new T.BufferAttribute(flare, 1));
      var starPoints = new T.Points(starGeo, starMat);
      starPoints.frustumCulled = false;
      starPoints.renderOrder = -9;
      scene.add(starPoints);
    })();

    /* ---------------- 法阵舞台（水平面） ---------------- */
    var stageGroup = new T.Group();
    stageGroup.position.set(0, -1.35, 0);
    scene.add(stageGroup);

    var sealGeo = trackGeo(new T.PlaneGeometry(4.6, 4.6));
    var sealUniforms = {
      uTime: { value: 0 }, uOpacity: { value: 0 },
      uColorA: { value: pal.elMain.clone() }, uColorB: { value: pal.main.clone() },
    };
    var sealMat = trackMat(new T.ShaderMaterial({
      uniforms: sealUniforms, vertexShader: UV_VERT, fragmentShader: SEAL_FRAG,
      transparent: true, depthTest: false, depthWrite: false,
      blending: T.AdditiveBlending, side: T.DoubleSide,
    }));
    var sealMesh = new T.Mesh(sealGeo, sealMat);
    sealMesh.rotation.x = -Math.PI / 2;
    sealMesh.renderOrder = 1;
    sealMesh.frustumCulled = false;
    stageGroup.add(sealMesh);

    // 法阵冲击波（沿地面扩散）
    var shockwaves = [];
    function addShockwave(delay, dur, op) {
      var u = {
        uProgress: { value: 0 }, uOpacity: { value: 0 },
        uColor: { value: pal.main.clone() },
      };
      var m = trackMat(new T.ShaderMaterial({
        uniforms: u, vertexShader: UV_VERT, fragmentShader: SHOCK_FRAG,
        transparent: true, depthTest: false, depthWrite: false,
        blending: T.AdditiveBlending, side: T.DoubleSide,
      }));
      var mesh = new T.Mesh(sealGeo, m);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = 0.01;
      mesh.renderOrder = 2;
      mesh.frustumCulled = false;
      mesh.visible = false;
      stageGroup.add(mesh);
      shockwaves.push({ mesh: mesh, mat: m, delay: delay, dur: dur, op: op });
    }
    addShockwave(0, 0.95, 0.72);
    addShockwave(0.14, 0.85, 0.5);
    if (isFive) addShockwave(0.28, 0.9, 0.38);

    // 面向镜头的冲击波光环
    var bbShockUniforms = {
      uProgress: { value: 0 }, uOpacity: { value: 0 },
      uColor: { value: pal.main.clone().lerp(pal.elBright, 0.35) },
    };
    var bbShockMat = trackMat(new T.ShaderMaterial({
      uniforms: bbShockUniforms, vertexShader: UV_VERT, fragmentShader: SHOCK_FRAG,
      transparent: true, depthTest: false, depthWrite: false,
      blending: T.AdditiveBlending, side: T.DoubleSide,
    }));
    var bbShock = new T.Mesh(trackGeo(new T.PlaneGeometry(4.8, 4.8)), bbShockMat);
    bbShock.position.set(0, 0.12, 0);
    bbShock.renderOrder = 7;
    bbShock.frustumCulled = false;
    bbShock.visible = false;
    scene.add(bbShock);

    /* ---------------- 3D 卡牌 ---------------- */
    var cardRoot = new T.Group();
    cardRoot.position.set(0, 0.12, 0);
    scene.add(cardRoot);

    // 背后星芒
    var raysUniforms = {
      uTime: { value: 0 }, uIntensity: { value: 0 },
      uColorA: { value: pal.elMain.clone() }, uColorB: { value: pal.main.clone() },
    };
    var raysMat = trackMat(new T.ShaderMaterial({
      uniforms: raysUniforms, vertexShader: UV_VERT, fragmentShader: RAYS_FRAG,
      transparent: true, depthTest: false, depthWrite: false,
      blending: T.AdditiveBlending, side: T.DoubleSide,
    }));
    var raysMesh = new T.Mesh(trackGeo(new T.PlaneGeometry(5.4, 5.4)), raysMat);
    raysMesh.position.set(0, 0.02, -0.32);
    raysMesh.renderOrder = 3;
    raysMesh.frustumCulled = false;
    cardRoot.add(raysMesh);

    var cardGroup = new T.Group();
    cardRoot.add(cardGroup);

    // 卡牌柔光
    var haloMat = trackMat(new T.MeshBasicMaterial({
      map: glowTex, color: pal.main.clone().multiplyScalar(1.1),
      transparent: true, opacity: 0, blending: T.AdditiveBlending,
      depthTest: false, depthWrite: false,
    }));
    var haloMesh = new T.Mesh(trackGeo(new T.PlaneGeometry(3.6, 4.3)), haloMat);
    haloMesh.position.set(0, 0, -0.08);
    haloMesh.renderOrder = 4;
    haloMesh.frustumCulled = false;
    cardGroup.add(haloMesh);

    // 元素色内层柔光
    var halo2Mat = trackMat(new T.MeshBasicMaterial({
      map: glowTex, color: pal.elMain.clone().multiplyScalar(1.2),
      transparent: true, opacity: 0, blending: T.AdditiveBlending,
      depthTest: false, depthWrite: false,
    }));
    var halo2Mesh = new T.Mesh(trackGeo(new T.PlaneGeometry(2.7, 3.3)), halo2Mat);
    halo2Mesh.position.set(0, 0, -0.05);
    halo2Mesh.renderOrder = 4;
    halo2Mesh.frustumCulled = false;
    cardGroup.add(halo2Mesh);

    var cardMat = trackMat(new T.MeshBasicMaterial({
      map: cardTex, transparent: true, alphaTest: 0.02,
      side: T.DoubleSide, color: new T.Color(0.8, 0.8, 0.86),
    }));
    var cardMesh = new T.Mesh(trackGeo(new T.PlaneGeometry(1.6, 2.1333)), cardMat);
    cardMesh.renderOrder = 6;
    cardMesh.frustumCulled = false;
    cardGroup.add(cardMesh);

    /* ---------------- 3D 陀螺星环 ---------------- */
    var hoopRoot = new T.Group();
    cardRoot.add(hoopRoot);
    var hoops = [];
    (function buildHoops() {
      var defs = [
        { r: 1.36, tube: 0.012, col: pal.main, hdr: 1.2, baseTilt: 0.42, tiltAmp: 0.12, spin: 0.55, phase: 0.0, op: 0.9 },
        { r: 1.54, tube: 0.008, col: pal.elMain, hdr: 1.35, baseTilt: 1.12, tiltAmp: 0.1, spin: -0.42, phase: 1.4, op: 0.7 },
      ];
      if (isFive) {
        defs.push({ r: 1.72, tube: 0.006, col: pal.bright, hdr: 1.1, baseTilt: 0.78, tiltAmp: 0.08, spin: 0.32, phase: 2.6, op: 0.55 });
      }
      for (var i = 0; i < defs.length; i++) {
        var d = defs[i];
        var geo = trackGeo(new T.TorusGeometry(d.r, d.tube, 8, 120));
        var mat = trackMat(new T.MeshBasicMaterial({
          color: d.col.clone().multiplyScalar(d.hdr),
          transparent: true, opacity: 0,
          blending: T.AdditiveBlending, depthTest: false, depthWrite: false,
        }));
        var pivot = new T.Group();
        var tilt = new T.Group();
        var mesh = new T.Mesh(geo, mat);
        mesh.frustumCulled = false;
        mesh.renderOrder = 5;
        tilt.add(mesh);
        pivot.add(tilt);
        hoopRoot.add(pivot);
        hoops.push({ pivot: pivot, tilt: tilt, mat: mat, def: d });
      }
    })();

    /* ---------------- 粒子系统 ---------------- */
    var MAXP = Q.maxParticles;
    var particles = [];
    var dustCount = 0;
    var pPos = new Float32Array(MAXP * 3);
    var pCol = new Float32Array(MAXP * 3);
    var pSize = new Float32Array(MAXP);
    var pAlpha = new Float32Array(MAXP);
    var pPhase = new Float32Array(MAXP);
    var pGeo = trackGeo(new T.BufferGeometry());
    pGeo.setAttribute('position', new T.BufferAttribute(pPos, 3));
    pGeo.setAttribute('aColor', new T.BufferAttribute(pCol, 3));
    pGeo.setAttribute('aSize', new T.BufferAttribute(pSize, 1));
    pGeo.setAttribute('aAlpha', new T.BufferAttribute(pAlpha, 1));
    pGeo.setAttribute('aPhase', new T.BufferAttribute(pPhase, 1));
    pGeo.setDrawRange(0, 0);
    var pUniforms = { uTime: { value: 0 }, uScale: { value: 600 } };
    var pMat = trackMat(new T.ShaderMaterial({
      uniforms: pUniforms, vertexShader: POINT_VERT, fragmentShader: POINT_FRAG,
      transparent: true, depthTest: false, depthWrite: false, blending: T.AdditiveBlending,
    }));
    var pPoints = new T.Points(pGeo, pMat);
    pPoints.frustumCulled = false;
    pPoints.renderOrder = 8;
    scene.add(pPoints);

    var chargeCols = [
      arr(pal.elMain, 1.5), arr(pal.elBright, 1.75),
      arr(pal.main, 1.6), arr(pal.bright, 1.8), arr(pal.white, 1.5),
    ];
    var burstCols = [
      arr(pal.main, 1.6), arr(pal.main, 1.6), arr(pal.elMain, 1.6),
      arr(pal.bright, 1.8), arr(pal.elBright, 1.8),
      arr(pal.deep, 1.5), arr(pal.elDeep, 1.55), arr(pal.white, 1.5),
    ];
    var dustCols = [arr(pal.elMain, 1.35), arr(pal.main, 1.35), arr(pal.bright, 1.45)];

    function spawnGather() {
      if (particles.length >= MAXP - Q.burst - 30) return;
      var c = chargeCols[(Math.random() * chargeCols.length) | 0];
      particles.push({
        kind: 'gather', age: 0, life: rand(0.55, 0.95),
        a0: Math.random() * TAU, r0: rand(1.0, 2.4) * stageScale,
        y0: rand(-1.25, 1.05) * stageScale, arc: rand(0.1, 0.55) * stageScale,
        spin: rand(1.3, 2.8), size: rand(0.035, 0.125),
        r: c[0], g: c[1], b: c[2], ph: Math.random() * TAU,
        x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, drag: 0, grav: 0,
      });
    }

    function spawnDust() {
      if (particles.length >= MAXP - 10 || dustCount >= Q.dustMax) return;
      var c = dustCols[(Math.random() * dustCols.length) | 0];
      particles.push({
        kind: 'dust', age: 0, life: rand(2.2, 4.4),
        x: rand(-2.6, 2.6) * Math.max(stageScale, 0.6),
        y: rand(-1.25, 2.3),
        z: rand(-2.0, 1.5),
        vx: rand(-0.08, 0.08), vy: rand(0.05, 0.22), vz: rand(-0.06, 0.06),
        drag: 0, grav: 0, size: rand(0.028, 0.07),
        r: c[0], g: c[1], b: c[2], ph: Math.random() * TAU,
      });
      dustCount++;
    }

    function spawnBurst() {
      var n = Q.burst;
      for (var i = 0; i < n; i++) {
        if (particles.length >= MAXP) break;
        var th = Math.random() * TAU;
        var cp = rand(-0.78, 0.95);
        var sp = Math.sqrt(Math.max(0, 1 - cp * cp));
        var spd = rand(1.6, 7.6) * (Math.random() < 0.15 ? 1.4 : 1) * Math.max(stageScale, 0.72);
        var c = burstCols[(Math.random() * burstCols.length) | 0];
        particles.push({
          kind: 'burst', age: 0, life: rand(0.6, 1.6),
          x: rand(-0.1, 0.1), y: 0.12 + rand(-0.1, 0.1), z: rand(-0.1, 0.1),
          vx: Math.cos(th) * sp * spd,
          vy: cp * spd * 0.85 + rand(0.2, 0.9),
          vz: Math.sin(th) * sp * spd * 0.6,
          drag: rand(1.4, 2.6), grav: rand(0.5, 1.6),
          size: rand(0.04, Math.random() < 0.15 ? 0.22 : 0.13),
          r: c[0], g: c[1], b: c[2], ph: Math.random() * TAU,
        });
      }
    }

    function updateParticles(dt, t) {
      var w = 0;
      for (var i = 0; i < particles.length; i++) {
        var p = particles[i];
        p.age += dt;
        var f = p.age / p.life;
        var alive = f < 1;
        var alpha = 0;
        if (alive) {
          if (p.kind === 'gather') {
            var e = f * f;
            var ang = p.a0 + p.spin * f * (0.35 + 0.65 * f);
            var rad = p.r0 * (1 - e) + 0.05;
            p.x = Math.cos(ang) * rad;
            p.z = Math.sin(ang) * rad;
            p.y = p.y0 + (0.12 - p.y0) * e + Math.sin(f * Math.PI) * p.arc;
            alpha = smooth(0, 0.14, f) * (1 - smooth(0.72, 1, f));
          } else if (p.kind === 'dust') {
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.z += p.vz * dt;
            alpha = smooth(0, 0.22, f) * (1 - smooth(0.68, 1, f)) * 0.85;
          } else {
            var k = Math.exp(-p.drag * dt);
            p.vx *= k;
            p.vy = p.vy * k - p.grav * dt;
            p.vz *= k;
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.z += p.vz * dt;
            alpha = smooth(0, 0.06, f) * Math.pow(Math.max(0, 1 - f), 1.35);
          }
          if (w !== i) particles[w] = p;
          pPos[w * 3] = p.x;
          pPos[w * 3 + 1] = p.y;
          pPos[w * 3 + 2] = p.z;
          pCol[w * 3] = p.r;
          pCol[w * 3 + 1] = p.g;
          pCol[w * 3 + 2] = p.b;
          pSize[w] = p.size;
          pAlpha[w] = alpha;
          pPhase[w] = p.ph;
          w++;
        } else if (p.kind === 'dust') {
          dustCount = Math.max(0, dustCount - 1);
        }
      }
      particles.length = w;
      pGeo.setDrawRange(0, w);
      pGeo.attributes.position.needsUpdate = true;
      pGeo.attributes.aColor.needsUpdate = true;
      pGeo.attributes.aSize.needsUpdate = true;
      pGeo.attributes.aAlpha.needsUpdate = true;
      pGeo.attributes.aPhase.needsUpdate = true;
      pUniforms.uTime.value = t;
    }

    /* ---------------- 后期处理 ---------------- */
    var composer = null, bloomPass = null, cinePass = null, outputPass = null;
    try {
      composer = new T.EffectComposer(renderer);
      composer.addPass(new T.RenderPass(scene, camera));
      bloomPass = new T.UnrealBloomPass(new T.Vector2(1, 1), 0.38, 0.45, 0.66);
      composer.addPass(bloomPass);
      cinePass = new T.ShaderPass({
        uniforms: {
          tDiffuse: { value: null },
          uRadial: { value: 0 },
          uAberration: { value: 0.24 },
          uFlash: { value: 0 },
          uVignette: { value: 0.56 },
          uFlashColor: { value: (isFive ? new T.Color(1.5, 1.28, 0.85) : new T.Color(1.05, 0.9, 1.45)) },
        },
        vertexShader: UV_VERT,
        fragmentShader: CINE_FRAG,
      });
      composer.addPass(cinePass);
      outputPass = new T.OutputPass();
      composer.addPass(outputPass);
    } catch (e) {
      try { renderer.dispose(); } catch (e2) { /* ignore */ }
      return null;
    }

    /* ---------------- 状态 ---------------- */
    var W = 1, H = 1, dpr = 1, aspect = 1;
    var camDist = 6.25;
    var stageScale = 1;
    var cardBaseScale = 1;
    var chargeDur = 0.82;
    var revealDelay = 0.88;
    var elapsed = 0;
    var lastNow = 0;
    var rafId = 0;
    var stopped = false;
    var burstStarted = false;
    var burstAt = 0;
    var revealFired = false;
    var gatherAcc = 0;
    var dustAcc = 0;

    /* ---------------- 布局 ---------------- */
    function updateLayout() {
      var visH = 2 * camDist * Math.tan(T.MathUtils.degToRad(camera.fov / 2));
      var visW = visH * aspect;
      stageScale = clamp(visW / 4.65, 0.45, 1.0);
      var targetH = (aspect >= 1.12 ? 0.48 : 0.4) * visH;
      cardBaseScale = clamp(targetH / 2.133, 0.82, 1.28);
      cardRoot.scale.setScalar(cardBaseScale);
      bbShock.scale.setScalar(cardBaseScale);
    }

    function resize() {
      var rect = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : null;
      W = Math.max(1, Math.round((rect && rect.width) || window.innerWidth || 1));
      H = Math.max(1, Math.round((rect && rect.height) || window.innerHeight || 1));
      aspect = W / H;
      dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, Q.maxDpr, Math.sqrt(Q.maxPixels / (W * H))));
      renderer.setPixelRatio(dpr);
      renderer.setSize(W, H, false);
      if (composer) {
        composer.setPixelRatio(dpr);
        composer.setSize(W, H);
      }
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      updateLayout();
      var uScale = (H * dpr) / (2 * Math.tan(T.MathUtils.degToRad(camera.fov) / 2));
      starUniforms.uScale.value = uScale;
      pUniforms.uScale.value = uScale;
    }

    /* ---------------- 事件推进 ---------------- */
    function fireCharge() {
      if (opts.onCharge) {
        try { opts.onCharge(); } catch (e) { /* ignore */ }
      }
    }

    function startBurst(atElapsed) {
      if (burstStarted) return;
      burstStarted = true;
      burstAt = atElapsed;
      spawnBurst();
      if (opts.onBurst) {
        try { opts.onBurst(); } catch (e) { /* ignore */ }
      }
    }

    function fireReveal() {
      if (revealFired) return;
      revealFired = true;
      if (opts.onReveal) {
        try { opts.onReveal(); } catch (e) { console.error(e); }
      }
    }

    function skipNow() {
      if (stopped) return;
      if (!burstStarted) startBurst(elapsed);
      fireReveal();
    }

    /* ---------------- 每帧更新 ---------------- */
    function update(dt) {
      var t = elapsed;
      var c = clamp(t / chargeDur, 0, 1);
      var e = easeOutCubic(c);
      var bt = burstStarted ? t - burstAt : -1;
      var isBurst = burstStarted;

      // 粒子生成
      if (!isBurst) {
        gatherAcc += Q.gatherRate * dt * (0.45 + 0.9 * smooth(0.1, 1, c));
        var guard = 0;
        while (gatherAcc >= 1 && guard++ < 10) {
          gatherAcc -= 1;
          spawnGather();
        }
        if (gatherAcc > 2) gatherAcc = 0;
      }
      dustAcc += dt * (qualityName === 'medium' ? 5 : 8);
      while (dustAcc >= 1) {
        dustAcc -= 1;
        spawnDust();
      }
      updateParticles(dt, t);

      // 天空与星场
      skyMesh.rotation.y = t * 0.012;
      starUniforms.uTime.value = t;
      var baseBright = 1;
      if (isBurst) baseBright = 1.05 + 0.18 * Math.exp(-bt * 4.5);
      starUniforms.uBright.value = smooth(0, 0.35, t) * baseBright;

      // 法阵
      sealUniforms.uTime.value = t;
      var sealOp;
      var stagePulse;
      if (!isBurst) {
        sealOp = smooth(0, 0.3, c) * (0.34 + 0.44 * c) * (0.86 + 0.14 * Math.sin(t * 6.5));
        stagePulse = 0.42 + 0.58 * easeOutCubic(clamp(t / 0.55, 0, 1));
      } else {
        var fadeOut = 1 - smooth(revealDelay + 0.15, revealDelay + 0.95, bt);
        sealOp = (0.68 + 0.4 * Math.exp(-bt * 4.5)) * fadeOut;
        stagePulse = 1 + 0.07 * Math.exp(-bt * 5) + 0.015 * Math.sin(bt * 7);
      }
      sealUniforms.uOpacity.value = sealOp;
      stageGroup.scale.setScalar(stageScale * stagePulse);
      stageGroup.rotation.y = t * 0.05;

      // 地面冲击波
      for (var wi = 0; wi < shockwaves.length; wi++) {
        var sw = shockwaves[wi];
        var sp = isBurst ? (bt - sw.delay) / sw.dur : -1;
        if (sp <= 0 || sp >= 1) {
          sw.mesh.visible = false;
        } else {
          sw.mesh.visible = true;
          sw.mat.uniforms.uProgress.value = sp;
          sw.mat.uniforms.uOpacity.value = sw.op;
        }
      }

      // 面向镜头的冲击波
      if (isBurst) {
        var bp = bt / 0.78;
        if (bp > 0 && bp < 1) {
          bbShock.visible = true;
          bbShock.quaternion.copy(camera.quaternion);
          bbShockUniforms.uProgress.value = bp;
          bbShockUniforms.uOpacity.value = 0.72;
        } else {
          bbShock.visible = false;
        }
      } else {
        bbShock.visible = false;
      }

      // 3D 卡牌
      var cardScale;
      var cardY;
      if (!isBurst) {
        cardY = -0.95 + 0.95 * e;
        cardScale = 0.52 + 0.48 * easeOutBack(c);
        cardGroup.rotation.y = -1.18 * (1 - e) + Math.sin(t * 0.9) * 0.05;
        cardGroup.rotation.x = -0.22 * (1 - e) + Math.sin(t * 1.3) * 0.025;
        cardGroup.rotation.z = Math.sin(t * 0.8) * 0.025;
      } else {
        cardY = 0.035 * Math.sin(bt * 2.2) * smooth(0.2, 0.8, bt);
        cardScale = 1 + 0.15 * Math.exp(-bt * 4.6) + 0.022 * Math.sin(bt * 12) * Math.exp(-bt * 2.2);
        cardGroup.rotation.y = Math.sin(bt * 1.5) * 0.1 * (1 - smooth(0, 1.2, bt)) + Math.sin(bt * 1.8) * 0.03;
        cardGroup.rotation.x = Math.sin(bt * 1.9) * 0.045;
        cardGroup.rotation.z = Math.sin(bt * 1.4) * 0.035;
      }
      cardGroup.position.y = cardY;
      cardGroup.scale.setScalar(Math.max(0.01, cardScale));
      cardMat.opacity = smooth(0.02, 0.3, t);

      // 卡牌柔光
      var haloOp, haloScale;
      if (!isBurst) {
        haloOp = 0.07 + 0.3 * c * c + 0.04 * Math.sin(t * 8) * c;
        haloScale = 0.86 + 0.2 * c + 0.04 * Math.sin(t * 5);
      } else {
        haloOp = 0.16 + 0.56 * Math.exp(-bt * 3.1) + 0.04 * Math.sin(t * 5);
        haloScale = 0.98 + 0.2 * (1 - Math.exp(-bt * 5)) + 0.05 * Math.sin(bt * 7);
      }
      haloMat.opacity = clamp(haloOp, 0, 1.2);
      halo2Mat.opacity = clamp(haloOp * 0.7, 0, 1.0);
      var hs = haloScale * cardScale;
      haloMesh.scale.setScalar(hs);
      halo2Mesh.scale.setScalar(hs);

      // 背后星芒
      raysUniforms.uTime.value = t;
      var rayIntensity;
      if (!isBurst) {
        rayIntensity = 0.04 + 0.28 * smooth(0.3, 1, c);
      } else {
        rayIntensity = 0.2 + 0.62 * Math.exp(-bt * 2.3) + 0.05 * Math.sin(t * 2.4);
        rayIntensity *= 1 - smooth(revealDelay + 0.2, revealDelay + 0.95, bt);
      }
      raysUniforms.uIntensity.value = rayIntensity;
      raysMesh.rotation.z = t * 0.16;

      // 陀螺星环
      hoopRoot.position.y = cardY * 0.9;
      var hoopOp, hoopExpand;
      if (!isBurst) {
        hoopOp = smooth(0.15, 0.75, c) * 0.62;
        hoopExpand = 0.82 + 0.18 * e;
      } else {
        var hoopFade = 1 - smooth(revealDelay + 0.2, revealDelay + 0.95, bt);
        hoopOp = (0.68 + 0.24 * Math.exp(-bt * 4)) * hoopFade;
        hoopExpand = 1 + 0.16 * (1 - Math.exp(-bt * 4)) + 0.015 * Math.sin(bt * 6);
      }
      for (var hi = 0; hi < hoops.length; hi++) {
        var hp = hoops[hi];
        var hd = hp.def;
        hp.mat.opacity = clamp(hoopOp * hd.op * (0.88 + 0.12 * Math.sin(t * 4 + hi * 1.7)), 0, 1);
        hp.tilt.rotation.x = hd.baseTilt + Math.sin(t * 1.4 + hd.phase) * hd.tiltAmp;
        hp.pivot.rotation.y = t * hd.spin + hd.phase;
        hp.pivot.rotation.x = Math.sin(t * 0.9 + hd.phase) * 0.18;
        hp.pivot.scale.setScalar(hoopExpand);
      }

      // 镜头
      var shake = isBurst ? Math.exp(-bt * 6) : 0;
      var orbit = Math.sin(t * 0.35) * 0.55;
      var camZ = camDist + 0.7 * (1 - e);
      camera.position.set(
        orbit + Math.sin(bt * 60 + 1.3) * 0.03 * shake,
        1.02 + Math.sin(t * 0.6) * 0.05 + Math.cos(bt * 53) * 0.025 * shake,
        camZ
      );
      camera.lookAt(0, 0.12, 0);
      camera.updateMatrixWorld();

      // 后期参数
      var flash = 0, radial = 0, aberration = 0.22;
      if (!isBurst) {
        radial = 0.2 * smooth(0.72, 1, c);
        aberration = 0.22 + 0.22 * c * c;
        flash = 0.05 * smooth(0.86, 1, c);
      } else {
        flash = 0.42 * Math.exp(-bt * 7.5);
        radial = 0.72 * Math.exp(-bt * 3.1);
        aberration = 0.24 + 0.55 * Math.exp(-bt * 2.2);
        var settle = smooth(0.9, 1.8, bt);
        aberration = aberration * (1 - settle) + 0.2 * settle;
      }
      cinePass.uniforms.uFlash.value = flash * smooth(0, 0.2, t);
      cinePass.uniforms.uRadial.value = radial;
      cinePass.uniforms.uAberration.value = aberration;
      if (bloomPass) {
        var bloomBase = isFive ? 0.46 : 0.38;
        var bloomBoost = isBurst ? 0.42 * Math.exp(-bt * 3.6) : 0.14 * c * c;
        bloomPass.strength = bloomBase + bloomBoost;
      }
      renderer.toneMappingExposure = 1.0 + (isBurst ? 0.18 * Math.exp(-bt * 6.5) : 0);

      // 时间线触发
      if (!burstStarted && t >= chargeDur) startBurst(t);
      if (burstStarted && !revealFired && bt >= revealDelay) fireReveal();
      if (burstStarted && bt > revealDelay + 2.2) stop();
    }

    function render() {
      composer.render();
    }

    function frame(now) {
      if (stopped) return;
      rafId = requestAnimationFrame(frame);
      var dt = (now - lastNow) / 1000;
      if (!(dt > 0)) dt = 0.016;
      dt = Math.min(dt, 0.1);
      lastNow = now;
      elapsed += dt;
      update(dt);
      if (stopped) return;
      render();
    }

    function onResize() {
      if (stopped) return;
      resize();
    }

    function onContextLost(ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      if (stopped) return;
      fireReveal();
      stop();
    }

    function stop() {
      if (stopped) return;
      stopped = true;
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      window.removeEventListener('resize', onResize);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      try {
        for (var i = 0; i < geometriesToDispose.length; i++) geometriesToDispose[i].dispose();
        for (var j = 0; j < materialsToDispose.length; j++) materialsToDispose[j].dispose();
        for (var k = 0; k < textures.length; k++) textures[k].dispose();
      } catch (e) { /* ignore */ }
      try {
        if (composer && composer.dispose) composer.dispose();
      } catch (e) { /* ignore */ }
      try {
        renderer.dispose();
        renderer.forceContextLoss();
      } catch (e) { /* ignore */ }
    }

    /* ---------------- 启动 ---------------- */
    resize();
    camera.position.set(0, 1.02, camDist);
    camera.lookAt(0, 0.12, 0);
    camera.updateMatrixWorld();
    for (var di = 0; di < Math.min(18, Q.dustMax); di++) spawnDust();
    try {
      renderer.compile(scene, camera);
    } catch (e) { /* ignore */ }
    update(0);
    render();
    lastNow = (window.performance && performance.now) ? performance.now() : Date.now();
    rafId = requestAnimationFrame(frame);
    canvas.addEventListener('webglcontextlost', onContextLost, false);
    fireCharge();

    return {
      skip: skipNow,
      stop: stop,
      quality: Q.name,
    };
  }

  window.Skill3D = {
    supported: supported,
    detectQuality: detectQuality,
    play: play,
  };
})();
