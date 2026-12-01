// Le ciel : atmosphère terrestre calculée (S. Hillaire, « A Scalable and
// Production Ready Sky and Atmosphere Rendering Technique », EGSR 2020).
//
// Diffusion de Rayleigh (molécules), de Mie (aérosols, phase de
// Cornette-Shanks), absorption par l'ozone ; diffusion multiple approchée par
// la table Ψ_ms de Hillaire (somme géométrique d'une diffusion isotrope du
// second ordre). Le résultat est une carte équirectangulaire de luminance
// (demi-flottants) vue depuis l'altitude du lieu, qui sert de fond (dôme), de
// lumière d'environnement (préfiltrée) et de couleur de la brume.
//
// Unités : la luminance est exprimée pour un éclairement solaire hors
// atmosphère E = 1 ; le monde la multiplie par son propre éclairement (sun.E).
// Module pur, sans three : il tourne dans le worker de génération.

const R_GROUND = 6360e3, R_TOP = 6460e3;
const BETA_R = [5.802e-6, 13.558e-6, 33.1e-6], H_R = 8000;
const BETA_MS = 3.996e-6, BETA_MA = 4.4e-6, H_M = 1200;
const BETA_O = [0.65e-6, 1.881e-6, 0.085e-6];
const FOUR_PI = 4 * Math.PI;

function media(h, turb) {
  const r = Math.exp(-h / H_R), m = Math.exp(-h / H_M) * turb;
  const o = Math.max(0, 1 - Math.abs(h - 25000) / 15000);
  const sR = [BETA_R[0] * r, BETA_R[1] * r, BETA_R[2] * r];
  const sM = BETA_MS * m;
  const ext = [sR[0] + sM + BETA_MA * m + BETA_O[0] * o, sR[1] + sM + BETA_MA * m + BETA_O[1] * o, sR[2] + sM + BETA_MA * m + BETA_O[2] * o];
  return { sR, sM, ext };
}
const phaseR = (c) => (3 / (16 * Math.PI)) * (1 + c * c);
function phaseM(c, g = 0.8) {
  const k = (3 / (8 * Math.PI)) * ((1 - g * g) / (2 + g * g));
  return (k * (1 + c * c)) / Math.pow(1 + g * g - 2 * g * c, 1.5);
}
// distance au bord de l'atmosphère (ou au sol) depuis le rayon r, cosinus μ
function rayDist(r, mu) {
  const disc = r * r * (mu * mu - 1) + R_TOP * R_TOP;
  const dTop = -r * mu + Math.sqrt(Math.max(0, disc));
  const dg = r * r * (mu * mu - 1) + R_GROUND * R_GROUND;
  if (mu < 0 && dg >= 0) { const dGround = -r * mu - Math.sqrt(dg); if (dGround > 0) return { d: dGround, ground: true }; }
  return { d: dTop, ground: false };
}

// Table de transmittance T(r, μ) jusqu'au bord de l'atmosphère (0 si le sol coupe)
function transmittanceLUT(turb, NH = 64, NM = 128) {
  const T = new Float32Array(NH * NM * 3);
  for (let i = 0; i < NH; i++) {
    const h = (i / (NH - 1)) ** 2 * (R_TOP - R_GROUND), r = R_GROUND + h;
    for (let j = 0; j < NM; j++) {
      const mu = -1 + (2 * j) / (NM - 1);
      const { d, ground } = rayDist(r, mu);
      const o = (i * NM + j) * 3;
      if (ground) { T[o] = T[o + 1] = T[o + 2] = 0; continue; }
      let od = [0, 0, 0];
      const n = 40, dt = d / n;
      for (let k = 0; k < n; k++) {
        const t = (k + 0.5) * dt, rr = Math.sqrt(r * r + t * t + 2 * r * t * mu);
        const m = media(rr - R_GROUND, turb).ext;
        od[0] += m[0] * dt; od[1] += m[1] * dt; od[2] += m[2] * dt;
      }
      T[o] = Math.exp(-od[0]); T[o + 1] = Math.exp(-od[1]); T[o + 2] = Math.exp(-od[2]);
    }
  }
  const look = (r, mu) => {
    const h = Math.max(0, Math.min(R_TOP - R_GROUND, r - R_GROUND));
    const fi = Math.sqrt(h / (R_TOP - R_GROUND)) * (NH - 1), fj = ((mu + 1) / 2) * (NM - 1);
    const i0 = Math.min(NH - 2, Math.floor(fi)), j0 = Math.min(NM - 2, Math.max(0, Math.floor(fj)));
    const a = fi - i0, b = Math.min(1, Math.max(0, fj - j0));
    const out = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      const v00 = T[(i0 * NM + j0) * 3 + c], v01 = T[(i0 * NM + j0 + 1) * 3 + c];
      const v10 = T[((i0 + 1) * NM + j0) * 3 + c], v11 = T[((i0 + 1) * NM + j0 + 1) * 3 + c];
      out[c] = (v00 * (1 - b) + v01 * b) * (1 - a) + (v10 * (1 - b) + v11 * b) * a;
    }
    return out;
  };
  return look;
}
// visibilité du soleil depuis (r, μs) : transmittance, nulle sous l'horizon terrestre
const sunT = (Tl, r, mus) => {
  const dg = r * r * (mus * mus - 1) + R_GROUND * R_GROUND;
  if (mus < 0 && dg >= 0 && -r * mus - Math.sqrt(dg) > 0) {
    // pénombre douce de la Terre (le soleil n'est pas un point)
    return [0, 0, 0];
  }
  return Tl(r, mus);
};

// Table de diffusion multiple Ψ_ms(h, μs) de Hillaire (§5.5)
function multiScatLUT(Tl, turb, albedo, N = 32) {
  const L = new Float32Array(N * N * 3);
  // directions uniformes sur la sphère (spirale de Fibonacci)
  const NS = 64, dirs = [];
  for (let k = 0; k < NS; k++) {
    const y = 1 - (2 * (k + 0.5)) / NS, rr = Math.sqrt(1 - y * y), a = k * 2.399963229728653;
    dirs.push([Math.cos(a) * rr, y, Math.sin(a) * rr]);
  }
  for (let i = 0; i < N; i++) {
    const h = (i / (N - 1)) * (R_TOP - R_GROUND), r = R_GROUND + h + 1;
    for (let j = 0; j < N; j++) {
      const mus = -1 + (2 * j) / (N - 1);
      const sun = [Math.sqrt(Math.max(0, 1 - mus * mus)), mus, 0];
      const L2 = [0, 0, 0], fms = [0, 0, 0];
      for (const w of dirs) {
        const mu = w[1];
        const { d, ground } = rayDist(r, mu);
        const n = 20, dt = d / n;
        let T = [1, 1, 1];
        for (let k = 0; k < n; k++) {
          const t = (k + 0.5) * dt;
          const px = w[0] * t, py = r + w[1] * t, pz = w[2] * t;
          const rr = Math.hypot(px, py, pz), up = [px / rr, py / rr, pz / rr];
          const m = media(rr - R_GROUND, turb);
          const st = [Math.exp(-m.ext[0] * dt), Math.exp(-m.ext[1] * dt), Math.exp(-m.ext[2] * dt)];
          const ms = up[0] * sun[0] + up[1] * sun[1] + up[2] * sun[2];
          const Ts = sunT(Tl, rr, ms);
          for (let c = 0; c < 3; c++) {
            const ss = m.sR[c] + m.sM;
            // intégrale analytique sur le pas (Hillaire, éq. 6)
            const integ = (ss * (1 - st[c])) / Math.max(1e-12, m.ext[c]);
            L2[c] += T[c] * integ * Ts[c] / FOUR_PI;
            fms[c] += T[c] * integ / FOUR_PI;
            T[c] *= st[c];
          }
        }
        if (ground) {
          // sol lambertien
          const px = w[0] * d, py = r + w[1] * d, pz = w[2] * d;
          const rr = Math.hypot(px, py, pz), up = [px / rr, py / rr, pz / rr];
          const ms = up[0] * sun[0] + up[1] * sun[1] + up[2] * sun[2];
          const Ts = Tl(rr, ms);
          for (let c = 0; c < 3; c++) L2[c] += T[c] * Ts[c] * Math.max(0, ms) * albedo[c] / Math.PI;
        }
      }
      const o = (i * N + j) * 3;
      for (let c = 0; c < 3; c++) {
        const l2 = L2[c] / NS, f = fms[c] * FOUR_PI / NS;
        L[o + c] = l2 / Math.max(1e-6, 1 - f);
      }
    }
  }
  return (h, mus) => {
    const fi = Math.max(0, Math.min(1, h / (R_TOP - R_GROUND))) * (N - 1), fj = ((mus + 1) / 2) * (N - 1);
    const i0 = Math.min(N - 2, Math.floor(fi)), j0 = Math.min(N - 2, Math.max(0, Math.floor(fj)));
    const a = fi - i0, b = Math.min(1, Math.max(0, fj - j0));
    const out = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      const v00 = L[(i0 * N + j0) * 3 + c], v01 = L[(i0 * N + j0 + 1) * 3 + c];
      const v10 = L[((i0 + 1) * N + j0) * 3 + c], v11 = L[((i0 + 1) * N + j0 + 1) * 3 + c];
      out[c] = (v00 * (1 - b) + v01 * b) * (1 - a) + (v10 * (1 - b) + v11 * b) * a;
    }
    return out;
  };
}

// Luminance du ciel dans la direction d (y vers le haut), soleil dans la
// direction s, depuis l'altitude alt (m). Sans le disque du soleil (ajouté
// par le dôme, analytiquement).
function skyRadiance(ctx, d, s) {
  const { Tl, Ms, turb, alt } = ctx;
  const r = R_GROUND + alt;
  const mu = d[1];
  const { d: dist, ground } = rayDist(r, mu);
  const n = 48;
  // pas non uniformes (plus fins près de l'œil)
  const L = [0, 0, 0];
  let T = [1, 1, 1], tPrev = 0;
  const cosT = d[0] * s[0] + d[1] * s[1] + d[2] * s[2];
  const pR = phaseR(cosT), pM = phaseM(cosT, ctx.g);
  for (let k = 0; k < n; k++) {
    const t1 = dist * ((k + 1) / n) ** 2, dt = t1 - tPrev, t = (tPrev + t1) / 2;
    tPrev = t1;
    const px = d[0] * t, py = r + d[1] * t, pz = d[2] * t;
    const rr = Math.hypot(px, py, pz), up = [px / rr, py / rr, pz / rr];
    const h = rr - R_GROUND, m = media(h, turb);
    const mus = up[0] * s[0] + up[1] * s[1] + up[2] * s[2];
    const Ts = sunT(Tl, rr, mus), ms = Ms(h, mus);
    for (let c = 0; c < 3; c++) {
      const st = Math.exp(-m.ext[c] * dt);
      const S = (m.sR[c] * pR + m.sM * pM) * Ts[c] + (m.sR[c] + m.sM) * ms[c];
      L[c] += (T[c] * S * (1 - st)) / Math.max(1e-12, m.ext[c]);
      T[c] *= st;
    }
  }
  return { L, T, ground, dist };
}

// Carte équirectangulaire (convention de three.js : u = atan2(z, x)/2π + 0,5,
// v = asin(y)/π + 0,5, ligne 0 en bas). Sous l'horizon : le sol lointain,
// éclairé par le soleil et le ciel, vu à travers l'air (brume).
// spec : { sun: [az, el] (rad), alt (m), turb, g, albedo [r,g,b], W }
export function buildSky(spec) {
  const W = spec.W ?? 512, H = W / 2;
  const turb = spec.turb ?? 1, albedo = spec.albedo ?? [0.3, 0.3, 0.3];
  const Tl = transmittanceLUT(turb);
  const Ms = multiScatLUT(Tl, turb, albedo);
  const ctx = { Tl, Ms, turb, alt: spec.alt ?? 500, g: spec.g ?? 0.8 };
  const [az, el] = spec.sun;
  const s = [Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)];
  // éclairement au sol : soleil transmis + ciel (intégrale du ciel sur
  // l'hémisphère, cosinus), pour le sol lointain et pour la lumière du monde
  const r0 = R_GROUND + ctx.alt;
  const sunGround = Tl(r0, s[1]);
  const out = new Float32Array(W * H * 4);
  // ciel d'abord (hémisphère haut, et horizon pour la brume)
  const skyAt = (d) => skyRadiance(ctx, d, s);
  // irradiance du ciel sur un plan horizontal (intégration grossière)
  let Esky = [0, 0, 0];
  {
    const NA = 24, NE = 8;
    for (let i = 0; i < NA; i++) for (let j = 0; j < NE; j++) {
      const a = ((i + 0.5) / NA) * 2 * Math.PI, e = Math.asin((j + 0.5) / NE); // (échantillons uniformes en sin(e) : poids cos déjà pris)
      const d = [Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e)];
      const { L } = skyAt(d);
      for (let c = 0; c < 3; c++) Esky[c] += L[c] * Math.PI / (NA * NE);
    }
  }
  const Eground = [0, 1, 2].map((c) => sunGround[c] * Math.max(0, s[1]) + Esky[c]);
  for (let j = 0; j < H; j++) {
    const v = (j + 0.5) / H, e = (v - 0.5) * Math.PI;
    for (let i = 0; i < W; i++) {
      const u = (i + 0.5) / W, phi = (u - 0.5) * 2 * Math.PI;
      const o = (j * W + i) * 4;
      let d = [Math.cos(phi) * Math.cos(e), Math.sin(e), Math.sin(phi) * Math.cos(e)];
      let L;
      if (e >= -0.002) L = skyAt(d).L;
      else {
        // sol : albédo × éclairement / π, atténué par l'air jusqu'au sol vu
        // sous cet angle depuis l'œil, plus la lumière diffusée en chemin
        const R = skyAt(d);
        L = [0, 1, 2].map((c) => R.L[c] + R.T[c] * (albedo[c] * Eground[c]) / Math.PI);
      }
      out[o] = L[0]; out[o + 1] = L[1]; out[o + 2] = L[2]; out[o + 3] = 1;
    }
  }
  return { data: out, W, H, sunDir: s, sunGround, Esky, Eground };
}

// demi-flottants (les textures float32 ne sont pas filtrables par défaut)
export function toHalf(f32) {
  const out = new Uint16Array(f32.length);
  const fb = new Float32Array(1), ib = new Uint32Array(fb.buffer);
  for (let i = 0; i < f32.length; i++) {
    fb[0] = f32[i];
    const x = ib[0], sgn = (x >>> 16) & 0x8000;
    let e = ((x >>> 23) & 0xff) - 127 + 15, m = x & 0x7fffff;
    if (e <= 0) out[i] = sgn; // (sous-normaux : zéro)
    else if (e >= 31) out[i] = sgn | 0x7bff; // (saturé au plus grand fini)
    else out[i] = sgn | (e << 10) | (m >>> 13);
  }
  return out;
}
