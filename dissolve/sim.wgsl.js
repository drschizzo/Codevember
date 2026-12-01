// Dissolve : la simulation (WGSL). Une grille de cellules collée à la page
// (anneau de lignes : le défilement ne recopie rien), où vivent l'eau,
// l'encre dissoute et la lumière que les gouttes concentrent.
//
// L'eau est quasi statique : à chaque image, la forme de chaque goutte est
// l'équilibre de Young-Laplace sur son empreinte (h = P·φ, ∇²φ − φ/ℓ² = −1,
// φ = 0 sur la ligne de contact ; ℓ, la longueur capillaire, aplatit les
// flaques), P fixé par le volume de la goutte. Seule la ligne de contact a
// une dynamique : elle avance quand l'angle dépasse l'angle d'avancée, reste
// accrochée jusqu'à l'angle de reculée (c'est ce qui fait la tache de café).
// L'écoulement interne vient de la conservation de la masse :
// ∇·(h u) = S − E − ∂h/∂t, résolu pour un potentiel (h u = −∇ψ).

export const FIELDS = ['V', 'WET', 'PHI', 'H', 'HPREV', 'PSI', 'SRC', 'WETNESS'];
// décalages (en multiples de N) des champs dans le grand tampon F
export const OFF = {}; FIELDS.forEach((k, i) => { OFF[k] = i; });
OFF.DYE0 = FIELDS.length; OFF.DYE1 = OFF.DYE0 + 4; OFF.ORG0 = OFF.DYE1 + 4; OFF.ORG1 = OFF.ORG0 + 2;
OFF.MAP0 = OFF.ORG1 + 2; OFF.MAP1 = OFF.MAP0 + 4;
export const NF = OFF.MAP1 + 4;
// tampon d'entiers A : étiquettes, sommes par goutte, caustique, statistiques
export const AOFF = { LAB: 0, SUMV: 1, SUMP: 2, CAUS: 3 }; export const NA = 4; export const NSTATS = 8;

export const UNIFORMS = `
struct U {
  W: u32, H: u32, ring: u32, rping: u32,
  dt: f32, time: f32, cell: f32, dpr: f32,
  p0: vec2f, p1: vec2f,
  pourR: f32, pourQ: f32, pouring: f32, evap: f32,
  tanA: f32, tanR: f32, invL2: f32, omega: f32,
  frac: f32, originRow: f32, clear0: u32, clearN: u32,
  ping: u32, resetLab: u32, dissolve: f32, reform: f32,
  swirl: f32, lens: f32, caus: f32, hscale: f32,
  pageW: f32, pageH: f32, mipLevel: f32, drying: f32,
  margin: f32, smear: f32, pad0: f32, pad1: f32,   // pad0 : rayon de la pression sous le bec (cellules)
};
@group(0) @binding(0) var<uniform> u: U;
`;

const COMMON = `
const INV: u32 = 0xffffffffu;
fn N() -> u32 { return u.W * u.H; }
fn inb(x: i32, y: i32) -> bool { return x >= 0 && y >= 0 && x < i32(u.W) && y < i32(u.H); }
fn P(x: i32, y: i32) -> u32 { return u32(x) + ((u32(y) + u.ring) % u.H) * u.W; }
fn fld(k: u32, p: u32) -> u32 { return k * N() + p; }
`;

// accès aux champs scalaires, pour la lisibilité
const ACC = (rw) => `
@group(0) @binding(1) var<storage, ${rw}> F: array<f32>;
fn g(k: u32, x: i32, y: i32) -> f32 { if (!inb(x, y)) { return 0.0; } return F[fld(k, P(x, y))]; }
const kV = ${OFF.V}u; const kWET = ${OFF.WET}u; const kPHI = ${OFF.PHI}u; const kH = ${OFF.H}u;
const kHPREV = ${OFF.HPREV}u; const kPSI = ${OFF.PSI}u; const kSRC = ${OFF.SRC}u;
const kWETNESS = ${OFF.WETNESS}u; const kDYE0 = ${OFF.DYE0}u; const kDYE1 = ${OFF.DYE1}u;
const kORG0 = ${OFF.ORG0}u; const kORG1 = ${OFF.ORG1}u; const kMAP0 = ${OFF.MAP0}u; const kMAP1 = ${OFF.MAP1}u;
fn dye(base: u32, p: u32) -> vec4f { let i = base * N() + p * 4u; return vec4f(F[i], F[i + 1u], F[i + 2u], F[i + 3u]); }
fn org(base: u32, p: u32) -> vec2f { let i = base * N() + p * 2u; return vec2f(F[i], F[i + 1u]); }
fn mp(base: u32, p: u32) -> vec4f { let i = base * N() + p * 4u; return vec4f(F[i], F[i + 1u], F[i + 2u], F[i + 3u]); }
// position d'une cellule sur la page affichée (px de l'écran)
fn pagePx(c: vec2f) -> vec2f { return vec2f(c.x + 0.5, c.y + 0.5 - u.frac - u.margin) * u.cell * u.dpr; }
`;

export const SIM = UNIFORMS + COMMON + ACC('read_write') + `
@group(0) @binding(2) var<storage, read_write> A: array<atomic<u32>>;
@group(0) @binding(3) var page: texture_2d<f32>;
@group(0) @binding(4) var smp: sampler;
const LAB = ${AOFF.LAB}u; const SUMV = ${AOFF.SUMV}u; const SUMP = ${AOFF.SUMP}u; const CAUS = ${AOFF.CAUS}u;
fn ai(k: u32, p: u32) -> u32 { return k * N() + p; }
fn stat(i: u32) -> u32 { return ${NA}u * N() + i; }
fn s(k: u32, p: u32, v: f32) { F[fld(k, p)] = v; }
fn wet(x: i32, y: i32) -> bool { return g(kWET, x, y) > 0.5; }
fn lin(c: vec3f) -> vec3f { return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045)); }

// 0 : les lignes qui entrent par le défilement repartent à neuf
@compute @workgroup_size(16, 16) fn clearRows(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u.W || id.y >= u.clearN) { return; }
  let y = (id.y + u.clear0) % u.H; let p = P(i32(id.x), i32(y));
  for (var k = 0u; k < ${FIELDS.length}u; k++) { F[fld(k, p)] = 0.0; }
  for (var k = 0u; k < 4u; k++) { F[kDYE0 * N() + p * 4u + k] = 0.0; F[kDYE1 * N() + p * 4u + k] = 0.0; F[kMAP0 * N() + p * 4u + k] = 0.0; F[kMAP1 * N() + p * 4u + k] = 0.0; }
  for (var k = 0u; k < 2u; k++) { F[kORG0 * N() + p * 2u + k] = 0.0; F[kORG1 * N() + p * 2u + k] = 0.0; }
  atomicStore(&A[ai(LAB, p)], INV);
}

// 1 : le bec verseur mouille sous lui et apporte de l'eau ; l'évaporation
// est plus forte au bord (flux de Deegan), là où l'eau est la plus mince
@compute @workgroup_size(16, 16) fn pour(@builtin(global_invocation_id) id: vec3u) {
  let x = i32(id.x); let y = i32(id.y); if (!inb(x, y)) { return; }
  let p = P(x, y);
  var src = 0.0;
  var w = F[fld(kWET, p)];
  if (w > 0.5) {
    let phi = F[fld(kPHI, p)];
    src -= u.evap * (1.0 + 2.5 / (1.0 + 0.6 * phi));
    // quand on laisse sécher, le papier boit aussi : les flaques épaisses
    // s'amincissent en quelques secondes, puis la ligne de contact recule
    src -= u.drying * 0.45 * F[fld(kH, p)];
  }
  if (u.pouring > 0.5) {
    let c = vec2f(f32(x), f32(y));
    let ab = u.p1 - u.p0; let t = clamp(dot(c - u.p0, ab) / max(dot(ab, ab), 1e-4), 0.0, 1.0);
    let d = length(c - (u.p0 + t * ab));
    if (d < u.pourR) {
      w = 2.0;
      let area = 3.14159 * u.pourR * u.pourR;
      src += u.pourQ / area * (1.0 - d / u.pourR) * 3.0;
    }
  }
  s(kWET, p, w);
  s(kSRC, p, src);
  if (w > 0.5) { s(kV, p, max(F[fld(kV, p)] + src * u.dt, 0.0)); }
}

// 2 : la ligne de contact. Une cellule sèche se mouille si la pente de l'eau
// voisine dépasse l'angle d'avancée ; une cellule de bord sèche si l'angle
// est tombé sous l'angle de reculée (accrochée entre les deux).
@compute @workgroup_size(16, 16) fn contact(@builtin(global_invocation_id) id: vec3u) {
  let x = i32(id.x); let y = i32(id.y); if (!inb(x, y)) { return; }
  let p = P(x, y);
  let w = F[fld(kWET, p)];
  let ha = max(max(g(kH, x - 1, y), g(kH, x + 1, y)), max(g(kH, x, y - 1), g(kH, x, y + 1)));
  let hd = max(max(g(kH, x - 1, y - 1), g(kH, x + 1, y - 1)), max(g(kH, x - 1, y + 1), g(kH, x + 1, y + 1)));
  let hn = max(ha, hd * 0.82);
  if (w < 0.5) {
    let r = fract(sin(dot(vec2f(f32(x), f32(y)) + f32(u.ring) * 0.0 + u.time * 13.1, vec2f(12.9898, 78.233))) * 43758.5453);
    if (hn > u.tanA * (0.94 + 0.14 * r)) { s(kWET, p, 1.0); s(kV, p, 0.0); }
  } else if (w < 1.5) {
    let edge = !wet(x - 1, y) || !wet(x + 1, y) || !wet(x, y - 1) || !wet(x, y + 1);
    let h = F[fld(kH, p)];
    if (edge && h < u.tanR) {
      s(kWET, p, 0.0); s(kV, p, 0.0);
    }
  } else { s(kWET, p, 1.0); }
}

// 3 : chaque goutte, une étiquette (la plus petite des cellules reliées)
fn labAt(x: i32, y: i32) -> u32 { if (!inb(x, y) || !wet(x, y)) { return INV; } return atomicLoad(&A[ai(LAB, P(x, y))]); }
@compute @workgroup_size(16, 16) fn labInit(@builtin(global_invocation_id) id: vec3u) {
  let x = i32(id.x); let y = i32(id.y); if (!inb(x, y)) { return; }
  let p = P(x, y);
  if (!wet(x, y)) { atomicStore(&A[ai(LAB, p)], INV); return; }
  let l = atomicLoad(&A[ai(LAB, p)]);
  if (l == INV || F[fld(kWET, l)] < 0.5) {
    // une cellule qui vient de se mouiller prend l'étiquette d'une voisine
    let n = min(min(labAt(x - 1, y), labAt(x + 1, y)), min(labAt(x, y - 1), labAt(x, y + 1)));
    let ok = n != INV && F[fld(kWET, n)] > 0.5;
    atomicStore(&A[ai(LAB, p)], select(p, n, ok));
  }
}
@compute @workgroup_size(16, 16) fn labProp(@builtin(global_invocation_id) id: vec3u) {
  let x = i32(id.x); let y = i32(id.y); if (!inb(x, y) || !wet(x, y)) { return; }
  let p = P(x, y);
  var l = atomicLoad(&A[ai(LAB, p)]);
  l = min(l, min(min(labAt(x - 1, y), labAt(x + 1, y)), min(labAt(x, y - 1), labAt(x, y + 1))));
  l = min(l, atomicLoad(&A[ai(LAB, l)]));
  l = min(l, atomicLoad(&A[ai(LAB, l)]));
  atomicMin(&A[ai(LAB, p)], l);
}

// 4 : φ, la forme d'équilibre (rouge-noir sur place)
fn phiStep(x: i32, y: i32, om: f32) {
  let p = P(x, y);
  if (!wet(x, y)) { s(kPHI, p, 0.0); return; }
  let sum = g(kPHI, x - 1, y) + g(kPHI, x + 1, y) + g(kPHI, x, y - 1) + g(kPHI, x, y + 1);
  // sous le bec, la pointe pousse l'eau (une pression de plus) : la goutte
  // se rassemble sous le doigt et le suit ; derrière, elle s'amincit et recule
  let dn = length(vec2f(f32(x), f32(y)) - u.p1);
  let tip = u.pouring * 12.0 * exp(-dn * dn / (2.0 * u.pad0 * u.pad0));
  let gs = (sum + 1.0 + tip) / (4.0 + u.invL2);
  let v = F[fld(kPHI, p)];
  s(kPHI, p, max(v + om * (gs - v), 0.0));
}
@compute @workgroup_size(16, 16) fn phiRed(@builtin(global_invocation_id) id: vec3u) {
  let x = i32(id.x); let y = i32(id.y); if (!inb(x, y) || ((id.x + id.y) & 1u) != 0u) { return; } phiStep(x, y, u.omega);
}
@compute @workgroup_size(16, 16) fn phiBlack(@builtin(global_invocation_id) id: vec3u) {
  let x = i32(id.x); let y = i32(id.y); if (!inb(x, y) || ((id.x + id.y) & 1u) != 1u) { return; } phiStep(x, y, u.omega);
}
@compute @workgroup_size(16, 16) fn phiRed1(@builtin(global_invocation_id) id: vec3u) {
  let x = i32(id.x); let y = i32(id.y); if (!inb(x, y) || ((id.x + id.y) & 1u) != 0u) { return; } phiStep(x, y, 1.0);
}
@compute @workgroup_size(16, 16) fn phiBlack1(@builtin(global_invocation_id) id: vec3u) {
  let x = i32(id.x); let y = i32(id.y); if (!inb(x, y) || ((id.x + id.y) & 1u) != 1u) { return; } phiStep(x, y, 1.0);
}

// 5 : volumes et ∫φ par goutte
@compute @workgroup_size(16, 16) fn sums(@builtin(global_invocation_id) id: vec3u) {
  let x = i32(id.x); let y = i32(id.y); if (!inb(x, y) || !wet(x, y)) { return; }
  let p = P(x, y); let l = atomicLoad(&A[ai(LAB, p)]); if (l == INV) { return; }
  atomicAdd(&A[ai(SUMV, l)], u32(F[fld(kV, p)] * 64.0 + 0.5));
  atomicAdd(&A[ai(SUMP, l)], u32(F[fld(kPHI, p)] * 16.0 + 0.5));
}

// 6 : la hauteur, à pression égale dans toute la goutte
@compute @workgroup_size(16, 16) fn height(@builtin(global_invocation_id) id: vec3u) {
  let x = i32(id.x); let y = i32(id.y); if (!inb(x, y)) { return; }
  let p = P(x, y);
  let h0 = F[fld(kH, p)];
  s(kHPREV, p, h0);
  if (!wet(x, y)) { s(kH, p, 0.0); s(kV, p, 0.0); return; }
  let l = atomicLoad(&A[ai(LAB, p)]);
  let sv = f32(atomicLoad(&A[ai(SUMV, l)])) / 64.0;
  let sp = f32(atomicLoad(&A[ai(SUMP, l)])) / 16.0;
  let pr = select(0.0, sv / sp, sp > 1e-3);
  let h = pr * F[fld(kPHI, p)];
  s(kH, p, h); s(kV, p, h);
}

// 7 : le potentiel de l'écoulement, ∇²ψ = ∂h/∂t − (S − E), sans flux au bord
fn psiStep(x: i32, y: i32, om: f32) {
  let p = P(x, y);
  if (!wet(x, y)) { s(kPSI, p, 0.0); return; }
  var sum = 0.0; var k = 0.0;
  if (wet(x - 1, y)) { sum += g(kPSI, x - 1, y); k += 1.0; }
  if (wet(x + 1, y)) { sum += g(kPSI, x + 1, y); k += 1.0; }
  if (wet(x, y - 1)) { sum += g(kPSI, x, y - 1); k += 1.0; }
  if (wet(x, y + 1)) { sum += g(kPSI, x, y + 1); k += 1.0; }
  let rhs = (F[fld(kH, p)] - F[fld(kHPREV, p)]) / u.dt - F[fld(kSRC, p)];
  let gs = (sum - rhs) / (k + 0.002);
  let v = F[fld(kPSI, p)];
  s(kPSI, p, v + om * (gs - v));
}
@compute @workgroup_size(16, 16) fn psiRed(@builtin(global_invocation_id) id: vec3u) {
  let x = i32(id.x); let y = i32(id.y); if (!inb(x, y) || ((id.x + id.y) & 1u) != 0u) { return; } psiStep(x, y, u.omega);
}
@compute @workgroup_size(16, 16) fn psiRed1(@builtin(global_invocation_id) id: vec3u) {
  let x = i32(id.x); let y = i32(id.y); if (!inb(x, y) || ((id.x + id.y) & 1u) != 0u) { return; } psiStep(x, y, 1.0);
}
@compute @workgroup_size(16, 16) fn psiBlack1(@builtin(global_invocation_id) id: vec3u) {
  let x = i32(id.x); let y = i32(id.y); if (!inb(x, y) || ((id.x + id.y) & 1u) != 1u) { return; } psiStep(x, y, 1.0);
}
@compute @workgroup_size(16, 16) fn psiBlack(@builtin(global_invocation_id) id: vec3u) {
  let x = i32(id.x); let y = i32(id.y); if (!inb(x, y) || ((id.x + id.y) & 1u) != 1u) { return; } psiStep(x, y, u.omega);
}

// bruit pour les remous (convection de Marangoni, douce)
fn hash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn vnoise(p: vec2f) -> f32 {
  let i = floor(p); let f = fract(p); let w = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2f(1, 0)), w.x), mix(hash(i + vec2f(0, 1)), hash(i + vec2f(1, 1)), w.x), w.y);
}
fn pot(p: vec2f) -> f32 { return vnoise(p) + 0.5 * vnoise(p * 2.03 + 17.0); }

fn velocity(x: i32, y: i32) -> vec2f {
  let p = P(x, y);
  let c = vec2f(f32(x), f32(y));
  if (wet(x, y)) {
    let ps = F[fld(kPSI, p)];
    let l = select(ps, g(kPSI, x - 1, y), wet(x - 1, y)); let r = select(ps, g(kPSI, x + 1, y), wet(x + 1, y));
    let d = select(ps, g(kPSI, x, y - 1), wet(x, y - 1)); let t = select(ps, g(kPSI, x, y + 1), wet(x, y + 1));
    let h = F[fld(kH, p)];
    var v = -vec2f(r - l, t - d) * 0.5 / max(h, 0.6) * 0.6;
    // remous : rotationnel d'un potentiel qui dérive (deux échelles), en cellules par seconde
    let q = vec2f(c.x, c.y + u.originRow) * 0.05 + vec2f(u.time * 0.05, u.time * 0.21);
    let q2 = vec2f(c.x, c.y + u.originRow) * 0.13 - vec2f(u.time * 0.17, u.time * 0.08) + 31.0;
    let e = 0.25;
    var cv = vec2f(pot(q + vec2f(0, e)) - pot(q - vec2f(0, e)), -(pot(q + vec2f(e, 0)) - pot(q - vec2f(e, 0)))) / (2.0 * e);
    cv += 0.45 * vec2f(pot(q2 + vec2f(0, e)) - pot(q2 - vec2f(0, e)), -(pot(q2 + vec2f(e, 0)) - pot(q2 - vec2f(e, 0)))) / (2.0 * e);
    v += cv * u.swirl * smoothstep(0.3, 4.0, h);
    let m = length(v); if (m > 60.0) { v *= 60.0 / m; }
    return v;
  }
  return vec2f(0.0);
}

fn bil4(base: u32, q: vec2f) -> vec4f {
  let b = clamp(q, vec2f(0.0), vec2f(f32(u.W) - 1.001, f32(u.H) - 1.001));
  let i = vec2i(floor(b)); let f = b - floor(b);
  let a = dye(base, P(i.x, i.y)); let bb = dye(base, P(i.x + 1, i.y));
  let c = dye(base, P(i.x, i.y + 1)); let d = dye(base, P(i.x + 1, i.y + 1));
  return mix(mix(a, bb, f.x), mix(c, d, f.x), f.y);
}
fn cr(t: f32) -> vec4f {
  let t2 = t * t; let t3 = t2 * t;
  return vec4f(-0.5 * t3 + t2 - 0.5 * t, 1.5 * t3 - 2.5 * t2 + 1.0, -1.5 * t3 + 2.0 * t2 + 0.5 * t, 0.5 * t3 - 0.5 * t2);
}
fn cub4(base: u32, q: vec2f) -> vec4f {
  let b = clamp(q, vec2f(1.0), vec2f(f32(u.W) - 2.001, f32(u.H) - 2.001));
  let i = vec2i(floor(b)); let f = b - floor(b);
  let wx = cr(f.x); let wy = cr(f.y);
  var r = vec4f(0.0); var lo = vec4f(1e9); var hi = vec4f(-1e9);
  for (var j = 0; j < 4; j++) { for (var k = 0; k < 4; k++) {
    let v = dye(base, P(i.x + k - 1, i.y + j - 1));
    r += v * wx[k] * wy[j];
    if (j >= 1 && j <= 2 && k >= 1 && k <= 2) { lo = min(lo, v); hi = max(hi, v); }
  } }
  return clamp(r, lo, hi);
}
fn bilM(base: u32, q: vec2f) -> vec4f {
  let b = clamp(q, vec2f(0.0), vec2f(f32(u.W) - 1.001, f32(u.H) - 1.001));
  let i = vec2i(floor(b)); let f = b - floor(b);
  let a = mp(base, P(i.x, i.y)); let bb = mp(base, P(i.x + 1, i.y));
  let c = mp(base, P(i.x, i.y + 1)); let d = mp(base, P(i.x + 1, i.y + 1));
  return mix(mix(a, bb, f.x), mix(c, d, f.x), f.y);
}
fn bil2(base: u32, q: vec2f) -> vec2f {
  let b = clamp(q, vec2f(0.0), vec2f(f32(u.W) - 1.001, f32(u.H) - 1.001));
  let i = vec2i(floor(b)); let f = b - floor(b);
  let a = org(base, P(i.x, i.y)); let bb = org(base, P(i.x + 1, i.y));
  let c = org(base, P(i.x, i.y + 1)); let d = org(base, P(i.x + 1, i.y + 1));
  return mix(mix(a, bb, f.x), mix(c, d, f.x), f.y);
}

// 8 : l'encre. Deux couches. L'encre encore imprimée (map) : sous l'eau,
// elle se décolle et l'eau l'entraîne, si bien que les lettres se tordent et
// s'étirent en filets ; la carte garde, pour chaque cellule, d'où vient
// l'encre qu'on y voit (déplacement xy) et quelle part en est déjà dissoute
// (z). L'encre dissoute (dye) : un nuage dans l'eau, qui se souvient de son
// origine (org, pondérée). Une fois sec, la carte revient à l'identité (les
// lettres reprennent leur place) et chaque nuage rentre chez lui.
@compute @workgroup_size(16, 16) fn ink(@builtin(global_invocation_id) id: vec3u) {
  let x = i32(id.x); let y = i32(id.y); if (!inb(x, y)) { return; }
  let p = P(x, y);
  let c = vec2f(f32(x), f32(y));
  let rd = select(kDYE0, kDYE1, u.ping == 1u); let wd = select(kDYE1, kDYE0, u.ping == 1u);
  let ro = select(kORG0, kORG1, u.ping == 1u); let wo = select(kORG1, kORG0, u.ping == 1u);
  let rm = select(kMAP0, kMAP1, u.ping == 1u); let wm = select(kMAP1, kMAP0, u.ping == 1u);
  let isWet = wet(x, y);
  var wetness = F[fld(kWETNESS, p)];
  var vel = vec2f(0.0);
  let d0 = dye(rd, p);
  let m0 = mp(rm, p);
  var m = m0;
  if (isWet) {
    vel = velocity(x, y); wetness = 1.0;
    // l'encre imprimée se décolle à mesure qu'elle se dissout, et suit l'eau
    let loose = u.smear * (0.35 + 0.65 * smoothstep(0.0, 0.3, m0.z));
    let bm = c - vel * loose * u.dt;
    m = bilM(rm, bm);
    m = vec4f(m.xy - vel * loose * u.dt, m.z, 0.0);
  } else {
    wetness = max(wetness - u.dt * u.reform / (1.2 + 2.0 * u.drying), 0.0);
    if (d0.w > 1e-5) {
      let home = org(ro, p) / d0.w - vec2f(0.0, u.originRow);
      let dh = home - c; let dl = length(dh);
      vel = dh / max(dl, 1e-3) * min(dl * 1.8, 30.0) * (1.0 - wetness) * u.reform;
    }
    // retour : les lettres reprennent leur place, la part dissoute redescend
    let r = (1.0 - wetness) * u.reform;
    m = vec4f(m0.xy * exp(-u.dt * r * 2.2 * (1.0 + 2.0 * u.drying)), m0.z * exp(-u.dt * r * 1.1 * (1.0 + 3.0 * u.drying)), 0.0);
    if (dot(m.xy, m.xy) < 4e-4) { m = vec4f(0.0, 0.0, m.z, 0.0); }
    if (m.z < 2e-3) { m.z = 0.0; }
  }
  let back = c - vel * u.dt;
  var dy = cub4(rd, back); var og = bil2(ro, back);
  if (isWet) {
    let n = (bil4(rd, back + vec2f(1, 0)) + bil4(rd, back - vec2f(1, 0)) + bil4(rd, back + vec2f(0, 1)) + bil4(rd, back - vec2f(0, 1))) * 0.25;
    dy = mix(dy, n, 0.012);
    // dissolution : ce qui est imprimé ici (lu à l'origine de la carte) passe dans l'eau
    let h = F[fld(kH, p)];
    let src = c + m.xy;
    let px = pagePx(src);
    let seen = px.x >= 0.0 && px.y >= 0.0 && px.x < u.pageW && px.y < u.pageH;
    let dd = select(0.0, u.dissolve * u.dt * max(0.97 - m.z, 0.0) * smoothstep(0.2, 2.0, h), seen);
    let col = lin(textureSampleLevel(page, smp, px / vec2f(u.pageW, u.pageH), u.mipLevel).rgb);
    let pig = max(col - lin(vec3f(5.0 / 255.0)), vec3f(0.0)) * dd;
    let a = max(max(pig.r, pig.g), pig.b) + 1e-7;
    dy += vec4f(pig, a);
    og += vec2f(src.x, src.y + u.originRow) * a;
    m.z += dd;
  } else {
    let r = 1.0 - wetness;
    if (dy.w > 1e-6) {
      let home = og / dy.w - vec2f(0.0, u.originRow);
      let near = exp(-length(home - c) / 2.5);
      let k = exp(-u.dt * u.reform * r * (0.35 + 3.0 * near) * (1.0 + 5.0 * u.drying));
      dy *= k; og *= k;
    }
    if (dy.w < 2e-4) { dy = vec4f(0.0); og = vec2f(0.0); }
  }
  let wi = wd * N() + p * 4u; F[wi] = dy.x; F[wi + 1u] = dy.y; F[wi + 2u] = dy.z; F[wi + 3u] = dy.w;
  let wj = wo * N() + p * 2u; F[wj] = og.x; F[wj + 1u] = og.y;
  let wk = wm * N() + p * 4u; F[wk] = m.x; F[wk + 1u] = m.y; F[wk + 2u] = m.z; F[wk + 3u] = 0.0;
  s(kWETNESS, p, wetness);
  if (isWet) { atomicAdd(&A[stat(0u)], 1u); }
  if (dy.w > 1e-4 || m.z > 0.0 || m.x != 0.0 || m.y != 0.0 || wetness > 0.0) { atomicAdd(&A[stat(1u)], 1u); }
}

// 9 : la caustique. La goutte est une lentille : le rayon qui tombe en x
// arrive en T(x) = x + k∇h + L·h (L : la lumière vient d'en haut à gauche).
// L'éclairement est l'inverse du jacobien de T ; une cellule sèche vaut 1.
@compute @workgroup_size(16, 16) fn caustic(@builtin(global_invocation_id) id: vec3u) {
  let x = i32(id.x); let y = i32(id.y); if (!inb(x, y)) { return; }
  var e = 1.0;
  if (wet(x, y)) {
    let h = g(kH, x, y);
    let hx = g(kH, x + 1, y) - g(kH, x - 1, y); let hy = g(kH, x, y + 1) - g(kH, x, y - 1);
    let hxx = g(kH, x + 1, y) - 2.0 * h + g(kH, x - 1, y);
    let hyy = g(kH, x, y + 1) - 2.0 * h + g(kH, x, y - 1);
    let hxy = (g(kH, x + 1, y + 1) - g(kH, x - 1, y + 1) - g(kH, x + 1, y - 1) + g(kH, x - 1, y - 1)) * 0.25;
    let L = vec2f(0.35, 0.5) * 0.12;
    let j = mat2x2f(1.0 + u.caus * hxx + L.x * hx * 0.5, u.caus * hxy + L.y * hx * 0.5,
                    u.caus * hxy + L.x * hy * 0.5, 1.0 + u.caus * hyy + L.y * hy * 0.5);
    let d = determinant(j);
    e = clamp(1.0 / max(abs(d), 0.2), 0.2, 4.0) * select(0.35, 1.0, d > 0.0);
  }
  atomicStore(&A[ai(CAUS, P(x, y))], u32(e * 1024.0 + 0.5));
}
`;

// le rendu, au pixel de l'écran
export const RENDER = UNIFORMS + COMMON + ACC('read') + `
@group(0) @binding(2) var<storage, read> A: array<u32>;
@group(0) @binding(3) var page: texture_2d<f32>;
@group(0) @binding(4) var smp: sampler;
const CAUS = ${AOFF.CAUS}u;
fn lin(c: vec3f) -> vec3f { return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045)); }
fn srgb(c: vec3f) -> vec3f { return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308)); }

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)); return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

fn cellOf(css: vec2f) -> vec2f { return vec2f(css.x / u.cell, css.y / u.cell + u.frac + u.margin) - 0.5; }
// B-spline cubique de la hauteur (lisse jusqu'à la courbure) et sa dérivée
fn bsw(t: f32) -> vec4f {
  let t2 = t * t; let t3 = t2 * t;
  return vec4f((1.0 - t) * (1.0 - t) * (1.0 - t), 3.0 * t3 - 6.0 * t2 + 4.0, -3.0 * t3 + 3.0 * t2 + 3.0 * t + 1.0, t3) / 6.0;
}
fn bsd(t: f32) -> vec4f {
  let t2 = t * t;
  return vec4f(-3.0 * (1.0 - t) * (1.0 - t), 9.0 * t2 - 12.0 * t, -9.0 * t2 + 6.0 * t + 3.0, 3.0 * t2) / 6.0;
}
// hauteur (cellules) et gradient (cellules par cellule)
fn heightAt(q: vec2f) -> vec3f {
  let i = vec2i(floor(q)); let f = q - floor(q);
  let wx = bsw(f.x); let wy = bsw(f.y); let dx = bsd(f.x); let dy = bsd(f.y);
  var h = 0.0; var gx = 0.0; var gy = 0.0;
  for (var j = 0; j < 4; j++) {
    for (var k = 0; k < 4; k++) {
      let v = g(kH, i.x + k - 1, i.y + j - 1);
      h += v * wx[k] * wy[j]; gx += v * dx[k] * wy[j]; gy += v * wx[k] * dy[j];
    }
  }
  return vec3f(h, gx, gy);
}
fn bilS(k: u32, q: vec2f) -> f32 {
  let i = vec2i(floor(q)); let f = q - floor(q);
  return mix(mix(g(k, i.x, i.y), g(k, i.x + 1, i.y), f.x), mix(g(k, i.x, i.y + 1), g(k, i.x + 1, i.y + 1), f.x), f.y);
}
fn dyeAt(q: vec2f) -> vec4f {
  let b = select(kDYE0, kDYE1, u.rping == 1u);
  let i = vec2i(floor(q)); let f = q - floor(q);
  var r = vec4f(0.0);
  for (var j = 0; j < 2; j++) { for (var k = 0; k < 2; k++) {
    let x = i.x + k; let y = i.y + j;
    if (inb(x, y)) { r += dye(b, P(x, y)) * select(1.0 - f.x, f.x, k == 1) * select(1.0 - f.y, f.y, j == 1); }
  } }
  return r;
}
fn mapAt(q: vec2f) -> vec4f {
  let b = select(kMAP0, kMAP1, u.rping == 1u);
  let i = vec2i(floor(q)); let f = q - floor(q);
  var r = vec4f(0.0);
  for (var j = 0; j < 2; j++) { for (var k = 0; k < 2; k++) {
    let x = i.x + k; let y = i.y + j;
    if (inb(x, y)) { r += mp(b, P(x, y)) * select(1.0 - f.x, f.x, k == 1) * select(1.0 - f.y, f.y, j == 1); }
  } }
  return r;
}
fn causAt(q: vec2f) -> f32 {
  let i = vec2i(floor(q)); let f = q - floor(q);
  var r = 0.0;
  for (var j = 0; j < 2; j++) { for (var k = 0; k < 2; k++) {
    let x = clamp(i.x + k, 0, i32(u.W) - 1); let y = clamp(i.y + j, 0, i32(u.H) - 1);
    r += f32(A[CAUS * N() + P(x, y)]) / 1024.0 * select(1.0 - f.x, f.x, k == 1) * select(1.0 - f.y, f.y, j == 1);
  } }
  return r;
}

// le studio qui se reflète dans l'eau : une grande fenêtre douce en haut à
// gauche, un liseré de lampe à droite, la pièce sombre
fn env(r: vec3f) -> vec3f {
  var c = vec3f(0.006, 0.006, 0.007) + vec3f(0.02, 0.019, 0.018) * smoothstep(0.2, 1.0, r.z);
  // la fenêtre : un rectangle net en haut à gauche, quatre carreaux
  let w = normalize(vec3f(-0.5, -0.58, 0.64));
  let ax = normalize(cross(w, vec3f(0.0, 0.0, 1.0)));
  let ay = cross(ax, w);
  let a = dot(r, w);
  if (a > 0.0) {
    let pr = vec2f(dot(r, ax), dot(r, ay)) / a;
    let half = vec2f(0.17, 0.12);
    let edge = 0.012;
    let inside = (1.0 - smoothstep(half.x - edge, half.x + edge, abs(pr.x))) * (1.0 - smoothstep(half.y - edge, half.y + edge, abs(pr.y)));
    let mull = 1.0 - 0.8 * (1.0 - smoothstep(0.004, 0.009, abs(pr.x)) * smoothstep(0.004, 0.009, abs(pr.y)));
    let sky = mix(vec3f(0.95, 0.97, 1.0), vec3f(1.0, 0.96, 0.9), smoothstep(-0.2, 0.25, pr.y));
    c += sky * 40.0 * inside * mull;
  }
  // un liseré de lampe à droite, chaud
  let l = normalize(vec3f(0.8, -0.15, 0.58));
  c += vec3f(1.0, 0.9, 0.78) * 1.2 * smoothstep(0.988, 0.996, dot(r, l));
  return c;
}

@fragment fn fs(@builtin(position) fp: vec4f) -> @location(0) vec4f {
  let px = vec2i(fp.xy);
  let css = fp.xy / u.dpr;
  let q = cellOf(css);
  let hg = heightAt(q);
  let h = hg.x;
  let cov = smoothstep(0.03, 0.03 + max(fwidth(h) * 1.5, 1e-3), h);
  let qc = q;
  let m0 = mapAt(qc); let wt0 = bilS(kWETNESS, qc);
  let d0 = dyeAt(qc); let ca0 = causAt(qc);
  let quiet = cov <= 0.0 && m0.z < 1.0 / 1024.0 && dot(m0.xy, m0.xy) < 1.0 / 4096.0 && d0.w < 1.0 / 4096.0 && abs(ca0 - 1.0) < 1.0 / 512.0 && wt0 <= 0.0;
  if (quiet) { return textureLoad(page, px, 0); }

  // la lentille : le papier est vu à travers la goutte, rapproché du centre
  let grad = hg.yz;
  let off = grad * h * u.lens * cov / (1.0 + 0.04 * h);
  let qs = q + off;
  let mm = mapAt(qs);
  let uv = (qs + mm.xy + vec2f(0.5, 0.5 - u.frac - u.margin)) * u.cell * u.dpr / vec2f(u.pageW, u.pageH);
  let paper = lin(textureSampleLevel(page, smp, uv, 0.0).rgb);
  let bgc = lin(vec3f(5.0 / 255.0));
  let dis = mm.z; let dy = dyeAt(qs); let ca = causAt(qs);
  var col = bgc + max(paper - bgc, vec3f(0.0)) * (1.0 - clamp(dis, 0.0, 1.0));
  col += dy.rgb * 0.55;
  // la lumière que la goutte concentre (ou retire) éclaire le papier et l'encre
  col *= mix(1.0, ca, 0.85);
  col += vec3f(1.0, 0.95, 0.86) * max(ca - 1.3, 0.0) * 0.004;
  // papier mouillé : un voile à peine plus sombre, un peu plus saturé
  let wtn = bilS(kWETNESS, qs);
  col = mix(col, col * col / max(dot(col, vec3f(0.33)), 1e-4) * 0.33 * 1.0, 0.0);
  col *= 1.0 - 0.10 * wtn * (1.0 - cov);

  // l'eau elle-même
  if (cov > 0.0) {
    let s = grad * u.hscale;
    let n = normalize(vec3f(-s.x, -s.y, 1.0));
    let ndv = n.z;
    let fr = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
    let r = reflect(vec3f(0.0, 0.0, -1.0), n);
    let refl = env(r);
    // bord : la lumière qui remonte de la tranche est presque perdue
    let rim = smoothstep(0.62, 0.2, ndv);
    var water = col * (1.0 - fr) * (1.0 - 0.4 * rim) + refl * fr;
        col = mix(col, water, cov);
  }
  // tonalité : douce au-delà du blanc, pour les reflets
  col = col / (1.0 + max(col - vec3f(0.8), vec3f(0.0)) * 1.2);
  return vec4f(srgb(clamp(col, vec3f(0.0), vec3f(1.0))), 1.0);
}
`;

// réduction de la page en mips (pour la dissolution, à la taille d'une cellule)
export const MIP = `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
struct O { @builtin(position) p: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> O {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return O(vec4f(p * 2.0 - 1.0, 0.0, 1.0), vec2f(p.x, 1.0 - p.y));
}
@fragment fn fs(o: O) -> @location(0) vec4f { return textureSampleLevel(src, smp, o.uv, 0.0); }
`;
