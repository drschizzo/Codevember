// Ce que le vent fait passer : des grains (sable) ou des flocons (neige).
//
//   départ  — dans le monde du vent, des grains sautent au ras du sol
//             (saltation : bonds de 0,6 à 1,2 m, de quelques centimètres à
//             30 cm de haut) en filets qui traversent le champ ; ceux dont la
//             trajectoire coupe la bouche y entrent et ne ressortent pas de
//             ce côté ;
//   arrivée — dans l'autre monde, ils sortent du bas de la bouche, du côté
//             où ils ressortent (core.js, flowDir), en arcs balistiques sous
//             la gravité, et se posent sur le tas.
// Chaque grain est un petit disque flou qui représente une bouffée de
// grains (une particule de 0,3 mm ne se verrait pas) ; positions hachées sur
// l'indice et la phase : un nombre entier de passages par boucle, rien n'est
// intégré d'une image à l'autre (loop.md).
import * as THREE from 'three/webgpu';
import {
  Fn, uniform, uv, vec2, vec3, vec4, float, instanceIndex, positionGeometry, cameraPosition, normalize, cross, dot, pow, hash, fract, sin, cos, sqrt, max, min, mix, smoothstep, length, select, If, texture, abs, floor, exp,
} from 'three/tsl';
import { G } from '../../../shared/scene/globals.js';

const TAU = Math.PI * 2;

export function createStream(world, { layer, lite = false }) {
  const N = lite ? 5000 : 14000;
  const U = {
    on: uniform(0), mode: uniform(0), // (mode 0 : départ, 1 : arrivée)
    duration: uniform(48), wind: uniform(new THREE.Vector2(1, 0)), out: uniform(new THREE.Vector2(1, 0)),
    c: uniform(new THREE.Vector3()), Rs: uniform(1.4), y0: uniform(0), snow: uniform(0), rate: uniform(1), debug: uniform(0),
    glowCol: uniform(new THREE.Vector3()), // (le jour de l'autre monde, qui éclaire les grains près de la bouche)
  };
  const W = world.U;
  const near = world.nearNode;
  const groundAt = (x, z) => near.sample(vec2(x, z).div(W.nearSize).add(0.5)).level(0).x;

  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  mat.fog = false;
  const fi = instanceIndex.toFloat();
  const h = (k) => hash(fi.mul(1.731).add(k * 17.13));
  const sim = (want) => Fn(() => {
    const pos = vec3(0, -1e3, 0).toVar(), alpha = float(0).toVar(), vel = vec3(1, 0, 0).toVar();
    If(U.on.greaterThan(0.5), () => {
      If(U.mode.lessThan(0.5), () => {
        // ── départ : un ruisseau de sable qui s'engouffre dans la bouche ──
        // 70 % des grains dans un ruisseau au ras du sol, resserré sur l'axe
        // du vent qui passe sous la bouche ; à l'approche, l'air qui traverse
        // le trou les aspire : ils montent vers le bas de la sphère et y
        // entrent. Les autres sautent au hasard dans le champ (saltation).
        const along = U.wind, across = vec2(along.y.negate(), along.x);
        const k = max(float(1), U.duration.mul(mix(2.2, 3.2, h(1))).div(26).floor());
        const s = fract(G.phase.mul(k).add(h(2)));
        const u = s.mul(26).sub(20);
        const river = h(6).lessThan(0.7);
        const g = h(3).sub(0.5).add(h(4).sub(0.5)).add(h(5).sub(0.5));
        const v = select(river, g.mul(0.9), g.mul(14));
        const hop = mix(0.5, 1.0, h(7));
        const hh = select(river, mix(0.02, 0.12, h(8)), mix(0.02, 0.3, h(8).pow(2.5))).mul(select(U.snow.greaterThan(0.5), 1.6, 1));
        const q = fract(u.div(hop).add(h(9)));
        const xz = vec2(U.c.x, U.c.z).add(along.mul(u)).add(across.mul(v));
        const yg = groundAt(xz.x, xz.y);
        const ySalt = yg.add(hh.mul(q).mul(float(1).sub(q)).mul(4)).add(0.01);
        // point d'entrée : sur la sphère, au quart bas, à l'écart v de l'axe
        const yE = U.c.y.sub(U.Rs.mul(0.72));
        const r2E = U.Rs.mul(U.Rs).sub(v.mul(v)).sub(yE.sub(U.c.y).pow(2));
        const uE = sqrt(max(r2E, 0)).negate();
        const sucked = river.and(r2E.greaterThan(0));
        const lift = smoothstep(uE.sub(3), uE, u).pow(2).mul(select(sucked, 1, 0));
        const y = mix(ySalt, yE, lift);
        // (les grains hors du ruisseau qui coupent la sphère y entrent aussi)
        const dy = y.sub(U.c.y);
        const r2 = v.mul(v).add(dy.mul(dy));
        const uIn = select(sucked, uE, sqrt(max(U.Rs.mul(U.Rs).sub(r2), 0)).negate());
        const hits = sucked.or(r2.lessThan(U.Rs.mul(U.Rs)));
        const gone = hits.and(u.greaterThan(uIn));
        const fadeIn = smoothstep(-20, -16, u), fadeOut = smoothstep(6, 4, u);
        const nearIn = select(hits, smoothstep(0, 0.2, uIn.sub(u)), float(1));
        pos.assign(vec3(xz.x, y, xz.y));
        const spd = float(26).mul(k).div(U.duration);
        vel.assign(vec3(along.x.mul(spd), hh.mul(float(1).sub(q.mul(2))).mul(4).div(hop).mul(spd).mul(float(1).sub(lift)), along.y.mul(spd)));
        alpha.assign(select(gone, float(0), fadeIn.mul(fadeOut).mul(nearIn)).mul(select(h(10).lessThan(U.rate), 1, 0)));
      }).Else(() => {
        // ── arrivée : le sable déborde par le bas de la bouche ──
        // les grains sortent sous la sphère, au sommet de la langue de sable
        // (core.js : son sommet touche le bas de la bouche), et la dévalent
        // en sautillant, de plus en plus lentement, en s'écartant un peu ;
        // quelques-uns, plus vifs, sautent plus loin sur le voile.
        const n = 0.6 * N;
        const snow = U.snow.greaterThan(0.5);
        const k = max(float(1), U.duration.div(mix(2.2, 3.0, h(1))).floor());
        const s = fract(G.phase.mul(k).add(h(2)));
        const out = U.out, side = vec2(out.y.negate(), out.x);
        // distance parcourue : départ vif, freinage (forme fermée, s ∈ [0, 1])
        const reach = mix(1.4, 3.4, h(3).pow(1.6)).mul(select(snow, 1.15, 1));
        const dist = reach.mul(float(1).sub(float(1).sub(s).pow(2.2)));
        const lat = h(4).sub(0.5).mul(dist.mul(0.55).add(0.12));
        const x0 = U.Rs.mul(0.22);
        const xz = vec2(U.c.x, U.c.z).add(out.mul(x0.add(dist))).add(side.mul(lat));
        const yg = groundAt(xz.x, xz.y);
        // petits sauts qui s'amortissent
        const hopN = mix(3, 7, h(5)).floor();
        const hop = abs(sin(s.mul(hopN).mul(Math.PI))).mul(float(1).sub(s)).mul(mix(0.02, 0.1, h(6))).mul(select(snow, 1.5, 1));
        pos.assign(vec3(xz.x, yg.add(hop).add(0.012), xz.y));
        const spd = reach.mul(2.2).mul(float(1).sub(s).pow(1.2)).mul(k).div(U.duration);
        vel.assign(vec3(out.x.mul(spd), 0, out.y.mul(spd)));
        // apparition sous la sphère (cachée par la bouche), extinction au repos
        const fadeIn = smoothstep(0, 0.04, s), fadeOut = smoothstep(1, 0.75, s);
        alpha.assign(fadeIn.mul(fadeOut).mul(select(fi.lessThan(n).and(h(10).lessThan(U.rate.mul(0.3).add(0.7))), 1, 0)));
      });
    });
    return want === 'p' ? vec4(pos, alpha) : vec4(vel, 0);
  })();
  const state = sim('p'), velo = sim('v').xyz;
  // traînée : un quadrilatère orienté dans la vitesse, face à la caméra ; sa
  // longueur est le chemin parcouru pendant un 1/30 s (flou de bouger d'une
  // prise de vue réelle), sa largeur la taille de la bouffée de grains
  const q = positionGeometry; // (plan 1 × 1 : x le long, y en travers)
  const vlen = length(velo).max(1e-3), vdir = velo.div(vlen);
  const toCam = normalize(cameraPosition.sub(state.xyz));
  const side = normalize(cross(vdir, toCam));
  const len = vlen.div(30).add(0.01);
  const wid = select(U.snow.greaterThan(0.5), mix(0.008, 0.018, h(11)), mix(0.005, 0.011, h(11))).mul(select(U.mode.greaterThan(0.5), 1.3, 1)).mul(select(U.debug.greaterThan(0.5), 4, 1));
  mat.positionNode = state.xyz.add(vdir.mul(q.x.mul(len))).add(side.mul(q.y.mul(wid)));
  // couleur : la matière sous la lumière du monde (soleil + ciel), avec la
  // diffusion vers l'avant des grains à contre-jour (ils s'allument)
  const alb = select(U.snow.greaterThan(0.5), vec3(0.92, 0.95, 1.0), vec3(0.9, 0.78, 0.58));
  const back = pow(max(dot(toCam.negate(), W.sunDir), 0), 4).mul(select(U.mode.greaterThan(0.5), 0.6, 3));
  const dM = length(state.xyz.sub(U.c)).sub(U.Rs).max(0);
  const lit = W.sunCol.mul(W.E).mul(max(W.sunDir.y, 0.05).mul(0.6).add(0.25).add(back)).add(world.skyAt(vec3(0, 1, 0)).mul(1.6))
    .add(U.glowCol.mul(exp(dM.div(0.9).negate())).mul(0.9));
  mat.colorNode = select(U.debug.greaterThan(0.5), vec3(20, 0, 0), alb.mul(lit).mul(1 / Math.PI).mul(1.25));
  // (bords adoucis en travers et aux deux bouts)
  const fade = smoothstep(0.5, 0.15, abs(q.y)).mul(smoothstep(0.5, 0.3, abs(q.x)));
  mat.opacityNode = state.w.mul(select(U.mode.greaterThan(0.5), float(0.4), float(0.5))).mul(fade);
  mat.side = THREE.DoubleSide;
  const sprite = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
  sprite.count = N;
  sprite.frustumCulled = false;
  sprite.layers.set(layer);
  sprite.renderOrder = 5;
  return { sprite, U };
}
