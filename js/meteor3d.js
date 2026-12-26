/* ============================================================
 * 星愿物语 · 3D 流星祈愿演出「星海坠愿」
 * ------------------------------------------------------------
 * 基于本地打包的 Three.js（js/vendor/three.bundle.min.js）：
 *   ① 星空入场：程序化星云穹顶 + 三维星场
 *   ② 星愿共鸣：愿星亮起、星盘浮现、光粒螺旋汇聚
 *   ③ 流星破空：三维贝塞尔俯冲、体积光拖尾、星芒 / 镜头光晕、
 *      动态跟踪镜头与星屑
 *   ④ 坠入星盘：慢动作、闪白、冲击波、3D 陀螺星环、Bloom 爆发
 *   ⑤ 星屑开卡：由 DOM 卡片接手（见 app.js / style.css）
 *
 * 5★ 为金色流星，3★ / 4★ 为紫色流星。
 * 接口与 MeteorSky（Canvas 2D 降级版）一致：
 *   var ctl = Meteor3D.play(canvas, { rarity, onWhoosh, onBurst });
 *   ctl.burst();  // 跳过飞行，立刻爆裂
 *   ctl.stop();   // 停止并释放 WebGL 资源
 * 若创建 WebGL 失败，play() 返回 null，由调用方降级。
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
  // 流星飞行进度：刚出现时迅猛，越靠近星盘越慢，带来距离感与厚重感（保留一点末速度，避免完全停住）
  function flightEase(u) {
    u = clamp(u, 0, 1);
    return 0.82 * (1 - Math.pow(1 - u, 1.9)) + 0.18 * Math.pow(u, 1.3);
  }
  function easeOutBack(x) {
    x = clamp(x, 0, 1);
    var c1 = 1.70158, c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
  }
  function rand(a, b) { return a + Math.random() * (b - a); }

  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  /* ---------------- 能力检测 ---------------- */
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

  function makePalette(isFive) {
    function C(hex) { return new T.Color(hex); }
    if (isFive) {
      return {
        main: C('#ffd166'), bright: C('#fff6d6'), deep: C('#ff9422'),
        accent: C('#ffe49a'), white: C('#ffffff'),
      };
    }
    return {
      main: C('#a970ff'), bright: C('#f3e6ff'), deep: C('#5b2bff'),
      accent: C('#c49bff'), white: C('#ffffff'),
    };
  }
  function arr(c, mul) {
    mul = mul || 1;
    return [c.r * mul, c.g * mul, c.b * mul];
  }

  /* ============================================================
   * 贴图生成（星云、柔光）
   * ============================================================ */
  function makeGlowTexture() {
    var s = 128, c = document.createElement('canvas');
    c.width = c.height = s;
    var g = c.getContext('2d');
    var gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.12, 'rgba(255,255,255,0.92)');
    gr.addColorStop(0.32, 'rgba(255,255,255,0.42)');
    gr.addColorStop(0.62, 'rgba(255,255,255,0.11)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, s, s);
    var t = new T.CanvasTexture(c);
    t.colorSpace = T.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  }

  function makeNebulaTexture(isFive) {
    var w = 1024, h = 512;
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    var g = c.getContext('2d');
    var bg = g.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#02040f');
    bg.addColorStop(0.45, '#070a24');
    bg.addColorStop(1, '#0b0620');
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);

    var rnd = mulberry32(isFive ? 20260501 : 20260417);
    var blobCols = [
      [46, 66, 220], [78, 52, 232], [132, 54, 210],
      [30, 106, 210], [186, 70, 150], [32, 160, 190],
      isFive ? [190, 120, 40] : [110, 84, 236],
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
    // 大团星云
    for (var i = 0; i < 28; i++) {
      var col = blobCols[(rnd() * blobCols.length) | 0];
      blob(rnd() * w, h * (0.16 + rnd() * 0.68), 110 + rnd() * 270, col, 0.055 + rnd() * 0.09);
    }
    // 斜贯夜空的银河带
    for (var j = 0; j < 230; j++) {
      var tt = j / 230;
      var bx = tt * w + (rnd() - 0.5) * 70;
      var by = h * 0.5 + Math.sin(tt * TAU * 1.15 + 0.6) * h * 0.17 + (rnd() - 0.5) * h * 0.24;
      blob((bx + w) % w, by, 14 + rnd() * 64, blobCols[(rnd() * blobCols.length) | 0], 0.03 + rnd() * 0.065);
    }
    // 暗尘带
    g.globalCompositeOperation = 'source-over';
    for (var d = 0; d < 28; d++) {
      var t2 = rnd();
      var dx = t2 * w;
      var dy = h * 0.5 + Math.sin(t2 * TAU * 1.15 + 0.9) * h * 0.12 + (rnd() - 0.5) * h * 0.1;
      var dr = 40 + rnd() * 110;
      for (var k2 = -1; k2 <= 1; k2++) {
        var gx2 = dx + k2 * w;
        var dg = g.createRadialGradient(gx2, dy, 0, gx2, dy, dr);
        dg.addColorStop(0, 'rgba(3,4,14,0.22)');
        dg.addColorStop(1, 'rgba(3,4,14,0)');
        g.fillStyle = dg;
        g.fillRect(gx2 - dr, dy - dr, dr * 2, dr * 2);
      }
    }
    // 细碎星点
    g.globalCompositeOperation = 'lighter';
    for (var s = 0; s < 560; s++) {
      var sx = rnd() * w, sy = rnd() * h;
      var rad = rnd() < 0.88 ? 0.5 + rnd() * 0.9 : 1.2 + rnd() * 1.3;
      var a = 0.22 + rnd() * 0.55;
      var cs = rnd() < 0.2 ? '255,232,190' : (rnd() < 0.3 ? '200,214,255' : '235,240,255');
      g.fillStyle = 'rgba(' + cs + ',' + a + ')';
      g.beginPath();
      g.arc(sx, sy, rad, 0, TAU);
      g.fill();
    }
    // 两极压暗，避免球面极点生硬
    var vg = g.createLinearGradient(0, 0, 0, h);
    vg.addColorStop(0, 'rgba(2,4,12,0.88)');
    vg.addColorStop(0.18, 'rgba(2,4,12,0)');
    vg.addColorStop(0.82, 'rgba(2,4,12,0)');
    vg.addColorStop(1, 'rgba(2,4,12,0.92)');
    g.globalCompositeOperation = 'source-over';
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

  /* ============================================================
   * GLSL 着色器
   * ============================================================ */
  var SKY_VERT = `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `;
  var SKY_FRAG = `
    precision highp float;
    uniform sampler2D uMap;
    uniform float uTime;
    uniform float uBright;
    uniform vec3 uTint;
    uniform float uTintAmt;
    varying vec2 vUv;
    void main() {
      vec3 a = texture2D(uMap, vUv + vec2(uTime * 0.0016, 0.0)).rgb;
      vec3 b = texture2D(uMap, vUv + vec2(0.37 - uTime * 0.0011, 0.0)).rgb;
      vec3 col = mix(a, b, 0.35) * uBright;
      float luma = dot(col, vec3(0.299, 0.587, 0.114));
      col += uTint * (luma * 1.1 + 0.018) * uTintAmt;
      gl_FragColor = vec4(col, 1.0);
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
      gl_PointSize = clamp(aSize * uScale / dist, 1.2, 44.0);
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
      gl_FragColor = vec4(vColor * a * vTw * uBright * 1.5, 1.0);
    }
  `;

  var GATHER_VERT = `
    uniform float uGather;
    uniform float uTime;
    uniform float uScale;
    uniform float uOpacity;
    uniform vec3 uCenter;
    attribute vec3 aColor;
    attribute float aSize;
    attribute float aPhase;
    attribute float aSpeed;
    varying vec3 vColor;
    varying float vAlpha;
    void main() {
      // position 存的是柱坐标 (初始半径, 初始角度, 初始高度)：从星盘上方的星海螺旋落入盘心
      float p = fract(uGather * aSpeed + aPhase);
      float e = p * p;
      float ang = position.y + e * 3.8;
      float r = position.x * (1.0 - e) + 0.035;
      float h = position.z * (1.0 - e) * (1.0 - e * 0.35) + sin(e * 3.14159) * 0.35;
      vec3 wp = uCenter + vec3(cos(ang) * r, 0.16 + h, sin(ang) * r);
      vec4 mv = modelViewMatrix * vec4(wp, 1.0);
      gl_Position = projectionMatrix * mv;
      float alpha = smoothstep(0.0, 0.14, p) * (1.0 - smoothstep(0.82, 1.0, p)) * uOpacity;
      float tw = 0.72 + 0.28 * sin(uTime * 14.0 + aPhase * 40.0);
      vAlpha = alpha * tw;
      vColor = aColor;
      gl_PointSize = clamp(aSize * uScale / max(1.0, -mv.z) * (0.65 + 0.55 * (1.0 - e)), 1.0, 34.0);
    }
  `;
  var GATHER_FRAG = `
    precision highp float;
    varying vec3 vColor;
    varying float vAlpha;
    void main() {
      vec2 q = gl_PointCoord - 0.5;
      float d = length(q);
      if (d > 0.5) discard;
      float halo = pow(1.0 - smoothstep(0.0, 0.5, d), 2.2);
      float core = pow(1.0 - smoothstep(0.0, 0.22, d), 2.0);
      vec3 col = vColor * (halo * 1.2 + core * 2.0) + vec3(core) * 0.5;
      gl_FragColor = vec4(col * vAlpha, 1.0);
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

  var LINE_VERT = `
    attribute vec3 aColor;
    attribute float aAlpha;
    varying vec3 vColor;
    varying float vAlpha;
    void main() {
      vColor = aColor;
      vAlpha = aAlpha;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `;
  var LINE_FRAG = `
    precision highp float;
    varying vec3 vColor;
    varying float vAlpha;
    void main() {
      gl_FragColor = vec4(vColor * 2.2 * vAlpha, 1.0);
    }
  `;

  var RIBBON_VERT = `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `;
  var RIBBON_FRAG = `
    precision highp float;
    uniform float uTime;
    uniform float uIntensity;
    uniform vec3 uColorDeep;
    uniform vec3 uColorMain;
    uniform vec3 uColorBright;
    varying vec2 vUv;
    void main() {
      float k = vUv.x;
      float v = vUv.y * 2.0 - 1.0;
      float across = max(1.0 - abs(v), 0.0);
      float outer = pow(across, 2.0);
      float core = pow(across, 7.0);
      float fade = pow(max(1.0 - k, 0.0), 1.25);
      float ripple = 0.78 + 0.22 * sin(k * 42.0 - uTime * 22.0 + v * 2.0);
      vec3 col = mix(uColorDeep, uColorMain, outer) * outer * ripple + uColorBright * core * 1.7;
      gl_FragColor = vec4(col * fade * uIntensity * 2.0, 1.0);
    }
  `;

  var FLARE_VERT = `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `;
  var FLARE_FRAG = `
    precision highp float;
    uniform float uRot;
    uniform float uIntensity;
    uniform vec3 uColorMain;
    uniform vec3 uColorBright;
    varying vec2 vUv;
    void main() {
      vec2 p = vUv * 2.0 - 1.0;
      float r = length(p);
      if (r > 1.0) discard;
      float ang = atan(p.y, p.x) + uRot;
      float mainRays = pow(abs(cos(ang)), 46.0) + pow(abs(sin(ang)), 46.0);
      float diagRays = pow(abs(cos(2.0 * (ang + 0.35))), 70.0) * 0.32;
      float rays = mainRays + diagRays;
      float fall = pow(max(0.0, 1.0 - r), 2.4);
      float center = pow(max(0.0, 1.0 - r * 2.4), 3.0);
      float a = rays * fall * 1.15 + center * 0.85;
      vec3 col = mix(uColorMain, uColorBright, clamp(center + rays * fall * 0.5, 0.0, 1.0));
      gl_FragColor = vec4(col * a * uIntensity * 2.3, 1.0);
    }
  `;

  var ANAMORPHIC_FRAG = `
    precision highp float;
    uniform float uIntensity;
    uniform vec3 uColor;
    varying vec2 vUv;
    void main() {
      vec2 p = vUv * 2.0 - 1.0;
      float line = exp(-pow(p.y * 5.5, 2.0)) * pow(max(0.0, 1.0 - abs(p.x)), 2.6);
      float core = exp(-pow(p.y * 15.0, 2.0)) * pow(max(0.0, 1.0 - abs(p.x)), 5.0);
      vec3 col = uColor * (line * 0.7 + core * 1.25) + vec3(1.0) * core * 0.35;
      gl_FragColor = vec4(col * uIntensity, 1.0);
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
      lines += ring(r, 0.945, 0.0055) * 0.9;
      lines += ring(r, 0.905, 0.0028) * 0.55;
      float tOut = abs(fract((a01 + t * 0.01) * 72.0 + 0.5) - 0.5);
      lines += (1.0 - smoothstep(0.05, 0.2, tOut)) * band(r, 0.83, 0.885, 0.004) * 0.85;

      // 中圈（反向旋转）
      lines += ring(r, 0.74, 0.0065) * 0.85;
      lines += ring(r, 0.70, 0.0035) * 0.6;
      float seg = step(0.32, fract((a01 - t * 0.02) * 12.0));
      lines += ring(r, 0.645, 0.014) * seg * 0.75;
      lines += ring(r, 0.60, 0.0035) * 0.5;

      // 内圈刻度
      float tIn = abs(fract((a01 - t * 0.015) * 48.0 + 0.5) - 0.5);
      lines += (1.0 - smoothstep(0.04, 0.18, tIn)) * band(r, 0.50, 0.56, 0.004) * 0.65;

      // 中心旋转几何
      float c1 = cos(t * 0.07), s1 = sin(t * 0.07);
      vec2 q1 = vec2(c1 * p.x - s1 * p.y, s1 * p.x + c1 * p.y);
      float diamond = abs(abs(q1.x) + abs(q1.y) - 0.34);
      lines += (1.0 - smoothstep(0.0, 0.014, diamond)) * 0.72;
      float c2 = cos(-t * 0.05), s2 = sin(-t * 0.05);
      vec2 q2 = vec2(c2 * p.x - s2 * p.y, s2 * p.x + c2 * p.y);
      float square = abs(max(abs(q2.x), abs(q2.y)) - 0.22);
      lines += (1.0 - smoothstep(0.0, 0.011, square)) * 0.65;
      lines += ring(r, 0.45, 0.0055) * 0.7;
      lines += ring(r, 0.10, 0.006) * 0.9;
      lines += ring(r, 0.045, 0.02) * 1.5;

      // 四角星芒
      float starField = pow(abs(q1.x) + 0.001, 0.62) + pow(abs(q1.y) + 0.001, 0.62);
      float starLine = abs(starField - pow(0.47, 0.62));
      lines += (1.0 - smoothstep(0.0, 0.016, starLine)) * band(r, 0.07, 0.48, 0.02) * 0.55;

      float pulse = 0.82 + 0.18 * sin(t * 2.4);
      float edgeFade = 1.0 - smoothstep(0.95, 1.0, r);
      vec3 col = mix(uColorA, uColorB, clamp(lines * 0.5 + (1.0 - r) * 0.4, 0.0, 1.0));
      float alpha = lines * 1.45 * edgeFade * pulse;
      gl_FragColor = vec4(col * alpha * uOpacity * 1.05, 1.0);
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
      float ring = 1.0 - smoothstep(0.0, 0.042, abs(r - R));
      float halo = (1.0 - smoothstep(0.0, 0.24, abs(r - R))) * 0.32;
      float fade = pow(max(1.0 - uProgress, 0.0), 1.55) * uOpacity;
      float a = (ring + halo) * fade * (1.0 - smoothstep(0.95, 1.0, r));
      gl_FragColor = vec4(uColor * a * 1.5, 1.0);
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
  var CINE_VERT = `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `;

  // 水平星盘的深色底盘：给法阵垫一层柔和的暗场，让星盘像悬浮在星海里的舞台
  var STAGE_FRAG = `
    precision highp float;
    uniform vec3 uTint;
    uniform float uOpacity;
    varying vec2 vUv;
    void main() {
      vec2 p = (vUv - 0.5) * 2.0;
      float r = length(p);
      if (r > 1.0) discard;
      float inner = 1.0 - smoothstep(0.52, 1.0, r);
      float rim = smoothstep(0.68, 0.96, r) * (1.0 - smoothstep(0.96, 1.0, r));
      vec3 col = vec3(0.012, 0.016, 0.045) + uTint * (0.045 * rim + 0.018 * inner);
      float a = (inner * 0.78 + rim * 0.22) * uOpacity;
      gl_FragColor = vec4(col, a);
    }
  `;

  // 爆裂时从盘心升起的光柱（圆柱壳体，双面叠加呈现体积感）
  var PILLAR_FRAG = `
    precision highp float;
    uniform float uTime;
    uniform float uOpacity;
    uniform vec3 uColorA;
    uniform vec3 uColorB;
    varying vec2 vUv;
    void main() {
      float h = vUv.y;
      float fade = pow(max(1.0 - h, 0.0), 1.7);
      float core = pow(max(1.0 - h, 0.0), 3.0);
      float flick = 0.84 + 0.16 * sin(h * 26.0 - uTime * 16.0);
      vec3 col = mix(uColorA, uColorB, core) * (core * 2.1 + fade * 0.55) * flick;
      gl_FragColor = vec4(col * fade * uOpacity * 1.35, 1.0);
    }
  `;

  /* ============================================================
   * play()
   * ============================================================ */
  function play(canvas, options) {
    if (!canvas || !supported()) return null;
    var opts = options || {};
    var rarity = Number(opts.rarity) || 3;
    var isFive = rarity >= 5;
    var pal = makePalette(isFive);
    var qualityName = opts.quality || detectQuality();
    var Q = qualityName === 'medium' ? {
      name: 'medium', maxDpr: 1.5, maxPixels: 1300000,
      stars: 900, gather: 170, maxParticles: 1000,
      emitRate: 180, burst: isFive ? 460 : (rarity === 4 ? 330 : 280),
      streaks: isFive ? 160 : 105, shards: isFive ? 12 : 8,
      stardust: isFive ? 70 : 0,
    } : {
      name: 'high', maxDpr: 2, maxPixels: 2400000,
      stars: 1750, gather: 340, maxParticles: 1750,
      emitRate: 320, burst: isFive ? 780 : (rarity === 4 ? 560 : 470),
      streaks: isFive ? 320 : 200, shards: isFive ? 22 : 14,
      stardust: isFive ? 130 : 0,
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
    renderer.toneMappingExposure = 0.96;
    renderer.setClearColor(0x02030c, 1);

    var scene = new T.Scene();
    var camera = new T.PerspectiveCamera(55, 1, 0.1, 700);
    // 水平星盘舞台：CENTER 在盘面中心 (y=0)，LOOK 是镜头注视点，BURST 是流星落点（略高于盘面）
    var CENTER = new T.Vector3(0, 0, -7);
    var LOOK = new T.Vector3(0, 0.16, -7);
    var BURST = new T.Vector3(0, 0.2, -7);
    // 镜头从星盘斜上方约 32° 俯视（所有位置都高于盘面）
    var CAM_START = new T.Vector3(0, 7.4, 4.2);
    var CAM_PUSH = new T.Vector3(0, 6.0, 2.6);
    var CAM_FLY = new T.Vector3(0, 6.5, 1.8);
    var CAM_BURST = new T.Vector3(0, 5.8, 2.4);

    var gatherDur = 0.95;
    var flightDur = isFive ? 1.85 : (rarity === 4 ? 1.55 : 1.45);
    var trailDur = isFive ? 0.85 : 0.72;
    var burstCount = Q.burst + Q.stardust;

    var W = 1, H = 1, dpr = 1, aspect = 1;
    var diskSize = 8.8;
    var diskRadius = 4.4;

    /* ---------------- 贴图 / 材质 ---------------- */
    var glowTex = makeGlowTexture();
    var nebulaTex = makeNebulaTexture(isFive);
    var textures = [glowTex, nebulaTex];
    var materialsToDispose = [];
    var geometriesToDispose = [];
    function trackMat(m) { materialsToDispose.push(m); return m; }
    function trackGeo(g) { geometriesToDispose.push(g); return g; }

    /* ---------------- 天空穹顶 ---------------- */
    var skyUniforms = {
      uMap: { value: nebulaTex },
      uTime: { value: 0 },
      uBright: { value: 1 },
      uTint: { value: pal.main.clone() },
      uTintAmt: { value: 0 },
    };
    var skyMat = trackMat(new T.ShaderMaterial({
      uniforms: skyUniforms, vertexShader: SKY_VERT, fragmentShader: SKY_FRAG,
      side: T.BackSide, depthWrite: false, depthTest: false,
    }));
    var skyGeo = trackGeo(new T.SphereGeometry(300, 48, 24));
    var skyMesh = new T.Mesh(skyGeo, skyMat);
    skyMesh.renderOrder = -10;
    skyMesh.frustumCulled = false;
    scene.add(skyMesh);

    /* ---------------- 三维星场 ---------------- */
    var starsGroup = new T.Group();
    scene.add(starsGroup);
    var starUniforms = {
      uTime: { value: 0 }, uScale: { value: 600 }, uBright: { value: 1 },
    };
    var starMat = trackMat(new T.ShaderMaterial({
      uniforms: starUniforms, vertexShader: STAR_VERT, fragmentShader: STAR_FRAG,
      transparent: true, depthTest: false, depthWrite: false, blending: T.AdditiveBlending,
    }));
    (function buildStars() {
      var n = Q.stars;
      var pos = new Float32Array(n * 3);
      var col = new Float32Array(n * 3);
      var size = new Float32Array(n);
      var phase = new Float32Array(n);
      var flare = new Float32Array(n);
      var starCols = [
        arr(new T.Color('#c6dcff')), arr(new T.Color('#c6dcff')),
        arr(new T.Color('#fff0cf')), arr(new T.Color('#e2d6ff')),
      ];
      for (var i = 0; i < n; i++) {
        // 球壳上的均匀方向
        var u = Math.random() * 2 - 1;
        var th = Math.random() * TAU;
        var s = Math.sqrt(1 - u * u);
        var rad = 54 + Math.pow(Math.random(), 0.7) * 138;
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
      var g = trackGeo(new T.BufferGeometry());
      g.setAttribute('position', new T.BufferAttribute(pos, 3));
      g.setAttribute('aColor', new T.BufferAttribute(col, 3));
      g.setAttribute('aSize', new T.BufferAttribute(size, 1));
      g.setAttribute('aPhase', new T.BufferAttribute(phase, 1));
      g.setAttribute('aFlare', new T.BufferAttribute(flare, 1));
      var points = new T.Points(g, starMat);
      points.frustumCulled = false;
      points.renderOrder = 1;
      starsGroup.add(points);
    })();

    /* ---------------- 水平星盘舞台 ---------------- */
    var AXIS_X = new T.Vector3(1, 0, 0);
    var AXIS_Y = new T.Vector3(0, 1, 0);
    var spinQuat = new T.Quaternion();
    var shardGeo = trackGeo(new T.OctahedronGeometry(1, 0));
    var sealGeo = trackGeo(new T.PlaneGeometry(1, 1));

    // 深色底盘：给法阵垫一层暗场，让星盘像悬浮在星海里的舞台
    var stageUniforms = { uTint: { value: pal.deep.clone() }, uOpacity: { value: 0 } };
    var stageMat = trackMat(new T.ShaderMaterial({
      uniforms: stageUniforms, vertexShader: FLARE_VERT, fragmentShader: STAGE_FRAG,
      transparent: true, depthTest: false, depthWrite: false, side: T.DoubleSide,
    }));
    var stageMesh = new T.Mesh(sealGeo, stageMat);
    stageMesh.position.set(CENTER.x, -0.015, CENTER.z);
    stageMesh.rotation.x = -Math.PI / 2;
    stageMesh.renderOrder = 2;
    stageMesh.frustumCulled = false;
    scene.add(stageMesh);

    // 星盘法阵（水平铺在舞台平面上）
    var sealUniforms = {
      uTime: { value: 0 }, uOpacity: { value: 0 },
      uColorA: { value: pal.main.clone() }, uColorB: { value: pal.bright.clone() },
    };
    var sealMat = trackMat(new T.ShaderMaterial({
      uniforms: sealUniforms, vertexShader: FLARE_VERT, fragmentShader: SEAL_FRAG,
      transparent: true, depthTest: false, depthWrite: false, blending: T.AdditiveBlending, side: T.DoubleSide,
    }));
    var sealMesh = new T.Mesh(sealGeo, sealMat);
    sealMesh.position.set(CENTER.x, 0.02, CENTER.z);
    sealMesh.renderOrder = 3;
    sealMesh.frustumCulled = false;
    scene.add(sealMesh);

    /* ---------------- 盘面轨道环 / 3D 陀螺星环 ---------------- */
    var hoopsGroup = new T.Group();
    hoopsGroup.position.copy(CENTER);
    scene.add(hoopsGroup);
    var hoops = [];
    (function buildHoops() {
      // 半径以“盘半径 = 1”为单位，之后按实际盘半径整体缩放
      var defs = [
        { m: 1.0, tube: 0.0075, y: 0.0, col: pal.main, hdr: 1.15, burstOp: 0.95, gatherOp: 0.62, baseTilt: Math.PI / 2, tiltAmp: 0.02, precY: 0, precSp: 0, tiltW: 0.7, phase: 0 },
        { m: 1.15, tube: 0.006, y: 0.035, col: pal.accent, hdr: 1.0, burstOp: 0.84, gatherOp: 0.3, baseTilt: Math.PI / 2 - 0.2, tiltAmp: 0.06, precY: 0.42, precSp: 0.4, tiltW: 0.55, phase: 1.1 },
        { m: 1.3, tube: 0.006, y: 0.06, col: pal.deep, hdr: 1.2, burstOp: 0.7, gatherOp: 0, baseTilt: Math.PI / 2 - 0.95, tiltAmp: 0.1, precY: -0.3, precSp: 0.4, tiltW: 0.5, phase: 2.3 },
      ];
      if (isFive) {
        defs.push({ m: 1.46, tube: 0.005, y: 0.08, col: pal.bright, hdr: 0.95, burstOp: 0.62, gatherOp: 0, baseTilt: Math.PI / 2 + 0.7, tiltAmp: 0.08, precY: 0.22, precSp: 0.4, tiltW: 0.45, phase: 3.4 });
      }
      for (var i = 0; i < defs.length; i++) {
        var d = defs[i];
        var geo = trackGeo(new T.TorusGeometry(d.m, d.tube, 8, 140));
        var mat = trackMat(new T.MeshBasicMaterial({
          color: d.col.clone().multiplyScalar(d.hdr),
          transparent: true, opacity: 0, blending: T.AdditiveBlending,
          depthTest: false, depthWrite: false,
        }));
        var pivot = new T.Group();
        pivot.position.y = d.y;
        var tilt = new T.Group();
        var mesh = new T.Mesh(geo, mat);
        mesh.frustumCulled = false;
        mesh.renderOrder = 4;
        tilt.add(mesh);
        pivot.add(tilt);
        hoopsGroup.add(pivot);
        hoops.push({ pivot: pivot, tilt: tilt, mesh: mesh, mat: mat, def: d });
      }
    })();

    // 沿星盘轨道运行的星辉晶体（让盘面旋转有可见的参照物）
    var orbiterMats = [
      trackMat(new T.MeshBasicMaterial({ color: pal.main.clone().multiplyScalar(1.45), transparent: true, opacity: 1, blending: T.AdditiveBlending, depthTest: false, depthWrite: false })),
      trackMat(new T.MeshBasicMaterial({ color: pal.bright.clone().multiplyScalar(1.45), transparent: true, opacity: 1, blending: T.AdditiveBlending, depthTest: false, depthWrite: false })),
      trackMat(new T.MeshBasicMaterial({ color: pal.deep.clone().multiplyScalar(1.55), transparent: true, opacity: 1, blending: T.AdditiveBlending, depthTest: false, depthWrite: false })),
    ];
    var orbiters = [];
    (function buildOrbiters() {
      var defs = [
        { m: 1.0, speed: 0.62, phase: 0.4, col: 0 },
        { m: 1.15, speed: -0.48, phase: 2.1, col: 1 },
        { m: 1.0, speed: 0.5, phase: 3.6, col: 2 },
        { m: 1.15, speed: -0.58, phase: 5.0, col: 1 },
      ];
      if (isFive) defs.push({ m: 1.3, speed: 0.34, phase: 1.2, col: 1 });
      for (var i = 0; i < defs.length; i++) {
        var d = defs[i];
        var mesh = new T.Mesh(shardGeo, orbiterMats[d.col]);
        mesh.frustumCulled = false;
        mesh.renderOrder = 7;
        scene.add(mesh);
        orbiters.push({ mesh: mesh, def: d });
      }
    })();

    /* ---------------- 冲击波光环（盘面透视扩散 + 面向镜头的全屏光环） ---------------- */
    var shockwaves = [];
    (function buildShocks() {
      var defs = [
        { flat: true, delay: 0, dur: 0.9, scaleK: 1.9, color: pal.main, mul: 1.0, op: 1 },
        { flat: true, delay: 0.12, dur: 1.1, scaleK: 2.5, color: pal.bright, mul: 0.82, op: 0.85 },
        { flat: false, delay: 0, dur: 0.8, scaleK: 0, color: pal.main, mul: 1.05, op: 1 },
      ];
      for (var i = 0; i < defs.length; i++) {
        var d = defs[i];
        var mat = trackMat(new T.ShaderMaterial({
          uniforms: {
            uProgress: { value: 0 }, uOpacity: { value: 0 },
            uColor: { value: d.color.clone().multiplyScalar(d.mul) },
          },
          vertexShader: FLARE_VERT, fragmentShader: SHOCK_FRAG,
          transparent: true, depthTest: false, depthWrite: false, blending: T.AdditiveBlending, side: T.DoubleSide,
        }));
        var mesh = new T.Mesh(sealGeo, mat);
        if (d.flat) {
          mesh.position.set(CENTER.x, 0.05 + i * 0.05, CENTER.z);
          mesh.rotation.x = -Math.PI / 2;
        } else {
          mesh.position.set(BURST.x, BURST.y + 0.1, BURST.z);
          mesh.scale.set(14, 14, 1);
        }
        mesh.renderOrder = 5;
        mesh.frustumCulled = false;
        mesh.visible = false;
        scene.add(mesh);
        shockwaves.push({ mesh: mesh, mat: mat, def: d });
      }
    })();

    /* ---------------- 盘心光柱 ---------------- */
    var pillarGroup = new T.Group();
    pillarGroup.position.copy(CENTER);
    scene.add(pillarGroup);
    var pillars = [];
    (function buildPillars() {
      var defs = [
        { top: 0.075, bottom: 0.26, height: 8.6, op: 0.82 },
        { top: 0.2, bottom: 0.72, height: 6.4, op: 0.26 },
      ];
      for (var i = 0; i < defs.length; i++) {
        var d = defs[i];
        var geo = trackGeo(new T.CylinderGeometry(d.top, d.bottom, 1, 28, 1, true));
        var mat = trackMat(new T.ShaderMaterial({
          uniforms: {
            uTime: { value: 0 }, uOpacity: { value: 0 },
            uColorA: { value: pal.main.clone() }, uColorB: { value: pal.bright.clone() },
          },
          vertexShader: FLARE_VERT, fragmentShader: PILLAR_FRAG,
          transparent: true, depthTest: false, depthWrite: false,
          blending: T.AdditiveBlending, side: T.DoubleSide,
        }));
        var mesh = new T.Mesh(geo, mat);
        mesh.renderOrder = 6;
        mesh.frustumCulled = false;
        mesh.visible = false;
        pillarGroup.add(mesh);
        pillars.push({ mesh: mesh, mat: mat, def: d });
      }
    })();

    /* ---------------- 爆裂核心闪光精灵 ---------------- */
    function makeSprite(color, opacity, order) {
      var mat = trackMat(new T.SpriteMaterial({
        map: glowTex, color: color, transparent: true, opacity: opacity,
        blending: T.AdditiveBlending, depthTest: false, depthWrite: false,
      }));
      var sp = new T.Sprite(mat);
      sp.renderOrder = order || 8;
      sp.frustumCulled = false;
      return sp;
    }
    var burstCore = new T.Group();
    burstCore.position.copy(BURST);
    scene.add(burstCore);
    var bcHalo = makeSprite(pal.main.clone().multiplyScalar(2.6), 0, 7);
    var bcBright = makeSprite(pal.bright.clone().multiplyScalar(2.8), 0, 7);
    var bcWhite = makeSprite(new T.Color(2.6, 2.6, 2.6), 0, 7);
    burstCore.add(bcHalo, bcBright, bcWhite);
    burstCore.visible = false;

    /* ---------------- 蓄势愿星（悬浮在盘心上方） ---------------- */
    var wishStar = new T.Group();
    wishStar.position.set(CENTER.x, 1.0, CENTER.z);
    scene.add(wishStar);
    var wsHalo = makeSprite(pal.main.clone().multiplyScalar(2.4), 0, 8);
    var wsBright = makeSprite(pal.bright.clone().multiplyScalar(2.6), 0, 8);
    var wsWhite = makeSprite(new T.Color(2.4, 2.4, 2.4), 0, 8);
    wishStar.add(wsHalo, wsBright, wsWhite);

    /* ---------------- 蓄势汇聚光粒（从星盘上方螺旋落入盘心） ---------------- */
    var gatherUniforms = {
      uGather: { value: 0 }, uTime: { value: 0 }, uScale: { value: 600 },
      uOpacity: { value: 0 }, uCenter: { value: CENTER.clone() },
    };
    var gatherMat = trackMat(new T.ShaderMaterial({
      uniforms: gatherUniforms, vertexShader: GATHER_VERT, fragmentShader: GATHER_FRAG,
      transparent: true, depthTest: false, depthWrite: false, blending: T.AdditiveBlending,
    }));
    (function buildGather() {
      var n = Q.gather;
      var polar = new Float32Array(n * 3);
      var col = new Float32Array(n * 3);
      var size = new Float32Array(n);
      var phase = new Float32Array(n);
      var speed = new Float32Array(n);
      var palettes = [
        arr(pal.main, 1.5), arr(pal.bright, 1.6), arr(pal.main, 1.5),
        arr(pal.accent, 1.4), arr(pal.deep, 1.4), arr(pal.white, 1.3),
      ];
      for (var i = 0; i < n; i++) {
        polar[i * 3] = rand(1.8, 6.8);          // 初始半径
        polar[i * 3 + 1] = rand(0, TAU);        // 初始角度
        polar[i * 3 + 2] = rand(1.6, 6.5);      // 初始高度（星盘上方）
        var c = palettes[(Math.random() * palettes.length) | 0];
        col[i * 3] = c[0]; col[i * 3 + 1] = c[1]; col[i * 3 + 2] = c[2];
        size[i] = rand(0.045, 0.14);
        phase[i] = Math.random();
        speed[i] = rand(1.1, 2.4);
      }
      var g = trackGeo(new T.BufferGeometry());
      g.setAttribute('position', new T.BufferAttribute(polar, 3));
      g.setAttribute('aColor', new T.BufferAttribute(col, 3));
      g.setAttribute('aSize', new T.BufferAttribute(size, 1));
      g.setAttribute('aPhase', new T.BufferAttribute(phase, 1));
      g.setAttribute('aSpeed', new T.BufferAttribute(speed, 1));
      var points = new T.Points(g, gatherMat);
      points.frustumCulled = false;
      points.renderOrder = 13;
      scene.add(points);
    })();

    /* ---------------- 流星头部 ---------------- */
    var headGroup = new T.Group();
    scene.add(headGroup);
    var hHaloMat = trackMat(new T.SpriteMaterial({
      map: glowTex, color: pal.main.clone().multiplyScalar(2.6), transparent: true, opacity: 0.62,
      blending: T.AdditiveBlending, depthTest: false, depthWrite: false,
    }));
    var hMidMat = trackMat(new T.SpriteMaterial({
      map: glowTex, color: pal.bright.clone().multiplyScalar(2.8), transparent: true, opacity: 0.95,
      blending: T.AdditiveBlending, depthTest: false, depthWrite: false,
    }));
    var hCoreMat = trackMat(new T.SpriteMaterial({
      map: glowTex, color: new T.Color(2.8, 2.8, 2.8), transparent: true, opacity: 1,
      blending: T.AdditiveBlending, depthTest: false, depthWrite: false,
    }));
    var hHalo = new T.Sprite(hHaloMat); hHalo.scale.setScalar(1.9); hHalo.renderOrder = 12;
    var hMid = new T.Sprite(hMidMat); hMid.scale.setScalar(0.9); hMid.renderOrder = 12;
    var hCore = new T.Sprite(hCoreMat); hCore.scale.setScalar(0.42); hCore.renderOrder = 12;
    headGroup.add(hHalo, hMid, hCore);
    headGroup.visible = false;

    var flareUniforms = {
      uRot: { value: 0 }, uIntensity: { value: 1 },
      uColorMain: { value: pal.main.clone() }, uColorBright: { value: pal.bright.clone() },
    };
    var flareMat = trackMat(new T.ShaderMaterial({
      uniforms: flareUniforms, vertexShader: FLARE_VERT, fragmentShader: FLARE_FRAG,
      transparent: true, depthTest: false, depthWrite: false, blending: T.AdditiveBlending,
    }));
    var flareMesh = new T.Mesh(trackGeo(new T.PlaneGeometry(1, 1)), flareMat);
    flareMesh.scale.setScalar(3.8);
    flareMesh.renderOrder = 12;
    flareMesh.frustumCulled = false;
    flareMesh.visible = false;
    scene.add(flareMesh);

    var anaUniforms = {
      uIntensity: { value: 0.7 },
      uColor: { value: pal.accent.clone().multiplyScalar(1.9) },
    };
    var anaMat = trackMat(new T.ShaderMaterial({
      uniforms: anaUniforms, vertexShader: FLARE_VERT, fragmentShader: ANAMORPHIC_FRAG,
      transparent: true, depthTest: false, depthWrite: false, blending: T.AdditiveBlending,
    }));
    var anaMesh = new T.Mesh(trackGeo(new T.PlaneGeometry(1, 1)), anaMat);
    anaMesh.scale.set(6.4, 0.72, 1);
    anaMesh.renderOrder = 12;
    anaMesh.frustumCulled = false;
    anaMesh.visible = false;
    scene.add(anaMesh);

    /* ---------------- 拖尾光带 ---------------- */
    var MAX_TRAIL = 110;
    function makeRibbon(halfMax, outerColors, intensity, order) {
      var geo = trackGeo(new T.BufferGeometry());
      var pos = new Float32Array(MAX_TRAIL * 2 * 3);
      var uvs = new Float32Array(MAX_TRAIL * 2 * 2);
      var idx = [];
      for (var i = 0; i < MAX_TRAIL - 1; i++) {
        var a = i * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
      var pa = new T.BufferAttribute(pos, 3).setUsage(T.DynamicDrawUsage);
      var ua = new T.BufferAttribute(uvs, 2).setUsage(T.DynamicDrawUsage);
      geo.setAttribute('position', pa);
      geo.setAttribute('uv', ua);
      geo.setIndex(idx);
      geo.setDrawRange(0, 0);
      var mat = trackMat(new T.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 }, uIntensity: { value: intensity },
          uColorDeep: { value: outerColors[0].clone() },
          uColorMain: { value: outerColors[1].clone() },
          uColorBright: { value: outerColors[2].clone() },
        },
        vertexShader: RIBBON_VERT, fragmentShader: RIBBON_FRAG,
        transparent: true, depthTest: false, depthWrite: false,
        blending: T.AdditiveBlending, side: T.DoubleSide,
      }));
      var mesh = new T.Mesh(geo, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = order;
      mesh.visible = false;
      scene.add(mesh);
      return { mesh: mesh, geo: geo, mat: mat, pos: pos, uvs: uvs, pa: pa, ua: ua, halfMax: halfMax };
    }
    var ribbonAura = makeRibbon(0.34, [pal.deep, pal.main, pal.accent], 1.0, 8);
    var ribbonCore = makeRibbon(0.11, [pal.main, pal.bright, pal.white], 1.12, 9);

    /* ---------------- 发光粒子池 ---------------- */
    var MAX_PTS = Q.maxParticles;
    var ptPos = new Float32Array(MAX_PTS * 3);
    var ptCol = new Float32Array(MAX_PTS * 3);
    var ptSize = new Float32Array(MAX_PTS);
    var ptAlpha = new Float32Array(MAX_PTS);
    var ptPhase = new Float32Array(MAX_PTS);
    var ptGeo = trackGeo(new T.BufferGeometry());
    var ptPosAttr = new T.BufferAttribute(ptPos, 3).setUsage(T.DynamicDrawUsage);
    var ptColAttr = new T.BufferAttribute(ptCol, 3).setUsage(T.DynamicDrawUsage);
    var ptSizeAttr = new T.BufferAttribute(ptSize, 1).setUsage(T.DynamicDrawUsage);
    var ptAlphaAttr = new T.BufferAttribute(ptAlpha, 1).setUsage(T.DynamicDrawUsage);
    var ptPhaseAttr = new T.BufferAttribute(ptPhase, 1).setUsage(T.DynamicDrawUsage);
    ptGeo.setAttribute('position', ptPosAttr);
    ptGeo.setAttribute('aColor', ptColAttr);
    ptGeo.setAttribute('aSize', ptSizeAttr);
    ptGeo.setAttribute('aAlpha', ptAlphaAttr);
    ptGeo.setAttribute('aPhase', ptPhaseAttr);
    ptGeo.setDrawRange(0, 0);
    var ptUniforms = { uTime: { value: 0 }, uScale: { value: 600 } };
    var ptMat = trackMat(new T.ShaderMaterial({
      uniforms: ptUniforms, vertexShader: POINT_VERT, fragmentShader: POINT_FRAG,
      transparent: true, depthTest: false, depthWrite: false, blending: T.AdditiveBlending,
    }));
    var ptMesh = new T.Points(ptGeo, ptMat);
    ptMesh.frustumCulled = false;
    ptMesh.renderOrder = 10;
    scene.add(ptMesh);

    /* ---------------- 拖丝星屑（LineSegments） ---------------- */
    var MAX_STREAKS = Q.streaks + 30;
    var stPos = new Float32Array(MAX_STREAKS * 2 * 3);
    var stCol = new Float32Array(MAX_STREAKS * 2 * 3);
    var stAlpha = new Float32Array(MAX_STREAKS * 2);
    var stGeo = trackGeo(new T.BufferGeometry());
    var stPosAttr = new T.BufferAttribute(stPos, 3).setUsage(T.DynamicDrawUsage);
    var stColAttr = new T.BufferAttribute(stCol, 3).setUsage(T.DynamicDrawUsage);
    var stAlphaAttr = new T.BufferAttribute(stAlpha, 1).setUsage(T.DynamicDrawUsage);
    stGeo.setAttribute('position', stPosAttr);
    stGeo.setAttribute('aColor', stColAttr);
    stGeo.setAttribute('aAlpha', stAlphaAttr);
    stGeo.setDrawRange(0, 0);
    var stMat = trackMat(new T.ShaderMaterial({
      vertexShader: LINE_VERT, fragmentShader: LINE_FRAG,
      transparent: true, depthTest: false, depthWrite: false, blending: T.AdditiveBlending,
    }));
    var stMesh = new T.LineSegments(stGeo, stMat);
    stMesh.frustumCulled = false;
    stMesh.renderOrder = 11;
    scene.add(stMesh);

    /* ---------------- 3D 星屑晶体 ---------------- */
    var shardMats = [
      trackMat(new T.MeshBasicMaterial({ color: pal.main.clone().multiplyScalar(2.2), transparent: true, opacity: 1, blending: T.AdditiveBlending, depthTest: false, depthWrite: false })),
      trackMat(new T.MeshBasicMaterial({ color: pal.bright.clone().multiplyScalar(2.2), transparent: true, opacity: 1, blending: T.AdditiveBlending, depthTest: false, depthWrite: false })),
      trackMat(new T.MeshBasicMaterial({ color: pal.deep.clone().multiplyScalar(2.4), transparent: true, opacity: 1, blending: T.AdditiveBlending, depthTest: false, depthWrite: false })),
    ];
    var shardGroup = new T.Group();
    scene.add(shardGroup);
    var shards = [];
    for (var si = 0; si < Q.shards; si++) {
      var sm = new T.Mesh(shardGeo, shardMats[si % 3]);
      sm.visible = false;
      sm.renderOrder = 7;
      sm.frustumCulled = false;
      shardGroup.add(sm);
      shards.push({ mesh: sm, active: false });
    }

    /* ---------------- 后期处理 ---------------- */
    var composer = null, bloomPass = null, cinePass = null, outputPass = null;
    try {
      composer = new T.EffectComposer(renderer);
      composer.addPass(new T.RenderPass(scene, camera));
      bloomPass = new T.UnrealBloomPass(new T.Vector2(1, 1), isFive ? 0.7 : 0.6, 0.56, 0.34);
      composer.addPass(bloomPass);
      cinePass = new T.ShaderPass({
        uniforms: {
          tDiffuse: { value: null },
          uRadial: { value: 0 },
          uAberration: { value: 0.25 },
          uFlash: { value: 0 },
          uVignette: { value: 0.42 },
          uFlashColor: { value: (isFive ? new T.Color(1.5, 1.28, 0.85) : new T.Color(1.0, 0.88, 1.45)) },
        },
        vertexShader: CINE_VERT,
        fragmentShader: CINE_FRAG,
      });
      composer.addPass(cinePass);
      outputPass = new T.OutputPass();
      composer.addPass(outputPass);
    } catch (e) {
      try { renderer.dispose(); } catch (e2) {}
      return null;
    }

    /* ---------------- 粒子 / 状态 ---------------- */
    var pts = [];
    var streaks = [];
    var trail = [];
    var curve = null;
    var elapsed = 0;
    var lastNow = 0;
    var rafId = 0;
    var stopped = false;
    var phase = 'gather';
    var burstAt = 0;
    var burstStarted = false;
    var whooshFired = false;
    var emitAcc = 0;
    var curPos = new T.Vector3();
    var curU = 0;

    var flightCols = [arr(pal.main, 1.5), arr(pal.main, 1.5), arr(pal.main, 1.5), arr(pal.bright, 1.7), arr(pal.deep, 1.5)];
    var burstCols = [
      arr(pal.main, 1.6), arr(pal.main, 1.6), arr(pal.main, 1.6), arr(pal.main, 1.6),
      arr(pal.bright, 1.8), arr(pal.bright, 1.8), arr(pal.accent, 1.7), arr(pal.deep, 1.6), arr(pal.white, 1.5),
    ];
    var streakCols = [arr(pal.bright, 1.9), arr(pal.main, 1.8), arr(pal.accent, 1.8), arr(pal.white, 1.7)];

    /* ---------------- 布局 ---------------- */
    function worldFromNDC(nx, ny, depth) {
      var dir = new T.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
      var right = new T.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
      var up = new T.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
      var center = camera.position.clone().addScaledVector(dir, depth);
      var halfH = depth * Math.tan(T.MathUtils.degToRad(camera.fov) / 2);
      var halfW = halfH * camera.aspect;
      return center.addScaledVector(right, nx * halfW).addScaledVector(up, ny * halfH);
    }

    function updateLayout() {
      // 用蓄势镜头姿态计算流星 3D 俯冲轨迹（从高空星海落向水平星盘盘心）
      camera.position.copy(CAM_PUSH);
      camera.fov = 55;
      camera.aspect = aspect;
      camera.lookAt(LOOK);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      var p0 = worldFromNDC(1.12, 1.02, 46);
      var p1 = worldFromNDC(0.88, 0.66, 28);
      var p2 = worldFromNDC(0.46, 0.3, 16);
      curve = new T.CubicBezierCurve3(p0, p1, p2, BURST.clone());

      // 按斜俯视时星盘在画面里的可见宽度，自适应桌面 / 竖屏
      camera.position.copy(CAM_BURST);
      camera.fov = 55;
      camera.lookAt(LOOK);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      var dist = CAM_BURST.distanceTo(LOOK);
      var halfH = dist * Math.tan(T.MathUtils.degToRad(55) / 2);
      var visibleW = halfH * aspect * 2;
      diskSize = clamp(visibleW * 0.5, 4.2, 8.6);
      diskRadius = diskSize * 0.5;
      hoopsGroup.scale.setScalar(diskRadius);
      stageMesh.scale.setScalar(diskSize * 1.03);
      for (var i = 0; i < shockwaves.length; i++) {
        var sw = shockwaves[i];
        if (sw.def.flat) {
          var s = diskSize * sw.def.scaleK;
          sw.mesh.scale.set(s, s, 1);
        } else {
          sw.mesh.scale.set(14, 14, 1);
        }
      }
    }

    function resize() {
      var rect = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : null;
      W = Math.max(1, Math.round((rect && rect.width) || window.innerWidth || 1));
      H = Math.max(1, Math.round((rect && rect.height) || window.innerHeight || 1));
      aspect = W / H;
      dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, Q.maxDpr, Math.sqrt(Q.maxPixels / (W * H))));
      renderer.setPixelRatio(dpr);
      renderer.setSize(W, H, false);
      composer.setPixelRatio(dpr);
      composer.setSize(W, H);
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      updateLayout();
    }

    /* ---------------- 粒子工具 ---------------- */
    function pushPoint(x, y, z, vx, vy, vz, life, size, color, drag, grav, twinkle) {
      if (pts.length >= MAX_PTS) return;
      pts.push({
        x: x, y: y, z: z, vx: vx, vy: vy, vz: vz,
        life: 0, maxLife: life, size: size,
        r: color[0], g: color[1], b: color[2],
        drag: drag, grav: grav, tw: twinkle ? 1 : 0, ph: Math.random() * TAU,
      });
    }
    function pushStreak(x, y, z, vx, vy, vz, life, color, drag, grav) {
      if (streaks.length >= MAX_STREAKS) return;
      streaks.push({
        x: x, y: y, z: z, vx: vx, vy: vy, vz: vz,
        life: 0, maxLife: life,
        r: color[0], g: color[1], b: color[2],
        drag: drag, grav: grav,
      });
    }

    function emitFlightSparks(dt, e) {
      emitAcc += Q.emitRate * dt * (0.55 + e * 0.95);
      var guard = 0;
      while (emitAcc >= 1 && guard++ < 12) {
        emitAcc -= 1;
        if (pts.length >= MAX_PTS - burstCount) { emitAcc = 0; break; }
        var ec = flightCols[(Math.random() * flightCols.length) | 0];
        var size = rand(0.06, 0.19);
        pushPoint(
          curPos.x + rand(-0.14, 0.14), curPos.y + rand(-0.14, 0.14), curPos.z + rand(-0.3, 0.4),
          rand(-0.9, 0.9), rand(-0.65, 0.85), rand(-0.75, 0.75),
          rand(0.5, 1.15), size, ec, rand(0.7, 1.7), rand(-0.3, 0.9), Math.random() < 0.45
        );
      }
      if (emitAcc > 1) emitAcc = 0;
    }

    function spawnBurstParticles() {
      var c = BURST;
      // 高速发光星屑
      for (var i = 0; i < Q.burst; i++) {
        var th = Math.random() * TAU;
        var cosP = rand(-1, 1);
        var sinP = Math.sqrt(Math.max(0, 1 - cosP * cosP));
        var dx = Math.cos(th) * sinP;
        var dy = Math.sin(th) * sinP;
        var dz = cosP;
        var speed = rand(4.5, 19) * (Math.random() < 0.16 ? 1.35 : 1);
        var col = burstCols[(Math.random() * burstCols.length) | 0];
        var size = rand(0.055, Math.random() < 0.15 ? 0.28 : 0.17);
        pushPoint(
          c.x + dx * 0.25, c.y + dy * 0.25, c.z + rand(-0.25, 0.35) + dz * 0.2,
          dx * speed, dy * speed + rand(-0.3, 0.8), dz * speed * 0.55 + rand(-0.6, 2.2),
          rand(0.55, isFive ? 1.75 : 1.45), size, col,
          rand(1.5, 2.8), rand(0.4, 1.8), Math.random() < 0.32
        );
      }
      // 拖丝星屑
      for (var s = 0; s < Q.streaks; s++) {
        var th2 = Math.random() * TAU;
        var cp2 = rand(-1, 1);
        var sp2 = Math.sqrt(Math.max(0, 1 - cp2 * cp2));
        var dx2 = Math.cos(th2) * sp2;
        var dy2 = Math.sin(th2) * sp2;
        var dz2 = cp2;
        var spd2 = rand(8, isFive ? 30 : 24);
        var col2 = streakCols[(Math.random() * streakCols.length) | 0];
        pushStreak(
          c.x + dx2 * 0.2, c.y + dy2 * 0.2, c.z + dz2 * 0.15,
          dx2 * spd2, dy2 * spd2 + rand(-0.5, 0.8), dz2 * spd2 * 0.5,
          rand(0.35, 0.95), col2, rand(1.8, 3.2), rand(0.5, 2.0)
        );
      }
      // 5★ 余韵金尘（悬浮在星盘上方，慢速飘落）
      for (var d = 0; d < Q.stardust; d++) {
        var th3 = rand(0, TAU);
        var rad3 = rand(0.3, diskRadius * 0.9);
        var col3 = burstCols[(Math.random() * burstCols.length) | 0];
        pushPoint(
          CENTER.x + Math.cos(th3) * rad3, 0.3 + rand(0.1, 2.8), CENTER.z + Math.sin(th3) * rad3,
          Math.cos(th3) * rand(0.08, 0.5), rand(0.06, 0.42), Math.sin(th3) * rand(0.08, 0.5),
          rand(1.3, 2.7), rand(0.04, 0.11), col3, 0.7, rand(-0.1, 0.16), true
        );
      }
    }

    function spawnShards() {
      for (var i = 0; i < shards.length; i++) {
        var sh = shards[i];
        var th = Math.random() * TAU;
        var cp = rand(-0.7, 0.9);
        var sp = Math.sqrt(Math.max(0, 1 - cp * cp));
        var dx = Math.cos(th) * sp, dy = Math.sin(th) * sp, dz = cp;
        var speed = rand(5, isFive ? 15 : 12);
        sh.active = true;
        sh.life = 0;
        sh.maxLife = rand(0.8, 1.7);
        sh.size = rand(0.06, isFive ? 0.2 : 0.16);
        sh.x = BURST.x + dx * 0.2; sh.y = BURST.y + dy * 0.2; sh.z = BURST.z + dz * 0.2;
        sh.vx = dx * speed; sh.vy = dy * speed + rand(0.2, 1.6); sh.vz = dz * speed * 0.55;
        sh.rx = rand(0, TAU); sh.ry = rand(0, TAU);
        sh.sx = rand(2, 6); sh.sy = rand(2, 6);
        sh.mesh.visible = true;
        sh.mesh.material = shardMats[i % 3];
      }
    }

    /* ---------------- 状态切换 ---------------- */
    function fireWhoosh() {
      if (whooshFired) return;
      whooshFired = true;
      if (opts.onWhoosh) {
        try { opts.onWhoosh(); } catch (e) { /* ignore */ }
      }
    }

    function startBurst(atElapsed, skipped) {
      if (burstStarted) return;
      burstStarted = true;
      phase = 'burst';
      burstAt = atElapsed;
      headGroup.visible = false;
      flareMesh.visible = false;
      anaMesh.visible = false;
      if (skipped) {
        trail.length = 0;
        pts.length = 0;
        ptGeo.setDrawRange(0, 0);
        streaks.length = 0;
        stGeo.setDrawRange(0, 0);
      }
      burstCore.visible = true;
      spawnBurstParticles();
      spawnShards();
      if (opts.onBurst) {
        try { opts.onBurst(); } catch (e) { console.error(e); }
      }
    }

    function burstNow() {
      if (stopped || burstStarted) return;
      startBurst(elapsed, true);
    }

    /* ---------------- 每帧更新 ---------------- */
    function updateCamera(u) {
      var roll = 0;
      var swayX = Math.sin(elapsed * 0.55 + 0.5) * 0.1;
      var swayY = Math.cos(elapsed * 0.42) * 0.07;
      if (phase === 'gather') {
        var g = smooth(0, 1, clamp(elapsed / gatherDur, 0, 1));
        camera.position.lerpVectors(CAM_START, CAM_PUSH, g);
        camera.fov = 55;
        camera.lookAt(LOOK.x + swayX, LOOK.y + swayY * 0.5, LOOK.z);
      } else if (phase === 'flight') {
        var s = smooth(0, 1, u);
        camera.position.lerpVectors(CAM_PUSH, CAM_FLY, s);
        camera.fov = 55 + 10 * smooth(0, 0.55, u);
        // 镜头前半段追着流星甩动，后半段稳稳回到星盘中心（流星减速逼近时更显厚重）
        var track = 0.24 * Math.sin(Math.PI * clamp(u / 0.84, 0, 1));
        camera.lookAt(
          LOOK.x + (curPos.x - LOOK.x) * track + swayX * 0.4,
          LOOK.y + (curPos.y - LOOK.y) * track + swayY * 0.35,
          LOOK.z + (curPos.z - LOOK.z) * track
        );
        roll = Math.sin(Math.PI * clamp(u / 0.86, 0, 1)) * 0.045;
      } else {
        var bt = elapsed - burstAt;
        var amp = 0.22 * Math.exp(-bt * 5.5);
        // 爆裂后镜头停在斜上方，缓慢环绕星盘，带来持续的 3D 视差
        camera.position.set(
          CAM_BURST.x + Math.sin(bt * 63 + 1.7) * amp + Math.sin(elapsed * 0.32) * 0.42,
          CAM_BURST.y + Math.cos(bt * 51 + 0.4) * amp * 0.8 + Math.cos(elapsed * 0.27) * 0.12,
          CAM_BURST.z + Math.sin(elapsed * 0.24) * 0.35
        );
        camera.fov = 55 + (isFive ? 14 : 11) * Math.exp(-bt * 4.6);
        camera.lookAt(LOOK.x + swayX * 0.6, LOOK.y + swayY * 0.4, LOOK.z);
        roll = Math.sin(bt * 34) * 0.014 * Math.exp(-bt * 4);
      }
      if (roll) camera.rotateZ(roll);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
    }

    var tmpA = new T.Vector3(), tmpB = new T.Vector3(), tmpC = new T.Vector3();

    function updateRibbons(nowT) {
      while (trail.length && (nowT - trail[0].t) > trailDur) trail.shift();
      if (trail.length > MAX_TRAIL) trail.splice(0, trail.length - MAX_TRAIL);
      var count = trail.length;
      if (count < 2) {
        ribbonAura.mesh.visible = false;
        ribbonCore.mesh.visible = false;
        return;
      }
      var camP = camera.position;
      var list = [ribbonAura, ribbonCore];
      for (var r = 0; r < list.length; r++) {
        var rb = list[r];
        for (var i = 0; i < count; i++) {
          var p = trail[count - 1 - i]; // 新 → 旧
          var k = clamp((nowT - p.t) / trailDur, 0, 1);
          var prev = trail[Math.max(0, count - 2 - i)]; // 更旧
          var next = trail[Math.min(count - 1, count - i)]; // 更新
          if (i === 0) { prev = p; next = p; }
          tmpA.set(prev.x - next.x, prev.y - next.y, prev.z - next.z);
          if (tmpA.lengthSq() < 1e-8) tmpA.set(0.2, 0.6, 0.2);
          tmpA.normalize();
          tmpB.set(camP.x - p.x, camP.y - p.y, camP.z - p.z).normalize();
          tmpC.crossVectors(tmpA, tmpB);
          if (tmpC.lengthSq() < 1e-8) tmpC.set(1, 0, 0);
          tmpC.normalize();
          var profile = Math.pow(1 - k, 0.72) * (0.5 + 0.5 * Math.min(1, k * 5));
          var hw = rb.halfMax * profile;
          var o = i * 6;
          rb.pos[o] = p.x + tmpC.x * hw;
          rb.pos[o + 1] = p.y + tmpC.y * hw;
          rb.pos[o + 2] = p.z + tmpC.z * hw;
          rb.pos[o + 3] = p.x - tmpC.x * hw;
          rb.pos[o + 4] = p.y - tmpC.y * hw;
          rb.pos[o + 5] = p.z - tmpC.z * hw;
          var uo = i * 4;
          rb.uvs[uo] = k; rb.uvs[uo + 1] = 0;
          rb.uvs[uo + 2] = k; rb.uvs[uo + 3] = 1;
        }
        rb.geo.setDrawRange(0, (count - 1) * 6);
        rb.pa.needsUpdate = true;
        rb.ua.needsUpdate = true;
        rb.mat.uniforms.uTime.value = elapsed;
        rb.mesh.visible = true;
      }
    }

    function updateParticleBuffers(dt) {
      // 发光点
      var out = 0;
      for (var i = 0; i < pts.length; i++) {
        var p = pts[i];
        p.life += dt;
        if (p.life >= p.maxLife) continue;
        var drag = Math.exp(-p.drag * dt);
        p.vx *= drag; p.vz *= drag;
        p.vy -= p.grav * dt;
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        if (p.z > -1.1) continue;
        var k = 1 - p.life / p.maxLife;
        pts[out++] = p;
      }
      pts.length = out;
      for (var j = 0; j < out; j++) {
        var q = pts[j];
        var kk = 1 - q.life / q.maxLife;
        var alpha = Math.pow(kk, 1.2);
        if (q.tw) alpha *= 0.62 + 0.38 * Math.sin(elapsed * 22 + q.ph);
        ptPos[j * 3] = q.x; ptPos[j * 3 + 1] = q.y; ptPos[j * 3 + 2] = q.z;
        ptCol[j * 3] = q.r; ptCol[j * 3 + 1] = q.g; ptCol[j * 3 + 2] = q.b;
        ptSize[j] = q.size * (0.55 + 0.45 * kk);
        ptAlpha[j] = alpha;
        ptPhase[j] = q.ph;
      }
      ptGeo.setDrawRange(0, out);
      ptPosAttr.needsUpdate = true;
      ptColAttr.needsUpdate = true;
      ptSizeAttr.needsUpdate = true;
      ptAlphaAttr.needsUpdate = true;
      ptPhaseAttr.needsUpdate = true;

      // 拖丝
      var sout = 0;
      for (var s = 0; s < streaks.length; s++) {
        var st = streaks[s];
        st.life += dt;
        if (st.life >= st.maxLife) continue;
        var drag2 = Math.exp(-st.drag * dt);
        st.vx *= drag2; st.vz *= drag2;
        st.vy -= st.grav * dt;
        st.x += st.vx * dt; st.y += st.vy * dt; st.z += st.vz * dt;
        if (st.z > -1.0) continue;
        streaks[sout++] = st;
      }
      streaks.length = sout;
      for (var j2 = 0; j2 < sout; j2++) {
        var q2 = streaks[j2];
        var k2 = 1 - q2.life / q2.maxLife;
        var a2 = Math.pow(k2, 1.15);
        var headA = a2;
        var tailA = a2 * 0.08;
        var tailK = 0.055;
        var tx = q2.x - q2.vx * tailK;
        var ty = q2.y - q2.vy * tailK;
        var tz = q2.z - q2.vz * tailK;
        var o = j2 * 6;
        stPos[o] = q2.x; stPos[o + 1] = q2.y; stPos[o + 2] = q2.z;
        stPos[o + 3] = tx; stPos[o + 4] = ty; stPos[o + 5] = tz;
        var c = j2 * 6;
        stCol[c] = q2.r; stCol[c + 1] = q2.g; stCol[c + 2] = q2.b;
        stCol[c + 3] = q2.r * 0.55; stCol[c + 4] = q2.g * 0.55; stCol[c + 5] = q2.b * 0.55;
        var ao = j2 * 2;
        stAlpha[ao] = headA;
        stAlpha[ao + 1] = tailA;
      }
      stGeo.setDrawRange(0, sout * 2);
      stPosAttr.needsUpdate = true;
      stColAttr.needsUpdate = true;
      stAlphaAttr.needsUpdate = true;
    }

    function updateShards(dt) {
      for (var i = 0; i < shards.length; i++) {
        var sh = shards[i];
        if (!sh.active) continue;
        sh.life += dt;
        if (sh.life >= sh.maxLife) {
          sh.active = false;
          sh.mesh.visible = false;
          continue;
        }
        var drag = Math.exp(-1.1 * dt);
        sh.vx *= drag; sh.vz *= drag;
        sh.vy -= 1.2 * dt;
        sh.x += sh.vx * dt; sh.y += sh.vy * dt; sh.z += sh.vz * dt;
        sh.rx += sh.sx * dt; sh.ry += sh.sy * dt;
        var k = 1 - sh.life / sh.maxLife;
        var sc = sh.size * Math.pow(k, 0.6) * (0.7 + 0.3 * Math.sin(sh.life * 18 + i));
        sh.mesh.position.set(sh.x, sh.y, sh.z);
        sh.mesh.rotation.set(sh.rx, sh.ry, sh.rx * 0.5);
        sh.mesh.scale.setScalar(Math.max(0.001, sc));
      }
    }

    function update(dt) {
      // 阶段推进
      if (phase === 'gather' && elapsed >= gatherDur) {
        phase = 'flight';
        headGroup.visible = true;
        flareMesh.visible = true;
        anaMesh.visible = true;
        fireWhoosh();
      }
      if (phase === 'flight') {
        curU = clamp((elapsed - gatherDur) / flightDur, 0, 1);
        var e = flightEase(curU);
        curve.getPoint(e, curPos);
        trail.push({ x: curPos.x, y: curPos.y, z: curPos.z, t: elapsed });
        emitFlightSparks(dt, e);
        if (curU >= 1) startBurst(elapsed, false);
      }

      // 镜头
      updateCamera(curU);

      // 通用 uniform
      var uScale = (H * dpr) / (2 * Math.tan(T.MathUtils.degToRad(camera.fov) / 2));
      starUniforms.uTime.value = elapsed;
      starUniforms.uScale.value = uScale;
      ptUniforms.uTime.value = elapsed;
      ptUniforms.uScale.value = uScale;
      gatherUniforms.uTime.value = elapsed;
      gatherUniforms.uScale.value = uScale;
      gatherUniforms.uGather.value = clamp(elapsed / gatherDur, 0, 1);

      var fadeIn = smooth(0, 0.4, elapsed);
      var bt = phase === 'burst' ? elapsed - burstAt : -1;

      // 星空 & 天空
      skyMesh.position.copy(camera.position);
      skyUniforms.uTime.value = elapsed;
      var starBright = 1;
      var skyBright = 1;
      var tintAmt = 0;
      if (phase === 'gather') {
        var gs = clamp(elapsed / gatherDur, 0, 1);
        starBright = 1 - 0.3 * gs;
        skyBright = 1 - 0.18 * gs;
        tintAmt = 0.22 * gs;
      } else if (phase === 'flight') {
        starBright = 0.78 + 0.18 * curU;
        skyBright = 0.86 + 0.1 * curU;
        tintAmt = 0.25 + 0.3 * curU;
      } else {
        var flashK = Math.exp(-bt * 2.6);
        starBright = 1.02 + 0.22 * flashK;
        skyBright = 0.94 + 0.18 * flashK;
        tintAmt = 0.36 + 0.4 * flashK;
      }
      starUniforms.uBright.value = fadeIn * starBright;
      skyUniforms.uBright.value = fadeIn * skyBright;
      skyUniforms.uTintAmt.value = tintAmt * fadeIn;
      starsGroup.rotation.y = elapsed * 0.012 + (phase === 'flight' ? curU * 0.12 : 0);
      starsGroup.rotation.x = Math.sin(elapsed * 0.08) * 0.02;

      // 星盘法阵（水平舞台）与深色底盘
      sealUniforms.uTime.value = elapsed;
      var sealOpacity = 0;
      var sealScale = diskSize;
      var stageOp = 0;
      if (phase === 'gather') {
        var gs2 = clamp(elapsed / gatherDur, 0, 1);
        var sealIn = smooth(0, 1, gs2);
        sealOpacity = 0.5 * smooth(0.06, 0.86, gs2) * fadeIn;
        sealScale = diskSize * (0.55 + 0.45 * sealIn);
        stageOp = 0.72 * smooth(0.05, 0.7, gs2) * fadeIn;
      } else if (phase === 'flight') {
        sealOpacity = 0.2 * (1 - curU * 0.35);
        sealScale = diskSize;
        stageOp = 0.6;
      } else {
        var grow = easeOutBack(clamp(bt / 0.75, 0, 1));
        sealScale = diskSize * (0.96 + 0.08 * grow);
        var sealFade = 1 - smooth(2.8, 3.85, bt);
        sealOpacity = (0.46 + 0.18 * Math.exp(-bt * 2.5)) * sealFade;
        stageOp = 0.82 * sealFade;
      }
      sealMesh.quaternion.setFromAxisAngle(AXIS_X, -Math.PI / 2);
      spinQuat.setFromAxisAngle(AXIS_Y, elapsed * 0.07 + (phase === 'burst' ? (1 - Math.exp(-bt * 1.8)) * 0.5 : 0));
      sealMesh.quaternion.premultiply(spinQuat);
      sealMesh.scale.setScalar(sealScale);
      sealUniforms.uOpacity.value = sealOpacity;
      stageUniforms.uOpacity.value = stageOp;
      stageMesh.visible = stageOp > 0.004;
      stageMesh.scale.setScalar(sealScale * 1.03);

      // 盘面轨道环 / 3D 陀螺星环
      var isBurst = phase === 'burst';
      var gsRing = phase === 'gather' ? clamp(elapsed / gatherDur, 0, 1) : 1;
      var hoopFade = isBurst ? smooth(0, 0.24, bt) * (1 - smooth(2.8, 3.85, bt)) : 0;
      var ringExpand = 0.55 + 0.45 * smooth(0, 1, gsRing);
      if (phase === 'flight') ringExpand = 1.0;
      if (isBurst) ringExpand = 0.95 + 0.13 * easeOutBack(clamp(bt / 0.8, 0, 1));
      hoopsGroup.scale.setScalar(diskRadius * ringExpand);
      for (var hi = 0; hi < hoops.length; hi++) {
        var hp = hoops[hi];
        var hd = hp.def;
        var hop = 0;
        if (isBurst) hop = hoopFade * hd.burstOp * (0.86 + 0.14 * Math.sin(elapsed * 3 + hi));
        else if (phase === 'gather') hop = smooth(0.12, 0.86, gsRing) * hd.gatherOp * (hi === 0 ? 1 : 0.72);
        else if (phase === 'flight') hop = (hi === 0 ? 0.2 : hd.gatherOp * 0.32) * (1 - curU * 0.3);
        hp.mat.opacity = clamp(hop, 0, 1);
        var wob = Math.sin(elapsed * hd.tiltW * 2.0 + hd.phase) * hd.tiltAmp;
        hp.tilt.rotation.x = hd.baseTilt + wob;
        hp.pivot.rotation.y = hd.precY === 0 ? 0 : elapsed * hd.precY + hd.phase * 0.3;
        hp.pivot.rotation.x = hd.precY === 0 ? 0 : Math.sin(elapsed * hd.precSp * 2.4 + hd.phase) * 0.05;
      }
      hoopsGroup.visible = true;

      // 沿星盘轨道运行的星辉晶体
      var orbFade = 0;
      if (phase === 'gather') orbFade = smooth(0.3, 0.86, clamp(elapsed / gatherDur, 0, 1));
      else if (phase === 'flight') orbFade = 0.85;
      else if (isBurst) orbFade = 1 - smooth(2.8, 3.85, bt);
      for (var oi = 0; oi < orbiters.length; oi++) {
        var ob = orbiters[oi];
        var od = ob.def;
        var oang = elapsed * od.speed + od.phase;
        var orad = diskRadius * od.m * ringExpand * (od.m > 1.02 ? 1.0 : 0.93);
        var osc = ob.mesh;
        osc.position.set(
          CENTER.x + Math.cos(oang) * orad,
          0.14 + 0.08 * Math.sin(elapsed * 2.2 + oi * 1.4) + (isBurst ? 0.22 * Math.sin(bt * 2.2 + oi) : 0),
          CENTER.z + Math.sin(oang) * orad
        );
        var osz = (0.085 + 0.022 * Math.sin(elapsed * 3 + oi)) * clamp(diskRadius / 4.7, 0.62, 1.05) * orbFade;
        osc.scale.setScalar(Math.max(0.0001, osz));
        osc.rotation.set(elapsed * 1.3 + oi, elapsed * 1.7 + oi, elapsed * 0.9);
        osc.visible = orbFade > 0.01;
      }

      // 冲击波：盘面透视扩散 + 面向镜头的全屏光环
      for (var wi = 0; wi < shockwaves.length; wi++) {
        var sw = shockwaves[wi];
        var p = isBurst ? (bt - sw.def.delay) / sw.def.dur : -1;
        if (p <= 0 || p >= 1) {
          sw.mesh.visible = false;
        } else {
          sw.mesh.visible = true;
          if (!sw.def.flat) sw.mesh.quaternion.copy(camera.quaternion);
          sw.mat.uniforms.uProgress.value = p;
          sw.mat.uniforms.uOpacity.value = sw.def.op;
        }
      }

      // 盘心光柱
      var pillarK = isBurst ? smooth(0, 0.12, bt) * (1 - smooth(0.7, 1.5, bt)) : 0;
      pillarGroup.visible = pillarK > 0.004;
      if (pillarK > 0.004) {
        var pGrow = 0.2 + 0.8 * easeOutCubic(clamp(bt / 0.32, 0, 1));
        var pScale = clamp(diskSize / 9.4, 0.74, 1.0);
        for (var pi = 0; pi < pillars.length; pi++) {
          var pl = pillars[pi];
          var ph = pl.def.height * pGrow;
          pl.mesh.scale.set(pScale, ph, pScale);
          pl.mesh.position.y = ph * 0.5;
          pl.mesh.visible = true;
          pl.mat.uniforms.uOpacity.value = pillarK * pl.def.op;
          pl.mat.uniforms.uTime.value = elapsed;
        }
      }

      // 爆裂核心闪光
      if (isBurst) {
        burstCore.visible = true;
        var cHalo = 1.5 + 2.4 * easeOutCubic(clamp(bt / 0.7, 0, 1));
        bcHalo.scale.setScalar(cHalo);
        bcHalo.material.opacity = 0.3 * Math.exp(-bt * 9.0);
        bcBright.scale.setScalar(0.7 + 1.1 * easeOutCubic(clamp(bt / 0.55, 0, 1)));
        bcBright.material.opacity = 0.55 * Math.exp(-bt * 11.0);
        bcWhite.scale.setScalar(0.36 + 0.45 * easeOutCubic(clamp(bt / 0.4, 0, 1)));
        bcWhite.material.opacity = Math.exp(-bt * 15.0);
      } else {
        burstCore.visible = false;
      }

      // 愿星（蓄势阶段）
      if (phase === 'gather' || (phase === 'flight' && curU < 0.18)) {
        wishStar.visible = true;
        var gs3 = clamp(elapsed / gatherDur, 0, 1);
        wishStar.position.set(
          CENTER.x,
          1.55 - 0.55 * smooth(0, 1, gs3) + 0.08 * Math.sin(elapsed * 3.0),
          CENTER.z
        );
        var pulse = 0.92 + 0.08 * Math.sin(elapsed * 16);
        var grow2 = 0.25 + 0.75 * smooth(0, 0.65, gs3);
        var wsOp = phase === 'gather' ? smooth(0, 0.22, gs3) : (1 - curU / 0.18);
        wsHalo.scale.setScalar(1.75 * grow2 * pulse * (1 + 0.3 * smooth(0.75, 1, gs3)));
        wsBright.scale.setScalar(0.72 * grow2 * pulse);
        wsWhite.scale.setScalar(0.3 * grow2);
        wsHalo.material.opacity = 0.55 * wsOp;
        wsBright.material.opacity = 0.9 * wsOp;
        wsWhite.material.opacity = 1.0 * wsOp;
        gatherUniforms.uOpacity.value = phase === 'gather'
          ? smooth(0.02, 0.2, gs3) * (1 - smooth(0.9, 1.0, gs3)) * fadeIn
          : 0;
      } else {
        wishStar.visible = false;
        gatherUniforms.uOpacity.value = 0;
      }

      // 流星本体
      if (phase === 'flight') {
        var u = curU;
        var e2 = flightEase(u);
        headGroup.position.copy(curPos);
        headGroup.visible = true;
        flareMesh.position.copy(curPos);
        anaMesh.position.copy(curPos);
        flareMesh.quaternion.copy(camera.quaternion);
        anaMesh.quaternion.copy(camera.quaternion);

        var appear = smooth(0, 0.06, u);
        var pulseH = 0.93 + 0.07 * Math.sin(elapsed * 26);
        hHalo.scale.setScalar(2.1 * pulseH * appear);
        hMid.scale.setScalar(0.86 * pulseH * appear);
        hCore.scale.setScalar(0.36 * appear);
        hHaloMat.opacity = 0.64;
        hMidMat.opacity = 0.95;
        hCoreMat.opacity = 1;

        // 星芒：越接近镜头越亮
        flareUniforms.uRot.value = Math.sin(elapsed * 1.8) * 0.2 + elapsed * 0.25;
        flareUniforms.uIntensity.value = (0.85 + 0.5 * e2) * appear;
        flareMesh.scale.setScalar((3.2 + 1.8 * e2) * pulseH);

        anaUniforms.uIntensity.value = (0.5 + 0.4 * e2) * appear;
        anaMesh.scale.set((6.2 + 2.2 * e2) * pulseH, 0.62 + 0.14 * e2, 1);

        headGroup.visible = true;
        flareMesh.visible = true;
        anaMesh.visible = true;
      } else if (phase !== 'flight') {
        // 飞行结束后隐藏头部
        headGroup.visible = false;
        flareMesh.visible = false;
        anaMesh.visible = false;
      }

      // 拖尾
      if (trail.length) updateRibbons(elapsed);
      else {
        ribbonAura.mesh.visible = false;
        ribbonCore.mesh.visible = false;
      }

      // 粒子与晶体
      updateParticleBuffers(dt);
      updateShards(dt);

      // 后期参数
      var flash = 0, radial = 0, aberration = 0.22;
      if (isBurst) {
        flash = (isFive ? 0.45 : 0.38) * Math.exp(-bt * 11.0);
        radial = Math.exp(-bt * 5.5);
        aberration = 0.22 + 0.3 * Math.exp(-bt * 3.5);
      } else if (phase === 'flight') {
        radial = 0.05 * smooth(0.55, 1.0, curU);
        aberration = 0.22 + 0.12 * curU;
      }
      cinePass.uniforms.uFlash.value = flash * fadeIn;
      cinePass.uniforms.uRadial.value = radial;
      cinePass.uniforms.uAberration.value = aberration;
      if (bloomPass) {
        var bloomBase = isFive ? 0.7 : 0.6;
        bloomPass.strength = bloomBase + (isBurst ? 0.12 * Math.exp(-bt * 5.0) : 0);
      }

      // 自动收尾：爆裂约 4 秒后淡出并停止
      if (isBurst) {
        var outFade = 1 - smooth(3.0, 3.9, bt);
        if (outFade < 1) canvas.style.opacity = String(Math.max(0, outFade));
        if (bt > 4.05) stop();
      }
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
      if (!burstStarted) startBurst(elapsed, true);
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
    camera.position.copy(CAM_START);
    camera.lookAt(LOOK);
    camera.updateMatrixWorld();
    try {
      renderer.compile(scene, camera);
    } catch (e) { /* ignore */ }
    renderer.setClearColor(0x02030c, 1);
    update(0);
    render();
    lastNow = (window.performance && performance.now) ? performance.now() : Date.now();
    rafId = requestAnimationFrame(frame);
    canvas.addEventListener('webglcontextlost', onContextLost, false);

    return {
      burst: burstNow,
      stop: stop,
      quality: Q.name,
    };
  }

  window.Meteor3D = {
    supported: supported,
    detectQuality: detectQuality,
    play: play,
  };
})();
