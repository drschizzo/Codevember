// Les matières des sols, en TSL. Chacune a son relief fin (calculé au pixel,
// appliqué en perturbation de normale, effacé avant la fréquence du pixel),
// sa couleur et sa rugosité, et ses éclats (paillettes de neige, cristaux de
// sélénite) ; la lumière cuite (relief, ciel) et la perspective aérienne sont
// communes (scene/world.js).
//
//   neige  sastrugi (crêtes de neige sculptées par le vent, étirées dans son
//          axe, 3 à 8 cm), rides fines, grain ; paillettes : facettes de
//          cristaux qui renvoient la lune vers l'œil
//   gypse  rides de vent (longueur d'onde 9 à 13 cm, profil dissymétrique :
//          pente douce au vent, raide sous le vent), qui bifurquent et
//          disparaissent sur les faces d'avalanche ; éclats de sélénite
//   sel    croûte en polygones (cellules de 1 à 2 m, bourrelets de 2 à 4 cm)
//          sous un film d'eau de 1 cm : miroir entre les bourrelets
import {
  Fn, vec2, vec3, vec4, float, mix, smoothstep, abs, max, min, fract, floor, dot, normalize, length, fwidth, pow, normalWorld,
  positionWorld, cameraPosition, normalViewGeometry, hash, sin, cos, clamp, select, reflect, transformDirection, cameraViewMatrix,
  uniform,
} from 'three/tsl';
import { NZ, perturb, worley } from '../../../shared/scene/materials.js';

// atténuation d'un motif de fréquence f (cycles/m) avant la fréquence du pixel
const aa = (p, f) => smoothstep(0.45, 0.12, fwidth(p.x).add(fwidth(p.z)).mul(0.5).mul(f));

export const GROUND = {
  snow: { albedo: [0.9, 0.92, 0.97] },
  dunes: { albedo: [0.83, 0.8, 0.75] },
  salt: { albedo: [0.82, 0.82, 0.83] },
};

// m : MeshStandardNodeMaterial ; ctx : { p (position locale, vec3), U (uniformes
// du monde : windDir, sunDir, E…), map (lumière cuite : x hauteur, y source,
// z ciel, w pente) }
export function shadeGround(kind, m, { p, U, map }) {
  const xz = vec2(p.x, p.z);
  // repère du vent : u le long, v en travers
  const wd = U.windDir; // (vec2 unitaire)
  const u = dot(xz, wd), v = dot(xz, vec2(wd.y.negate(), wd.x));
  const V = normalize(cameraPosition.sub(positionWorld));
  const L = U.sunDir;
  const slope = map.w.max(0); // (w < 0 : le tas venu de l'autre monde, voir world.js)

  if (kind === 'snow') {
    // Neige poudreuse travaillée par un vent doux : des coussins bombés (pas
    // de crêtes vives : c'est elles qui faisaient lire du sable), quelques
    // sastrugi arrondis par endroits, un grain très fin. Aucun motif
    // périodique à haute fréquence (il faisait des bandes en velours côtelé).
    const H = Fn(() => {
      // coussins : deux échelles, bosses arrondies (bruit élevé au carré)
      const c1 = NZ(vec3(p.x.div(2.4), 0.31, p.z.div(2.4))).x;
      const c2 = NZ(vec3(p.x.div(0.8), 4.7, p.z.div(0.8))).y;
      const pillow = c1.mul(0.03).add(c2.mul(c2).mul(0.012)).mul(aa(p, 1.2));
      // sastrugi doux : allongés dans le vent, arrondis, seulement par plages
      const n1 = NZ(vec3(u.div(2.2), 2.9, v.div(0.7))).x;
      const sast = smoothstep(0.1, 0.7, float(1).sub(abs(n1))).mul(0.018).mul(smoothstep(0.15, 0.55, NZ(vec3(u.div(14), 7.1, v.div(9))).x)).mul(aa(p, 1.6));
      // grain
      const g = NZ(vec3(p.x.div(0.03), 5.7, p.z.div(0.03))).x.mul(0.0007).mul(aa(p, 35));
      return pillow.add(sast).add(g);
    })();
    m.normalNode = perturb(H, normalViewGeometry);
    // blanc à peine bleuté, presque sans variation (la neige fraîche est uniforme)
    m.colorNode = vec3(...GROUND.snow.albedo).mul(float(0.97).add(NZ(vec3(p.x.div(9), 1.3, p.z.div(9))).x.mul(0.04)));
    // mate : pas de lustre cireux en incidence rasante
    m.roughnessNode = float(0.88);
    // la lumière qui diffuse dans la neige : les ombres ne sont jamais noires,
    // elles bleuissent (le ciel et la lumière ressortent un peu plus loin)
    const sss = U.skyUp.mul(0.22).mul(map.z).add(U.sunCol.mul(U.E).mul(0.035).mul(map.y.mul(0.5).add(0.5)));
    // paillettes : une facette sur huit, en cellules de 1 cm, qui renvoie la
    // source vers l'œil ; nettes et rares, elles scintillent quand on bouge
    // paillettes : des facettes de cristaux qui renvoient la lune ; nettes, denses,
    // elles scintillent quand la caméra bouge (et plus près de la bouche, le jour)
    const spk = glitter(p, V, L, normalWorld, { cell: 0.007, density: 0.08 }).mul(U.sunCol).mul(U.E).mul(map.y.mul(0.85).add(0.15)).mul(16);
    m.emissiveNode = m.colorNode.mul(sss).mul(1 / Math.PI).add(spk);
    return;
  }
  if (kind === 'dunes') {
    // rides de vent (λ 11 cm, profil dissymétrique), dont les crêtes
    // bifurquent ; une seconde famille plus fine sur les flancs ; rien sur
    // les faces d'avalanche, lisses et soyeuses
    const lam = float(0.11);
    const warp = NZ(vec3(u.div(0.9), 2.2, v.div(1.4))).x.mul(0.9).add(NZ(vec3(u.div(0.25), 4.1, v.div(0.5))).x.mul(0.12));
    const ph = fract(u.div(lam).add(warp));
    const k = float(0.75);
    const prof = select(ph.lessThan(k), ph.div(k), float(1).sub(ph).div(float(1).sub(k)));
    const sm = prof.mul(prof).mul(float(3).sub(prof.mul(2)));
    const on = smoothstep(0.5, 0.3, slope).mul(smoothstep(-0.5, 0.4, NZ(vec3(u.div(5), 8.3, v.div(5))).x).mul(0.85).add(0.15));
    const fine = NZ(vec3(u.div(0.035), 9.4, v.div(0.2))).x.mul(0.5).add(0.5).mul(smoothstep(0.15, 0.4, slope)).mul(smoothstep(0.55, 0.4, slope));
    const H = Fn(() => {
      const rip = sm.mul(0.0055).mul(on).mul(aa(p, 1 / 0.11));
      const rip2 = fine.mul(0.0018).mul(aa(p, 28));
      const g = NZ(vec3(p.x.div(0.012), 5.7, p.z.div(0.012))).x.mul(0.0007).mul(aa(p, 80));
      return rip.add(rip2).add(g);
    })();
    m.normalNode = perturb(H, normalViewGeometry);
    // couleur : crème sur les crêtes au soleil, pêche dans les pentes, une
    // pointe de rose dans les creux ; les grains grossiers des crêtes de rides
    // les foncent à peine ; traînées de vent plus claires
    const hgt = smoothstep(-1.5, 4, map.x);
    const base = mix(vec3(0.84, 0.74, 0.66), vec3(0.9, 0.84, 0.74), hgt);
    const streak = NZ(vec3(u.div(3), 5.1, v.div(0.35))).x.mul(0.05);
    // (crêtes des rides : grains plus gros et plus clairs, une pointe dorée)
    const crest = smoothstep(0.6, 1, sm).mul(on).mul(aa(p, 1 / 0.11));
    m.colorNode = base.mul(float(1).add(streak).add(NZ(vec3(p.x.div(11), 1.9, p.z.div(11))).x.mul(0.04))).mul(mix(vec3(1), vec3(1.06, 1.02, 0.94), crest));
    m.roughnessNode = float(0.9);
    // sélénite : éclats de cristaux de gypse au soleil
    m.emissiveNode = glitter(p, V, L, normalWorld, { cell: 0.006, density: 0.035 }).mul(U.sunCol).mul(U.E).mul(map.y).mul(5);
    return;
  }
  if (kind === 'salt') {
    // La croûte du salar : des polygones irréguliers (Worley sur des
    // coordonnées gauchies, cellules de 1 à 2 m) bordés de bourrelets de sel
    // blanc, arrondis et grenus (5 à 12 cm de large, 1 à 3 cm de haut) ; entre
    // eux, la croûte est tantôt sèche (blanche, en fleurs de sel), tantôt sous
    // un centimètre d'eau qui fait miroir. Rien de tracé à la règle.
    const wp = vec3(
      p.x.add(NZ(vec3(p.x.div(2.5), 1.1, p.z.div(2.5))).x.mul(0.45)).add(NZ(vec3(p.x.div(0.55), 3.4, p.z.div(0.55))).x.mul(0.1)), 0.5,
      p.z.add(NZ(vec3(p.x.div(2.5), 6.3, p.z.div(2.5))).x.mul(0.45)).add(NZ(vec3(p.x.div(0.55), 8.8, p.z.div(0.55))).x.mul(0.1)));
    const cellS = float(1.5);
    const wl = worley(wp.div(cellS));
    const edge = wl.y.sub(wl.x);
    const width = float(0.09).add(NZ(vec3(p.x.div(1.7), 2.6, p.z.div(1.7))).x.mul(0.05));
    const rim = smoothstep(width, 0.0, edge);
    const bump = rim.mul(rim).mul(float(3).sub(rim.mul(2)));
    const ridgeH = bump.mul(float(0.022).add(NZ(vec3(p.x.div(3), 2.1, p.z.div(3))).x.mul(0.01)));
    const crumbs = NZ(vec3(p.x.div(0.018), 3.3, p.z.div(0.018))).x.mul(0.0025).mul(bump).mul(aa(p, 50));
    // le niveau d'eau varie par plages : des cellules à sec, d'autres noyées
    const water = float(0.004).add(NZ(vec3(p.x.div(9), 7.7, p.z.div(9))).x.mul(0.014));
    const crust = NZ(vec3(p.x.div(0.06), 4.4, p.z.div(0.06))).x.mul(0.0006).mul(aa(p, 18)).add(wl.x.mul(0.004));
    const h = ridgeH.add(crumbs).add(crust).toVar();
    // (bord de l'eau élargi à la taille du pixel : un seuil net calculé au
    // pixel crénelle et fait « pixelisé » au loin)
    const ew = max(float(0.0015), fwidth(h).mul(1.5));
    const wet = smoothstep(water.add(ew), water.sub(ew), h);
    const Hs = mix(h, water, wet).mul(aa(p, 1.0));
    m.normalNode = perturb(Hs, normalViewGeometry);
    // sec : blanc lumineux, fleurs de sel ; mouillé : la croûte rosée vue sous l'eau
    const dry = vec3(0.95, 0.92, 0.93).mul(float(0.92).add(bump.mul(0.08)));
    const under = vec3(0.56, 0.5, 0.52);
    m.colorNode = mix(dry, under, wet);
    m.roughnessNode = mix(float(0.75), float(0.005), wet);
    // (le sel sec diffuse sous la surface comme la neige : ses ombres prennent
    // la couleur du ciel d'aube au lieu de virer au brun)
    const sss = U.skyUp.mul(0.5).add(U.sunCol.mul(U.E).mul(0.05)).mul(float(1).sub(wet));
    m.emissiveNode = glitter(p, V, L, normalWorld, { cell: 0.006, density: 0.05 }).mul(float(1).sub(wet)).mul(bump.mul(0.7).add(0.3)).mul(U.sunCol).mul(U.E).mul(4).add(sss);
    return { wet };
  }
}

// Éclats : facettes orientées au hasard dans des cellules de côté `cell`
// (m), une sur `density` ; renvoie l'intensité (sans unité) du reflet de la
// source dans la facette, nulle quand la cellule est plus petite que le pixel
// (le scintillement deviendrait du bruit).
function sparkle(p, V, L, { cell, density, tilt, sharp }) {
  return Fn(() => {
    const q = vec2(p.x, p.z).div(cell);
    const c = floor(q);
    const h1 = hash(c.x.add(c.y.mul(131.7)));
    const h2 = hash(c.x.mul(3.3).add(c.y.mul(17.1)).add(4.7));
    const h3 = hash(c.x.mul(7.9).add(c.y.mul(5.3)).add(1.3));
    const n = normalize(vec3(h1.sub(0.5).mul(tilt), 1, h2.sub(0.5).mul(tilt)));
    const H = normalize(V.add(L));
    const g = smoothstep(sharp, 1, dot(n, H)).mul(step01(h3, 1 - density));
    // centrée dans la cellule (un point, pas un carré)
    const f = fract(q).sub(0.5);
    const dot0 = smoothstep(0.5, 0.1, length(f));
    const lod = smoothstep(2.5, 0.8, fwidth(q.x).add(fwidth(q.y)));
    return g.mul(dot0).mul(lod);
  })();
}
const step01 = (x, t) => smoothstep(t, t + 0.001, x);

// Paillettes « stochastiques » : chaque cellule porte un point d'éclat ; il
// s'allume pour une part `density` des cellules, tirée de nouveau quand la
// direction du regard change d'un cran (la neige et le sable scintillent
// quand on bouge, avec une densité constante quel que soit l'angle). Trois
// échelles se relaient selon la taille du pixel. Le point brille si sa
// facette voit la source (N·L), dans la lumière (vis).
// (rendu dans la fenêtre de la bouche, moins définie que l'écran : pix est le
// rapport des tailles de pixel, pour que les éclats y gardent leur taille à
// l'écran ; posé par core.js)
export const GLITTER = { pix: uniform(1) };
export function glitter(p, V, L, N, { cell = 0.008, density = 0.06, steps = 26 } = {}) {
  return Fn(() => {
    const acc = float(0).toVar();
    for (const [sc, w] of [[1, 1], [3.2, 0.8], [10, 0.6]]) {
      const q = vec2(p.x, p.z).div(cell * sc);
      const c = floor(q);
      const key = floor(V.x.mul(steps)).add(floor(V.z.mul(steps)).mul(57)).add(floor(V.y.mul(steps)).mul(113));
      const h0 = hash(c.x.add(c.y.mul(131.7)).add(key.mul(0.618)));
      const ox = hash(c.x.mul(3.3).add(c.y.mul(17.1)).add(4.7)), oy = hash(c.x.mul(7.9).add(c.y.mul(5.3)).add(1.3));
      const f = fract(q).sub(vec2(ox, oy).mul(0.6).add(0.2));
      const px = fwidth(q.x).add(fwidth(q.y)).div(GLITTER.pix);
      // (un éclat fait au moins ~0,8 pixel : plus petit, l'anticrénelage
      // temporel l'efface, et la neige vue directement ne scintille plus
      // alors qu'elle scintille vue à travers la bouche)
      const rr = max(float(0.16), px.mul(0.4));
      const pt = smoothstep(rr, 0.0, length(f)).mul(pow(hash(c.x.mul(5.1).add(c.y.mul(2.7)).add(key.mul(0.31))), 3).mul(2.2).add(0.25));
      const on = smoothstep(1 - density, 1 - density + 0.002, h0);
      // (une cellule plus petite que ~1,7 pixel s'éteint : l'échelle suivante prend le relais)
      const lod = smoothstep(1.3, 0.9, px).mul(smoothstep(0.08, 0.3, px));
      acc.addAssign(pt.mul(on).mul(lod).mul(w));
    }
    return acc.mul(max(dot(N, L), 0).pow(0.5));
  })();
}
