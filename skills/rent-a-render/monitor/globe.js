// The globe: Earth at night, machines as points of light, finished clips as arcs of light on their way home.
// It is drawn without perspective. Exactly half of the Earth is visible, and a place can be seen when its z is above 0.
const RAD = Math.PI / 180;
export const FLIGHT = 2.5;                                       // seconds a clip takes home
const DETAIL = 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=VIIRS_Black_Marble&CRS=EPSG:4326&STYLES=&FORMAT=image/jpeg';
export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const ease = t => t * t * (3 - 2 * t);
export const wrap = deg => ((deg + 180) % 360 + 360) % 360 - 180;
const vector = (lat, lon) => [Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD), Math.cos(lat * RAD) * Math.cos(lon * RAD)];

// ---------------------------------------------------------------- shaders. Lengths are in device pixels, y points up
const HEAD = `#version 300 es
precision highp float;
uniform mat3 turn; uniform vec2 size, center; uniform float radius, dpr; uniform vec3 accent;`;
const PLACE = 'vec4 place(vec2 p, vec2 shift) { return vec4((center + p * radius + shift * dpr) / size * 2. - 1., 0., 1.); }';

const EARTH = `${HEAD}
uniform sampler2D lights, land, areas, chosen, detail; uniform vec4 box; uniform float sharp;
out vec4 color;
float lit(vec2 uv) {                            // share of highlighted areas, smooth between the pixels of the area map
  vec2 g = uv * vec2(4096., 2048.) - .5; ivec2 i = ivec2(floor(g)); vec2 f = fract(g); vec4 s;
  for (int k = 0; k < 4; k++) {
    ivec2 p = i + ivec2(k & 1, k >> 1); p = ivec2((p.x + 4096) % 4096, clamp(p.y, 0, 2047));
    s[k] = texelFetch(chosen, ivec2(int(texelFetch(areas, p, 0).r * 255. + .5), 0), 0).r;
  }
  return mix(mix(s.x, s.y, f.x), mix(s.z, s.w, f.x), f.y);
}
void main() {
  vec2 p = (gl_FragCoord.xy - center) / radius; float r = length(p), pixel = 1. / radius, inside = smoothstep(1. + pixel, 1. - pixel, r);
  vec2 rim = r > 0. ? p / r : vec2(0.); float sun = pow(clamp(.5 + .5 * dot(rim, normalize(vec2(-.62, .78))), 0., 1.), 3.2);
  float d = max(0., r - 1.), glow = (exp(-d * 30.) * .55 + exp(-d * 9.) * .2) * smoothstep(.36, .126, d);
  vec3 air = glow * mix(vec3(.19), accent, sun) * (.42 + .95 * sun), c = vec3(0.);
  if (r < 1. + pixel) {
    vec3 n = vec3(p, sqrt(max(0., 1. - r * r))), e = transpose(turn) * n;
    vec2 at = vec2(atan(e.x, e.z), asin(clamp(e.y, -1., 1.))), uv = vec2(at.x / 6.2831853 + .5, at.y / 3.1415927 + .5);
    float q = max(e.x * e.x + e.z * e.z, 1e-4);  // derivatives by hand, otherwise there is a seam at the date line
    vec3 ex = dFdx(e), ey = dFdy(e);
    vec2 dx = vec2((e.z * ex.x - e.x * ex.z) / q / 6.2831853, ex.y / sqrt(q) / 3.1415927), dy = vec2((e.z * ey.x - e.x * ey.z) / q / 6.2831853, ey.y / sqrt(q) / 3.1415927);
    float ground = textureGrad(land, uv, dx, dy).r, city = textureGrad(lights, uv, dx, dy).r, on = lit(uv) * smoothstep(.08, .3, ground);
    vec2 g = vec2(mod(at.x / .017453293 - box.x + 720., 360.), at.y / .017453293 - box.y) / box.zw, edge = smoothstep(vec2(0.), vec2(.05), g) * smoothstep(vec2(0.), vec2(.05), 1. - g);
    city = mix(city, max(0., textureLod(detail, g, 0.).r - .085) * 1.09, sharp * edge.x * edge.y);
    float bright = .5 + .5 * clamp(dot(n, normalize(vec3(-.45, .6, .66))), 0., 1.), near = smoothstep(900., 4000., radius / dpr);
    c = mix(vec3(.036, .036, .043), vec3(.315, .315, .34), ground * (1. - .45 * near)) * mix(bright, .8, near);
    c = mix(c, accent * (.30 + .62 * ground), on * mix(.66, .22, near));
    c += vec3(1., .965, .93) * pow(city, mix(.92, 1.7, near)) * mix(1.25, .82, near) * smoothstep(0., .4, n.z);
    float edgeGlow = pow(1. - n.z, 2.7);
    c = c * (1. - .35 * edgeGlow) + edgeGlow * mix(vec3(.31), accent, sun) * (.30 + .85 * sun);
  }
  color = vec4(c * inside + air * (1. - inside), inside);
}`;

const LINES_V = `${HEAD}
in vec2 at; uniform float strength; out float a; ${PLACE}
void main() { float lon = at.x * 3.14159265, lat = at.y * 1.57079633; vec3 q = turn * vec3(cos(lat) * sin(lon), sin(lat), cos(lat) * cos(lon)); a = smoothstep(0., .3, q.z) * strength; gl_Position = place(q.xy, vec2(0.)); }`;
const LINES_F = `${HEAD}
in float a; out vec4 color; void main() { color = vec4(vec3(a), 0.); }`;

const POINTS_V = `${HEAD}
in vec3 at; in float kind, phase; in vec2 shift; out float seen, k, beat; ${PLACE}
void main() { vec3 q = turn * at; seen = smoothstep(-.01, .14, q.z); k = kind; beat = phase; gl_Position = place(q.xy, shift); gl_PointSize = (kind < 1.5 ? 74. : kind < 2.5 ? 34. : kind < 3.5 ? 16. : 96.) * dpr; }`;
const POINTS_F = `${HEAD}
uniform float time; uniform vec4 rings; in float seen, k, beat; out vec4 color;
float ring(float d, float r, float w) { return smoothstep(w, 0., abs(d - r)); }
void main() {
  float d = length(gl_PointCoord * 2. - 1.); if (d > 1. || seen <= 0.) discard;
  vec3 c = vec3(0.); float off = smoothstep(1., .7, d);
  if (k < .5) {                                 // rendering: bright core, halo and a slow pulse
    float p = fract(time * .42 + beat);
    c = vec3(1., .93, .9) * smoothstep(.115, .06, d) + accent * (exp(-d * d * 26.) * .95 + exp(-d * 5.) * .42 * off + ring(d, .12 + p * .8, .05) * (1. - p) * .55);
  } else if (k < 1.5) c = accent * (ring(d, .15, .05) * (.65 + .35 * sin(time * 3. + beat * 6.28)) + exp(-d * 6.) * .22 * off);      // starting: a ring without a core
  else if (k < 2.5) c = vec3(.92) * smoothstep(.17, .1, d) + vec3(.6) * exp(-d * 5.) * .35 * off;                                  // other servers
  else if (k < 3.5) c = accent * smoothstep(.42, .2, d) * .5;                                                                      // has worked for us
  else {                                        // home: every arrival sends out a ring
    c = vec3(1.) * (smoothstep(.05, .032, d) + ring(d, .105, .016) * .85);
    for (int i = 0; i < 4; i++) if (rings[i] >= 0.) c += accent * ring(d, .1 + rings[i] * .85, .045) * (1. - rings[i]) * 1.1;
  }
  color = vec4(c * seen, 0.);
}`;

const ARC_V = `${HEAD}
in vec3 at, next; in vec2 way; uniform vec2 shift; uniform float width; out float across, t, z; out vec2 spot; ${PLACE}
void main() {
  vec3 a = turn * at, b = turn * next; vec2 d = b.xy - a.xy; float l = length(d); d = l > 1e-6 ? d / l : vec2(1., 0.);
  across = way.x; t = way.y; z = a.z; spot = a.xy;
  gl_Position = place(a.xy, shift * (1. - t) + vec2(-d.y, d.x) * across * width);
}`;
const ARC_F = `${HEAD}
uniform vec4 heads; uniform float there, len, width, focus; in float across, t, z; in vec2 spot; out vec4 color;
void main() {
  float open = z > 0. ? 1. : smoothstep(.985, 1.01, length(spot)); if (open * there <= 0.) discard;
  float q = abs(across) * width; vec3 c = accent * smoothstep(1.15, .15, q) * (.20 + .26 * focus);
  for (int i = 0; i < 4; i++) if (heads[i] >= 0.) {
    float s = (heads[i] - t) * len;             // distance behind the head in pixels
    if (s > 0.) c += accent * exp(-s / (len * .2)) * (smoothstep(2.4, .5, q) * 1.15 + exp(-q * q / 18.) * .55);
    c += vec3(1., .86, .82) * exp(-(s * s + q * q) / 13.) * 1.4 + accent * exp(-(s * s + q * q) / 50.) * .9;
  }
  color = vec4(c * open * there, 0.);
}`;

export const KIND = { rendering: 0, starting: 1, server: 2, gone: 3, home: 4 };

export class Globe {
  /** layout(zoom) returns {x, y, r}: center and radius of the globe on the canvas in CSS pixels. */
  static async load(canvas, accent, layout) {
    const image = file => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error(`${file} is missing`)); i.src = new URL(file, import.meta.url); });
    const [lights, land, areas, lines] = await Promise.all([image('world/lights.jpg'), image('world/land.jpg'), image('world/areas.png'), fetch(new URL('world/lines.bin', import.meta.url)).then(r => r.arrayBuffer())]);
    return new Globe(canvas, accent, layout, { lights, land, areas, lines });
  }

  constructor(canvas, accent, layout, world) {
    const gl = this.gl = canvas.getContext('webgl2', { alpha: true, antialias: true, depth: false, powerPreference: 'low-power' });
    if (!gl) throw new Error('WebGL 2 is missing');
    Object.assign(this, { canvas, layout, lat: 34, lon: 24, zoom: 1, time: 0, flight: null, spin: 3, clips: [], arcs: new Map(), rings: [], share: new Float32Array(256), goal: new Float32Array(256), still: 0, form: '', home: null, dpr: 1, w: 1, h: 1 });
    this.programs = { earth: this.program(`${HEAD}\nin vec2 at; void main() { gl_Position = vec4(at, 0., 1.); }`, EARTH), lines: this.program(LINES_V, LINES_F), points: this.program(POINTS_V, POINTS_F), arc: this.program(ARC_V, ARC_F) };
    for (const p of Object.values(this.programs)) { gl.useProgram(p.id); gl.uniform3fv(p.u.accent, accent); }
    this.full = this.shape({ at: [[-1, -1, 3, -1, -1, 3], 2] }, this.programs.earth);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    this.maps = [this.texture(world.lights, 'fine'), this.texture(world.land, 'fine'), this.texture(world.areas, 'exact'), this.texture(null, 'exact'), this.texture(null, 'soft')];
    this.lines = this.readLines(world.lines); this.points = null; this.box = null;
    gl.enable(gl.BLEND);
    this.turning();
  }

  // ---------------------------------------------------------------- WebGL
  program(v, f) {
    const gl = this.gl, id = gl.createProgram(), u = {};
    for (const [type, text] of [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]]) { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(id, s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s)); }
    gl.linkProgram(id);
    if (!gl.getProgramParameter(id, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(id));
    for (let i = gl.getProgramParameter(id, gl.ACTIVE_UNIFORMS); i--;) { const n = gl.getActiveUniform(id, i).name; u[n] = gl.getUniformLocation(id, n); }
    return { id, u };
  }

  /** {name: [numbers, per vertex]} as one drawable thing. */
  shape(parts, program, corners) {
    const gl = this.gl, id = gl.createVertexArray(), buffers = [];
    gl.bindVertexArray(id);
    const store = (kind, data) => { const b = gl.createBuffer(); buffers.push(b); gl.bindBuffer(kind, b); gl.bufferData(kind, data, gl.STATIC_DRAW); };
    for (const [name, [data, n]] of Object.entries(parts)) {
      const place = gl.getAttribLocation(program.id, name), whole = data instanceof Int16Array;
      store(gl.ARRAY_BUFFER, whole ? data : new Float32Array(data)); gl.enableVertexAttribArray(place); gl.vertexAttribPointer(place, n, whole ? gl.SHORT : gl.FLOAT, whole, 0, 0);
    }
    if (corners) store(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(corners));
    gl.bindVertexArray(null);
    const [data, n] = Object.values(parts)[0];
    return { id, buffers, count: corners?.length ?? data.length / n };
  }
  forget(s) { if (s) { this.gl.deleteVertexArray(s.id); s.buffers.forEach(b => this.gl.deleteBuffer(b)); } }

  texture(image, how) {
    const gl = this.gl, t = gl.createTexture(), fine = how === 'fine';
    gl.bindTexture(gl.TEXTURE_2D, t);
    if (image) gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, image); else gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(1));
    if (fine) { gl.generateMipmap(gl.TEXTURE_2D); const x = gl.getExtension('EXT_texture_filter_anisotropic'); if (x) gl.texParameterf(gl.TEXTURE_2D, x.TEXTURE_MAX_ANISOTROPY_EXT, 8); }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, fine ? gl.LINEAR_MIPMAP_LINEAR : how === 'soft' ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, how === 'exact' ? gl.NEAREST : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, fine ? gl.REPEAT : gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  /** lines.bin: three numbers of points, then longitude and latitude as whole numbers. -32768 ends a line. Coasts, borders, states. */
  readLines(data) {
    const counts = new Uint32Array(data, 0, 3), all = new Int16Array(data, 12); let start = 0;
    return [...counts].map(n => {
      const out = [];
      for (let i = start; i < start + n - 1; i++) if (all[2 * i] !== -32768 && all[2 * i + 2] !== -32768) out.push(all[2 * i], all[2 * i + 1], all[2 * i + 2], all[2 * i + 3]);
      start += n;
      return this.shape({ at: [new Int16Array(out), 2] }, this.programs.lines);
    });
  }

  resize(w, h) {
    this.dpr = Math.min(devicePixelRatio || 1, 2); this.w = w; this.h = h;
    const [a, b] = [Math.round(w * this.dpr), Math.round(h * this.dpr)];
    if (this.canvas.width !== a || this.canvas.height !== b) Object.assign(this.canvas, { width: a, height: b });
    this.turning();
  }

  // ---------------------------------------------------------------- what is on it
  /** points: [{id, lat, lon, kind, area, shift, arc}]. arc: clips fly home from here. home: {lat, lon} */
  set(points, home) {
    const all = home ? [...points, { ...home, kind: 'home' }] : points, form = JSON.stringify(all);
    if (form === this.form) return;
    this.form = form; this.home = home; this.forget(this.points);
    this.points = all.length ? this.shape({ at: [all.flatMap(p => vector(p.lat, p.lon)), 3], kind: [all.map(p => KIND[p.kind]), 1], phase: [all.map((p, i) => i * .37 % 1), 1], shift: [all.flatMap(p => p.shift ?? [0, 0]), 2] }, this.programs.points) : null;
    this.goal.fill(0);
    for (const p of points) if (p.area && p.arc) this.goal[p.area] = 1;
    const arcs = new Map(home ? points.filter(p => p.arc).map(p => [p.id, p]) : []);
    for (const [id, p] of arcs) {
      const way = [p.lat, p.lon, home.lat, home.lon].join(), old = this.arcs.get(id);
      if (old && old.way !== way) this.forget(old.shape);                 // its city has become known in the meantime
      if (old?.way !== way) this.arcs.set(id, { ...this.buildArc(p, home), way, there: old?.there ?? 0 });
    }
    for (const [id, a] of this.arcs) { a.goal = arcs.has(id) ? 1 : 0; if (arcs.has(id)) a.shift = arcs.get(id).shift ?? [0, 0]; }
  }

  buildArc(p, home) {
    const a = vector(p.lat, p.lon), b = vector(home.lat, home.lon), w = Math.acos(clamp(a[0] * b[0] + a[1] * b[1] + a[2] * b[2], -1, 1)), n = 72, high = .05 + .34 * w / Math.PI;
    const point = t => { const s = Math.sin(w) || 1e-6, u = w < 1e-4 ? 1 - t : Math.sin((1 - t) * w) / s, v = w < 1e-4 ? t : Math.sin(t * w) / s, q = a.map((x, i) => x * u + b[i] * v), l = Math.hypot(...q) || 1, up = (1 + high * Math.sin(Math.PI * t) ** .85) / l; return q.map(x => x * up); };
    const at = [], next = [], way = [], corners = [];
    for (let i = 0; i <= n; i++) {
      const here = point(i / n), then = i < n ? point((i + 1) / n) : here.map((x, k) => 2 * x - point((n - 1) / n)[k]);
      for (const s of [-1, 1]) { at.push(...here); next.push(...then); way.push(s, i / n); }
      if (i < n) corners.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
    }
    return { shape: this.shape({ at: [at, 3], next: [next, 3], way: [way, 2] }, this.programs.arc, corners), w, point, goal: 1, there: 0, focus: 0, shift: [0, 0] };
  }

  send(id) { if (this.arcs.has(id)) this.clips.push({ id, t: 0 }); }

  // ---------------------------------------------------------------- view
  turning() {
    const a = -this.lon * RAD, b = this.lat * RAD, ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
    this.turn = [ca, 0, sa, sb * sa, cb, -sb * ca, -cb * sa, sb, cb * ca]; this.at = this.layout(this.zoom);
  }
  /** Where a place is on the canvas in CSS pixels, and whether it is on the visible side. */
  project(lat, lon, shift = [0, 0]) {
    const [x, y, z] = this.turned(vector(lat, lon));
    return { front: z > .02, x: this.at.x + x * this.at.r + shift[0], y: this.at.y - y * this.at.r - shift[1] };
  }
  /** The same for a point of an arc. k runs from the machine (0) to home (1). */
  along(arc, k) {
    const [x, y, z] = this.turned(arc.point(k));
    return { front: z > 0 || Math.hypot(x, y) > 1, x: this.at.x + x * this.at.r + arc.shift[0] * (1 - k), y: this.at.y - y * this.at.r - arc.shift[1] * (1 - k) };
  }
  turned(v) { const m = this.turn; return [0, 3, 6].map(i => m[i] * v[0] + m[i + 1] * v[1] + m[i + 2] * v[2]); }
  /** The place under a point of the canvas, null next to the globe. */
  place(x, y) {
    const p = (x - this.at.x) / this.at.r, q = (this.at.y - y) / this.at.r, s = 1 - p * p - q * q, m = this.turn;
    if (s < 0) return null;
    const e = [0, 1, 2].map(i => m[i] * p + m[i + 3] * q + m[i + 6] * Math.sqrt(s));
    return [Math.asin(clamp(e[1], -1, 1)) / RAD, Math.atan2(e[0], e[2]) / RAD];
  }
  drag(dx, dy) { this.flight = null; const f = 1 / RAD / this.at.r; this.lon = wrap(this.lon - dx * f / Math.max(.2, Math.cos(this.lat * RAD))); this.lat = clamp(this.lat + dy * f, -82, 82); this.moved(); }
  zoomAt(x, y, factor) {
    this.flight = null; const spot = this.place(x, y);
    this.zoom = clamp(this.zoom * factor, 1, 40); this.moved();
    for (let i = 0; spot && i < 3; i++) { const now = this.place(x, y); if (!now) break; this.lat = clamp(this.lat + spot[0] - now[0], -82, 82); this.lon = wrap(this.lon + wrap(spot[1] - now[1])); this.moved(); }
  }
  moved() { this.still = 0; this.turning(); }

  /** Flies there. From far away it zooms out on the way, so that one sees where it goes. */
  fly(lat, lon, zoom = this.zoom) {
    const from = { lat: this.lat, lon: this.lon, z: Math.log(this.zoom) }, to = { lat: clamp(lat, -82, 82), lon: from.lon + wrap(lon - from.lon), z: Math.log(clamp(zoom, 1, 40)) };
    const way = Math.hypot(to.lat - from.lat, to.lon - from.lon);
    if (to.z > .6) { const now = [this.lat, this.lon, this.zoom]; Object.assign(this, { lat: to.lat, lon: wrap(to.lon), zoom: Math.exp(to.z) }); this.turning(); this.sharpen(); [this.lat, this.lon, this.zoom] = now; this.turning(); }      // fetch the sharper lights on the way
    this.flight = { from, to, t: 0, time: 1.1 + way / 75 + Math.abs(to.z - from.z) * .35, out: Math.min(Math.max(from.z, to.z), way / 38) };
  }

  /** Sharper lights from NASA for the visible part, once the view rests. */
  sharpen() {
    const spots = [];
    for (let i = 0; i <= 8; i++) for (let k = 0; k <= 8; k++) { const p = this.place(this.w * i / 8, this.h * k / 8); if (p) spots.push([p[0], this.lon + wrap(p[1] - this.lon)]); }
    if (spots.length < 60) return;              // too much sky: the map that is already there is sharp enough
    const lats = spots.map(p => p[0]), lons = spots.map(p => p[1]), grow = (a, b) => (b - a) * .08, scale = this.at.r * this.dpr * RAD;
    let [s, n, w, e] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)];
    [s, n, w, e] = [Math.max(-89, s - grow(s, n)), Math.min(89, n + grow(s, n)), Math.max(-180, w - grow(w, e)), Math.min(180, e + grow(w, e))];
    const key = [s, n, w, e].map(x => x.toFixed(2)).join();
    if (key === this.asked || e <= w) return;
    this.asked = key;
    const image = new Image(); image.crossOrigin = 'anonymous';
    image.onload = () => { if (this.asked !== key) return; const gl = this.gl; gl.bindTexture(gl.TEXTURE_2D, this.maps[4]); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, image); this.box = [w, s, e - w, n - s]; };
    image.onerror = () => { if (this.asked === key) this.asked = ''; this.still = -20; };                // NASA does not answer: try again later
    image.src = `${DETAIL}&BBOX=${s},${w},${n},${e}&WIDTH=${Math.round(clamp((e - w) * scale * Math.cos((s + n) / 2 * RAD), 64, 2048))}&HEIGHT=${Math.round(clamp((n - s) * scale, 64, 2048))}`;
  }

  /** One frame further. held: someone is turning it right now. focus: ids whose arcs shine. */
  frame(dt, held, focus) {
    this.time += dt; this.still += dt;
    if (this.flight) {
      const f = this.flight; f.t = Math.min(1, f.t + dt / f.time); const k = ease(f.t), mix = n => f.from[n] + (f.to[n] - f.from[n]) * k;
      Object.assign(this, { lat: mix('lat'), lon: wrap(mix('lon')), zoom: Math.max(1, Math.exp(mix('z') - f.out * Math.sin(Math.PI * k))) }); if (f.t >= 1) this.flight = null; this.moved();
    } else if (!held && this.zoom < 1.3) { this.lon = wrap(this.lon + this.spin * dt); this.turning(); }
    if (this.zoom > 1.8 && this.still > .3) this.sharpen();
    this.clips = this.clips.filter(p => { const before = p.t; p.t += dt / FLIGHT; if (before < 1 && p.t >= 1) this.rings.push(0); return p.t < 1.7 && this.arcs.has(p.id); });
    this.rings = this.rings.map(r => r + dt / 1.5).filter(r => r < 1);
    this.draw(dt, focus);
  }

  draw(dt, focus) {
    const gl = this.gl, { at, dpr } = this, four = l => [0, 1, 2, 3].map(i => l[i] ?? -1);
    const use = p => { gl.useProgram(p.id); gl.uniformMatrix3fv(p.u.turn, true, this.turn); gl.uniform2f(p.u.size, this.canvas.width, this.canvas.height); gl.uniform2f(p.u.center, at.x * dpr, this.canvas.height - at.y * dpr); gl.uniform1f(p.u.radius, at.r * dpr); gl.uniform1f(p.u.dpr, dpr); return p.u; };
    gl.viewport(0, 0, this.canvas.width, this.canvas.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    let fresh = false;
    for (let i = 1; i < 256; i++) if (this.share[i] !== this.goal[i]) { const d = this.goal[i] - this.share[i]; this.share[i] = Math.abs(d) < .01 ? this.goal[i] : this.share[i] + d * Math.min(1, dt * 2); fresh = true; }
    if (fresh) { gl.bindTexture(gl.TEXTURE_2D, this.maps[3]); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 256, 1, 0, gl.RED, gl.UNSIGNED_BYTE, Uint8Array.from(this.share, x => x * 255)); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); }

    let u = use(this.programs.earth);
    gl.blendFunc(gl.ONE, gl.ZERO);
    ['lights', 'land', 'areas', 'chosen', 'detail'].forEach((n, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, this.maps[i]); gl.uniform1i(u[n], i); }); gl.activeTexture(gl.TEXTURE0);
    gl.uniform4fv(u.box, this.box ?? [0, 0, 1, 1]); gl.uniform1f(u.sharp, this.box ? clamp((this.zoom - 1.6) / .8, 0, 1) : 0);
    gl.bindVertexArray(this.full.id); gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.blendFunc(gl.ONE, gl.ONE);
    const near = clamp((this.zoom - 1.25) / 2, 0, 1);
    if (near > 0) { u = use(this.programs.lines); [[.34, 0], [.42, 1], [.2, 2]].forEach(([s, i]) => { gl.uniform1f(u.strength, s * near); gl.bindVertexArray(this.lines[i].id); gl.drawArrays(gl.LINES, 0, this.lines[i].count); }); }

    if (this.arcs.size) {
      u = use(this.programs.arc); gl.uniform1f(u.width, 12);
      for (const [id, a] of this.arcs) {
        a.there += (a.goal - a.there) * Math.min(1, dt * 3); a.focus += ((focus?.has(id) ? 1 : 0) - a.focus) * Math.min(1, dt * 4);
        if (!a.goal && a.there < .02) { this.forget(a.shape); this.arcs.delete(id); continue; }
        gl.uniform1f(u.there, a.there); gl.uniform1f(u.focus, a.focus); gl.uniform1f(u.len, a.w * at.r); gl.uniform2fv(u.shift, a.shift);
        gl.uniform4fv(u.heads, four(this.clips.filter(p => p.id === id).slice(-4).map(p => p.t < 1 ? ease(p.t) : p.t)));
        gl.bindVertexArray(a.shape.id); gl.drawElements(gl.TRIANGLES, a.shape.count, gl.UNSIGNED_SHORT, 0);
      }
    }
    if (this.points) { u = use(this.programs.points); gl.uniform1f(u.time, this.time); gl.uniform4fv(u.rings, four(this.rings.slice(-4))); gl.bindVertexArray(this.points.id); gl.drawArrays(gl.POINTS, 0, this.points.count); }
    gl.bindVertexArray(null);
  }
}
