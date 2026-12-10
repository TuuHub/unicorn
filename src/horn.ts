// The horn from unicorn.tuuhub.com's hero, for the sign-in page.
//
// FRAG is the landing page's fragment shader verbatim (unicorn-site
// src/components/hero/horn-frag.ts): a raymarched spiral horn shaded as a thin film, so its
// colour slides as it turns. On the sign-in page it is set in type, on the page itself: the shader
// renders offscreen, and each character cell over the art column takes a glyph by brightness
// (RAMP) and the horn's own colour. ASCII rain falls across the whole page: a drop that lands on
// the horn lights the cells it runs over (they fade back slowly) and throws a few splashes; the
// horn first appears where the rain has touched it. The tip glows and throws a beam of light that
// follows the pointer (and sweeps slowly when there is none): in it the rain brightens, dust turns,
// and lines written in the dark show up in the horn's spectrum. The rain gives way around the form
// and the page's text, and a click sends a ring through it as the horn's colour wave runs up. Now and then a drop spells "unicorn". The pointer leans the
// horn and a drag spins it with momentum, as on the hero. Reduced motion gets one still frame.
// Inline script only, so the pages' CSP needs nothing new.
//
// Until the first frame lands, and wherever WebGL2 is missing, HORN_FALLBACK stands in: the
// horn mark drawn large in a spectrum stroke.

const FRAG = `#version 300 es
precision highp float;

uniform vec2 uRes;
uniform float uTime;
uniform float uSpin;     // rotation about the horn's own axis
uniform vec2 uTilt;      // pointer tilt, radians: x leans the tip, y pitches it
uniform float uLine;     // 0 colour, 1 hairline
uniform float uPulse;    // seconds since the last click
uniform vec2 uCenter;    // where the horn sits, in screen units (height = 1)
uniform float uZoom;
uniform vec3 uPaper;     // the background colour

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

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return v;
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

  spin = uSpin;
  // world from local: lean the tip up and to the right, then the pointer's share
  mat3 W = rotZ(-0.62 + uTilt.x) * rotX(0.42 + uTilt.y);
  R = transpose(W);

  vec3 ro = vec3(0.0, 0.0, 5.2);
  vec3 rd = normalize(vec3(q, -1.75));

  // Bounding sphere: most pixels never march.
  float b = dot(ro, rd);
  float c = dot(ro, ro) - 1.35 * 1.35;
  float h = b * b - c;

  bool hit = false;
  float t = 0.0, minD = 1e9, glow = 0.0;
  vec3 p = ro;
  if (h > 0.0) {
    t = -b - sqrt(h);
    float tFar = -b + sqrt(h);
    for (int i = 0; i < 110; i++) {
      p = ro + rd * t;
      float d = horn(p);
      minD = min(minD, d);
      glow += 0.018 / (1.0 + d * d * 900.0);
      if (d < 0.0004 * t) { hit = true; break; }
      t += d * 0.55;
      if (t > tFar) break;
    }
  }

  // ---- background ----------------------------------------------------------
  float vign = smoothstep(1.25, 0.2, length(uv * vec2(0.85, 1.0)));
  vec3 bg = vec3(0.008, 0.008, 0.012);
  float neb = fbm(q * 1.25 + vec2(uTime * 0.02, -uTime * 0.015));
  float near = smoothstep(1.6, 0.0, length(q));
  bg += spectrum(neb * 0.9 + q.x * 0.18 - uTime * 0.01) * 0.09 * near * neb;
  bg *= vign;

  // world-space size of one pixel at the horn's depth, for line widths
  float px = (5.2 / 1.75) / (uRes.y * uZoom);

  vec3 colour = bg;
  vec3 drawing = uPaper;
  float ink = 0.0;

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
    colour = mix(bg, colour, smoothstep(0.0, 0.16, a));

    // ---- hairline: the grooves and the silhouette, nothing else ----
    // derivative of the phase without atan's wrap: d(atan(z, x)) = (x dz - z dx) / (x² + z²)
    vec2 dx = vec2(dFdx(lp.x), dFdy(lp.x));
    vec2 dz = vec2(dFdx(lp.z), dFdy(lp.z));
    vec2 dy = vec2(dFdx(lp.y), dFdy(lp.y));
    vec2 dAng = (lp.x * dz - lp.z * dx) / max(dot(lp.xz, lp.xz), 1e-5);
    float w = length(2.0 * dAng - TWIST * 0.5 * dy) / TAU;
    float g = abs(fract(ph / TAU) - 0.5);
    float groove = 1.0 - smoothstep(0.0, max(w, 1e-4) * 1.3, g);
    float edge = 1.0 - smoothstep(0.0, 0.14, cosI);
    float fade = smoothstep(0.02, 0.12, a);
    ink = max(groove * 0.7, edge) * fade;
  } else {
    // a near miss is the silhouette: in colour a soft spectral edge, in line the stroke
    float edgeCov = (1.0 - smoothstep(0.0, 1.6 * px, minD)) * step(minD, 1.0);
    colour += spectrum(q.y * 0.5 + uTime * 0.04) * edgeCov * 0.35;
    ink = (1.0 - smoothstep(0.6 * px, 1.8 * px, minD)) * step(minD, 1.0);
  }

  colour += spectrum(q.y * 0.45 + q.x * 0.2 + uTime * 0.03) * glow * 0.16;
  colour = aces(colour * 1.35);
  colour = pow(colour, vec3(0.92));

  vec3 inkColour = mix(uPaper, vec3(0.93), 0.92);
  drawing = mix(uPaper, inkColour, ink);

  vec3 outC = mix(colour, drawing, uLine);
  // dither, so the dark gradients never band
  outC += (hash(gl_FragCoord.xy + fract(uTime)) - 0.5) / 255.0;
  outColor = vec4(outC, 1.0);
}
`;

export const HORN_SCRIPT = `<script>var FRAG = ${JSON.stringify(FRAG)};\n(function () {
  var art = document.querySelector("[data-horn]");
  var root = art && art.closest(".door");
  var view = root && root.querySelector(".door-rain");
  var ctx = view && view.getContext("2d");
  if (!ctx) return;
  var glc = document.createElement("canvas");
  var gl = glc.getContext("webgl2", { antialias: false, alpha: false, depth: false, stencil: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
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
  gl.uniform3f(u("uPaper"), 0, 0, 0);
  gl.uniform1f(u("uLine"), 0);

  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
  var FONT = 'ui-monospace,"SF Mono",SFMono-Regular,Menlo,Consolas,monospace';
  var RAMP = " .\`-:;=+*ox%#&@";               // the horn, dark to bright
  var RAIN = "||||||!!:::''..\`,";               // what falls: mostly strokes, a few ticks
  var HEAD = "||!";
  var NOISE = "01/\\\\<>|*+=-:";
  var WORD = "unicorn";
  var SS = 2;                                    // shader texels per character, each way
  var RA = [0.05, 0.1, 0.17, 0.27, 0.42, 0.62];  // rain opacity steps
  var HA = [0.22, 0.42, 0.68, 1];                // horn opacity steps
  var LA = [0.14, 0.28, 0.48, 0.72, 1];          // lit glyph opacity steps
  // What the light finds written in the dark: the kind of thing unicorn keeps for you.
  var HIDDEN = ["FIT2004 Assignment 2 \u00b7 due Sat 23:55", "Claude read your upcoming deadlines", "3 new posts in Ed since yesterday",
    "memory: prefers short answers", "A2 marks are out \u00b7 74%", "Quiz 9 covers weeks 8 and 9 only",
    "your agents remember, so you don't have to", "Lab 10 exercises \u00b7 due tomorrow", "nothing gets lost in the dark"].join("     \u00b7     ");
  var TH = 0.27;                                 // brightness where the horn begins

  function spring(x) { return { x: x, v: 0, t: x, step: function (dt) {
    var a = -100 * (this.x - this.t) - 18 * this.v; this.v += a * dt; this.x += this.v * dt;
    var m = Math.abs(this.v) > 1e-4 || Math.abs(this.x - this.t) > 1e-4; if (!m) this.x = this.t; return m; } }; }
  function hash(i) { var x = Math.sin(i * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x); }
  var tiltX = spring(0), tiltY = spring(0);
  var spin = 0.6, spinV = 0, pulse = -1, time = 0, drag = null, first = true, allSeen = false;
  var dpr = 1, fs = 12, lh = 14, cw = 7, cols = 1, rows = 1, W = 1, H = 1;
  var hc = 1, hr = 1, gw = 1, gh = 1, px = new Uint8Array(4);
  var lum, boost, seen, rainA, rainG, drops = [], sparks = [], ripples = [];
  var pointer = { x: -1e4, y: -1e4, on: false };
  var tip = { x: -1, y: -1 }, beam = { a: 0.4, on: 0 };
  var litLayer = document.createElement("canvas"), lctx = litLayer.getContext("2d"), litBuf = [];
  // The page's own words, rasterised to the grid, so the light can turn them into type.
  var FC = 3;                                    // the halftone the words turn into: one dot per 3px
  var TEXT_SEL = ".door-form h1, .door-form .sub, .door-form label, .door-form .hint, .door-foot, .door-hint";
  var textDots = new Float32Array(0), textEls = [], textAt = -1;
  var textCanvas = document.createElement("canvas"), tctx = textCanvas.getContext("2d", { willReadFrequently: true });
  function rasterText() {
    textEls = Array.prototype.slice.call(root.querySelectorAll(TEXT_SEL));
    textCanvas.width = Math.ceil(W); textCanvas.height = Math.ceil(H);
    tctx.clearRect(0, 0, textCanvas.width, textCanvas.height);
    tctx.fillStyle = "#000"; tctx.textBaseline = "alphabetic";
    textEls.forEach(function (el) {
      var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), node;
      while ((node = walker.nextNode())) {
        var cs = getComputedStyle(node.parentElement), size = parseFloat(cs.fontSize);
        tctx.font = cs.fontWeight + " " + cs.fontSize + " " + cs.fontFamily;
        var text = node.textContent, re = /\\S+/g, m;
        while ((m = re.exec(text))) {
          var range = document.createRange();
          range.setStart(node, m.index); range.setEnd(node, m.index + m[0].length);
          var rects = range.getClientRects();
          for (var k = 0; k < rects.length; k++) {
            var rc = rects[k];
            tctx.fillText(m[0], rc.left, rc.top + (rc.height + size * 0.7) / 2, rc.width + 1);
          }
        }
      }
    });
    var img = tctx.getImageData(0, 0, textCanvas.width, textCanvas.height).data, tw = textCanvas.width, th = textCanvas.height;
    // each dot: x, y, coverage of its square
    var dots = [];
    for (var y = 0; y + FC <= th; y += FC) for (var x = 0; x + FC <= tw; x += FC) {
      var hit = 0;
      for (var sy = 0; sy < FC; sy++) for (var sx = 0; sx < FC; sx++) if (img[((y + sy) * tw + x + sx) * 4 + 3] > 70) hit++;
      if (hit) dots.push(x + FC / 2, y + FC / 2, hit / (FC * FC));
    }
    textDots = new Float32Array(dots);
    textAt = time;
  }
  // Where the light lands, the real words step aside (a CSS mask cut along the beam) for their type.
  function maskText(on) {
    var deg = beam.a * 180 / Math.PI + 90, half = 12, soft = 5;
    textEls.forEach(function (el) {
      if (!on) { el.style.maskImage = el.style.webkitMaskImage = ""; return; }
      var r = el.getBoundingClientRect();
      var m = "conic-gradient(from " + (deg - half - soft).toFixed(2) + "deg at " + (tip.x - r.left).toFixed(1) + "px " + (tip.y - r.top).toFixed(1) + "px, #000 0deg, transparent " + soft + "deg, transparent " + (2 * half + soft) + "deg, #000 " + (2 * half + 2 * soft) + "deg, #000 360deg)";
      el.style.maskImage = el.style.webkitMaskImage = m;
    });
  }
  var hornLayer = document.createElement("canvas"), hctx = hornLayer.getContext("2d");
  var rowBuf = [], hornBuf = [];

  function newDrop(col, top) {
    var word = hash(col * 7.1 + time) < 0.012;
    return { c: col, y: top ? -Math.random() * rows * 0.9 : -rows * (0.15 + Math.random() * 1.1),
      v: 12 + Math.random() * 20, len: word ? WORD.length : 4 + Math.floor(Math.random() * 11),
      s: Math.random() * 1000, word: word, inHorn: false, inShade: false };
  }
  function layout() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth; H = window.innerHeight;
    view.width = Math.round(W * dpr); view.height = Math.round(H * dpr);
    hornLayer.width = litLayer.width = view.width; hornLayer.height = litLayer.height = view.height;
    fs = W < 700 ? 10 : 12;
    lh = Math.round(fs * 1.25);
    ctx.font = fs + "px " + FONT;
    cw = ctx.measureText("M").width || fs * 0.6;
    cols = Math.ceil(W / cw); rows = Math.ceil(H / lh);
    var n = cols * rows, hadSeen = seen;
    lum = new Float32Array(n); boost = new Float32Array(n); rainA = new Float32Array(n); rainG = new Uint8Array(n);
    seen = new Uint8Array(n); if (hadSeen || reduced) seen.fill(1);
    drops = []; for (var c = 0; c < cols; c++) drops.push(newDrop(c, true));
    rowBuf = RA.map(function () { return new Array(cols); });
    hornBuf = HA.map(function () { return new Array(cols); });
    litBuf = LA.map(function () { return new Array(cols); });
    // the horn's own canvas covers the art column; a cell is taller than wide, so the texture is too
    var r = art.getBoundingClientRect();
    hc = Math.max(1, Math.ceil(r.width / cw)); hr = Math.max(1, Math.ceil(Math.min(r.height, H) / lh));
    gw = hc * SS; gh = Math.round(hr * (lh / cw) * SS);
    glc.width = gw; glc.height = gh; gl.viewport(0, 0, gw, gh);
    px = new Uint8Array(gw * gh * 4);
    gl.uniform2f(u("uRes"), gw, gh);
    textAt = -1;
    var foot = art.querySelector(".door-foot"), hint = art.querySelector(".door-hint");
    var used = (foot ? foot.offsetHeight : 0) + (hint ? hint.offsetHeight : 0);
    var free = Math.max(0.3, (Math.min(r.height, H) - used) / Math.min(r.height, H));
    var aspect = r.width / Math.min(r.height, H);
    gl.uniform2f(u("uCenter"), 0.035 * Math.min(1, aspect), 0.5 - free / 2 + (hint ? hint.offsetHeight / Math.min(r.height, H) / 2 : 0));
    gl.uniform1f(u("uZoom"), Math.min(1.2, free * 1.1, aspect * 1.45));
  }

  // Rain gives way around text: a soft margin around each of these, in pixels.
  function shelters() {
    var out = [], els = root.querySelectorAll(".door-form .inner, .door-foot, .door-hint");
    for (var i = 0; i < els.length; i++) { var r = els[i].getBoundingClientRect(); if (r.width) out.push(r); }
    return out;
  }
  function shelter(x, y, list) {
    var f = 1;
    for (var i = 0; i < list.length; i++) {
      var r = list[i], dx = Math.max(r.left - x, 0, x - r.right), dy = Math.max(r.top - y, 0, y - r.bottom);
      var d = Math.sqrt(dx * dx + dy * dy);
      f = Math.min(f, Math.max(0, Math.min(1, (d - 6) / 70)));
    }
    return f;
  }

  function step(dt) {
    var r = art.getBoundingClientRect();
    var c0 = Math.round(r.left / cw), r0 = Math.round(r.top / lh);
    // read the horn back and lay it over the grid
    gl.readPixels(0, 0, gw, gh, gl.RGBA, gl.UNSIGNED_BYTE, px);
    lum.fill(0);
    for (var y = 0; y < hr; y++) {
      var gy = y + r0; if (gy < 0 || gy >= rows) continue;
      var y0 = gh - 1 - Math.floor((y * lh / cw) * SS);
      for (var x = 0; x < hc; x++) {
        var gx = x + c0; if (gx < 0 || gx >= cols) continue;
        var sum = 0;
        for (var j = 0; j < SS; j++) {
          var yy = Math.max(0, Math.min(gh - 1, y0 - j));
          for (var k = 0; k < SS; k++) { var o = (yy * gw + x * SS + k) * 4; sum += 0.2126 * px[o] + 0.7152 * px[o + 1] + 0.0722 * px[o + 2]; }
        }
        lum[gy * cols + gx] = Math.min(1, Math.pow(sum / (SS * SS * 255), 0.6) * 1.3);
      }
    }
    // the tip: the horn cell farthest from the middle of its base
    var minR = rows, maxR = -1, n = lum.length;
    for (var t1 = 0; t1 < n; t1++) if (lum[t1] >= TH) { var rr = (t1 / cols) | 0; if (rr < minR) minR = rr; if (rr > maxR) maxR = rr; }
    if (maxR >= 0) {
      var cut = maxR - Math.max(1, (maxR - minR) * 0.15), bx = 0, by = 0, bn = 0;
      for (var t2 = 0; t2 < n; t2++) if (lum[t2] >= TH && ((t2 / cols) | 0) >= cut) { bx += t2 % cols; by += (t2 / cols) | 0; bn++; }
      bx /= bn; by /= bn;
      var far = -1, fx = 0, fy = 0;
      for (var t3 = 0; t3 < n; t3++) if (lum[t3] >= TH) {
        var tx = t3 % cols, ty = (t3 / cols) | 0, d2 = (tx - bx) * (tx - bx) * cw * cw + (ty - by) * (ty - by) * lh * lh;
        if (d2 > far) { far = d2; fx = tx; fy = ty; }
      }
      var k2 = tip.x < 0 ? 1 : Math.min(1, dt * 14);
      tip.x += ((fx + 0.5) * cw - tip.x) * k2; tip.y += ((fy + 0.5) * lh - tip.y) * k2;
    }
    // the light follows the pointer; with no pointer it sweeps slowly, like a lighthouse
    var aim = pointer.on ? Math.atan2(pointer.y - tip.y, pointer.x - tip.x) : 0.35 + Math.sin(time * 0.38) * 0.85;
    var da = Math.atan2(Math.sin(aim - beam.a), Math.cos(aim - beam.a));
    beam.a += da * Math.min(1, dt * (pointer.on ? 9 : 2));
    beam.on += ((tip.x >= 0 && time > 1.1 ? 1 : 0) - beam.on) * Math.min(1, dt * 1.4);
    var decay = Math.exp(-dt * 1.5);
    for (var i = 0; i < boost.length; i++) boost[i] *= decay;
    rainA.fill(0);
    // the rain
    for (var d = 0; d < drops.length; d++) {
      var dr = drops[d], c = dr.c;
      var hy = Math.floor(dr.y), cell = hy * cols + c;
      var onHorn = hy >= 0 && hy < rows && lum[cell] >= TH;
      if (onHorn && !dr.inHorn && hash(dr.s) < 0.6) splash(c, hy - 1, 2);
      dr.inHorn = onHorn;
      dr.y += dr.v * dt * (onHorn ? 0.42 : 1);
      if (dr.y - dr.len > rows) { drops[d] = newDrop(c, false); continue; }
      for (var t = 0; t < dr.len; t++) {
        var ry = hy - t; if (ry < 0 || ry >= rows) continue;
        var ci = ry * cols + c;
        if (lum[ci] >= TH) { seen[ci] = 1; if (t < 3) boost[ci] = 1; continue; }
        var a = t === 0 ? 1 : 0.62 * (1 - t / dr.len);
        if (a > rainA[ci]) {
          rainA[ci] = a;
          if (dr.word) rainG[ci] = 200 + ((dr.len - 1 - t) % WORD.length);
          else rainG[ci] = t === 0 ? 50 + Math.floor(Math.random() * HEAD.length) : Math.floor(hash(dr.s + ry * 3.7) * RAIN.length);
        }
      }
    }
    for (var s = sparks.length - 1; s >= 0; s--) {
      var p = sparks[s]; p.t += dt; p.vy += 26 * dt; p.x += p.vx * dt; p.y += p.vy * dt;
      if (p.t > p.life) { sparks.splice(s, 1); continue; }
      var sx = Math.round(p.x), sy = Math.round(p.y);
      if (sx < 0 || sx >= cols || sy < 0 || sy >= rows) continue;
      var si = sy * cols + sx, sa = 0.7 * (1 - p.t / p.life);
      if (lum[si] < TH && sa > rainA[si]) { rainA[si] = sa; rainG[si] = 100 + p.g; }
    }
    for (var q = ripples.length - 1; q >= 0; q--) { ripples[q].t += dt; if (ripples[q].t > 1.6) ripples.splice(q, 1); }
  }
  var SPARK = ".'\`,";
  function splash(c, r, n) {
    if (sparks.length > 400) return;
    for (var i = 0; i < n; i++) {
      var dir = Math.random() < 0.5 ? -1 : 1;
      sparks.push({ x: c + dir * 0.6, y: r, vx: dir * (4 + Math.random() * 9), vy: -(6 + Math.random() * 7), t: 0, life: 0.35 + Math.random() * 0.3, g: Math.floor(Math.random() * SPARK.length) });
    }
  }

  function glyph(g) {
    if (g >= 200) return WORD.charAt(g - 200);
    if (g >= 100) return SPARK.charAt(g - 100);
    if (g >= 50) return HEAD.charAt(g - 50);
    return RAIN.charAt(g);
  }

  function paint() {
    var dark = darkQuery.matches, ink = dark ? "#fafafa" : "#0a0a0a";
    var list = shelters(), r = art.getBoundingClientRect();
    var tick = Math.floor(time * 16), dustTick = Math.floor(time * 5);
    var bdx = Math.cos(beam.a), bdy = Math.sin(beam.a), COS_IN = Math.cos(0.15), COS_OUT = Math.cos(0.26), REACH = Math.hypot(W, H);
    lctx.setTransform(1, 0, 0, 1, 0, 0); lctx.globalCompositeOperation = "source-over"; lctx.clearRect(0, 0, litLayer.width, litLayer.height);
    lctx.setTransform(dpr, 0, 0, dpr, 0, 0); lctx.font = fs + "px " + FONT; lctx.textBaseline = "top"; lctx.fillStyle = ink;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, view.width, view.height);
    hctx.setTransform(1, 0, 0, 1, 0, 0); hctx.globalCompositeOperation = "source-over"; hctx.clearRect(0, 0, hornLayer.width, hornLayer.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); hctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = hctx.font = fs + "px " + FONT;
    ctx.textBaseline = hctx.textBaseline = "top";
    ctx.fillStyle = hctx.fillStyle = ink;
    var rainScale = dark ? 0.68 : 0.6;
    for (var y = 0; y < rows; y++) {
      var b, x;
      for (b = 0; b < RA.length; b++) rowBuf[b].fill(" ");
      for (b = 0; b < HA.length; b++) hornBuf[b].fill(" ");
      for (b = 0; b < LA.length; b++) litBuf[b].fill(" ");
      var any = false, anyH = false, anyL = false, py = (y + 0.5) * lh, hOff = (y * 37) % HIDDEN.length;
      for (x = 0; x < cols; x++) {
        var i = y * cols + x, l = lum[i], pxx = (x + 0.5) * cw;
        // how much of the light reaches this cell
        var I = 0;
        if (beam.on > 0.01) {
          var vx = pxx - tip.x, vy = py - tip.y, vd = Math.sqrt(vx * vx + vy * vy) + 1e-3, ca = (vx * bdx + vy * bdy) / vd;
          if (ca > COS_OUT) {
            I = Math.min(1, (ca - COS_OUT) / (COS_IN - COS_OUT));
            I = I * I * (3 - 2 * I) * Math.min(1, vd / 36) * Math.pow(Math.max(0, 1 - vd / REACH), 0.6) * beam.on;
          }
        }
        var ring = 0;
        for (var q = 0; q < ripples.length; q++) {
          var rp = ripples[q], dist = Math.hypot(pxx - rp.x, py - rp.y), rad = rp.t * 520;
          var w = Math.abs(dist - rad); if (w < 16) ring = Math.max(ring, (1 - w / 16) * (1 - rp.t / 1.6));
        }
        if (l >= TH) {
          if (ring > 0.2) boost[i] = Math.max(boost[i], ring);
          if (!seen[i]) continue;
          var hl = Math.min(1, 0.55 + 0.45 * boost[i] + ring * 0.4);
          var hb = Math.min(HA.length - 1, Math.floor(hl * HA.length));
          var ch = boost[i] > 0.85 && hash(i + tick) < 0.35 ? NOISE.charAt(Math.floor(hash(i * 3 + tick) * NOISE.length))
            : RAMP.charAt(Math.min(RAMP.length - 1, 1 + Math.floor((l - TH) / (1 - TH) * (RAMP.length - 1))));
          hornBuf[hb][x] = ch; anyH = true;
          continue;
        }
        var sh = I > 0.03 || rainA[i] > 0 || ring > 0.05 ? shelter(pxx, py, list) : 1;
        // in the light: what was written in the dark, and dust turning in the beam
        if (I > 0.03 && sh > 0.05) {
          var hc2 = (y & 1) === 0 ? HIDDEN.charAt((x + hOff) % HIDDEN.length) : " ";
          if (hc2 === " " && hash(i * 1.37 + dustTick) < 0.07 * I) hc2 = hash(i + dustTick) < 0.5 ? "\u00b7" : ".";
          if (hc2 !== " " && rainA[i] < 0.3) {
            var la = I * sh * 0.75, lb = 0; while (lb < LA.length - 1 && LA[lb + 1] <= la) lb++;
            if (la > 0.08) { litBuf[lb][x] = hc2; anyL = true; continue; }
          }
        }
        var a = rainA[i] * rainScale * (1 + 2.4 * I);
        if (ring > 0.05) { a = Math.max(a, ring * 0.9); }
        if (a <= 0.02) continue;
        a *= sh;
        if (a <= 0.03) continue;
        var rb = 0; while (rb < RA.length - 1 && RA[rb + 1] <= a) rb++;
        rowBuf[rb][x] = ring > 0.3 && rainA[i] < 0.1 ? (ring > 0.5 ? "o" : "·") : glyph(rainG[i]); any = true;
      }
      if (any) for (b = 0; b < RA.length; b++) { ctx.globalAlpha = RA[b]; ctx.fillText(rowBuf[b].join(""), 0, y * lh); }
      if (anyH) for (b = 0; b < HA.length; b++) { hctx.globalAlpha = HA[b]; hctx.fillText(hornBuf[b].join(""), 0, y * lh); }
      if (anyL) for (b = 0; b < LA.length; b++) { lctx.globalAlpha = LA[b]; lctx.fillText(litBuf[b].join(""), 0, y * lh); }
    }
    maskText(textAt >= 0 && beam.on > 0.35 && tip.x >= 0);
    // the page's words, in the light, as a halftone of dots
    if (beam.on > 0.01 && tip.x >= 0) {
      lctx.globalCompositeOperation = "source-over";
      for (var dIdx = 0; dIdx < textDots.length; dIdx += 3) {
        var dx2 = textDots[dIdx], dy2 = textDots[dIdx + 1];
        var wx = dx2 - tip.x, wy = dy2 - tip.y, wd = Math.sqrt(wx * wx + wy * wy) + 1e-3, wc = (wx * bdx + wy * bdy) / wd;
        if (wc <= COS_OUT) continue;
        var J = Math.min(1, (wc - COS_OUT) / (COS_IN - COS_OUT)); J = J * J * (3 - 2 * J) * beam.on;
        if (J < 0.08) continue;
        var sz = FC * (0.35 + 0.6 * textDots[dIdx + 2]) * (0.75 + 0.25 * J);
        lctx.globalAlpha = Math.min(1, J * 1.6);
        lctx.fillRect(dx2 - sz / 2, dy2 - sz / 2, sz, sz);
      }
    }
    // the beam: a faint cone of light, and what it lights takes the horn's spectrum along its length
    if (beam.on > 0.01 && tip.x >= 0) {
      var SPEC = ["#ffc35c", "#ff7a70", "#ff8fc8", "#6dbbff", "#8be39a"];
      var g = ctx.createLinearGradient(tip.x, tip.y, tip.x + bdx * REACH * 0.7, tip.y + bdy * REACH * 0.7);
      SPEC.forEach(function (c, k) { g.addColorStop(k / (SPEC.length - 1), c); });
      lctx.globalCompositeOperation = "source-atop";
      lctx.globalAlpha = dark ? 0.8 : 0.72;
      lctx.fillStyle = g;
      lctx.fillRect(0, 0, W, H);
      ctx.save();
      var wash = ctx.createLinearGradient(tip.x, tip.y, tip.x + bdx * REACH * 0.8, tip.y + bdy * REACH * 0.8);
      SPEC.forEach(function (c, k) { wash.addColorStop(k / (SPEC.length - 1), c); });
      ctx.fillStyle = wash;
      // two cones, wide and narrow, so the edge of the light is soft
      [[0.3, dark ? 0.05 : 0.045], [0.2, dark ? 0.07 : 0.06]].forEach(function (cone) {
        ctx.globalAlpha = cone[1] * beam.on;
        ctx.beginPath(); ctx.moveTo(tip.x, tip.y);
        ctx.arc(tip.x, tip.y, REACH, beam.a - cone[0], beam.a + cone[0]); ctx.closePath(); ctx.fill();
      });
      ctx.restore();
    }
    // the horn's glyphs take its own colour: lifted on the night, deepened on paper
    hctx.globalAlpha = dark ? 0.85 : 0.62;
    hctx.globalCompositeOperation = "source-atop";
    hctx.filter = dark ? "brightness(2.1) saturate(1.3)" : "brightness(1.25) saturate(2.4)";
    var c0 = Math.round(r.left / cw), r0 = Math.round(r.top / lh);
    hctx.drawImage(glc, 0, 0, gw, gh, c0 * cw, r0 * lh, hc * cw, gh / SS * cw);
    hctx.filter = "none";
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.drawImage(litLayer, 0, 0);
    ctx.drawImage(hornLayer, 0, 0);
    // the tip itself glows, breathing
    if (beam.on > 0.01 && tip.x >= 0) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var br = 0.75 + 0.25 * Math.sin(time * 2.4);
      var glow = ctx.createRadialGradient(tip.x, tip.y, 0, tip.x, tip.y, 34);
      glow.addColorStop(0, dark ? "rgba(255,255,255,0.95)" : "rgba(255,214,140,0.95)");
      glow.addColorStop(0.35, dark ? "rgba(255,214,150,0.45)" : "rgba(255,140,110,0.35)");
      glow.addColorStop(1, "rgba(255,160,120,0)");
      ctx.globalAlpha = beam.on * br;
      ctx.fillStyle = glow;
      ctx.fillRect(tip.x - 40, tip.y - 40, 80, 80);
      ctx.globalAlpha = 1;
    }
  }

  var raf = 0, last = 0;
  function frame(now) {
    raf = 0;
    var dt = last ? Math.min((now - last) / 1000, 1 / 20) : 1 / 60;
    last = now;
    if (!reduced) time += dt;
    // whatever the rain has not reached yet comes in on its own after a moment
    if (time > 2.4 && !allSeen) { allSeen = true; seen.fill(1); }
    var moving = tiltX.step(dt); moving = tiltY.step(dt) || moving;
    if (!drag) { spinV *= Math.exp(-dt * 2.2); if (Math.abs(spinV) < 1e-3) spinV = 0; }
    spin += (reduced ? 0 : 0.3 * dt) + spinV * dt;
    if (pulse >= 0) { pulse += dt; if (pulse > 2.6) pulse = -1; }
    gl.uniform1f(u("uTime"), time);
    gl.uniform1f(u("uSpin"), spin);
    gl.uniform2f(u("uTilt"), tiltX.x, tiltY.x);
    gl.uniform1f(u("uPulse"), pulse);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    step(reduced ? 0 : dt);
    // the headline decodes for its first second; read the words once it holds still
    if (textAt < 0 && (time > 1.3 || reduced) && (!document.fonts || document.fonts.status === "loaded")) rasterText();
    paint();
    if (first) { first = false; root.classList.add("is-live"); }
    if (!reduced || moving || spinV !== 0 || pulse >= 0) schedule();
  }
  function schedule() { if (!raf && !document.hidden) raf = requestAnimationFrame(frame); }
  function stop() { if (raf) cancelAnimationFrame(raf); raf = 0; last = 0; }
  document.addEventListener("visibilitychange", function () { if (document.hidden) stop(); else schedule(); });
  var resizeTimer = 0;
  window.addEventListener("scroll", function () { textAt = -1; schedule(); }, { passive: true });
  window.addEventListener("resize", function () { clearTimeout(resizeTimer); resizeTimer = setTimeout(function () { layout(); schedule(); }, 80); });
  darkQuery.addEventListener("change", schedule);
  layout();
  if (reduced) { for (var i = 0; i < 40; i++) step(1 / 30); }

  window.addEventListener("pointermove", function (e) {
    if (e.pointerType === "mouse") { pointer.x = e.clientX; pointer.y = e.clientY; pointer.on = true; }
    var r = art.getBoundingClientRect();
    var nx = ((e.clientX - r.left) / r.width) * 2 - 1, ny = ((e.clientY - r.top) / r.height) * 2 - 1;
    if (drag && e.pointerId === drag.id) {
      var now = performance.now(), dx = e.clientX - drag.x, dts = Math.max(1, now - drag.t) / 1000;
      spinV = spinV * 0.4 + ((dx / r.width) * 9 / dts) * 0.6; spin += (dx / r.width) * 9;
      drag.x = e.clientX; drag.t = now;
    }
    tiltX.t = -Math.max(-1.4, Math.min(1.4, nx)) * 0.32;
    tiltY.t = Math.max(-1.2, Math.min(1.2, ny)) * 0.22;
    schedule();
  }, { passive: true });
  document.addEventListener("pointerleave", function () { pointer.on = false; });
  document.documentElement.addEventListener("mouseleave", function () { pointer.on = false; });
  art.addEventListener("pointerdown", function (e) {
    if (e.target.closest("a,button,input")) return;
    drag = { x: e.clientX, t: performance.now(), id: e.pointerId }; pulse = 0;
    ripples.push({ x: e.clientX, y: e.clientY, t: 0 });
    schedule();
  });
  window.addEventListener("pointerup", function () { drag = null; });
  window.addEventListener("pointercancel", function () { drag = null; });

  // The headline decodes from the same glyphs once, left to right, then holds still.
  var h1 = document.querySelector(".door-form h1");
  if (h1 && !reduced) {
    var text = h1.textContent || "", shown = h1.cloneNode(true);
    h1.setAttribute("aria-label", text);
    var span = document.createElement("span");
    span.setAttribute("aria-hidden", "true");
    h1.textContent = ""; h1.appendChild(span);
    var t0 = performance.now(), dur = 1100;
    (function decode(now) {
      var p = Math.min(1, (now - t0) / dur), out = "";
      for (var i = 0; i < text.length; i++) {
        var ch = text.charAt(i);
        out += ch === " " || i / text.length < p * 1.15 - 0.15 ? ch : NOISE.charAt(Math.floor(Math.random() * NOISE.length));
      }
      span.textContent = out;
      if (p < 1) requestAnimationFrame(decode); else { h1.removeAttribute("aria-label"); h1.replaceChildren.apply(h1, Array.prototype.slice.call(shown.childNodes)); }
    })(t0);
  }
  glc.addEventListener("webglcontextlost", function (e) { e.preventDefault(); root.classList.remove("is-live"); stop(); });
  schedule();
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
