// The horn from unicorn.tuuhub.com's hero, for the sign-in page.
//
// FRAG is the sign-in horn fragment shader: a raymarched spiral horn shaded as a thin film, so its
// colour slides as it turns. Dead hairline/nebula branches are stripped and rays outside the
// bounding sphere exit immediately. The shader renders offscreen at SS = 1 and one rule draws
// everything from it: brightness picks the glyph. The horn is drawn in ink; its tip is a
// flashlight drawn in the horn's colours. WebGL2 init is deferred off HTML parse so FCP and form
// interactivity are instant while HORN_FALLBACK stands in. Inline script only, so the pages' CSP
// needs nothing new.

const FRAG = `#version 300 es
precision highp float;

uniform vec2 uRes;
uniform float uTime;
uniform float uSpin;     // rotation about the horn's own axis
uniform vec2 uTilt;      // pointer tilt, radians: x leans the tip, y pitches it
uniform float uPulse;    // seconds since the last click
uniform vec2 uCenter;    // where the horn sits, in screen units (height = 1)
uniform float uZoom;

out vec4 outColor;

const float PI = 3.14159265;
const float TAU = 6.28318531;
const float RAD = 0.36;    // base radius; the horn runs y -1 .. 1
const float TWIST = 44.0;  // radians of groove phase from base to tip, about seven turns

mat3 R;       // local from world
float spin;

mat3 rotX(float a) { float c = cos(a), s = sin(a); return mat3(1, 0, 0, 0, c, s, 0, -s, c); }
mat3 rotZ(float a) { float c = cos(a), s = sin(a); return mat3(c, s, 0, -s, c, 0, 0, 0, 1); }

vec3 spectrum(float x) {
  return 0.5 + 0.5 * cos(TAU * (x + vec3(0.0, 0.33, 0.67)));
}

/** Height along the horn, 0 at the base and 1 at the tip. */
float along(vec3 lp) { return clamp(lp.y * 0.5 + 0.5, 0.0, 1.0); }

float groovePhase(vec3 lp) {
  return 2.0 * (atan(lp.z, lp.x) + spin) - along(lp) * TWIST;
}

float horn(vec3 p) {
  vec3 lp = R * p;
  float t = along(lp);
  float r = RAD * pow(1.0 - t, 0.92) + 0.003;
  float ridge = 0.5 + 0.5 * cos(groovePhase(lp));
  float rr = r * (0.885 + 0.115 * sqrt(ridge));
  float d = length(lp.xz) - rr;
  return max(d, abs(lp.y) - 1.0);
}

vec3 normalAt(vec3 p) {
  const vec2 k = vec2(1, -1);
  const float e = 0.0012;
  return normalize(k.xyy * horn(p + k.xyy * e) + k.yyx * horn(p + k.yyx * e) +
                   k.yxy * horn(p + k.yxy * e) + k.xxx * horn(p + k.xxx * e));
}

/** A thin film of index 1.38 over a darker core: per-channel reflectance. */
vec3 thinFilm(float cosI, float nm) {
  float n = 1.38;
  float sinT = sqrt(max(0.0, 1.0 - cosI * cosI)) / n;
  float cosT = sqrt(max(0.0, 1.0 - sinT * sinT));
  vec3 phase = 4.0 * PI * n * nm * cosT / vec3(640.0, 535.0, 455.0);
  return 0.5 + 0.5 * cos(phase);
}

/** A dark studio: two soft boxes, a strip light, and a spectral horizon. */
vec3 studio(vec3 d) {
  vec3 c = vec3(0.015) + vec3(0.05) * smoothstep(-0.3, 1.0, d.y);
  c += vec3(1.6) * smoothstep(0.90, 0.985, dot(d, normalize(vec3(-0.55, 0.65, 0.5))));
  c += vec3(0.8) * smoothstep(0.88, 0.99, dot(d, normalize(vec3(0.7, 0.2, 0.6))));
  c += vec3(0.7) * smoothstep(0.06, 0.0, abs(d.x + 0.25)) * smoothstep(-0.1, 0.5, d.y);
  c += spectrum(atan(d.z, d.x) / TAU + uTime * 0.015) * 0.35 * smoothstep(0.3, 0.0, abs(d.y - 0.05));
  return c;
}

vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;
  vec2 q = (uv - uCenter) / uZoom;

  vec3 ro = vec3(0.0, 0.0, 5.2);
  vec3 rd = normalize(vec3(q, -1.75));

  // Bounding sphere: pixels outside the horn never march or shade.
  float b = dot(ro, rd);
  float c = dot(ro, ro) - 1.35 * 1.35;
  float h = b * b - c;
  if (h <= 0.0) {
    outColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  spin = uSpin;
  // world from local: lean the tip up and to the right, then the pointer's share
  mat3 W = rotZ(-0.62 + uTilt.x) * rotX(0.42 + uTilt.y);
  R = transpose(W);

  bool hit = false;
  float t = -b - sqrt(h), tFar = -b + sqrt(h), minD = 1e9, glow = 0.0;
  vec3 p = ro;
  for (int i = 0; i < 110; i++) {
    p = ro + rd * t;
    float d = horn(p);
    minD = min(minD, d);
    glow += 0.018 / (1.0 + d * d * 900.0);
    if (d < 0.0004 * t) { hit = true; break; }
    t += d * 0.55;
    if (t > tFar) break;
  }

  float px = (5.2 / 1.75) / (uRes.y * uZoom);
  vec3 colour = vec3(0.0);
  float pulse = uPulse * 0.85;

  if (hit) {
    vec3 n = normalAt(p);
    vec3 v = -rd;
    float cosI = clamp(dot(n, v), 0.0, 1.0);
    vec3 lp = R * p;
    float a = along(lp);
    float ph = groovePhase(lp);
    float ridge = 0.5 + 0.5 * cos(ph);

    float wave = exp(-pow((a - pulse) * 7.0, 2.0)) * step(0.0, uPulse) * step(uPulse, 2.4);
    float nm = 360.0 + 240.0 * sin(ph * 0.5 + a * 5.0 + uTime * 0.5) + 220.0 * a + 520.0 * wave;
    vec3 film = thinFilm(cosI, nm);

    vec3 r = reflect(rd, n);
    vec3 env = studio(r);
    float fres = 0.04 + 0.96 * pow(1.0 - cosI, 5.0);
    float ao = mix(0.45, 1.0, sqrt(ridge));

    float graze = pow(1.0 - cosI, 1.5);
    vec3 pearl = mix(vec3(0.82, 0.8, 0.86), film, 0.35 + 0.55 * graze);
    vec3 L = normalize(vec3(-0.5, 0.75, 0.6));
    float wrap = clamp((dot(n, L) + 0.35) / 1.35, 0.0, 1.0);
    vec3 body = pearl * (0.06 + 0.42 * wrap * wrap) * ao;
    vec3 spec = env * mix(pearl, vec3(1.0), 0.25) * mix(0.45, 1.3, fres) * mix(0.7, 1.0, ao);
    vec3 rim = spectrum(a * 1.3 + ph / TAU * 0.12 + uTime * 0.04) * pow(1.0 - cosI, 3.0) * 0.8;
    colour = body + spec + rim + film * wave * 0.8;

    // the base dissolves into the dark instead of showing a cut
    colour *= smoothstep(0.0, 0.16, a);
  } else {
    float edgeCov = (1.0 - smoothstep(0.0, 1.6 * px, minD)) * step(minD, 1.0);
    colour += spectrum(q.y * 0.5 + uTime * 0.04) * edgeCov * 0.35;
  }

  colour += spectrum(q.y * 0.45 + q.x * 0.2 + uTime * 0.03) * glow * 0.16;
  colour = aces(colour * 1.35);
  colour = pow(colour, vec3(0.92));
  outColor = vec4(colour, 1.0);
}
`;

export const HORN_SCRIPT = `<script data-cfasync="false">(function () {
  var FRAG = ${JSON.stringify(FRAG)};
  function startHorn() {
    if (navigator.connection && navigator.connection.saveData) return;
    var art = document.querySelector("[data-horn]");
    var root = art && art.closest(".door");
    var view = root && root.querySelector(".door-field");
    var ctx = view && view.getContext("2d");
    if (!ctx) return;
    var glc = document.createElement("canvas");
    var gl = glc.getContext("webgl2", { antialias: false, alpha: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: "low-power" });
    if (!gl) return;
    function compile(type, text) {
      var s = gl.createShader(type);
      gl.shaderSource(s, text);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    }
    var prog = gl.createProgram();
    try {
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, "#version 300 es\\nin vec2 p;\\nvoid main(){gl_Position=vec4(p,0.0,1.0);}"));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    } catch (err) { return; }
    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    var loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(prog);
    var cache = {};
    function u(n) { if (!(n in cache)) cache[n] = gl.getUniformLocation(prog, n); return cache[n]; }

    var reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    var reduced = reducedQuery.matches;
    var darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
    var FONT = 'ui-monospace,"SF Mono",SFMono-Regular,Menlo,Consolas,monospace';
    // One rule draws everything: brightness picks the glyph. The horn in ink, the light in colour.
    var RAMP = " .:-=+*#%@";                       // the horn, dark to bright
    var LRAMP = " .·:;+*";                         // the light, faint to full
    var HA = [0.26, 0.42, 0.62, 0.82, 1];          // horn opacity steps
    var LA = [0.22, 0.4, 0.62, 0.82, 1];           // light opacity steps
    var TH = 0.27;                                 // brightness where the horn begins
    var SPEC = ["#ffc35c", "#ff7a70", "#ff8fc8", "#6dbbff", "#8be39a"];        // the horn's film, tip to far end
    var SPEC_PAPER = ["#d97a00", "#e5484d", "#d6409f", "#0b84e5", "#2b9a66"];  // the same, deep enough to read on paper

    function spring(x, k, c) { return { x: x, v: 0, t: x, step: function (dt) {
      var a = -k * (this.x - this.t) - c * this.v; this.v += a * dt; this.x += this.v * dt;
      var m = Math.abs(this.v) > 1e-4 || Math.abs(this.x - this.t) > 1e-4; if (!m) this.x = this.t; return m; } }; }
    function hash(i) { var x = Math.sin(i * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x); }
    // Smooth value noise over a fixed lattice: the slow drift inside the light.
    var P = new Uint8Array(512), V = new Float32Array(256);
    (function () { var seed = 7; function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
      for (var i = 0; i < 256; i++) { P[i] = i; V[i] = rnd(); }
      for (var j = 255; j > 0; j--) { var k = Math.floor(rnd() * (j + 1)), t = P[j]; P[j] = P[k]; P[k] = t; }
      for (var m = 0; m < 256; m++) P[m + 256] = P[m]; })();
    function noise(x, y) {
      var ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy; ix &= 255; iy &= 255;
      var a = V[P[P[ix] + iy]], b = V[P[P[ix + 1] + iy]], c = V[P[P[ix] + iy + 1]], d = V[P[P[ix + 1] + iy + 1]];
      fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
      return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
    }
    var LEAN = 0.24;                               // stands the horn a little straighter than the hero's
    var tiltX = spring(LEAN, 100, 18), tiltY = spring(0, 100, 18);
    var spin = 0.6, spinV = 0, pulse = -1, time = 0, drag = null, first = true, flare = 0;
    var dpr = 1, fs = 10, lh = 12, cw = 6, cols = 1, rows = 1, W = 1, H = 1;
    var hc = 1, hr = 1, gw = 1, gh = 1, px = new Uint8Array(4);
    var lum, grain;
    var hornLayer = document.createElement("canvas"), hctx = hornLayer.getContext("2d");
    var litLayer = document.createElement("canvas"), lctx = litLayer.getContext("2d");
    var hornBuf = [], litBuf = [];
    var hMin = new Int32Array(HA.length), hMax = new Int32Array(HA.length);
    var lMin = new Int32Array(LA.length), lMax = new Int32Array(LA.length);
    var ptr = { x: -1e4, y: -1e4, on: false }, tip = { x: -1, y: -1 }, beam = { a: 0.2, on: 0 };
    var card = root.querySelector(".door-form > .inner");
    var litNow = -1, litX = "", litY = "", litC = "";
    var artRect = { left: 0, top: 0, width: 1, height: 1, right: 1, bottom: 1 };
    var cardRect = null;
    var shelterRects = [];
    var inView = true;

    function measureRects() {
      var r = art.getBoundingClientRect();
      artRect = { left: r.left, top: r.top, width: Math.max(1, r.width), height: Math.max(1, r.height), right: r.right, bottom: r.bottom };
      cardRect = card ? card.getBoundingClientRect() : null;
      var out = [], els = root.querySelectorAll(".door-name, .door-links, .door-status, .door-meta, .door-ver");
      for (var i = 0; i < els.length; i++) {
        var sr = els[i].getBoundingClientRect();
        if (sr.width > 0 && sr.height > 0) out.push(sr);
      }
      shelterRects = out;
    }

    function layout() {
      W = Math.max(1, window.innerWidth || 1);
      H = Math.max(1, window.innerHeight || 1);
      var maxDpr = W < 900 ? 1.5 : 2;
      dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
      view.width = Math.max(1, Math.round(W * dpr));
      view.height = Math.max(1, Math.round(H * dpr));
      hornLayer.width = litLayer.width = view.width;
      hornLayer.height = litLayer.height = view.height;
      fs = W < 700 ? 9 : 10;
      lh = Math.max(1, Math.round(fs * 1.2));
      var fontSpec = fs + "px " + FONT;
      ctx.font = fontSpec;
      hctx.font = fontSpec; hctx.textBaseline = "top";
      lctx.font = fontSpec; lctx.textBaseline = "top";
      cw = ctx.measureText("M").width || fs * 0.6;
      cols = Math.max(1, Math.ceil(W / cw));
      rows = Math.max(1, Math.ceil(H / lh));
      lum = new Float32Array(cols * rows);
      grain = new Float32Array(cols * rows);
      for (var i = 0; i < grain.length; i++) grain[i] = hash(i * 1.618);
      hornBuf = HA.map(function () { var a = new Array(cols); a.fill(" "); return a; });
      litBuf = LA.map(function () { var a = new Array(cols); a.fill(" "); return a; });
      measureRects();
      var visH = Math.max(1, Math.min(artRect.height, H));
      hc = Math.max(1, Math.ceil(artRect.width / cw));
      hr = Math.max(1, Math.ceil(visH / lh));
      gw = Math.max(1, hc);
      gh = Math.max(1, Math.round(hr * (lh / cw)));
      glc.width = gw; glc.height = gh; gl.viewport(0, 0, gw, gh);
      px = new Uint8Array(gw * gh * 4);
      gl.uniform2f(u("uRes"), gw, gh);
      var aspect = artRect.width / visH;
      gl.uniform2f(u("uCenter"), 0.03 * Math.min(1, aspect), 0.0);
      gl.uniform1f(u("uZoom"), Math.min(1.2, aspect * 1.4));
    }

    function shelter(x, y) {
      var f = 1;
      for (var i = 0; i < shelterRects.length; i++) {
        var r = shelterRects[i], dx = Math.max(r.left - x, 0, x - r.right), dy = Math.max(r.top - y, 0, y - r.bottom);
        f = Math.min(f, Math.max(0, Math.min(1, (Math.sqrt(dx * dx + dy * dy) - 6) / 26)));
      }
      return f;
    }

    function readHorn() {
      var c0 = Math.round(artRect.left / cw), r0 = Math.round(artRect.top / lh);
      gl.readPixels(0, 0, gw, gh, gl.RGBA, gl.UNSIGNED_BYTE, px);
      lum.fill(0);
      var ratio = lh / cw;
      for (var y = 0; y < hr; y++) {
        var gy = y + r0; if (gy < 0 || gy >= rows) continue;
        var yy = Math.max(0, Math.min(gh - 1, gh - 1 - Math.floor(y * ratio)));
        var rowBase = yy * gw;
        var lumRow = gy * cols;
        for (var x = 0; x < hc; x++) {
          var gx = x + c0; if (gx < 0 || gx >= cols) continue;
          var o = (rowBase + x) * 4;
          var s = (0.2126 * px[o] + 0.7152 * px[o + 1] + 0.0722 * px[o + 2]) / 255;
          lum[lumRow + gx] = s > 0 ? Math.min(1, Math.pow(s, 0.6) * 1.3) : 0;
        }
      }
      // Restrict tip scan strictly to the horn's bounding grid [c0..c0+hc, r0..r0+hr].
      var cStart = Math.max(0, c0), cEnd = Math.min(cols, c0 + hc);
      var rStart = Math.max(0, r0), rEnd = Math.min(rows, r0 + hr);
      var minR = rows, maxR = -1, ry, rx;
      for (ry = rStart; ry < rEnd; ry++) {
        var off = ry * cols;
        for (rx = cStart; rx < cEnd; rx++) {
          if (lum[off + rx] >= TH) {
            if (ry < minR) minR = ry;
            if (ry > maxR) maxR = ry;
          }
        }
      }
      if (maxR < 0) return;
      var cut = Math.max(rStart, Math.ceil(maxR - Math.max(1, (maxR - minR) * 0.15)));
      var bx = 0, by = 0, bn = 0;
      for (ry = cut; ry <= maxR; ry++) {
        var off2 = ry * cols;
        for (rx = cStart; rx < cEnd; rx++) {
          if (lum[off2 + rx] >= TH) { bx += rx; by += ry; bn++; }
        }
      }
      if (bn === 0) return;
      bx /= bn; by /= bn;
      var far = -1, fx = 0, fy = 0, cw2 = cw * cw, lh2 = lh * lh;
      for (ry = minR; ry <= maxR; ry++) {
        var off3 = ry * cols;
        var dy2 = (ry - by) * (ry - by) * lh2;
        for (rx = cStart; rx < cEnd; rx++) {
          if (lum[off3 + rx] >= TH) {
            var d2 = (rx - bx) * (rx - bx) * cw2 + dy2;
            if (d2 > far) { far = d2; fx = rx; fy = ry; }
          }
        }
      }
      var k2 = (tip.x < 0 || reduced) ? 1 : 0.35;
      tip.x += ((fx + 0.5) * cw - tip.x) * k2;
      tip.y += ((fy + 0.5) * lh - tip.y) * k2;
    }

    // The light follows the pointer. With none it rests on the card and sways, like a lighthouse.
    function aim(dt) {
      var want;
      if (ptr.on) want = Math.atan2(ptr.y - tip.y, ptr.x - tip.x);
      else {
        var cr = cardRect;
        var home = cr && cr.width && cr.left > tip.x ? Math.atan2(cr.top + cr.height / 2 - tip.y, cr.left + cr.width / 2 - tip.x) : 0.5;
        want = home + Math.sin(time * 0.35) * 0.42;
      }
      var da = Math.atan2(Math.sin(want - beam.a), Math.cos(want - beam.a));
      beam.a += da * Math.min(1, dt * (ptr.on ? 10 : 2.2));
      beam.on += ((tip.x >= 0 && time > 0.4 ? 1 : 0) - beam.on) * Math.min(1, dt * 1.6);
      flare *= Math.exp(-dt * 2.5);
    }

    // Where the beam meets the card, the card's edge catches it (dirty-checked CSS vars).
    function lightCard(spec) {
      if (!card) return;
      var r = cardRect, dx = Math.cos(beam.a), dy = Math.sin(beam.a), lit = 0, t = 0;
      if (r && r.width && tip.x >= 0) {
        var tx1 = (r.left - tip.x) / (dx || 1e-6), tx2 = (r.right - tip.x) / (dx || 1e-6);
        var ty1 = (r.top - tip.y) / (dy || 1e-6), ty2 = (r.bottom - tip.y) / (dy || 1e-6);
        var tn = Math.max(Math.min(tx1, tx2), Math.min(ty1, ty2)), tf = Math.min(Math.max(tx1, tx2), Math.max(ty1, ty2));
        if (tf >= Math.max(tn, 0)) { lit = beam.on; t = Math.max(tn, 0); }
      }
      var key = Math.round(lit * 50);
      if (lit > 0 && r) {
        var k = Math.min(0.999, t / (Math.hypot(W, H) * 0.7)) * (spec.length - 1);
        var nx = (tip.x + dx * t - r.left).toFixed(1) + "px";
        var ny = (tip.y + dy * t - r.top).toFixed(1) + "px";
        var nc = spec[Math.round(k)];
        if (nx !== litX) { litX = nx; card.style.setProperty("--lit-x", nx); }
        if (ny !== litY) { litY = ny; card.style.setProperty("--lit-y", ny); }
        if (nc !== litC) { litC = nc; card.style.setProperty("--lit-c", nc); }
      }
      if (key !== litNow) { litNow = key; card.style.setProperty("--lit", lit.toFixed(2)); }
    }

    function paint() {
      var dark = darkQuery.matches, ink = dark ? "#fafafa" : "#0a0a0a", spec = dark ? SPEC : SPEC_PAPER;
      var half = 0.15 + flare * 0.1, soft = 0.14, COS_IN = Math.cos(half), COS_OUT = Math.cos(half + soft);
      var bdx = Math.cos(beam.a), bdy = Math.sin(beam.a), REACH = Math.hypot(W, H), on = beam.on, L = LRAMP.length - 1;
      var hLen = HA.length, lLen = LA.length;
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, view.width, view.height);
      hctx.setTransform(1, 0, 0, 1, 0, 0); hctx.clearRect(0, 0, hornLayer.width, hornLayer.height);
      hctx.setTransform(dpr, 0, 0, dpr, 0, 0); hctx.fillStyle = ink;
      lctx.setTransform(1, 0, 0, 1, 0, 0); lctx.globalCompositeOperation = "source-over"; lctx.clearRect(0, 0, litLayer.width, litLayer.height);
      lctx.setTransform(dpr, 0, 0, dpr, 0, 0); lctx.fillStyle = ink;
      var flow = time * 0.9;
      var litMinC = cols, litMaxC = -1, litMinR = rows, litMaxR = -1;
      for (var y = 0; y < rows; y++) {
        var b, x, min, max, k;
        for (b = 0; b < hLen; b++) { hMin[b] = cols; hMax[b] = -1; }
        for (b = 0; b < lLen; b++) { lMin[b] = cols; lMax[b] = -1; }
        var py = (y + 0.5) * lh;
        var rowOff = y * cols;
        for (x = 0; x < cols; x++) {
          var i = rowOff + x, l = lum[i];
          if (l >= TH) {
            var lv = (l - TH) / (1 - TH);
            var hb = Math.min(hLen - 1, Math.floor(lv * hLen));
            hornBuf[hb][x] = RAMP.charAt(Math.min(RAMP.length - 1, 1 + Math.floor(lv * (RAMP.length - 1))));
            if (x < hMin[hb]) hMin[hb] = x;
            if (x > hMax[hb]) hMax[hb] = x;
            continue;
          }
          if (on < 0.01) continue;
          var pxx = (x + 0.5) * cw, vx = pxx - tip.x, vy = py - tip.y, vd = Math.sqrt(vx * vx + vy * vy) + 1e-3, ca = (vx * bdx + vy * bdy) / vd;
          if (ca <= COS_OUT) continue;
          var I = Math.min(1, (ca - COS_OUT) / (COS_IN - COS_OUT));
          I = I * I * (3 - 2 * I) * Math.min(1, vd / 30) * Math.pow(Math.max(0, 1 - vd / REACH), 0.7) * on;
          var alongV = vx * bdx + vy * bdy, across = vx * -bdy + vy * bdx;
          I *= 0.5 + 0.75 * noise(alongV * 0.011 - flow, across * 0.03 + 40);
          var e = Math.max(0, Math.min(1, (l - 0.16) / (TH - 0.16)));
          I *= (1 - e * e * (3 - 2 * e)) * shelter(pxx, py);
          var lvl = Math.floor(I * L + grain[i] * 0.9);
          if (lvl < 1) continue;
          var lb = Math.min(lLen - 1, Math.floor(I * lLen));
          litBuf[lb][x] = LRAMP.charAt(Math.min(L, lvl));
          if (x < lMin[lb]) lMin[lb] = x;
          if (x > lMax[lb]) lMax[lb] = x;
          if (x < litMinC) litMinC = x;
          if (x > litMaxC) litMaxC = x;
          if (y < litMinR) litMinR = y;
          if (y > litMaxR) litMaxR = y;
        }
        var rowY = y * lh;
        for (b = 0; b < hLen; b++) {
          min = hMin[b]; max = hMax[b];
          if (max < min) continue;
          hctx.globalAlpha = HA[b];
          hctx.fillText(hornBuf[b].slice(min, max + 1).join(""), min * cw, rowY);
          for (k = min; k <= max; k++) hornBuf[b][k] = " ";
        }
        for (b = 0; b < lLen; b++) {
          min = lMin[b]; max = lMax[b];
          if (max < min) continue;
          lctx.globalAlpha = LA[b];
          lctx.fillText(litBuf[b].slice(min, max + 1).join(""), min * cw, rowY);
          for (k = min; k <= max; k++) litBuf[b][k] = " ";
        }
      }
      if (on > 0.01 && tip.x >= 0 && litMaxR >= litMinR && litMaxC >= litMinC) {
        var g = lctx.createLinearGradient(tip.x, tip.y, tip.x + bdx * REACH * 0.7, tip.y + bdy * REACH * 0.7);
        spec.forEach(function (s, k) { g.addColorStop(k / (spec.length - 1), s); });
        lctx.globalCompositeOperation = "source-atop"; lctx.globalAlpha = 1;
        lctx.fillStyle = g;
        var bx0 = Math.max(0, Math.floor(litMinC * cw));
        var by0 = Math.max(0, Math.floor(litMinR * lh));
        var bx1 = Math.min(W, Math.ceil((litMaxC + 1) * cw));
        var by1 = Math.min(H, Math.ceil((litMaxR + 1) * lh));
        lctx.fillRect(bx0, by0, Math.max(1, bx1 - bx0), Math.max(1, by1 - by0));
      }
      ctx.drawImage(litLayer, 0, 0);
      ctx.drawImage(hornLayer, 0, 0);
      lightCard(spec);
    }

    var raf = 0, last = 0, forceFrame = false;
    function renderOnce(dt) {
      if (!reduced) time += dt;
      tiltX.step(dt);
      tiltY.step(dt);
      if (!drag) { spinV *= Math.exp(-dt * 2.2); if (Math.abs(spinV) < 1e-3) spinV = 0; }
      spin += (reduced ? 0 : 0.3 * dt) + spinV * dt;
      if (pulse >= 0) { pulse += dt; if (pulse > 2.6) pulse = -1; }
      gl.uniform1f(u("uTime"), time);
      gl.uniform1f(u("uSpin"), spin);
      gl.uniform2f(u("uTilt"), tiltX.x, tiltY.x);
      gl.uniform1f(u("uPulse"), pulse);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      readHorn();
      aim(reduced ? 1 : dt);
      paint();
      if (first) { first = false; root.classList.add("is-live"); }
    }
    function frame(now) {
      raf = 0;
      if (!inView || document.hidden) return;
      if (last && !forceFrame && now - last < 32) {
        raf = requestAnimationFrame(frame);
        return;
      }
      var dt = last ? Math.min((now - last) / 1000, 1 / 20) : 1 / 30;
      last = now;
      forceFrame = false;
      renderOnce(dt);
      if (!reduced) schedule();
    }
    function schedule() { if (!raf && !document.hidden && inView) raf = requestAnimationFrame(frame); }
    function stop() { if (raf) cancelAnimationFrame(raf); raf = 0; last = 0; }
    function renderStatic() {
      stop();
      forceFrame = true;
      renderOnce(0);
    }

    document.addEventListener("visibilitychange", function () { if (document.hidden) stop(); else if (!reduced) schedule(); });
    if (typeof IntersectionObserver === "function") {
      var io = new IntersectionObserver(function (entries) {
        var visible = entries.some(function (entry) { return entry.isIntersecting; });
        inView = visible;
        if (!visible) stop();
        else if (reduced) { measureRects(); renderStatic(); }
        else schedule();
      }, { threshold: 0 });
      io.observe(root);
    }
    if (typeof ResizeObserver === "function") {
      var ro = new ResizeObserver(function () {
        measureRects();
        if (reduced) renderStatic();
      });
      ro.observe(art);
      if (card) ro.observe(card);
      var foot = root.querySelector(".door-foot");
      if (foot) ro.observe(foot);
    }
    var scrollRaf = 0;
    window.addEventListener("scroll", function () {
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(function () {
        scrollRaf = 0;
        measureRects();
        if (reduced) {
          if (!document.hidden && inView) renderStatic();
        } else {
          schedule();
        }
      });
    }, { passive: true });
    var resizeTimer = 0;
    window.addEventListener("resize", function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        layout();
        if (reduced) renderStatic();
        else { forceFrame = true; schedule(); }
      }, 80);
    });
    darkQuery.addEventListener("change", function () {
      if (reduced) renderStatic();
      else { forceFrame = true; schedule(); }
    });
    if (reducedQuery.addEventListener) {
      reducedQuery.addEventListener("change", function () {
        reduced = reducedQuery.matches;
        if (reduced) {
          drag = null; ptr.on = false; spinV = 0; pulse = -1; flare = 0;
          time = 1; beam.on = 1;
          renderStatic();
        } else {
          schedule();
        }
      });
    }

    layout();
    if (reduced) {
      time = 1; beam.on = 1;
      renderStatic();
    } else {
      forceFrame = true;
      schedule();
    }

    window.addEventListener("pointermove", function (e) {
      if (reduced) return;
      if (e.pointerType === "mouse" || drag) { ptr.x = e.clientX; ptr.y = e.clientY; ptr.on = true; }
      var r = artRect;
      var nx = ((e.clientX - r.left) / r.width) * 2 - 1, ny = ((e.clientY - r.top) / r.height) * 2 - 1;
      if (drag && e.pointerId === drag.id) {
        var now = performance.now(), dx = e.clientX - drag.x, dts = Math.max(1, now - drag.t) / 1000;
        spinV = spinV * 0.4 + ((dx / r.width) * 9 / dts) * 0.6; spin += (dx / r.width) * 9;
        drag.x = e.clientX; drag.t = now;
      }
      tiltX.t = LEAN - Math.max(-1.4, Math.min(1.4, nx)) * 0.1;
      tiltY.t = Math.max(-1.2, Math.min(1.2, ny)) * 0.1;
      schedule();
    }, { passive: true });
    function away() { ptr.on = false; if (!reduced) schedule(); }
    document.documentElement.addEventListener("mouseleave", away);
    window.addEventListener("blur", away);
    art.addEventListener("pointerdown", function (e) {
      if (reduced || (e.target && e.target.closest && e.target.closest("a,button,input"))) return;
      drag = { x: e.clientX, t: performance.now(), id: e.pointerId }; pulse = 0; flare = 1;
      ptr.x = e.clientX; ptr.y = e.clientY; ptr.on = true;
      schedule();
    });
    window.addEventListener("pointerup", function (e) { drag = null; if (e.pointerType !== "mouse") ptr.on = false; });
    window.addEventListener("pointercancel", function () { drag = null; ptr.on = false; });
    glc.addEventListener("webglcontextlost", function (e) { e.preventDefault(); root.classList.remove("is-live"); stop(); });
  }

  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(startHorn, { timeout: 200 });
  } else if (typeof window.requestAnimationFrame === "function") {
    window.requestAnimationFrame(function () { window.requestAnimationFrame(startHorn); });
  } else {
    setTimeout(startHorn, 50);
  }
})();</script>`;

export const HORN_FALLBACK = `<svg class="horn-mark" viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <defs>
    <linearGradient id="horn-ink" x1="6" y1="22" x2="18" y2="2" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#ff7a70"/><stop offset=".25" stop-color="#ffc35c"/><stop offset=".5" stop-color="#8be39a"/><stop offset=".75" stop-color="#6dbbff"/><stop offset="1" stop-color="#b896ff"/>
    </linearGradient>
    <filter id="horn-glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation=".8"/></filter>
  </defs>
  <g stroke="url(#horn-ink)" stroke-width=".55" filter="url(#horn-glow)" opacity=".7"><path d="M12 2.5 17.5 20a5.5 2 0 0 1-11 0Z"/><path d="M8.4 14.4q3.6 1.9 7.4-.6M10.1 9q2.2 1.2 4.3-.4"/></g>
  <g stroke="url(#horn-ink)" stroke-width=".32"><path class="draw" pathLength="1" d="M12 2.5 17.5 20a5.5 2 0 0 1-11 0Z"/><path class="draw" pathLength="1" d="M8.4 14.4q3.6 1.9 7.4-.6M10.1 9q2.2 1.2 4.3-.4"/></g>
</svg>`;
