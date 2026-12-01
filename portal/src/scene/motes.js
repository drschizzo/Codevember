// Ce qui flotte dans l'air de chaque monde, la touche féerique du film :
//   neige — de la poudre de diamant : des cristaux de glace en suspension par
//           grand froid, qui dérivent, tombent lentement, et scintillent
//           quand une de leurs faces renvoie la lune ou le jour qui sort de
//           la bouche (plus vifs près d'elle) ;
//   gypse — des poussières de sable fin en suspension, dorées à contre-jour ;
//   salar — quelques grains de sel et de pollen, roses dans l'aube.
// Rien n'est inventé : ce sont les particules qu'une lumière rasante révèle
// dans un air froid ou poussiéreux. Positions périodiques : chaque particule
// traverse sa boîte un nombre entier de fois par boucle (dérive avec le vent,
// chute), scintillements à fréquences entières.
import * as THREE from 'three/webgpu';
import {
  Fn, uniform, vec2, vec3, vec4, float, instanceIndex, hash, fract, sin, cos, max, mix, smoothstep, length, select, pow, dot, normalize, cross,
  positionGeometry, cameraPosition, exp, abs,
} from 'three/tsl';
import { G } from '../../../shared/scene/globals.js';

const TAU = Math.PI * 2;

export function createMotes(world, { layer, lite = false }) {
  const N = lite ? 800 : 2200;
  const U = {
    kind: uniform(0), // (0 rien, 1 poudre de diamant, 2 poussière dorée, 3 sel)
    duration: uniform(48), wind: uniform(new THREE.Vector2(1, 0)), c: uniform(new THREE.Vector3()), Rs: uniform(1.4),
    glowCol: uniform(new THREE.Vector3()), // (la lumière qui sort de la bouche, pour les cristaux proches)
    debug: uniform(0),
    fade: uniform(1), // (visibilité selon la position de la caméra sur le trajet, voir core.js)
    minAng: uniform(0.0022), // (taille apparente minimale, en radians : plus grande dans la fenêtre, moins définie)
  };
  const W = world.U;
  const fi = instanceIndex.toFloat();
  const h = (k) => hash(fi.mul(1.913).add(k * 13.71));
  const BOX = 30, HGT = 6;
  const state = Fn(() => {
    const t = G.phase;
    // dérive : un tour de boîte par boucle (entier), plus une chute qui fait
    // trois hauteurs de boîte par boucle (entier) ; légère ondulation
    const kx = select(h(1).lessThan(0.5), float(1), float(2));
    const ky = select(U.kind.equal(1), float(3), select(U.kind.equal(2), float(1), float(2)));
    const along = U.wind, across = vec2(along.y.negate(), along.x);
    const a = fract(h(2).add(t.mul(kx))).sub(0.5).mul(BOX);
    const b = h(3).sub(0.5).mul(BOX).add(sin(t.mul(TAU * 2).add(h(4).mul(TAU))).mul(0.3));
    const yy = fract(h(5).sub(t.mul(ky))).mul(HGT);
    const xz = vec2(U.c.x, U.c.z).add(along.mul(a)).add(across.mul(b));
    const ground = world.nearNode.sample(xz.div(W.nearSize).add(0.5)).level(0).x;
    const p = vec3(xz.x, ground.add(yy).add(0.05), xz.y);
    // (fondu aux bords de la boîte et au ras du sol)
    const edge = smoothstep(0.5, 0.42, max(abs(a), abs(b)).div(BOX)).mul(smoothstep(0, 0.4, yy)).mul(smoothstep(HGT, HGT - 1, yy));
    return vec4(p, edge);
  })();
  const toCam = normalize(cameraPosition.sub(state.xyz));
  const right = normalize(cross(vec3(0, 1, 0), toCam)), up = cross(toCam, right);
  const q = positionGeometry;
  // (une particule est un point flou de la taille de son éclat, pas de son grain :
  // un cristal de 0,1 mm qui renvoie la lune fait une étoile de quelques pixels)
  const size = select(U.kind.equal(2), mix(0.02, 0.04, h(6)), mix(0.015, 0.032, h(6)));
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  mat.fog = false;
  // (au moins ~2 pixels : un éclat plus petit disparaîtrait sous l'anticrénelage)
  const dist = length(cameraPosition.sub(state.xyz));
  const sz = max(size, dist.mul(U.minAng)).mul(U.debug.mul(30).add(1));
  mat.positionNode = state.xyz.add(right.mul(q.x.mul(sz))).add(up.mul(q.y.mul(sz)));
  mat.colorNode = Fn(() => {
    const L = W.sunDir;
    const back = pow(max(dot(toCam.negate(), L), 0), 8);
    // cristaux : un éclat bref quand une face renvoie la source (fréquences
    // entières sur la boucle : le scintillement boucle)
    const tw = pow(sin(G.phase.mul(TAU).mul(h(7).mul(20).floor().add(6)).add(h(8).mul(TAU))).mul(0.5).add(0.5), 24);
    const dM = length(state.xyz.sub(U.c));
    const nearMouth = exp(dM.sub(U.Rs).max(0).div(2.2).negate());
    const crystal = W.sunCol.mul(W.E).mul(float(0.5).add(tw.mul(14))).add(U.glowCol.mul(nearMouth).mul(float(1.2).add(tw.mul(16))));
    const dust = W.sunCol.mul(W.E).mul(float(0.5).add(back.mul(10)).add(tw.mul(4))).mul(vec3(1, 0.85, 0.6));
    const salt = W.sunCol.mul(W.E).mul(float(0.12).add(back.mul(2.5)));
    const c = select(U.kind.equal(1), crystal.mul(vec3(0.85, 0.92, 1.0)), select(U.kind.equal(2), dust, salt));
    // disque doux
    const r = length(vec2(q.x, q.y)).mul(2);
    // (l'énergie de l'éclat est celle d'un point : diluée quand le disque grandit)
    return c.mul(smoothstep(1, 0.1, r)).mul(state.w).mul(U.fade).mul(0.6).mul(size.div(sz).pow(2).mul(0.7).add(0.3));
  })();
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
  mesh.count = N;
  mesh.frustumCulled = false;
  mesh.layers.set(layer);
  mesh.renderOrder = 6;
  return { mesh, U };
}
