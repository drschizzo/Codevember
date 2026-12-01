// Un monde : le ciel (dôme), le sol (maillage, matière, lumière cuite), la
// source (soleil ou lune) et l'ombre de la bouche. Chaque monde vit dans son
// propre calque : la caméra n'en voit qu'un à la fois, les captures cubiques
// aussi. Les deux mondes partagent l'origine (le pied de la bouche) mais ne
// sont jamais dessinés ensemble.
//
// Les matériaux n'évaluent que la lumière de leur monde (lightsNode) et leur
// propre environnement (envMap : le ciel calculé, préfiltré) : passer d'un
// monde à l'autre ne recompile rien.
import * as THREE from 'three/webgpu';
import {
  Fn, uniform, texture, attribute, vec2, vec3, vec4, float, normalize, positionWorld, cameraPosition, equirectUV, mix, smoothstep,
  exp, dot, max, min, length, abs, clamp, pow, lights, normalWorld, output, fract, floor, hash, select, sin, cos, step,
  positionGeometry, transformNormalToView, normalView, modelViewMatrix, reflect,
} from 'three/tsl';
import { NZ } from '../../../shared/scene/materials.js';
import { G } from '../../../shared/scene/globals.js';
import { shadeGround, GROUND } from './ground.js';

export const SIZE = { nearN: 512, nearSize: 64, farN: 512, farSize: 8400 };
const DOME_R = 8000;

function halfTex(data, W, H, { filter = THREE.LinearFilter, wrap = THREE.ClampToEdgeWrapping } = {}) {
  const t = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.HalfFloatType);
  t.magFilter = t.minFilter = filter;
  t.wrapS = t.wrapT = wrap;
  t.colorSpace = THREE.LinearSRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

export function createWorld(scene, { layer, shadowLayer, light, lite = false, side = 1 }) {
  const self = { side, mirror: null }; // (mirror : fonction de la bouche, posée par core.js)
  const group = new THREE.Group();
  scene.add(group);
  const U = {
    E: uniform(1), skyGain: uniform(1), sunDir: uniform(new THREE.Vector3(0, 1, 0)), sunCol: uniform(new THREE.Vector3(1, 1, 1)),
    haze: uniform(1 / 8000), stars: uniform(0), isMoon: uniform(0), exposure: uniform(1),
    nearSize: uniform(SIZE.nearSize), farSize: uniform(SIZE.farSize),
    origin: uniform(new THREE.Vector3()), // (pied de la bouche : origine du sol)
    windDir: uniform(new THREE.Vector2(1, 0)),
    // brume basse, halo de la source, aurores (voir worlds.js)
    skyUp: uniform(new THREE.Vector3()), // (luminance du ciel au zénith, pour la diffusion dans la neige)
    pileKind: uniform(0), // (0 rien, 1 sable de gypse, 2 neige)
    mistH: uniform(2), mistD: uniform(0), mistCol: uniform(new THREE.Vector3()), glow: uniform(0), aurora: uniform(0), cloud: uniform(0), cloudSoft: uniform(0.25),
  };
  let skyTex = null, nearTex = null, farTex = null;
  const skyNode = texture(null), nearNode = texture(null), farNode = texture(null);
  // éclairement venu par la bouche (scene/photons.js), vu de dessus, 32 m de côté
  const lightNode = texture(null);
  const mouthLight = (pW) => {
    const p = pW.sub(U.origin);
    const uvL = vec2(p.x.div(32).add(0.5), float(0.5).sub(p.z.div(32)));
    const inside = smoothstep(0.5, 0.47, max(abs(uvL.x.sub(0.5)), abs(uvL.y.sub(0.5))));
    return lightNode.sample(uvL).rgb.mul(inside);
  };

  // ── ciel ──
  const dome = new THREE.Mesh(new THREE.SphereGeometry(DOME_R, 64, 32), null);
  dome.frustumCulled = false;
  dome.renderOrder = -10;
  const skyAt = (d) => skyNode.sample(equirectUV(d)).rgb.mul(U.E).mul(U.skyGain);
  // halo de la source dans l'air (Henyey-Greenstein, g = 0,8, normalisé à 1 vers la source)
  const halo = (vd) => {
    const c = dot(vd, U.sunDir).clamp(-1, 1), g = 0.8;
    return float(1 - g * g).div(pow(float(1 + g * g).sub(c.mul(2 * g)), 1.5)).div((1 - g * g) / Math.pow(1 - g, 3));
  };
  // L'air entre l'œil et un point : perspective aérienne (la couleur du ciel
  // près de l'horizon, en proportion de l'air traversé), brume basse (une
  // couche de hauteur d'échelle mistH, plus dense au ras du sol) et halo de la
  // source. C'est elle qui sépare les plans : premier plan net, lointains
  // fondus dans la couleur du monde.
  const air = (base, pW) => {
    const dv = pW.sub(cameraPosition);
    const dist = length(dv), vd = dv.div(dist.max(1e-4));
    const hd = normalize(vec3(vd.x, max(vd.y, 0.02), vd.z));
    const fA = float(1).sub(exp(dist.mul(U.haze).negate()));
    const yLow = min(cameraPosition.y, pW.y).sub(U.origin.y).max(0);
    const fM = float(1).sub(exp(dist.mul(U.mistD).mul(exp(yLow.div(U.mistH).negate())).negate()));
    const ins = skyAt(hd).add(U.mistCol.mul(fM.div(fA.max(fM).max(1e-4)))).add(U.sunCol.mul(U.E).mul(halo(vd)).mul(U.glow).mul(0.05));
    return mix(base, ins, max(fA, fM));
  };
  // Nuages : une couche à ~3 km (coordonnées sur le plan de la couche, en
  // km), densité = bruit fractal seuillé par la couverture du monde ; éclairés
  // par la source (ombre propre : la densité lue un peu plus loin vers elle,
  // liseré d'argent à contre-jour), dessous teinté par le ciel ; fondus vers
  // l'horizon dans la couleur du ciel. Immobiles (la boucle reste exacte).
  // Renvoie (couleur, opacité).
  const clouds = (d) => {
    const up = d.y.max(0.03);
    const q = vec2(d.x, d.z).div(up).mul(3);
    // (seuil au quantile de la couverture, à peu près : le bruit est centré)
    const lo = float(0.5).sub(U.cloud).mul(0.45).add(0.5);
    const big = (x) => NZ(vec3(x.x.mul(0.18), 1.3, x.y.mul(0.18))).x.mul(0.55).add(NZ(vec3(x.x.mul(0.5), 4.1, x.y.mul(0.5))).x.mul(0.28));
    const fine = NZ(vec3(q.x.mul(1.4), 7.9, q.y.mul(1.4))).x.mul(0.17);
    const a = smoothstep(lo, lo.add(U.cloudSoft), big(q).add(fine).mul(0.5).add(0.5));
    // ombre propre : la densité des grandes formes, un peu plus loin vers la source
    const sxz = normalize(vec2(U.sunDir.x, U.sunDir.z).add(1e-4));
    const shade = exp(smoothstep(lo, lo.add(U.cloudSoft), big(q.add(sxz.mul(0.35))).mul(0.5).add(0.5)).mul(-1.6));
    const ph = halo(d);
    const lit = U.sunCol.mul(U.E).mul(shade.mul(0.45).add(ph.mul(0.08)));
    const amb = skyAt(vec3(0, 1, 0)).mul(0.7);
    const col = lit.add(amb);
    const fade = smoothstep(0.015, 0.14, d.y);
    return vec4(col, a.mul(fade).mul(0.95));
  };
  self.clouds = clouds;
  // (deux variantes du dôme, avec et sans nuages : un ciel sans nuages ne
  // paie pas leur bruit, ~3 ms en 1 920 × 1 080)
  const domeMaterial = (withClouds) => {
    const m = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
    m.colorNode = Fn(() => {
      const d = normalize(positionWorld.sub(cameraPosition)).toVar();
      const c = skyAt(d).toVar();
      // disque de la source : soleil (assombrissement centre-bord) ou lune (mers)
      const mu = dot(d, U.sunDir);
      const R = float(0.0047);
      const ang = mu.clamp(-1, 1).acos();
      const disc = smoothstep(R, R.mul(0.9), ang);
      const limb = float(1).sub(float(0.6).mul(float(1).sub(pow(float(1).sub(ang.div(R).pow(2).min(1)), 0.5))));
      const omega = float(Math.PI * 0.0047 * 0.0047);
      // (la lune : un disque pâle avec ses mers, bien plus faible que le soleil)
      const maria = float(0.75).add(NZ(d.mul(900)).x.mul(0.35)).clamp(0.4, 1);
      // (plafonné : au-delà, le demi-flottant déborde et l'anticrénelage temporel
      // rejette le pixel — un soleil noir)
      const L = U.E.div(omega).mul(mix(limb, maria.mul(0.004), U.isMoon)).min(4000);
      c.addAssign(U.sunCol.mul(L).mul(disc));
      // étoiles : une grille de cellules sur la sphère, une étoile par cellule
      // (au plus), éclats en loi de puissance ; Voie lactée en bande voilée
      const starL = Fn(() => {
        const acc = float(0).toVar();
        for (const [K, k] of [[70, 1.4], [150, 0.6], [320, 0.3]]) {
          const p = d.mul(K);
          const cell = floor(p);
          const h1 = hash(cell.x.add(cell.y.mul(57.1)).add(cell.z.mul(113.3)));
          const h2 = hash(cell.x.mul(1.7).add(cell.y.mul(37.3)).add(cell.z.mul(71.9)).add(9.1));
          const h3 = hash(cell.x.mul(3.1).add(cell.y.mul(17.9)).add(cell.z.mul(29.3)).add(3.7));
          const c0 = cell.add(vec3(h1, h2, h3));
          const dd = length(p.sub(c0));
          const mag = pow(hash(cell.x.mul(7.7).add(cell.y.mul(3.3)).add(cell.z.mul(5.5))), 9);
          acc.addAssign(smoothstep(0.16, 0.0, dd).mul(mag).mul(k));
        }
        return acc;
      })();
      const gp = normalize(vec3(0.35, 0.55, 0.76));
      const band = exp(dot(d, gp).pow(2).mul(-14));
      const mw = band.mul(smoothstep(-0.25, 0.6, NZ(d.mul(3.1)).x)).mul(smoothstep(-0.4, 0.3, NZ(d.mul(9.3)).y));
      const night = vec3(0.85, 0.92, 1.05).mul(starL.mul(0.5).add(mw.mul(0.05))).mul(U.stars).mul(smoothstep(-0.02, 0.08, d.y));
      c.addAssign(night);
      // aurores : des draperies sur une surface à ~100 km d'altitude, vues
      // vers −z ; pied net et vert, sommet violet qui s'efface ; plis lents
      // (périodiques sur la boucle)
      const aur = Fn(() => {
        const up = d.y.max(0.02);
        const q = vec2(d.x, d.z).div(up); // (coordonnées sur la surface, en hauteurs)
        const t = G.phase.mul(Math.PI * 2);
        const s = q.x.mul(0.22).add(sin(q.y.mul(0.35).add(t)).mul(0.5)).add(sin(q.y.mul(0.11).sub(t)).mul(0.9));
        const curtain = exp(s.sub(sin(q.y.mul(0.07)).mul(1.2)).pow(2).mul(-3.0));
        const rays = float(0.55).add(NZ(vec3(q.y.mul(0.9), t.mul(0.15), s.mul(0.2))).x.mul(0.9)).clamp(0, 1);
        const el = d.y;
        const foot = smoothstep(0.06, 0.12, el).mul(smoothstep(0.55, 0.18, el));
        const col = mix(vec3(0.15, 1.0, 0.5), vec3(0.6, 0.25, 1.0), smoothstep(0.14, 0.42, el));
        return col.mul(curtain).mul(rays).mul(foot).mul(smoothstep(0.1, -0.3, d.z));
      })();
      c.addAssign(aur.mul(U.aurora).mul(0.035));
      // nuages (devant le disque et les étoiles)
      if (withClouds) { const cl = clouds(d); c.assign(mix(c, cl.rgb, cl.a)); }
      // brume et halo près de l'horizon (mêmes couleurs que sur le sol)
      const fM = smoothstep(0.12, 0.0, d.y).mul(float(1).sub(exp(U.mistD.mul(-600))));
      c.assign(mix(c, skyAt(normalize(vec3(d.x, 0.02, d.z))).add(U.mistCol), fM));
      c.addAssign(U.sunCol.mul(U.E).mul(halo(d)).mul(U.glow).mul(0.05).mul(U.skyGain.max(0.3)));
      return c;
    })();
    return m;
  };
  const domes = { clear: domeMaterial(false), cloudy: domeMaterial(true) };
  dome.material = domes.clear;
  dome.layers.set(layer);
  group.add(dome);

  // ── sol ──
  const ground = new THREE.Mesh(new THREE.BufferGeometry(), null);
  ground.layers.set(layer);
  ground.receiveShadow = true;
  ground.frustumCulled = false;
  group.add(ground);

  // ── ombre de la bouche (sphère de rayon Rs : la lumière qui y entre ne
  // ressort pas en ligne droite ; elle n'est vue que par la carte d'ombre) ──
  const proxy = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), new THREE.MeshBasicNodeMaterial({ colorWrite: false }));
  proxy.castShadow = true;
  proxy.layers.set(shadowLayer);
  group.add(proxy);

  // lumière (créée par l'appelant, en tête de scène : ordre fixe)
  light.shadow.camera.layers.set(shadowLayer);
  light.castShadow = true;
  light.shadow.mapSize.set(lite ? 2048 : 4096, lite ? 2048 : 4096);
  light.shadow.bias = -0.0005;
  light.shadow.normalBias = 0.02;
  light.shadow.radius = 4;
  const sc = light.shadow.camera;
  sc.left = sc.bottom = -45; sc.right = sc.top = 45; sc.near = 0.5; sc.far = 260;
  sc.updateProjectionMatrix();
  light.shadow.autoUpdate = false;

  // lumière cuite au point (x, z) : grille proche, puis lointaine
  const mapAt = (pW) => {
    const p = pW.sub(U.origin);
    const xz = vec2(p.x, p.z);
    const edge = max(abs(p.x), abs(p.z)).div(U.nearSize.mul(0.5));
    return mix(farNode.sample(xz.div(U.farSize).add(0.5)), nearNode.sample(xz.div(U.nearSize).add(0.5)), smoothstep(0.98, 0.85, edge));
  };

  // ── décors (sapins, yuccas, sel) ──
  const props = new THREE.Mesh(new THREE.BufferGeometry(), null);
  props.layers.set(layer); props.layers.enable(shadowLayer);
  props.castShadow = props.receiveShadow = true;
  props.frustumCulled = false;
  group.add(props);
  function propsMaterial(groundKind) {
    const m = new THREE.MeshStandardNodeMaterial({ fog: false });
    m.lightsNode = lights([light]);
    const pa = attribute('pa', 'vec4');
    const part = pa.x.mul(255).round();
    const is = (k) => float(1).sub(abs(part.sub(k)).min(1));
    const tone = pa.z, tip = pa.w;
    const V = normalize(cameraPosition.sub(positionWorld));
    // couleurs : palette du décor (dessinées, pas mesurées)
    const bark = vec3(0.11, 0.085, 0.07).mul(float(0.8).add(tone.mul(0.4)));
    const needles = mix(vec3(0.025, 0.07, 0.06), vec3(0.04, 0.09, 0.06), tone);
    const snow = vec3(0.9, 0.93, 0.98);
    const leaf = mix(mix(vec3(0.24, 0.34, 0.17), vec3(0.34, 0.42, 0.19), tone), vec3(0.62, 0.55, 0.3), smoothstep(0.75, 1, tip).mul(0.6));
    const flower = vec3(0.88, 0.84, 0.66);
    const salt = vec3(0.86, 0.86, 0.85).mul(float(0.94).add(tone.mul(0.08)));
    const dry = mix(vec3(0.36, 0.3, 0.24), vec3(0.47, 0.39, 0.3), tone);
    // flamant : rose pâle, plus vif sur le dos (couvertures) ; bec jaune pâle
    // noir au-delà du coude ; pattes rouges ; rémiges noires
    const plume = mix(vec3(0.95, 0.66, 0.66), vec3(0.97, 0.36, 0.42), smoothstep(0.55, 1, tip).mul(0.8).add(tone.mul(0.25)));
    const beak = mix(vec3(0.9, 0.78, 0.5), vec3(0.025, 0.02, 0.02), smoothstep(0.5, 0.6, tip));
    const legs = vec3(0.78, 0.2, 0.24);
    const remige = vec3(0.025, 0.022, 0.025);
    // herbe sèche : paille dorée sur le gypse ; sur la neige, givrée (le
    // givre prend sur le dessus des brins et vers leur pointe)
    const straw = mix(vec3(0.42, 0.32, 0.18), vec3(0.72, 0.56, 0.3), tip.mul(0.6).add(tone.mul(0.4)));
    const grass = groundKind === 'snow'
      ? mix(straw.mul(0.6), vec3(0.85, 0.9, 0.97), smoothstep(-0.2, 0.6, normalWorld.y).mul(smoothstep(0.1, 0.7, tip)).mul(0.85))
      : straw;
    m.colorNode = bark.mul(is(0)).add(needles.mul(is(1))).add(snow.mul(is(2))).add(leaf.mul(is(3))).add(flower.mul(is(4))).add(salt.mul(is(5))).add(dry.mul(is(6)))
      .add(plume.mul(is(7))).add(beak.mul(is(8))).add(legs.mul(is(9))).add(remige.mul(is(10))).add(grass.mul(is(11)));
    m.roughnessNode = float(0.85).sub(is(3).mul(0.4)).sub(is(5).mul(0.25)).sub(is(2).mul(0.2)).sub(is(8).mul(0.45)).sub(is(9).mul(0.4)).sub(is(10).mul(0.35));
    m.metalnessNode = float(0);
    m.aoNode = mix(float(0.2), float(1), pa.y);
    // lumière cuite du sol sous l'objet (un yucca dans l'ombre d'une dune y reste)
    const mp = mapAt(positionWorld);
    m.receivedShadowNode = Fn(([s]) => s.mul(mp.y.mul(0.85).add(0.15)));
    // transluscence des feuilles et de la neige à contre-jour (la lumière qui
    // traverse une feuille fine : un liseré chaud autour des yuccas)
    const back = pow(max(dot(V.negate(), U.sunDir), 0), 6).mul(mp.y);
    // (la neige des branches diffuse comme celle du sol : ses ombres bleuissent
    // au lieu de noircir, et elle s'allume en bordure à contre-jour)
    const snowFill = U.skyUp.mul(0.35).mul(is(2)).add(U.skyUp.mul(0.08).mul(is(1)));
    // le rebond du sol : un sol blanc (gypse, sel, neige) éclaire le dessous et
    // le côté ombré de ce qui s'y dresse ; sans lui, un yucca ou un flamant à
    // contre-jour devient une silhouette noire. Éclairement du sol (soleil vu
    // sur place + ciel) × albédo, reçu par la moitié basse de la normale.
    const gA = vec3(...(GROUND[groundKind]?.albedo ?? [0.5, 0.5, 0.5]));
    const gIrr = U.sunCol.mul(U.E).mul(max(U.sunDir.y, 0)).mul(mp.y).add(U.skyUp);
    const bounce = gA.mul(gIrr).mul(float(1).sub(normalWorld.y).mul(0.5)).mul(0.8);
    // liseré : le duvet d'un flamant s'allume sur son contour face à la source
    const rim = pow(float(1).sub(abs(dot(normalWorld, V))), 3).mul(max(dot(V.negate(), U.sunDir), 0).mul(0.7).add(0.3)).mul(mp.y);
    m.emissiveNode = m.colorNode.mul(snowFill.add(bounce)).mul(1 / Math.PI).add(plume.mul(is(7)).mul(U.sunCol).mul(U.E).mul(rim).mul(0.5)).add(U.sunCol.mul(U.E).mul(back).mul(leaf.mul(is(3)).mul(0.35).add(vec3(0.3, 0.45, 0.6).mul(is(2)).mul(0.08)).add(plume.mul(is(7)).mul(0.25)).add(straw.mul(is(11)).mul(0.4))))
      .add(m.colorNode.mul(mouthLight(positionWorld)).mul(max(normalWorld.y, 0).mul(0.8).add(0.2)).mul(1 / Math.PI));
    m.outputNode = vec4(air(output.rgb, positionWorld), output.a);
    return m;
  }

  // matière du sol
  let kind = null;
  function groundMaterial(k) {
    const m = new THREE.MeshStandardNodeMaterial({ fog: false });
    m.lightsNode = lights([light]);
    const p = positionWorld.sub(U.origin);
    const xz = vec2(p.x, p.z);
    const nearUV = xz.div(U.nearSize).add(0.5), farUV = xz.div(U.farSize).add(0.5);
    const edge = max(abs(p.x), abs(p.z)).div(U.nearSize.mul(0.5));
    const wNear = smoothstep(0.98, 0.85, edge);
    const mapN = nearNode.sample(nearUV), mapF = farNode.sample(farUV);
    const map = mix(mapF, mapN, wNear).toVar();
    const dist = length(positionWorld.sub(cameraPosition));
    const extra = shadeGround(k, m, { p, U, map }) ?? {};
    m.metalnessNode = float(0);
    // le tas venu de l'autre monde : sa matière par-dessus celle du sol
    {
      const mk = smoothstep(0.02, 0.5, map.w.negate()).mul(U.pileKind.min(1));
      // (le gypse un peu plus crème que sous son soleil : sur la neige bleue, il
      // doit se lire comme une matière d'ailleurs)
      const pc = select(U.pileKind.greaterThan(1.5), vec3(0.9, 0.93, 0.98), vec3(0.88, 0.76, 0.56));
      const grain = NZ(vec3(p.x.div(0.02), 7.7, p.z.div(0.02))).x.mul(0.04);
      m.colorNode = mix(m.colorNode, pc.mul(float(0.97).add(grain)), mk);
      m.roughnessNode = mix(m.roughnessNode, float(0.88), mk);
    }
    // le reflet de la bouche dans l'eau : là où le rayon réfléchi entre dans
    // la sphère, le miroir montre ce qu'il voit à travers le col (à la place
    // du ciel que l'environnement y met)
    if (extra.wet && self.mirror) {
      const V = normalize(cameraPosition.sub(positionWorld));
      const Rd = reflect(V.negate(), vec3(0, 1, 0));
      const mr = self.mirror(positionWorld, Rd, float(self.side));
      const F = float(0.02).add(float(0.98).mul(pow(float(1).sub(max(V.y, 0)), 5)));
      m.emissiveNode = (m.emissiveNode ?? vec3(0)).add(mr.rgb.sub(skyAt(Rd)).mul(F).mul(mr.w).mul(extra.wet));
      // (et les nuages, que l'environnement ne contient pas)
      const cl = clouds(Rd);
      m.emissiveNode = m.emissiveNode.add(cl.rgb.sub(skyAt(Rd)).mul(cl.a).mul(F).mul(float(1).sub(mr.w)).mul(extra.wet).mul(step(1e-3, U.cloud)));
    }
    // lumière venue par la bouche : sol lambertien, albédo/π × éclairement
    const em = m.emissiveNode ?? vec3(0);
    m.emissiveNode = em.add(m.colorNode.mul(mouthLight(positionWorld)).mul(1 / Math.PI));
    // lumière cuite : visibilité de la source (ombres du relief) et du ciel
    m.receivedShadowNode = Fn(([s]) => s.mul(map.y));
    m.aoNode = map.z;
    // perspective aérienne : la couleur du ciel près de l'horizon dans la
    // direction du regard, en proportion de l'épaisseur d'air traversée
    m.outputNode = vec4(air(output.rgb, positionWorld), output.a);
    m.envMapIntensity = 1;
    return m;
  }

  function set(R, sky, groundData, throat) {
    // ciel
    skyTex?.dispose();
    skyTex = halfTex(sky.data, sky.W, sky.H, { wrap: THREE.RepeatWrapping });
    skyTex.mapping = THREE.EquirectangularReflectionMapping;
    skyNode.value = skyTex;
    U.E.value = R.light.E;
    U.skyGain.value = R.def.skyGain ?? 1;
    U.sunDir.value.set(...sky.sunDir);
    U.isMoon.value = R.def.light === 'moon' ? 1 : 0;
    U.stars.value = R.def.stars;
    U.haze.value = R.def.haze;
    U.mistH.value = R.def.mist?.h ?? 2; U.mistD.value = R.def.mist?.d ?? 0; U.mistCol.value.set(...(R.def.mist?.color ?? [0, 0, 0]));
    U.glow.value = R.def.glow ?? 0; U.aurora.value = R.def.aurora ?? 0;
    U.cloud.value = R.def.clouds?.cover ?? 0; U.cloudSoft.value = R.def.clouds?.soft ?? 0.25;
    dome.material = R.def.clouds ? domes.cloudy : domes.clear;
    { // ciel au zénith (moyenne grossière de la rangée du haut de la carte), × E × skyGain
      const W = sky.W, H = sky.H, d = sky.data, h2f = (h) => { const e = (h >> 10) & 31, f = h & 1023; return e === 0 ? 0 : Math.pow(2, e - 15) * (1 + f / 1024); };
      let r = 0, g = 0, b = 0; const j = H - 4;
      for (let i = 0; i < W; i += 8) { const o = (j * W + i) * 4; r += h2f(d[o]); g += h2f(d[o + 1]); b += h2f(d[o + 2]); }
      const k = (R.light.E * (R.def.skyGain ?? 1) * (R.def.envGain ?? 1)) / (W / 8);
      U.skyUp.value.set(r * k, g * k, b * k);
    }
    U.pileKind.value = R.pile ? (R.pile === 'snow' ? 2 : 1) : 0;
    U.windDir.value.set(Math.cos(R.wind.az), Math.sin(R.wind.az));
    { const t = R.def.lightTint ?? [1, 1, 1]; U.sunCol.value.set(sky.sunGround[0] * t[0], sky.sunGround[1] * t[1], sky.sunGround[2] * t[2]); }
    // source : éclairement transmis au sol (couleur du soleil bas, de la lune)
    const tint = R.def.lightTint ?? [1, 1, 1];
    const sg = sky.sunGround.map((v, i) => v * tint[i]);
    light.color.setRGB(sg[0], sg[1], sg[2]);
    light.intensity = R.light.E;
    light.position.set(sky.sunDir[0] * 120, sky.sunDir[1] * 120, sky.sunDir[2] * 120);
    light.target.position.set(0, 0, 0);
    light.shadow.needsUpdate = true;
    // sol
    nearTex?.dispose(); farTex?.dispose();
    nearTex = halfTex(groundData.near.data, groundData.near.N, groundData.near.N);
    farTex = halfTex(groundData.far.data, groundData.far.N, groundData.far.N);
    nearNode.value = nearTex; farNode.value = farTex;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(groundData.position, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(groundData.normal, 4, true));
    g.setIndex(new THREE.BufferAttribute(groundData.index, 1));
    ground.geometry.dispose();
    ground.geometry = g;
    // (un matériau neuf à chaque nouvelle géométrie : three.js ne recompile pas
    // un objet dont seule la géométrie change)
    ground.material?.dispose?.();
    kind = R.def.ground;
    ground.material = groundMaterial(kind);
    ground.material.envMap = skyTex;
    ground.material.envMapIntensity = R.light.E * (R.def.skyGain ?? 1) * (R.def.envGain ?? 1);
    // décors
    const P = groundData.props;
    props.geometry.dispose();
    if (P && P.position.length) {
      const pg = new THREE.BufferGeometry();
      pg.setAttribute('position', new THREE.BufferAttribute(P.position, 3));
      pg.setAttribute('normal', new THREE.BufferAttribute(P.normal, 3));
      pg.setAttribute('pa', new THREE.BufferAttribute(P.pa, 4, true));
      pg.setIndex(new THREE.BufferAttribute(P.index, 1));
      props.geometry = pg;
      props.material?.dispose?.();
      props.material = propsMaterial(R.def.ground);
      props.material.envMap = skyTex;
      props.material.envMapIntensity = R.light.E * (R.def.skyGain ?? 1) * (R.def.envGain ?? 1);
      props.visible = true;
    } else { props.geometry = new THREE.BufferGeometry(); props.visible = false; }
    proxy.scale.setScalar(throat.Rs);
    proxy.position.set(0, groundData.h0 + R.mouthH, 0);
  }

  Object.assign(self, { group, dome, ground, props, proxy, light, U, set, skyAt, air, lightNode, nearNode });
  // (des accesseurs : Object.assign en copierait la valeur du moment)
  Object.defineProperties(self, { skyTex: { get: () => skyTex }, nearTex: { get: () => nearTex } });
  return self;
}
