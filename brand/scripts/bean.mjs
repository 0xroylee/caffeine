// Legacy Bean, the original Coffee Bean mascot, drawn as SVG.
// A soft cream plush in a hooded suit who always wears coffee-bean headphones.
// The plush look is built from layers: a soft halo, studio shading, a streaked
// fur texture and thousands of fine strands along every edge. Every view shares
// one construction so the turnaround, expressions and poses stay on model.
// Edit here, then run build.mjs.

export const COLOR = {
  espresso: '#2A1A12', // ink, text, eyes
  fur: '#E9D6B9', // Bean's plush body
  furLight: '#F8EEDD', // plush highlight
  furDeep: '#BC9F7C', // plush shadow
  skin: '#F3DDC8', // Bean's face
  roast: '#8B5A3C', // the coffee-bean ear cups, the logo on dark
  roastLight: '#AE7A56', // cup highlight
  roastDeep: '#5E3B26', // headband, cup shadow, secondary text
  latte: '#D9B48C', // the bean crease
  crema: '#F4E8D6', // page background
  oat: '#E7D5BB', // secondary surface
  foam: '#FFFAF2', // paper, text on dark
  tomato: '#E0442C', // the one accent: primary actions
  tomatoDeep: '#B5321D', // accent text on light backgrounds
  blueprint: '#2F5B86', // illustration only: blueprint sheets
  leaf: '#4C7A44', // status: pass
};
const FUR = { light: COLOR.furLight, mid: COLOR.fur, deep: COLOR.furDeep };

// Bean is drawn in a design space (440 tall), then scaled about the feet into
// the 512 frame so the headband and effects above the head have room.
const S = 0.9;
const FOOT = 478;
const fy = (y) => Math.round((FOOT - S * (FOOT - y)) * 10) / 10;
export const CHAR = `translate(256 ${FOOT}) scale(${S}) translate(-256 -${FOOT})`;

// Construction, in the final 512 frame.
export const CONSTRUCTION = {
  center: 256,
  bandTop: fy(33),
  crown: fy(38),
  eyeLine: fy(150),
  base: fy(478),
  width: Math.round(260 * S),
  height: Math.round(440 * S),
  headWidth: Math.round(212 * S),
  eyeGap: Math.round(78 * 0.95 * S),
};

// ---------- geometry ----------
const r1 = (n) => Math.round(n * 10) / 10;
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const bez = (p0, p1, p2, p3, t) => {
  const u = 1 - t;
  return [0, 1].map((k) => u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k]);
};
const polyPath = (pts) => `M${pts.map((p) => p.map(r1).join(' ')).join('L')}Z`;
function cubicShape(start, segs) {
  let d = `M${start.join(' ')}`;
  const pts = [];
  let p0 = start;
  for (const s of segs) {
    d += `C${s.join(' ')}`;
    for (let i = 0; i < 32; i++) pts.push(bez(p0, [s[0], s[1]], [s[2], s[3]], [s[4], s[5]], i / 32));
    p0 = [s[4], s[5]];
  }
  return { d: d + 'Z', pts };
}
// Superellipse: n = 2 is an ellipse, higher n is squarer (a sausage or a squircle).
function superShape(cx, cy, rx, ry, rot = 0, n = 2) {
  const a = (rot * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const pts = [];
  for (let i = 0; i < 160; i++) {
    const t = (i / 160) * Math.PI * 2, ct = Math.cos(t), st = Math.sin(t);
    const x = rx * Math.sign(ct) * Math.abs(ct) ** (2 / n), y = ry * Math.sign(st) * Math.abs(st) ** (2 / n);
    pts.push([cx + x * c - y * s, cy + x * s + y * c]);
  }
  return { d: polyPath(pts), pts };
}
const mapShape = (shape, f) => {
  const pts = shape.pts.map(f);
  return { d: polyPath(pts), pts };
};
function inside(pts, x, y) {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
const bounds = (pts) => {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};
// Points spaced evenly along the outline, with unit tangent and outward normal.
function along(pts, spacing) {
  const seg = [];
  let total = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    seg.push([a, b, l]);
    total += l;
  }
  const count = Math.round(total / spacing);
  const out = [];
  let k = 0, acc = 0;
  for (let i = 0; i < count; i++) {
    const target = (i / count) * total;
    while (acc + seg[k][2] < target) acc += seg[k++][2];
    const [a, b, l] = seg[k];
    const f = l ? (target - acc) / l : 0;
    const p = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    const t = [(b[0] - a[0]) / (l || 1), (b[1] - a[1]) / (l || 1)];
    let n = [t[1], -t[0]];
    if (inside(pts, p[0] + n[0] * 2, p[1] + n[1] * 2)) n = [-n[0], -n[1]];
    out.push({ p, t, n });
  }
  return out;
}

// ---------- plush engine ----------
// Fine strands crossing the outline. Fur leans along the normal and sags with gravity.
function fringe(shape, { spacing = 1.5, len = [2, 6], seed = 1, inward = false, gravity = 0.35, root = 4 }) {
  const r = rng(seed);
  let d = '';
  for (const { p, t, n } of along(shape.pts, spacing)) {
    const sgn = inward ? -1 : 1;
    let dx = n[0] * sgn + t[0] * (r() - 0.5) * 1.5, dy = n[1] * sgn + t[1] * (r() - 0.5) * 1.5 + gravity;
    const m = Math.hypot(dx, dy) || 1;
    dx /= m; dy /= m;
    let L = len[0] * 0.6 + r() ** 2 * (len[1] - len[0]) * 1.5;
    if (inward) L *= 0.55 + 0.6 * Math.max(0, -n[1]);
    const jitter = (r() - 0.5) * 2;
    const x = p[0] - dx * root + t[0] * jitter, y = p[1] - dy * root + t[1] * jitter;
    const bend = (r() - 0.5) * L * 0.5;
    d += `M${r1(x)} ${r1(y)}q${r1(dx * (L + root) * 0.5 - dy * bend)} ${r1(dy * (L + root) * 0.5 + dx * bend)} ${r1(dx * (L + root))} ${r1(dy * (L + root))}`;
  }
  return d;
}
const fringeLayer = (shape, o) => `<path d="${fringe(shape, o)}" fill="none" stroke="url(#fur-fill)" stroke-width="3.8" stroke-linecap="round" filter="url(#blur-fur)"/>
  <path d="${fringe(shape, { ...o, spacing: (o.spacing || 1.5) * 4, seed: o.seed + 50, len: (o.len || [2, 6]).map((v) => v * 1.4) })}" fill="none" stroke="${FUR.light}" stroke-width="1.3" stroke-linecap="round" opacity="0.28"/>`;

// Short brushed strands inside a shape, combed downward.
function pile(shape, { seed = 1, area = 150 }) {
  const r = rng(seed);
  const [x0, y0, x1, y1] = bounds(shape.pts);
  const cx = (x0 + x1) / 2;
  const count = Math.round(((x1 - x0) * (y1 - y0)) / area);
  let light = '', dark = '';
  for (let i = 0; i < count; i++) {
    const x = x0 + r() * (x1 - x0), y = y0 + r() * (y1 - y0);
    if (!inside(shape.pts, x, y)) continue;
    const L = 3 + r() * 4;
    let dx = ((x - cx) / (x1 - x0)) * 0.9 + (r() - 0.5) * 0.6, dy = 1;
    const m = Math.hypot(dx, dy);
    dx /= m; dy /= m;
    const bend = (r() - 0.5) * 3;
    const s = `M${r1(x)} ${r1(y)}q${r1(dx * L * 0.5 + bend)} ${r1(dy * L * 0.5)} ${r1(dx * L)} ${r1(dy * L)}`;
    if (r() < 0.5) light += s; else dark += s;
  }
  return `<path d="${light}" fill="none" stroke="${FUR.light}" stroke-width="1.8" stroke-linecap="round" opacity="0.32"/>
  <path d="${dark}" fill="none" stroke="${FUR.deep}" stroke-width="1.6" stroke-linecap="round" opacity="0.16"/>`;
}

let uid = 0;
const nextId = (p) => `${p}-${uid++}`;
const blob = (v, fill, opacity, blur) => (v ? `<ellipse cx="${v[0]}" cy="${v[1]}" rx="${v[2]}" ry="${v[3]}" fill="${fill}" opacity="${opacity}" filter="url(#${blur})"/>` : '');

// One plush part. light/shade are [cx, cy, rx, ry]; ao is extra shadow markup.
function plush(shape, { fuzz, seed, light, shade, ao = '', blur = 'blur-l', spacing = 1.5, len = [2, 6] }) {
  const id = nextId('clip');
  const [x0, y0, x1, y1] = bounds(shape.pts);
  return `<g>
  <clipPath id="${id}"><path d="${shape.d}"/></clipPath>
  ${fuzz ? `<path d="${shape.d}" fill="url(#fur-fill)" filter="url(#blur-xs)"/>` : ''}
  <path d="${shape.d}" fill="url(#fur-fill)"/>
  <g clip-path="url(#${id})">${blob(shade, FUR.deep, 0.55, blur)}${blob(light, FUR.light, 0.9, blur)}${ao}
  ${fuzz ? `<rect x="${r1(x0)}" y="${r1(y0)}" width="${r1(x1 - x0)}" height="${r1(y1 - y0)}" filter="url(#fur-tex-light)" opacity="0.24"/>
  <rect x="${r1(x0)}" y="${r1(y0)}" width="${r1(x1 - x0)}" height="${r1(y1 - y0)}" filter="url(#fur-tex-dark)" opacity="0.13"/>
  ${pile(shape, { seed: seed + 7 })}` : ''}</g>
  ${fuzz ? fringeLayer(shape, { seed, spacing, len }) : ''}
  </g>`;
}

// ---------- construction ----------
// A tall dome hood that runs almost straight down into a softly flared torso.
const BODY_SHAPE = cubicShape([256, 38], [
  [320, 38, 362, 86, 362, 150],
  [362, 185, 356, 208, 359, 232],
  [365, 262, 386, 300, 386, 352],
  [386, 406, 344, 432, 256, 432],
  [168, 432, 126, 406, 126, 352],
  [126, 300, 147, 262, 153, 232],
  [156, 208, 150, 185, 150, 150],
  [150, 86, 192, 38, 256, 38],
]);
const BODY = BODY_SHAPE.d;
// Short, thick, separate legs with flat soles.
const legShape = (x0, x1) => cubicShape([x0, 392], [
  [x0 + 24, 392, x1 - 24, 392, x1, 392],
  [x1 + 2, 420, x1 + 2, 444, x1, 460],
  [x1 - 1, 474, x1 - 12, 479, (x0 + x1) / 2, 479],
  [x0 + 12, 479, x0 + 1, 474, x0, 460],
  [x0 - 2, 444, x0 - 2, 420, x0, 392],
]);
const FACE = { cx: 256, cy: 142, rx: 74, ry: 57 };

const hex = (h) => [1, 3, 5].map((i) => r1(parseInt(h.slice(i, i + 2), 16) / 255));
const texture = (id, colour, seed, k) => {
  const [r, g, b] = hex(colour);
  return `<filter id="${id}" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB">
    <feTurbulence type="fractalNoise" baseFrequency="0.5 0.11" numOctaves="3" seed="${seed}"/>
    <feColorMatrix type="matrix" values="0 0 0 0 ${r}  0 0 0 0 ${g}  0 0 0 0 ${b}  ${k} 0 0 0 ${-k * 0.5 + 0.02}"/></filter>`;
};

export function defs({ fuzz }) {
  return `<defs>
  <radialGradient id="fur-fill" gradientUnits="userSpaceOnUse" cx="236" cy="130" r="380">
    <stop offset="0" stop-color="${FUR.light}"/><stop offset="0.5" stop-color="${FUR.mid}"/><stop offset="1" stop-color="${FUR.deep}"/></radialGradient>
  <radialGradient id="skin" cx="0.5" cy="0.45" r="0.65">
    <stop offset="0" stop-color="#FBEEE2"/><stop offset="0.65" stop-color="${COLOR.skin}"/><stop offset="1" stop-color="#E4C7AD"/></radialGradient>
  <radialGradient id="ear" cx="0.38" cy="0.3" r="0.9">
    <stop offset="0" stop-color="${COLOR.roastLight}"/><stop offset="0.5" stop-color="${COLOR.roast}"/><stop offset="1" stop-color="${COLOR.roastDeep}"/></radialGradient>
  <clipPath id="body-clip"><path d="${BODY}"/></clipPath>
  <filter id="shadow" x="-20%" y="-200%" width="140%" height="500%"><feGaussianBlur stdDeviation="7"/></filter>
  <filter id="blur-xs" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="3"/></filter>
  <filter id="blur-fur" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="0.9"/></filter>
  <filter id="blur-s" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="4"/></filter>
  <filter id="blur-m" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="11"/></filter>
  <filter id="blur-l" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="24"/></filter>
  ${fuzz ? texture('fur-tex-light', '#FFFFFF', 4, 2.4) + texture('fur-tex-dark', FUR.deep, 9, 2.4) : ''}
</defs>`;
}

const ink = (w = 5) => `fill="none" stroke="${COLOR.espresso}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"`;

// Face features, drawn around the front face centre (256, 250).
const EYES = {
  dot: () => `<ellipse cx="222" cy="246" rx="9.5" ry="11" fill="${COLOR.espresso}"/><ellipse cx="290" cy="246" rx="9.5" ry="11" fill="${COLOR.espresso}"/>
    <circle cx="225.5" cy="241" r="3.2" fill="${COLOR.foam}"/><circle cx="293.5" cy="241" r="3.2" fill="${COLOR.foam}"/>`,
  lid: () => `<path d="M212 243H232Q232 257 222 257Q212 257 212 243Z" fill="${COLOR.espresso}"/><path d="M280 243H300Q300 257 290 257Q280 257 280 243Z" fill="${COLOR.espresso}"/>
    <path d="M210 242Q222 238 234 242M278 242Q290 238 302 242" ${ink(4)}/>`,
  up: () => `<ellipse cx="228" cy="240" rx="9" ry="10.5" fill="${COLOR.espresso}"/><ellipse cx="296" cy="240" rx="9" ry="10.5" fill="${COLOR.espresso}"/>
    <circle cx="231" cy="235" r="3" fill="${COLOR.foam}"/><circle cx="299" cy="235" r="3" fill="${COLOR.foam}"/>`,
  wide: () => `<ellipse cx="222" cy="247" rx="10.5" ry="12.5" fill="${COLOR.espresso}"/><ellipse cx="290" cy="247" rx="10.5" ry="12.5" fill="${COLOR.espresso}"/>
    <circle cx="226" cy="241" r="3.6" fill="${COLOR.foam}"/><circle cx="294" cy="241" r="3.6" fill="${COLOR.foam}"/>
    <path d="M208 224L232 219M280 219L304 224" ${ink(4.5)}/>`,
  squeeze: () => `<path d="M212 238L230 247L212 256M300 238L282 247L300 256" ${ink(5)}/>`,
  happy: () => `<path d="M211 251Q222 236 233 251M279 251Q290 236 301 251" ${ink(5.5)}/>`,
  closed: () => `<path d="M211 245Q222 256 233 245M279 245Q290 256 301 245" ${ink(5)}/>`,
  wink: () => `<ellipse cx="222" cy="246" rx="9.5" ry="11" fill="${COLOR.espresso}"/><circle cx="225.5" cy="241" r="3.2" fill="${COLOR.foam}"/>
    <path d="M279 249Q290 238 301 249" ${ink(5.5)}/>`,
};

const MOUTH = {
  smile: () => `<path d="M246 280Q256 289 266 280" ${ink(4.5)}/>`,
  flat: () => `<path d="M248 284Q256 287 264 283" ${ink(4.5)}/>`,
  o: () => `<circle cx="266" cy="284" r="5" ${ink(4)}/>`,
  wavy: () => `<path d="M244 285Q250 279 256 285Q262 291 268 285" ${ink(4)}/>`,
  open: () => `<path d="M240 276Q256 302 272 276Z" fill="${COLOR.espresso}" stroke="${COLOR.espresso}" stroke-width="3" stroke-linejoin="round"/>
    <path d="M249 290Q256 286 263 290Q256 296 249 290Z" fill="${COLOR.tomato}"/>`,
  tiny: () => `<ellipse cx="256" cy="284" rx="4" ry="3.2" fill="${COLOR.espresso}"/>`,
  grin: () => `<path d="M243 279Q256 293 269 279" ${ink(4.5)}/>`,
};

// Expression = face + optional effect above the head. Each maps to an agent state.
export const EXPRESSIONS = {
  calm: { eyes: 'dot', mouth: 'smile', blush: 0.28, state: 'Ready', note: 'Idle, waiting for a request.' },
  focused: { eyes: 'lid', mouth: 'flat', blush: 0.2, fx: 'steam', state: 'Running', note: 'A worker is building or testing.' },
  thinking: { eyes: 'up', mouth: 'o', blush: 0.22, fx: 'dots', state: 'Planning', note: 'Reading the repo, drafting the brief.' },
  asking: { eyes: 'wide', mouth: 'wavy', blush: 0.24, fx: 'question', state: 'Needs you', note: 'A decision only you can make.' },
  oops: { eyes: 'squeeze', mouth: 'wavy', blush: 0.3, fx: 'sweat', state: 'Check failed', note: 'Something broke. Bean is on it.' },
  happy: { eyes: 'happy', mouth: 'open', blush: 0.45, fx: 'sparkle', state: 'Passed', note: 'Review passed, PR opened.' },
  sleepy: { eyes: 'closed', mouth: 'tiny', blush: 0.22, fx: 'zzz', state: 'Paused', note: 'Off hours or waiting on a schedule.' },
  wink: { eyes: 'wink', mouth: 'grin', blush: 0.32, state: 'Handed off', note: 'Work passed to the next worker.' },
};

// Effects sit outside the scaled character, in the final 512 frame.
// The hood top is at y ≈ 82 and the headband peaks at y ≈ 77.
const FX = {
  steam: () => `<g fill="none" stroke="${COLOR.latte}" stroke-width="7" stroke-linecap="round" opacity="0.9">
    <path d="M236 64C224 50 248 40 236 22"/><path d="M256 58C244 44 268 34 256 12"/><path d="M276 64C264 50 288 40 276 22"/></g>`,
  dots: () => `<g fill="${COLOR.foam}" stroke="${COLOR.espresso}" stroke-width="3.5"><circle cx="372" cy="96" r="5"/><circle cx="388" cy="72" r="8"/><circle cx="402" cy="44" r="12"/></g>`,
  question: () => `<g><circle cx="396" cy="76" r="23" fill="${COLOR.foam}" stroke="${COLOR.espresso}" stroke-width="3.5"/>
    <path d="M388 69Q388 59 397 59Q406 59 406 68Q406 74 398 77V82" ${ink(4.2)}/><circle cx="398" cy="91" r="3" fill="${COLOR.espresso}"/></g>`,
  sweat: () => `<path d="M312 126C312 126 301 141 301 148A11 11 0 0 0 323 148C323 141 312 126 312 126Z" fill="#BFD6EA" stroke="${COLOR.blueprint}" stroke-width="3"/>`,
  sparkle: () => sparkle(400, 88, 18, COLOR.tomato) + sparkle(112, 96, 12, COLOR.latte) + sparkle(412, 136, 8, COLOR.latte),
  zzz: () => `<g ${ink(5)} opacity="0.75"><path d="M372 100H386L372 116H386"/><path d="M388 66H406L388 86H406"/><path d="M396 22H420L396 48H420"/></g>`,
};

function sparkle(x, y, r, fill) {
  const k = r * 0.28;
  return `<path d="M${x} ${y - r}Q${x + k} ${y - k} ${x + r} ${y}Q${x + k} ${y + k} ${x} ${y + r}Q${x - k} ${y + k} ${x - r} ${y}Q${x - k} ${y - k} ${x} ${y - r}Z" fill="${fill}"/>`;
}

// Face features were authored around x = 256 with eyes at y = 246. They are
// scaled into the face window, and the eyes are spread wide apart.
const FACE_FIT = 'translate(256 154) scale(0.95) translate(-256 -250)';
const SPREAD = 5;

function face(expr, transform = FACE_FIT) {
  const e = EXPRESSIONS[expr];
  const b = Math.min(0.8, e.blush * 1.9);
  const l = nextId('eye-l'), r = nextId('eye-r');
  const eyes = EYES[e.eyes]();
  return `<g transform="${transform}">
    <clipPath id="${l}"><rect x="150" y="200" width="106" height="80"/></clipPath><clipPath id="${r}"><rect x="256" y="200" width="106" height="80"/></clipPath>
    <ellipse cx="188" cy="276" rx="21" ry="12" fill="#F0938A" opacity="${b}" filter="url(#blur-s)"/>
    <ellipse cx="324" cy="276" rx="21" ry="12" fill="#F0938A" opacity="${b}" filter="url(#blur-s)"/>
    <g transform="translate(${-SPREAD} 0)"><g clip-path="url(#${l})">${eyes}</g></g>
    <g transform="translate(${SPREAD} 0)"><g clip-path="url(#${r})">${eyes}</g></g>
    ${MOUTH[e.mouth]()}
  </g>`;
}

// The face is a wide squircle set flush into the hood: warm skin, a soft
// shadow from the hood around its edge, and fur falling over the rim.
function faceWindow(fuzz, { cx = FACE.cx, cy = FACE.cy, rx = FACE.rx, ry = FACE.ry, seed = 31 } = {}) {
  const id = nextId('face');
  const win = superShape(cx, cy, rx, ry, 0, 3.2);
  return `<clipPath id="${id}"><path d="${win.d}"/></clipPath>
  <path d="${win.d}" fill="url(#skin)"/>
  <g clip-path="url(#${id})">
    <path d="${win.d}" fill="none" stroke="#9A7559" stroke-width="16" opacity="0.38" filter="url(#blur-s)"/>
    <ellipse cx="${cx}" cy="${cy - ry - 6}" rx="${rx * 1.15}" ry="${ry * 0.5}" fill="#8C6A52" opacity="0.3" filter="url(#blur-m)"/>
  </g>
  ${fuzz ? fringeLayer(win, { seed, inward: true, spacing: 1.3, len: [2, 5], gravity: 0.2, root: 3 })
    : `<path d="${win.d}" fill="none" stroke="url(#fur-fill)" stroke-width="5"/>`}`;
}

// Arms (design space): long, thick sausages hanging clear of the body.
const ARM = {
  leftDown: { cx: 121, cy: 330, rx: 29, ry: 84, rot: 12 },
  rightDown: { cx: 391, cy: 330, rx: 29, ry: 84, rot: -12 },
  rightWave: { cx: 412, cy: 198, rx: 29, ry: 84, rot: 38 },
  rightHold: { cx: 368, cy: 328, rx: 29, ry: 82, rot: 14 },
  leftHold: { cx: 144, cy: 328, rx: 29, ry: 82, rot: -14 },
  rightPole: { cx: 392, cy: 328, rx: 29, ry: 84, rot: -2 },
};
const armShape = ({ cx, cy, rx, ry, rot }) => superShape(cx, cy, rx, ry, rot, 2.7);
function arm(name, fuzz, seed) {
  const a = ARM[name];
  const t = (a.rot * Math.PI) / 180;
  const top = [a.cx + a.ry * 0.5 * Math.sin(t), a.cy - a.ry * 0.5 * Math.cos(t)];
  const bottom = [a.cx - a.ry * 0.7 * Math.sin(t), a.cy + a.ry * 0.7 * Math.cos(t)];
  return plush(armShape(a), { fuzz, seed, blur: 'blur-m',
    light: [top[0] - 6, top[1], a.rx * 0.8, a.ry * 0.5], shade: [bottom[0] + 8, bottom[1] + 10, a.rx * 1.2, a.ry * 0.42] });
}
// The soft shadow an arm casts on the body beside it.
const armShadow = (name) => {
  const { cx, cy, rx, ry, rot } = ARM[name];
  const dx = cx < 256 ? 14 : -14;
  return `<ellipse cx="${cx + dx}" cy="${cy + 8}" rx="${rx + 2}" ry="${ry}" transform="rotate(${rot} ${cx + dx} ${cy + 8})" fill="${FUR.deep}" opacity="0.6" filter="url(#blur-m)"/>`;
};

const LEGS = [[176, 246], [266, 336]];
const legs = (fuzz, seed, shift = 0) => LEGS.map(([a, b], i) => plush(legShape(a + shift, b + shift), { fuzz, seed: seed + i, blur: 'blur-m', len: [2, 5],
  light: [a + shift + 26, 462, 26, 12], shade: [(a + b) / 2 + shift, 404, 60, 30] })).join('');

function body(fuzz, { arms = [], seed = 3, shape = BODY_SHAPE } = {}) {
  return plush(shape, { fuzz, seed,
    light: [224, 96, 120, 80], shade: [280, 452, 220, 80],
    ao: `${blob([256, 236, 150, 14], FUR.deep, 0.12, 'blur-m')}${blob([236, 320, 90, 60], FUR.light, 0.5, 'blur-l')}${arms.map(armShadow).join('')}` });
}

// A coffee-bean ear cup: roasted oval with the latte S-crease facing out.
function ear(x, y, rot, { rx = 30, ry = 46, crease = true } = {}) {
  const id = nextId('ear');
  const d = `M${x - 3} ${y - ry + 2}C${x + rx * 0.47} ${y - ry * 0.52} ${x - rx * 0.47} ${y - ry * 0.05} ${x + 1} ${y + ry * 0.43}C${x + rx * 0.33} ${y + ry * 0.71} ${x - 2} ${y + ry * 0.9} ${x} ${y + ry + 2}`;
  return `<g transform="rotate(${rot} ${x} ${y})"><ellipse cx="${x}" cy="${y + 6}" rx="${rx + 2}" ry="${ry}" fill="${COLOR.espresso}" opacity="0.28" filter="url(#blur-s)"/>
  <ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="url(#ear)"/>
  ${crease ? `<clipPath id="${id}"><ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}"/></clipPath>
  <g clip-path="url(#${id})"><path d="${d}" fill="none" stroke="${COLOR.roastDeep}" stroke-width="${r1(rx * 0.43)}" stroke-linecap="round" opacity="0.5"/>
  <path d="${d}" fill="none" stroke="${COLOR.latte}" stroke-width="${r1(rx * 0.2)}" stroke-linecap="round"/></g>` : ''}
  <ellipse cx="${x - rx * 0.36}" cy="${y - ry * 0.46}" rx="${r1(rx * 0.24)}" ry="${r1(ry * 0.16)}" fill="#fff" opacity="0.28"/></g>`;
}

// Headphones: a padded headband over the hood and two coffee-bean cups.
const band = (d, w = 15) => `<path d="${d}" fill="none" stroke="${COLOR.espresso}" stroke-width="${w + 4}" stroke-linecap="round" opacity="0.22" filter="url(#blur-s)" transform="translate(0 5)"/>
  <path d="${d}" fill="none" stroke="${COLOR.roastDeep}" stroke-width="${w}" stroke-linecap="round"/>
  <path d="${d}" fill="none" stroke="${COLOR.roastLight}" stroke-width="${r1(w * 0.25)}" stroke-linecap="round" opacity="0.7" transform="translate(0 -3)"/>`;
const cushion = (x, y) => `<ellipse cx="${x}" cy="${y}" rx="20" ry="40" fill="${COLOR.espresso}" opacity="0.6"/>`;
function headphones(view) {
  if (view === 'front') {
    return `${band('M148 152C148 -4 364 -4 364 152')}${cushion(157, 152)}${cushion(355, 152)}${ear(143, 152, -4, { rx: 28, ry: 44 })}${ear(369, 152, 4, { rx: 28, ry: 44 })}`;
  }
  if (view === 'three-quarter') {
    return {
      back: ear(376, 152, 6, { rx: 16, ry: 44, crease: false }),
      front: `<g clip-path="url(#body-clip)">${band('M154 152C154 -2 362 -2 388 152')}</g>${cushion(170, 152)}${ear(156, 152, -4, { rx: 28, ry: 44 })}`,
    };
  }
  if (view === 'side') return `${band('M250 100C246 62 250 46 260 40', 14)}${ear(250, 154, 4, { rx: 42, ry: 56 })}`;
  return `${band('M148 152C148 -4 364 -4 364 152')}${ear(141, 152, -4, { rx: 19, ry: 44, crease: false })}${ear(371, 152, 4, { rx: 19, ry: 44, crease: false })}`;
}

const shadow = (rx = 150) => `<ellipse cx="256" cy="484" rx="${rx}" ry="11" fill="${COLOR.espresso}" opacity="0.2" filter="url(#shadow)"/>`;

function wrap(inner, { fuzz, size = 512, title, viewBox = '0 0 512 512', bg }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${size}" height="${size}" role="img" aria-labelledby="t">
<title id="t">${title}</title>
${defs({ fuzz })}
${bg ? `<rect width="100%" height="100%" fill="${bg}"/>` : ''}
${inner}
</svg>
`;
}

export function front({ expr = 'calm', arms = ['leftDown', 'rightDown'], fuzz = true, props = '', overProps = '', backProps = '', fx = true } = {}) {
  const e = EXPRESSIONS[expr];
  return `${backProps}${shadow()}
<g transform="${CHAR}">
${legs(fuzz, 40)}
${body(fuzz, { arms })}
${faceWindow(fuzz)}
${face(expr)}
${headphones('front')}
${props}
${arms.map((a, i) => arm(a, fuzz, 60 + i)).join('')}
${overProps}
</g>
${fx && e.fx ? FX[e.fx]() : ''}`;
}

export function threeQuarter({ expr = 'calm', fuzz = true } = {}) {
  const hp = headphones('three-quarter');
  return `${shadow(146)}
<g transform="${CHAR}">
${plush(superShape(394, 328, 26, 82, -8, 2.7), { fuzz, seed: 71, blur: 'blur-m', shade: [396, 380, 36, 60] })}
${legs(fuzz, 44, 12)}
${hp.back}
${body(fuzz, { arms: ['leftDown'] })}
${faceWindow(fuzz, { cx: 280, rx: 66 })}
${face(expr, `translate(280 154) scale(${r1(0.95 * 0.86)} 0.95) translate(-256 -250)`)}
${hp.front}
${arm('leftDown', fuzz, 63)}
</g>`;
}

export function side({ fuzz = true } = {}) {
  const sideBody = mapShape(BODY_SHAPE, (p) => [256 + (p[0] - 256) * 0.8, p[1]]);
  const id = nextId('side');
  return `${shadow(120)}
<g transform="${CHAR}">
${plush(legShape(222, 296), { fuzz, seed: 81, blur: 'blur-m', len: [2, 5], shade: [259, 404, 60, 30] })}
${body(fuzz, { seed: 83, shape: sideBody })}
<clipPath id="${id}"><path d="${sideBody.d}"/></clipPath>
<g clip-path="url(#${id})">
  <ellipse cx="322" cy="146" rx="30" ry="62" fill="${FUR.deep}" opacity="0.6" filter="url(#blur-s)"/>
  <path d="${superShape(330, 142, 22, 56, 0, 3).d}" fill="url(#skin)"/>
</g>
<ellipse cx="334" cy="150" rx="6" ry="9" fill="${COLOR.espresso}"/><circle cx="336" cy="146" r="2.2" fill="${COLOR.foam}"/>
<path d="M334 178Q339 183 344 178" ${ink(4)}/>
<ellipse cx="322" cy="176" rx="10" ry="7" fill="#F0938A" opacity="0.5" filter="url(#blur-s)"/>
${headphones('side')}
${plush(superShape(262, 328, 33, 84, -4, 2.7), { fuzz, seed: 85, blur: 'blur-m', light: [254, 280, 24, 40], shade: [274, 396, 40, 40] })}
</g>`;
}

export function back({ fuzz = true } = {}) {
  // From behind: the headband and the plain backs of the cups.
  return `${shadow()}
<g transform="${CHAR}">
${legs(fuzz, 90)}
${body(fuzz, { seed: 93, arms: ['leftDown', 'rightDown'] })}
${headphones('back')}
${arm('leftDown', fuzz, 91)}${arm('rightDown', fuzz, 92)}
</g>`;
}

// Props (design space, inside the character transform). Each pose maps to a capability.
const held = (inner, dx = -10, dy = 38) => `<g transform="translate(${dx} ${dy})">${inner}</g>`;
const PROP = {
  stopwatch: held(`<rect x="354" y="306" width="16" height="14" rx="3" fill="${COLOR.espresso}"/>
    <circle cx="362" cy="360" r="38" fill="${COLOR.foam}" stroke="${COLOR.espresso}" stroke-width="7"/>
    <path d="M362 360V334M362 360L379 371" ${ink(5)}/><circle cx="362" cy="360" r="4.5" fill="${COLOR.tomato}"/>`),
  blueprint: held(`<rect x="150" y="300" width="212" height="100" rx="4" fill="${COLOR.blueprint}"/>
    <g fill="none" stroke="${COLOR.foam}" stroke-width="2" opacity="0.28"><path d="M150 325H362M150 350H362M150 375H362M180 300V400M210 300V400M240 300V400M270 300V400M300 300V400M330 300V400"/></g>
    <g fill="none" stroke="${COLOR.foam}" stroke-width="3.5" stroke-linejoin="round"><rect x="170" y="318" width="42" height="26" rx="2"/><rect x="236" y="318" width="42" height="26" rx="2"/><rect x="300" y="352" width="42" height="26" rx="2"/><path d="M212 331H236M278 331H321V352"/></g>
    <rect x="142" y="294" width="16" height="112" rx="8" fill="#5C84AE"/><rect x="354" y="294" width="16" height="112" rx="8" fill="#5C84AE"/>`, 0, 22),
  wrench: held(`<mask id="wrench-jaw"><rect width="512" height="512" fill="#fff"/><rect x="383" y="250" width="18" height="30" rx="2" fill="#000"/></mask>
    <g transform="rotate(30 392 330)" mask="url(#wrench-jaw)"><rect x="383" y="284" width="18" height="104" rx="9" fill="${COLOR.espresso}"/>
    <circle cx="392" cy="276" r="26" fill="${COLOR.espresso}"/></g>`, -22, 46),
  magnifier: held(`<path d="M394 382L436 428" stroke="${COLOR.espresso}" stroke-width="16" stroke-linecap="round"/>
    <circle cx="366" cy="352" r="40" fill="${COLOR.foam}" fill-opacity="0.55" stroke="${COLOR.espresso}" stroke-width="9"/>
    <path d="M344 334Q354 322 368 322" stroke="${COLOR.foam}" stroke-width="5" stroke-linecap="round" fill="none"/>`, -12, 32),
  flag: `<g transform="translate(-8 0)"><rect x="398" y="40" width="10" height="436" rx="5" fill="${COLOR.espresso}"/>
    <path d="M408 50H488L470 82L488 114H408Z" fill="${COLOR.tomato}"/>
    <path d="M428 80L440 92L462 66" fill="none" stroke="${COLOR.foam}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/></g>`,
  motion: `<g ${ink(5)} opacity="0.55"><path d="M498 78Q514 102 504 128"/><path d="M512 58Q536 98 522 138"/></g>`,
};
// Gears stand behind the character, in the final frame.
const GEARS = () => gear(84, 150, 42, 10, COLOR.oat) + gear(436, 118, 26, 8, COLOR.latte);

function gear(cx, cy, r, teeth, fill) {
  const pts = [];
  for (let i = 0; i < teeth * 2; i++) {
    const a0 = (i / (teeth * 2)) * Math.PI * 2;
    const a1 = ((i + 1) / (teeth * 2)) * Math.PI * 2;
    const rr = i % 2 ? r : r * 1.22;
    pts.push([cx + rr * Math.cos(a0 + 0.06), cy + rr * Math.sin(a0 + 0.06)], [cx + rr * Math.cos(a1 - 0.06), cy + rr * Math.sin(a1 - 0.06)]);
  }
  const d = 'M' + pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L') + 'Z';
  return `<g><path d="${d}" fill="${fill}" stroke="${COLOR.espresso}" stroke-width="4" stroke-linejoin="round"/><circle cx="${cx}" cy="${cy}" r="${r * 0.36}" fill="${COLOR.crema}" stroke="${COLOR.espresso}" stroke-width="4"/></g>`;
}

export const POSES = {
  hello: { label: 'Hello', use: 'Install, onboarding, empty states', render: (o) => front({ ...o, expr: 'happy', fx: false, arms: ['leftDown', 'rightWave'], overProps: PROP.motion }) },
  benchmark: { label: 'Benchmark', use: 'Comparing skill revisions and runs', render: (o) => front({ ...o, expr: 'focused', fx: false, arms: ['leftDown', 'rightHold'], overProps: PROP.stopwatch }) },
  blueprint: { label: 'Blueprint', use: 'Delivery blueprint, planning, the board', render: (o) => front({ ...o, expr: 'thinking', fx: false, arms: ['leftHold', 'rightHold'], props: PROP.blueprint }) },
  automation: { label: 'Automation', use: 'Lark and GitHub listeners, schedules', render: (o) => front({ ...o, expr: 'focused', backProps: GEARS(), arms: ['leftDown', 'rightHold'], overProps: PROP.wrench }) },
  review: { label: 'Review', use: 'Independent review, findings', render: (o) => front({ ...o, expr: 'thinking', fx: false, arms: ['leftDown', 'rightHold'], overProps: PROP.magnifier }) },
  shipped: { label: 'Shipped', use: 'PR opened, release notes', render: (o) => front({ ...o, expr: 'happy', fx: false, arms: ['leftDown', 'rightPole'], props: PROP.flag }) },
};

export const VIEWS = {
  front: { label: 'Front', render: (o) => front(o) },
  'three-quarter': { label: 'Three-quarter', render: (o) => threeQuarter(o) },
  side: { label: 'Side', render: (o) => side(o) },
  back: { label: 'Back', render: (o) => back(o) },
};

export function svg(inner, opts) {
  return wrap(inner, opts);
}

export { BODY, ear, gear, headphones };
