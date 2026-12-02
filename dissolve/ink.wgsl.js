// Dissolve : l'encre qui tombe (WGSL).
//
// La page est la paroi du fond d'un bassin d'eau, vue à travers la vitre, et
// l'eau est collée à la page (elle défile avec elle). Sous le doigt, l'encre
// des lettres se décolle pixel par pixel et passe dans une teinture (champ
// eulérien, au pas de deux pixels) que l'eau transporte : c'est elle qu'on
// voit tomber, s'enrouler, s'effilocher. L'encre est plus lourde que l'eau :
// la teinture alourdit l'eau là où elle est (flottabilité de Boussinesq) ;
// l'eau tombe en panaches, et l'eau chargée d'encre qui frôle une lettre
// l'arrache à son tour. Le doigt entraîne l'eau à sa vitesse.
//
// Le retour est une évaporation. Quand on lâche, l'eau s'évapore : elle
// ralentit, la fumée s'amincit, et l'encre dissoute se redépose sur la page
// en cristallisant. Une lettre repousse depuis les fragments restés en place,
// par un front qui suit ses traits (un pixel parti revient d'autant plus vite
// que ses voisins encrés sont là), et depuis des germes qui apparaissent dans
// les lettres entièrement parties. Chaque pixel revient tel qu'il était : le
// rendu montre de nouveau la page, exactement.
//
// Grilles : la teinture au pas dc, l'eau au pas fc, la page entière au pixel
// CSS (un bit : « l'encre de ce pixel est partie »).

export const PSTRIDE = 16;      // octets par pixel parti (x, ligne, instant, état)
export const NSTATS = 8;        // [0] pixels partis (alloués), [1] encore dehors
export const NFF = 10;          // champs de l'eau (f32 × FW·FH)
export const UBYTES = 256;

export const UNIFORMS = `
struct U {
  SW: u32, SH: u32, FW: u32, FH: u32,
  LWW: u32, LH: u32, cap: u32, oINJ: u32,
  oLIFT: u32, oST: u32, frame: u32, ping: u32,
  dt: f32, time: f32, fc: f32, dpr: f32,
  scroll: f32, pageW: f32, pageH: f32, mip: f32,
  p0: vec2f, p1: vec2f,
  brushR: f32, down: f32, pad4: f32, grav: f32,
  vort: f32, cascade: f32, liftRate: f32, finR: f32,
  bg: vec3f, absorb: f32,
  scatter: f32, light: f32, schlieren: f32, shadow: f32,
  omega: f32, held: f32, quit: f32, pad5: f32,
  DW: u32, DH: u32, dc: f32, rping: u32,
  visc: f32, pad0: f32, mY: f32, sd: f32,
  evap: f32, force: f32, growth: f32, nucl: f32,
  thin: f32, pvx: f32, pvy: f32, drag: f32,
  pad10: f32, pad11: f32, pad12: f32, pad13: f32,
};
@group(0) @binding(0) var<uniform> u: U;
const K = 65536.0;
const kVX0 = 0u; const kVY0 = 1u; const kVX1 = 2u; const kVY1 = 3u;
const kP = 4u; const kDIV = 5u; const kCURL = 6u; const kRHO = 7u; const kLIGHT = 8u;
// le poids de l'encre (la part de surface encrée), distinct de sa lumière
// (kRHO) : une lettre grise pèse autant qu'une lettre claire de même surface
const kMASS = 9u;
fn NFl() -> u32 { return u.FW * u.FH; }
fn fi(k: u32, x: i32, y: i32) -> u32 {
  let cx = u32(clamp(x, 0, i32(u.FW) - 1)); let cy = u32(clamp(y, 0, i32(u.FH) - 1));
  return k * NFl() + cx + cy * u.FW;
}
fn NDl() -> u32 { return u.DW * u.DH; }
// la teinture : deux jeux (ping-pong) de quatre canaux (couleur, poids)
fn di(sb: u32, ch: u32, x: i32, y: i32) -> u32 {
  let cx = u32(clamp(x, 0, i32(u.DW) - 1)); let cy = u32(clamp(y, 0, i32(u.DH) - 1));
  return (sb * 4u + ch) * NDl() + cx + cy * u.DW;
}
fn lin(c: vec3f) -> vec3f { return select(pow((c + 0.055) / 1.055, vec3f(2.4)), c / 12.92, c <= vec3f(0.04045)); }
// la lumière de l'encre : elle diffuse celle qui descend d'en haut (lt),
// sauf là où elle est si peu dense qu'elle garde la couleur de la lettre
fn shade(dy: vec3f, rho: f32, lt: f32, scatter: f32) -> vec3f {
  let lit = mix(1.0, 0.3 + 0.7 * lt, smoothstep(0.0, 0.3, rho)) * (1.0 + scatter * smoothstep(0.0, 0.08, rho) * lt);
  return dy * lit;
}
fn srgb(c: vec3f) -> vec3f { return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308)); }
fn pcg(v: u32) -> u32 { let s = v * 747796405u + 2891336453u; let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }
fn h01(v: u32) -> f32 { return f32(pcg(v) >> 8u) / 16777216.0; }
`;

const FIELD = (rw) => `
@group(0) @binding(1) var<storage, ${rw}> F: array<f32>;
@group(0) @binding(7) var<storage, ${rw}> D: array<f32>;
fn gf(k: u32, x: i32, y: i32) -> f32 { return F[fi(k, x, y)]; }
// échantillon bilinéaire d'un champ de l'eau en un point de l'écran (px CSS)
fn fAt(k: u32, css: vec2f) -> f32 {
  let q = (css + vec2f(0.0, u.mY)) / u.fc - 0.5; let i = vec2i(floor(q)); let f = q - floor(q);
  return mix(mix(gf(k, i.x, i.y), gf(k, i.x + 1, i.y), f.x), mix(gf(k, i.x, i.y + 1), gf(k, i.x + 1, i.y + 1), f.x), f.y);
}
// hors de la grille, il n'y a pas d'encre (ce qui entre au défilement est clair)
fn gd(sb: u32, x: i32, y: i32) -> vec4f {
  if (x < 0 || y < 0 || x >= i32(u.DW) || y >= i32(u.DH)) { return vec4f(0.0); }
  return vec4f(D[di(sb, 0u, x, y)], D[di(sb, 1u, x, y)], D[di(sb, 2u, x, y)], D[di(sb, 3u, x, y)]);
}
fn dAt(sb: u32, css: vec2f) -> vec4f {
  let q = (css + vec2f(0.0, u.mY)) / u.dc - 0.5; let i = vec2i(floor(q)); let f = q - floor(q);
  return mix(mix(gd(sb, i.x, i.y), gd(sb, i.x + 1, i.y), f.x), mix(gd(sb, i.x, i.y + 1), gd(sb, i.x + 1, i.y + 1), f.x), f.y);
}
`;

const NOISE = `
fn vh(p: vec2i) -> f32 { return h01(u32(p.x) * 1973u + u32(p.y) * 9277u + 26699u); }
fn vnoise(p: vec2f) -> f32 {
  let i = vec2i(floor(p)); let f = p - floor(p); let w = f * f * (3.0 - 2.0 * f);
  return mix(mix(vh(i), vh(i + vec2i(1, 0)), w.x), mix(vh(i + vec2i(0, 1)), vh(i + vec2i(1, 1)), w.x), w.y);
}
`;

export const SIM = UNIFORMS + FIELD('read_write') + NOISE + `
@group(0) @binding(2) var<storage, read_write> A: array<atomic<u32>>;
struct Rec { x: u32, row: u32, t: f32, st: u32 };
@group(0) @binding(3) var<storage, read_write> PB: array<Rec>;
@group(0) @binding(4) var page: texture_2d<f32>;
@group(0) @binding(5) var smp: sampler;

fn vel(k: u32, css: vec2f) -> vec2f {
  let bx = select(kVX0, kVX1, k == 1u); let by = select(kVY0, kVY1, k == 1u);
  return vec2f(fAt(bx, css), fAt(by, css));
}
fn liftIdx(x: u32, row: u32) -> u32 { return u.oLIFT + row * u.LWW + (x >> 5u); }
fn segDist(c: vec2f) -> f32 {
  let ab = u.p1 - u.p0; let t = clamp(dot(c - u.p0, ab) / max(dot(ab, ab), 1e-4), 0.0, 1.0);
  return length(c - (u.p0 + t * ab));
}
// apport d'encre à la teinture, en un point
fn inject(pos: vec2f, ex: vec3f, m: f32) {
  let q = (pos + vec2f(0.0, u.mY)) / u.dc - 0.5; let i = vec2i(floor(q)); let f = q - floor(q);
  for (var j = 0; j < 2; j++) { for (var k = 0; k < 2; k++) {
    let x = i.x + k; let y = i.y + j;
    if (x < 0 || y < 0 || x >= i32(u.DW) || y >= i32(u.DH)) { continue; }
    let w = select(1.0 - f.x, f.x, k == 1) * select(1.0 - f.y, f.y, j == 1);
    if (w <= 0.0) { continue; }
    let b = u.oINJ + (u32(x) + u32(y) * u.DW) * 4u;
    atomicAdd(&A[b], u32(ex.r * w * K + 0.5));
    atomicAdd(&A[b + 1u], u32(ex.g * w * K + 0.5));
    atomicAdd(&A[b + 2u], u32(ex.b * w * K + 0.5));
    atomicAdd(&A[b + 3u], u32(m * w * K + 0.5));
  } }
}

// 1 : l'encre se décolle. Un fil par pixel CSS de l'écran ; le pixel de la
// page qu'il montre s'en va s'il est encré et que le doigt (ou l'eau chargée
// d'encre qui passe dessus) l'arrache.
@compute @workgroup_size(16, 16) fn lift(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u.SW || id.y >= u.SH) { return; }
  let row = i32(floor(f32(id.y) + 0.5 + u.scroll));
  if (row < 0 || row >= i32(u.LH)) { return; }
  let c = vec2f(f32(id.x) + 0.5, f32(row) + 0.5 - u.scroll);
  var rate = 0.0;
  if (u.down > 0.5 && u.evap <= 0.0) {
    let n = vnoise(c * 0.045 + vec2f(0.0, u.time * 0.3)) * 0.7 + vnoise(c * 0.13) * 0.3;
    let R = u.brushR * (0.55 + 0.9 * n);
    // un doigt qui s'attarde dissout, un geste rapide remue surtout l'eau
    let sp = length(u.p1 - u.p0) / max(u.dt, 1e-3);
    rate += u.liftRate * smoothstep(R, R * 0.35, segDist(c)) / (1.0 + sp / 300.0);
  }
  if (u.cascade > 0.0 && u.evap <= 0.0) {
    let rho = fAt(kMASS, c);
    let v = vel(u.ping, c);
    rate += u.cascade * smoothstep(0.03, 0.25, rho) * smoothstep(30.0, 160.0, length(v));
  }
  if (rate <= 0.0) { return; }
  let p = 1.0 - exp(-rate * u.dt);
  // un tirage cohérent dans l'espace : la lettre part par éclats de quelques
  // pixels, pas en poussière (le seuil défile d'image en image)
  let pc = vec2f(f32(id.x), f32(row));
  let n = vnoise(pc * 0.28) * 0.75 + vnoise(pc * 0.9 + 31.0) * 0.25;
  if (fract(n * 3.7 + f32(u.frame) * 0.6180339) >= p) { return; }
  let li = liftIdx(id.x, u32(row)); let bit = 1u << (id.x & 31u);
  if ((atomicLoad(&A[li]) & bit) != 0u) { return; }
  // la couleur du pixel CSS (moyenne des pixels de l'écran qu'il couvre)
  let uv = c * u.dpr / vec2f(u.pageW, u.pageH);
  let col = textureSampleLevel(page, smp, uv, u.mip).rgb;
  let ex = lin(col) - u.bg;
  if (max(max(ex.r, ex.g), ex.b) < 0.004) { return; }
  let slot = atomicAdd(&A[u.oST], 1u);
  if (slot >= u.cap) { return; }
  atomicOr(&A[li], bit);
  // le poids : le même pour tout pixel arraché, quelle que soit sa couleur ou
  // sa couverture. Le geste doit avoir le même effet sur un titre épais et clair
  // que sur un paragraphe fin et gris : ce qui compte est la surface dissoute
  inject(c, max(ex, vec3f(0.0)), 1.0);
  PB[slot] = Rec(id.x, u32(row), u.time, 1u);
}

// 2 : les pixels partis : combien sont encore dehors. Un pixel revenu (son
// bit effacé par la cristallisation) libère son enregistrement ; à la fin de
// l'évaporation, ceux qui restent (hors de l'écran) reviennent d'un coup.
@compute @workgroup_size(256) fn records(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= min(atomicLoad(&A[u.oST]), u.cap)) { return; }
  let r = PB[i];
  if (r.st == 0u) { return; }
  let li = liftIdx(r.x, r.row); let bit = 1u << (r.x & 31u);
  if (r.row >= u.LH || (atomicLoad(&A[li]) & bit) == 0u) { PB[i].st = 0u; return; }
  if (u.force > 0.0) { atomicAnd(&A[li], ~bit); PB[i].st = 0u; return; }
  atomicAdd(&A[u.oST + 1u], 1u);
}

// 2 bis : la cristallisation, un fil par pixel CSS de l'écran. Un pixel parti
// revient au taux « growth » par voisin encré présent (les diagonales à 0,7) :
// le front suit les traits, puisque seuls des pixels encrés sont partis. Des
// germes (taux « nucl ») font repartir les lettres entièrement dissoutes.
fn inkAt(c: vec2f) -> bool {
  let col = textureSampleLevel(page, smp, c * u.dpr / vec2f(u.pageW, u.pageH), u.mip).rgb;
  let ex = lin(col) - u.bg;
  return max(max(ex.r, ex.g), ex.b) >= 0.004;
}
fn present(x: i32, row: i32) -> bool {
  if (x < 0 || row < 0 || x >= i32(u.SW) || row >= i32(u.LH)) { return false; }
  return (atomicLoad(&A[liftIdx(u32(x), u32(row))]) & (1u << (u32(x) & 31u))) == 0u;
}
@compute @workgroup_size(16, 16) fn regrow(@builtin(global_invocation_id) id: vec3u) {
  if (u.evap <= 0.0 || id.x >= u.SW || id.y >= u.SH) { return; }
  let row = i32(floor(f32(id.y) + 0.5 + u.scroll));
  if (row < 0 || row >= i32(u.LH)) { return; }
  let x = i32(id.x);
  if (present(x, row)) { return; }
  var n = 0.0;
  for (var j = -1; j <= 1; j++) { for (var k = -1; k <= 1; k++) {
    if (j == 0 && k == 0) { continue; }
    if (!present(x + k, row + j)) { continue; }
    let c = vec2f(f32(x + k) + 0.5, f32(row + j) + 0.5 - u.scroll);
    if (inkAt(c)) { n += select(1.0, 0.7, j != 0 && k != 0); }
  } }
  let rate = u.growth * n + u.nucl;
  let p = 1.0 - exp(-rate * u.dt);
  if (h01(id.x * 7919u + u32(row) * 104729u + u.frame * 15485863u + 977u) < p) {
    atomicAnd(&A[liftIdx(u32(x), u32(row))], ~(1u << (u32(x) & 31u)));
  }
}

// 3 : la teinture. Transport semi-lagrangien à l'interpolation de
// Catmull-Rom, bornée par les voisins (les filaments restent fins sans
// osciller), plus l'encre apportée ou reprise par les particules.
fn crw(t: f32) -> vec4f {
  let t2 = t * t; let t3 = t2 * t;
  return vec4f(-0.5 * t3 + t2 - 0.5 * t, 1.5 * t3 - 2.5 * t2 + 1.0, -1.5 * t3 + 2.0 * t2 + 0.5 * t, 0.5 * t3 - 0.5 * t2);
}
@compute @workgroup_size(16, 16) fn dye(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u.DW || id.y >= u.DH) { return; }
  let x = i32(id.x); let y = i32(id.y);
  let c = (vec2f(f32(x), f32(y)) + 0.5) * u.dc - vec2f(0.0, u.mY);
  let v = vel(u.ping, c);
  let vm = vel(u.ping, c - 0.5 * u.dt * v);
  // l'eau est collée à la page : quand la page défile de sd, tout remonte d'autant
  let q = (c - u.dt * vm + vec2f(0.0, u.sd) + vec2f(0.0, u.mY)) / u.dc - 0.5;
  let i = vec2i(floor(q)); let f = q - floor(q);
  let wx = crw(f.x); let wy = crw(f.y);
  var r = vec4f(0.0);
  for (var j = 0; j < 4; j++) { for (var k = 0; k < 4; k++) {
    r += gd(u.ping, i.x + k - 1, i.y + j - 1) * wx[k] * wy[j];
  } }
  let a = gd(u.ping, i.x, i.y); let b = gd(u.ping, i.x + 1, i.y);
  let cc = gd(u.ping, i.x, i.y + 1); let dd = gd(u.ping, i.x + 1, i.y + 1);
  r = clamp(r, min(min(a, b), min(cc, dd)), max(max(a, b), max(cc, dd)));
  let ib = u.oINJ + (id.x + id.y * u.DW) * 4u;
  let add = vec4f(f32(atomicLoad(&A[ib])), f32(atomicLoad(&A[ib + 1u])), f32(atomicLoad(&A[ib + 2u])), f32(atomicLoad(&A[ib + 3u])));
  r = max(r + add / (K * u.dc * u.dc), vec4f(0.0));
  // l'eau s'évapore : la fumée s'amincit à mesure que son encre se redépose
  if (u.evap > 0.0) { r *= u.thin; }
  if (dot(r, vec4f(1.0)) < 1e-5) { r = vec4f(0.0); }
  let o = 1u - u.ping;
  D[di(o, 0u, x, y)] = r.r; D[di(o, 1u, x, y)] = r.g; D[di(o, 2u, x, y)] = r.b; D[di(o, 3u, x, y)] = r.a;
}

// 4 : la densité de l'encre dans l'eau, et la lumière qui la traverse
// (colonne par colonne, depuis la surface éclairée en haut)
@compute @workgroup_size(16, 16) fn rhoConv(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u.FW || id.y >= u.FH) { return; }
  let c = (vec2f(f32(id.x), f32(id.y)) + 0.5) * u.fc - vec2f(0.0, u.mY);
  let e = dAt(u.ping, c);
  let p = id.x + id.y * u.FW;
  F[kRHO * NFl() + p] = max(max(e.r, e.g), e.b);
  F[kMASS * NFl() + p] = e.a;
}
@compute @workgroup_size(64) fn lightCol(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u.FW) { return; }
  var acc = 0.0;
  for (var y = 0u; y < u.FH; y++) {
    let p = id.x + y * u.FW;
    let r = F[kRHO * NFl() + p];
    F[kLIGHT * NFl() + p] = exp(-acc - 0.5 * r * u.light * u.fc);
    acc += r * u.light * u.fc;
  }
}

// le doigt entraîne l'eau : autour de lui (gaussienne de rayon finR), l'eau
// est tirée vers la vitesse du doigt, lissée sur quelques images, à un taux
// fini. Un geste lent pousse doucement, un geste vif laisse un sillage ; un
// doigt immobile ne fait rien. Pas d'obstacle dur : il ferait naître des
// tourbillons serrés sans rapport avec le geste.
fn finger(c: vec2f, v: vec2f) -> vec2f {
  if (u.down < 0.5) { return v; }
  let d = segDist(c);
  let w = exp(-d * d / (u.finR * u.finR)) * (1.0 - exp(-u.dt * 10.0));
  return mix(v, vec2f(u.pvx, u.pvy), w);
}

// 5 : l'eau. Advection semi-lagrangienne, flottabilité, le doigt qui remue,
// confinement de la vorticité, projection (pression par SOR rouge-noir).
@compute @workgroup_size(16, 16) fn advect(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u.FW || id.y >= u.FH) { return; }
  let x = i32(id.x); let y = i32(id.y);
  let c = (vec2f(f32(x), f32(y)) + 0.5) * u.fc - vec2f(0.0, u.mY);
  let v0 = vec2f(gf(select(kVX0, kVX1, u.ping == 1u), x, y), gf(select(kVY0, kVY1, u.ping == 1u), x, y));
  let vm = vel(u.ping, c - 0.5 * u.dt * v0);
  let q = c - u.dt * vm + vec2f(0.0, u.sd);
  var v = vel(u.ping, q);
  // viscosité (explicite, au point de départ du transport, sans quoi elle
  // amplifie au lieu d'amortir) : l'eau garde ses grands mouvements, pas
  // les petits remous qui feraient des volutes partout
  let h = u.fc;
  let lap = vel(u.ping, q + vec2f(h, 0.0)) + vel(u.ping, q - vec2f(h, 0.0)) + vel(u.ping, q + vec2f(0.0, h)) + vel(u.ping, q - vec2f(0.0, h)) - 4.0 * v;
  v += lap * min(u.visc * u.dt / (h * h), 0.24);
  v.y += u.grav * gf(kMASS, x, y) * u.dt;
  v = finger(c, v);
  // frottement sur la vitre et sur la page (lame d'eau mince, écoulement de
  // Hele-Shaw) : il borne la vitesse de chute et éteint l'aspiration à longue
  // portée d'un panache, qui sans lui attire la fumée posée ailleurs. L'eau
  // ralentit encore à mesure qu'elle s'évapore
  v *= exp(-u.dt * (u.drag + 0.5 * u.evap));
  if (x == 0 || x == i32(u.FW) - 1) { v.x = 0.0; }
  if (y == 0 || y == i32(u.FH) - 1) { v.y = 0.0; }
  let o = 1u - u.ping;
  F[fi(select(kVX0, kVX1, o == 1u), x, y)] = v.x;
  F[fi(select(kVY0, kVY1, o == 1u), x, y)] = v.y;
}
fn vxo(x: i32, y: i32) -> f32 {
  if (x < 0 || x >= i32(u.FW)) { return 0.0; }
  return gf(select(kVX0, kVX1, u.ping == 0u), x, y);
}
fn vyo(x: i32, y: i32) -> f32 {
  if (y < 0 || y >= i32(u.FH)) { return 0.0; }
  return gf(select(kVY0, kVY1, u.ping == 0u), x, y);
}
@compute @workgroup_size(16, 16) fn curl(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u.FW || id.y >= u.FH) { return; }
  let x = i32(id.x); let y = i32(id.y);
  F[fi(kCURL, x, y)] = ((vyo(x + 1, y) - vyo(x - 1, y)) - (vxo(x, y + 1) - vxo(x, y - 1))) / (2.0 * u.fc);
}
@compute @workgroup_size(16, 16) fn confine(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u.FW || id.y >= u.FH) { return; }
  let x = i32(id.x); let y = i32(id.y);
  let w = gf(kCURL, x, y);
  let eta = vec2f(abs(gf(kCURL, x + 1, y)) - abs(gf(kCURL, x - 1, y)), abs(gf(kCURL, x, y + 1)) - abs(gf(kCURL, x, y - 1)));
  let l = length(eta);
  if (l < 1e-6) { return; }
  let n = eta / l;
  // plus fort là où il y a de l'encre : c'est elle qu'on regarde s'enrouler
  let k = u.vort * u.fc * (0.35 + 0.65 * smoothstep(0.0, 0.15, gf(kMASS, x, y)));
  let f = vec2f(n.y * w, -n.x * w) * k;
  let o = 1u - u.ping;
  let ix = fi(select(kVX0, kVX1, o == 1u), x, y); let iy = fi(select(kVY0, kVY1, o == 1u), x, y);
  F[ix] = F[ix] + f.x * u.dt * select(1.0, 0.0, x == 0 || x == i32(u.FW) - 1);
  F[iy] = F[iy] + f.y * u.dt * select(1.0, 0.0, y == 0 || y == i32(u.FH) - 1);
}
@compute @workgroup_size(16, 16) fn divergence(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u.FW || id.y >= u.FH) { return; }
  let x = i32(id.x); let y = i32(id.y);
  F[fi(kDIV, x, y)] = ((vxo(x + 1, y) - vxo(x - 1, y)) + (vyo(x, y + 1) - vyo(x, y - 1))) * 0.5 * u.fc;
}
fn pAt(x: i32, y: i32, x0: i32, y0: i32) -> f32 {
  // paroi : pas de flux, la pression se recopie
  if (x < 0 || y < 0 || x >= i32(u.FW) || y >= i32(u.FH)) { return gf(kP, x0, y0); }
  return gf(kP, x, y);
}
fn pStep(id: vec3u, parity: u32) {
  if (id.x >= u.FW || id.y >= u.FH) { return; }
  let x = i32(id.x); let y = i32(id.y);
  if (((id.x + id.y) & 1u) != parity) { return; }
  let s = pAt(x - 1, y, x, y) + pAt(x + 1, y, x, y) + pAt(x, y - 1, x, y) + pAt(x, y + 1, x, y);
  let gs = (s - gf(kDIV, x, y)) * 0.25;
  let i = fi(kP, x, y);
  F[i] = mix(F[i], gs, u.omega);
}
@compute @workgroup_size(16, 16) fn pRed(@builtin(global_invocation_id) id: vec3u) { pStep(id, 0u); }
@compute @workgroup_size(16, 16) fn pBlack(@builtin(global_invocation_id) id: vec3u) { pStep(id, 1u); }
@compute @workgroup_size(16, 16) fn project(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u.FW || id.y >= u.FH) { return; }
  let x = i32(id.x); let y = i32(id.y);
  let gx = (pAt(x + 1, y, x, y) - pAt(x - 1, y, x, y)) * 0.5 / u.fc;
  let gy = (pAt(x, y + 1, x, y) - pAt(x, y - 1, x, y)) * 0.5 / u.fc;
  let o = 1u - u.ping;
  let ix = fi(select(kVX0, kVX1, o == 1u), x, y); let iy = fi(select(kVY0, kVY1, o == 1u), x, y);
  let c = (vec2f(f32(x), f32(y)) + 0.5) * u.fc - vec2f(0.0, u.mY);
  let v = vec2f(F[ix] - gx, F[iy] - gy);
  F[ix] = select(v.x, 0.0, x == 0 || x == i32(u.FW) - 1);
  F[iy] = select(v.y, 0.0, y == 0 || y == i32(u.FH) - 1);
}

`;

// la taille de la dispatch des particules (dispatch indirecte)
export const ARGS = UNIFORMS + `
@group(0) @binding(2) var<storage, read_write> A: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read_write> IND: array<u32>;
@compute @workgroup_size(1) fn args() {
  let n = min(atomicLoad(&A[u.oST]), u.cap);
  IND[0] = (n + 255u) / 256u; IND[1] = 1u; IND[2] = 1u;
}
`;

// le rendu, au pixel de l'écran
export const RENDER = UNIFORMS + FIELD('read') + `
@group(0) @binding(2) var<storage, read> A: array<u32>;
@group(0) @binding(3) var page: texture_2d<f32>;
@group(0) @binding(4) var smp: sampler;

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)); return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}
fn liftBit(x: i32, row: i32) -> f32 {
  if (x < 0 || row < 0 || x >= i32(u.SW) || row >= i32(u.LH)) { return 0.0; }
  let w = A[u.oLIFT + u32(row) * u.LWW + (u32(x) >> 5u)];
  return f32((w >> (u32(x) & 31u)) & 1u);
}
// part de la page partie, au point css de l'écran (bilinéaire sur les pixels de la page)
fn liftAt(css: vec2f) -> f32 {
  let q = vec2f(css.x, css.y + u.scroll) - 0.5; let i = vec2i(floor(q)); let f = q - floor(q);
  return mix(mix(liftBit(i.x, i.y), liftBit(i.x + 1, i.y), f.x), mix(liftBit(i.x, i.y + 1), liftBit(i.x + 1, i.y + 1), f.x), f.y);
}



@fragment fn fs(@builtin(position) fp: vec4f) -> @location(0) vec4f {
  let px = vec2i(fp.xy);
  let css = fp.xy / u.dpr;
  let l0 = liftAt(css);
  // la mince couche d'encre qui longe une paroi latérale ne se montre pas
  let edge = smoothstep(1.0, 7.0, css.x) * smoothstep(1.0, 7.0, f32(u.SW) - css.x);
  let dy = dAt(u.rping, css).rgb * edge;
  let rho = fAt(kRHO, css);
  if (l0 <= 0.0 && max(max(dy.r, dy.g), dy.b) <= 0.0 && rho <= 1e-7) { return textureLoad(page, px, 0); }
  let ink = shade(dy, rho, fAt(kLIGHT, css), u.scatter);

  // la paroi du fond, vue à travers l'eau chargée d'encre : l'indice de
  // l'eau suit la concentration, la page ondule derrière les panaches
  let h = u.fc;
  let gr = vec2f(fAt(kRHO, css + vec2f(h, 0.0)) - fAt(kRHO, css - vec2f(h, 0.0)), fAt(kRHO, css + vec2f(0.0, h)) - fAt(kRHO, css - vec2f(0.0, h)));
  let cs = css + gr * u.schlieren;
  let pg = lin(textureSampleLevel(page, smp, cs * u.dpr / vec2f(u.pageW, u.pageH), 0.0).rgb);
  let lc = liftAt(cs);
  var paper = mix(pg, u.bg, lc);
  // pendant l'évaporation, le front de cristallisation brille un instant :
  // l'encre fraîchement redéposée, encore humide, au bord de ce qui manque
  if (u.evap > 0.0) { paper += max(pg - u.bg, vec3f(0.0)) * smoothstep(0.0, 0.6, lc * (1.0 - lc) * 4.0) * 0.9; }
  // l'ombre des nuages sur la paroi (la lumière vient d'en haut, un peu de gauche)
  paper *= exp(-u.shadow * fAt(kRHO, cs - vec2f(10.0, 18.0)));
  // l'encre retient la lumière de la paroi et diffuse celle d'en haut
  var col = paper * exp(-u.absorb * rho) + ink;
  // tonalité : douce au-delà du blanc
  col = col / (1.0 + max(col - vec3f(0.8), vec3f(0.0)) * 1.2);
  return vec4f(srgb(clamp(col, vec3f(0.0), vec3f(1.0))), 1.0);
}
`;

// réduction de la page en mips (la couleur moyenne d'un pixel CSS)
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
