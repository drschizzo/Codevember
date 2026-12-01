// Le cœur de Portal : la scène, sa recette et le rendu d'une phase. C'est la
// source unique du rendu, partagée par la page (main.js : interface, URL,
// écran de chargement, export) et par la méga-scène (day.js : le relais de
// mega/). Retoucher la caméra, l'éclairage ou la chaîne d'image se fait ici, et
// vaut pour les deux.
//
// createCore({ renderer, width, height, gen, lite, RENDER })
// → { scene, camera, stage, post, R, setRecipe, syncEnv, renderAt, isReady,
//     progress, duration, warmPhases, applyRender }
// renderAt(u, { push, sub, free }) : push ∈ [0, 1) avance la caméra vers ce
// qu'elle regarde (passages du relais) ; sub : décalages d'un rendu accumulé ;
// free : caméra libre (la page la pose elle-même, OrbitControls).
//
// La scène : deux mondes (A, ici ; B, là-bas), chacun dans son calque, avec
// leur bouche au-dessus de leur origine. La caméra suit le huit de
// gen/path.js ; elle ne voit qu'un monde à la fois. La bouche est une passe de
// la chaîne d'image (scene/lens.js) qui lit les tables du col et les captures
// cubiques des deux mondes, prises une fois au chargement (le décor est
// immobile).
//
// Règles (le relais tient plusieurs projets dans une seule page) :
// - rien ici ne lit la page (location, document, innerWidth, le canvas) ;
// - G (shared/scene/globals.js) est commun aux jours : la phase précédente
//   est la nôtre (lastPh) ;
// - tout calcul lourd de la génération va dans le worker (gen/worker.js).
import * as THREE from 'three/webgpu';
import { Fn, positionWorld, length, vec4, uniform } from 'three/tsl';
import { G } from '../../shared/scene/globals.js';
import { setNoiseVolume, setLite } from '../../shared/scene/materials.js';
import { createPost } from './render/post.js';
import { createHandheld } from '../../shared/scene/handheld.js';
import { createWorld, SIZE } from './scene/world.js';
import { createLens } from './scene/lens.js';
import { createPhotons } from './scene/photons.js';
import { createStream } from './scene/stream.js';
import { createMotes } from './scene/motes.js';
import { GLITTER } from './scene/ground.js';
import { WORLDS } from './worlds.js';
import { pathSpec } from './recipe.js';
import { flowDir } from './flow.js';
import { buildPath } from './gen/path.js';
import { makeThroat, exitRay as exitRayJS, enterRay as enterRayJS } from './gen/wormhole.js';

const LAYER = { A: 1, B: 2, none: 30, shadowA: 10, shadowB: 11 };

const lerp = (a, b, t) => a + (b - a) * t;
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export async function createCore({ renderer, width, height, gen, lite = false, RENDER }) {
  setLite(lite); // (lu à la construction des matériaux)
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(46, width / height, 0.1, 9000);
  setNoiseVolume(await gen.request({ seed: 'portal-noise' }, 'noise')); // (les matériaux en dépendent)

  // lumières : une par monde, en tête de scène, ordre fixe
  const sunA = new THREE.DirectionalLight(0xffffff, 1), sunB = new THREE.DirectionalLight(0xffffff, 1);
  for (const l of [sunA, sunB]) { scene.add(l); scene.add(l.target); }
  // (une lumière n'éclaire que si la caméra voit son calque)
  sunA.layers.enable(LAYER.A); sunB.layers.enable(LAYER.B);
  const worlds = {
    A: createWorld(scene, { layer: LAYER.A, shadowLayer: LAYER.shadowA, light: sunA, lite, side: 1 }),
    B: createWorld(scene, { layer: LAYER.B, shadowLayer: LAYER.shadowB, light: sunB, lite, side: -1 }),
  };
  const streams = { A: createStream(worlds.A, { layer: LAYER.A, lite }), B: createStream(worlds.B, { layer: LAYER.B, lite }) };
  scene.add(streams.A.sprite, streams.B.sprite);
  const motes = { A: createMotes(worlds.A, { layer: LAYER.A, lite }), B: createMotes(worlds.B, { layer: LAYER.B, lite }) };
  scene.add(motes.A.mesh, motes.B.mesh);
  const lens = createLens();
  const photons = createPhotons(renderer, lens, { lite });
  worlds.A.mirror = worlds.B.mirror = lens.mirror;
  worlds.A.lightNode.value = photons.targets.A.texture;
  worlds.B.lightNode.value = photons.targets.B.texture;
  const post = createPost(renderer, scene, camera, { lens: lens.node });

  // captures cubiques (couleur avec mips, distance au centre de la bouche)
  const CUBE = lite ? 512 : 1024;
  const cubes = {};
  const dummyCube = new THREE.CubeRenderTarget(4, { type: THREE.HalfFloatType });
  const distMat = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, fog: false });
  distMat.toneMapped = false;
  const capC = uniform(new THREE.Vector3());
  // (sortie brute, sans tone mapping ni espace de couleur : une distance)
  distMat.outputNode = Fn(() => { const d = length(positionWorld.sub(capC)); return vec4(d, d, d, 1); })();
  for (const k of ['A', 'B']) {
    cubes[k] = {
      color: new THREE.CubeRenderTarget(CUBE, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter }),
      dist: new THREE.CubeRenderTarget(CUBE, { type: THREE.HalfFloatType, generateMipmaps: false, minFilter: THREE.LinearFilter }),
    };
    const cc = new THREE.CubeCamera(0.05, 9000, cubes[k].color);
    cc.children.forEach((c) => c.layers.set(LAYER[k]));
    cubes[k].cam = cc;
    scene.add(cc);
  }
  lens.colA.value = cubes.A.color.texture; lens.colB.value = cubes.B.color.texture;
  lens.distA.value = cubes.A.dist.texture; lens.distB.value = cubes.B.dist.texture;
  lens.U.cubeRes.value = CUBE;

  let R = null, T = null, Tb = null, path = null, version = 0;
  // la fenêtre (scene/lens.js) : l'autre monde rendu depuis le point de sortie
  // du rayon central, quand la bouche remplit l'écran
  const WIN = lite ? 768 : 1536;
  const winRT = new THREE.RenderTarget(WIN, WIN, { type: THREE.HalfFloatType });
  const winCam = new THREE.PerspectiveCamera(90, 1, 0.05, 9000);
  lens.win.value = winRT.texture;
  // captures : refaites à chaque image tant que capturing > 0 (pendant le
  // préchauffage, leurs pipelines se compilent de façon asynchrone et leurs
  // premiers dessins sont sautés)
  const state = { ready: false, pending: 0, total: 0, capturing: 0, data: {} };
  const centers = { A: new THREE.Vector3(), B: new THREE.Vector3() };

  function capture(k) {
    const W = worlds[k], cc = cubes[k].cam;
    // (une capture est une mesure de luminance : ni tone mapping ni espace de
    // couleur de sortie, que three.js appliquerait aussi à une cible de rendu)
    const tm = renderer.toneMapping, cs = renderer.outputColorSpace;
    renderer.toneMapping = THREE.NoToneMapping; renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    // (l'eau qui reflète la bouche lit les cubes : pendant qu'on les écrit,
    // elle lit un cube factice — WebGPU interdit de lire et d'écrire la même
    // texture dans une passe)
    const saved = [lens.colA.value, lens.colB.value, lens.distA.value, lens.distB.value];
    lens.colA.value = lens.colB.value = lens.distA.value = lens.distB.value = dummyCube.texture;
    cc.position.copy(centers[k]);
    cc.updateMatrixWorld(true);
    // (ce qui bouge n'entre pas dans les cubes, capturés une fois : des flocons
    // ou des grains y resteraient figés, puis se remettraient à bouger quand la
    // fenêtre prend le relais. On les voit dans la bouche par la fenêtre.)
    motes[k].mesh.visible = streams[k].sprite.visible = false;
    // couleur
    cc.renderTarget = cubes[k].color;
    cc.update(renderer, scene);
    // distance
    capC.value.copy(centers[k]);
    const bg = scene.background, ov = scene.overrideMaterial;
    scene.background = new THREE.Color(9000, 9000, 9000);
    scene.overrideMaterial = distMat;
    W.dome.visible = false;
    cc.renderTarget = cubes[k].dist;
    cc.update(renderer, scene);
    W.dome.visible = true;
    motes[k].mesh.visible = streams[k].sprite.visible = true;
    scene.overrideMaterial = ov; scene.background = bg;
    cc.renderTarget = cubes[k].color;
    [lens.colA.value, lens.colB.value, lens.distA.value, lens.distB.value] = saved;
    renderer.toneMapping = tm; renderer.outputColorSpace = cs;
  }

  function setRecipe(r) {
    R = r;
    const v = ++version;
    state.ready = false; state.capturing = 0;
    T = makeThroat(R.throat);
    path = buildPath(pathSpec(R));
    lens.U.rho.value = T.rho; lens.U.Rs.value = T.Rs;
    const jobs = [];
    state.total = 0; state.pending = 0;
    const job = (p) => { state.total++; state.pending++; jobs.push(p.then((x) => { state.pending--; return x; })); return p; };
    // tables du col
    job(gen.request({ throat: R.throat, rows: 48, N: 1024 }, 'tables')).then((tb) => {
      if (v !== version) return;
      const t = new THREE.DataTexture(tb.data, tb.N, tb.rows, THREE.RGBAFormat, THREE.FloatType);
      t.magFilter = t.minFilter = THREE.NearestFilter;
      t.needsUpdate = true;
      lens.tables.value?.dispose?.();
      lens.tables.value = t;
      lens.U.rows.value = tb.rows; lens.U.N.value = tb.N;
      Tb = tb;
    });
    // les deux mondes : ciel et sol
    for (const k of ['A', 'B']) {
      const w = R.worlds[k], D = WORLDS[w.key];
      const src = [Math.cos(w.light.az) * Math.cos(w.light.el), Math.sin(w.light.el), Math.sin(w.light.az) * Math.cos(w.light.el)];
      const skyP = job(gen.request({ sun: [w.light.az, w.light.el], alt: D.alt, turb: D.turb, g: D.g, albedo: D.albedo, W: lite ? 256 : 512 }, 'sky'));
      // le tas : dans le monde d'arrivée du flux, sous le côté où les grains ressortent
      const F = R.flow, pile = F && F.to === k ? {
        // (sommet sous le bas de la sphère : sa hauteur est la garde au sol
        // de la bouche, plus quelques centimètres cachés dans la sphère)
        dir: flowDir(R), start: T.Rs * 0.22, len: F.matter === 'snow' ? 4.6 : 4.2, w0: 0.7, w1: F.matter === 'snow' ? 2.6 : 2.3,
        height: (w.mouthH - T.Rs + 0.06), matter: F.matter,
      } : null;
      const groundP = job(gen.request({ kind: D.ground, props: D.props, side: k === 'A' ? 1 : -1, seed: `${R.seed}:${k}`, windAz: w.wind.az, sand: w.sand, src, srcSize: D.light === 'moon' ? 0.03 : 0.02, // (pénombre élargie : la lumière d'un ciel voilé, ombres douces)
 lite, pile, ...SIZE }, 'ground'));
      Promise.all([skyP, groundP]).then(([sky, ground]) => {
        if (v !== version) return;
        state.data[k] = { sky, ground };
        worlds[k].set({ ...w, def: D, pile: R.flow && R.flow.to === k ? R.flow.matter : null }, sky, ground, T);
        centers[k].set(0, ground.h0 + w.mouthH, 0);
        // le flot de grains de ce monde (départ ou arrivée)
        const S = streams[k].U, F = R.flow;
        S.on.value = F && (F.from === k || F.to === k) ? 1 : 0;
        if (F) {
          S.mode.value = F.from === k ? 0 : 1;
          const wa = R.worlds[F.from].wind.az;
          S.wind.value.set(Math.cos(wa), Math.sin(wa));
          S.out.value.set(...flowDir(R));
          S.snow.value = F.matter === 'snow' ? 1 : 0;
          S.rate.value = F.rate;
        }
        S.c.value.copy(centers[k]); S.Rs.value = T.Rs; S.y0.value = ground.h0; S.duration.value = R.loop.duration;
      }).catch((e) => console.error(e));
    }
    Promise.all(jobs).then(() => {
      if (v !== version) return;
      lens.U.cA.value.copy(centers.A); lens.U.cB.value.copy(centers.B);
      // ce qui flotte dans l'air, et la lumière de l'autre monde près de la bouche
      const KIND = { neige: 1, gypse: 2, salar: 3 };
      for (const [k, o] of [['A', 'B'], ['B', 'A']]) {
        const M = motes[k].U, w = R.worlds[k];
        M.kind.value = KIND[w.key] ?? 0;
        M.wind.value.set(Math.cos(w.wind.az), Math.sin(w.wind.az));
        M.c.value.copy(centers[k]); M.Rs.value = T.Rs; M.duration.value = R.loop.duration;
        M.glowCol.value.copy(worlds[o].U.skyUp.value).multiplyScalar(0.6);
        streams[k].U.glowCol.value.copy(worlds[o].U.skyUp.value).multiplyScalar(0.6);
        lens.U[k === 'A' ? 'glowA' : 'glowB'].value.copy(worlds[o].U.skyUp.value).multiplyScalar(WORLDS[w.key].mouthGlow ?? 0);
      }
      state.ready = true;
    }).catch((e) => console.error(e));
  }

  // ── caméra ──
  const hand = createHandheld('portal'), _hA = new THREE.Vector3(), _hT = new THREE.Vector3();
  const dummy = new THREE.PerspectiveCamera();
  const _f = new THREE.Vector3(), _u = new THREE.Vector3(), _r = new THREE.Vector3(), _p = new THREE.Vector3();
  const _m3 = new THREE.Matrix3(), _M = new THREE.Matrix3().set(1, 0, 0, 0, 1, 0, 0, 0, -1);
  let lastPh = 0;

  // exposition et étalonnage : de celui d'ici à celui de là-bas, selon la
  // position dans le col (un diaphragme qui suit la caméra)
  function blendGrade(w) {
    const a = WORLDS[R.worlds.A.key], b = WORLDS[R.worlds.B.key];
    const g = (x, y) => (Array.isArray(x) ? x.map((v, i) => lerp(v, y[i], w)) : lerp(x, y, w));
    const ga = a.grade, gb = b.grade;
    return {
      exposure: Math.exp(lerp(Math.log(R.worlds.A.exposure), Math.log(R.worlds.B.exposure), w)),
      contrast: g(ga.contrast, gb.contrast), saturation: g(ga.saturation, gb.saturation),
      shadows: g(ga.shadows, gb.shadows), highlights: g(ga.highlights, gb.highlights),
    };
  }

  // Rayon de la caméra (direction vue) → sortie, en JS (mêmes tables que le shader)
  const _v = new THREE.Vector3();
  function exitOf(e, inside, s0, dirView) {
    _v.copy(dirView).applyMatrix3(lens.U.basis.value).normalize(); // (base vue → partagée, voir plus bas)
    const d = [_v.x, _v.y, _v.z];
    if (inside) return exitRayJS(T, Tb, e.l, e.n, d);
    const C = s0 > 0 ? centers.A : centers.B;
    const o = [camera.position.x - C.x, camera.position.y - C.y, camera.position.z - C.z];
    if (s0 < 0) o[2] = -o[2];
    return enterRayJS(T, Tb, o, d, s0);
  }
  function renderWindow(e, inside, s0) {
    lens.U.winOn.value = 0;
    if (!Tb || !state.ready) return;
    const C = s0 > 0 ? centers.A : centers.B;
    let alpha = Math.PI / 2;
    if (!inside) {
      const dist = camera.position.distanceTo(C);
      alpha = Math.asin(Math.min(1, T.Rs / dist));
      if (alpha < 0.17) return; // (la bouche est petite à l'écran : le cube suffit)
    }
    const c = exitOf(e, inside, s0, _f.set(0, 0, -1));
    if (!c || c.side === s0 && !inside) return; // (le centre regarde l'anneau : rien à rendre de l'autre côté)
    const side = c.side;
    // ouverture : les coins de l'écran qui sortent du même côté
    const th = Math.tan((camera.fov * Math.PI) / 360), asp = camera.aspect;
    const loc = (v) => (side < 0 ? [v[0], v[1], -v[2]] : v);
    const fw = new THREE.Vector3(...loc(c.dir)).normalize();
    let maxA = 0.5;
    for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 1], [1, 0]]) {
      const q = exitOf(e, inside, s0, _u.set(x * th * asp, y * th, -1).normalize());
      if (q && q.side === side) maxA = Math.max(maxA, fw.angleTo(new THREE.Vector3(...loc(q.dir))));
    }
    const p = loc(c.pos), Cw = side > 0 ? centers.A : centers.B;
    winCam.position.set(p[0] + Cw.x, p[1] + Cw.y, p[2] + Cw.z);
    winCam.up.set(0, 1, 0);
    winCam.lookAt(_r.copy(winCam.position).add(fw));
    winCam.fov = Math.min(150, Math.max(50, (maxA * 2.3 * 180) / Math.PI));
    winCam.updateProjectionMatrix(); winCam.updateMatrixWorld(true);
    winCam.layers.set(side > 0 ? LAYER.A : LAYER.B);
    const tm = renderer.toneMapping, cs = renderer.outputColorSpace;
    renderer.toneMapping = THREE.NoToneMapping; renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    // (les particules gardent dans la fenêtre la taille en pixels qu'elles
    // auront à l'écran : sa définition angulaire est plus faible)
    const mA = motes[side > 0 ? 'A' : 'B'].U.minAng;
    const pixW = (winCam.fov * Math.PI / 180) / WIN, pixS = (camera.fov * Math.PI / 180) / renderer.domElement.height;
    mA.value = 0.0022 * Math.max(1, pixW / pixS);
    GLITTER.pix.value = Math.max(1, pixW / pixS);
    renderer.setRenderTarget(winRT);
    renderer.render(scene, winCam);
    renderer.setRenderTarget(null);
    mA.value = 0.0022; GLITTER.pix.value = 1;
    renderer.toneMapping = tm; renderer.outputColorSpace = cs;
    lens.U.winOn.value = 1; lens.U.winSide.value = side;
    // (la fenêtre remplace le cube en fondu enchaîné, sur 3 à 4 s d'approche)
    lens.U.winMix.value = sstep(0.17, 0.34, alpha);
    lens.U.winViewProj.value.multiplyMatrices(winCam.projectionMatrix, winCam.matrixWorldInverse);
  }

  function renderAt(u, { push = 0, sub = null, free = false } = {}) {
    const ph = u - Math.floor(u);
    // (le moteur est partagé avec d'autres jours dans le relais : ses réglages
    // de sortie sont posés ici, pas supposés)
    renderer.toneMappingExposure = 1;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    G.phasePrev.value = lastPh;
    G.phase.value = ph;
    lastPh = ph;
    G.frame.value = (G.frame.value + 1) % 65536;
    if (state.capturing > 0 && state.ready) {
      // (les deux mondes prêts : leurs captures cubiques)
      // la lumière qui passe par la bouche, puis les captures (qui la voient)
      // (Color → Vector3 composante par composante : copy() donnerait NaN)
      const fluxOf = (l) => new THREE.Vector3(l.color.r, l.color.g, l.color.b).multiplyScalar(l.intensity);
      const src = (k) => ({ sun: worlds[k].U.sunDir.value.clone(), flux: fluxOf(worlds[k].light), c: centers[k], h0: state.data[k].ground.h0, near: worlds[k].nearTex });
      photons.bake({ A: src('A'), B: src('B') });
      capture('A'); capture('B');
      // (les cartes d'ombre ne se recalculent que sur demande : redemandées tant
      // qu'on capture, car un pipeline encore en compilation au premier rendu
      // laisserait les décors sans ombre portée)
      worlds.A.light.shadow.needsUpdate = worlds.B.light.shadow.needsUpdate = true;
      state.capturing--;
    }
    const e = path.at(ph);
    const inside = Math.abs(e.l) < T.ls;
    const s0 = e.l >= 0 ? 1 : -1;
    // pose dans le repère local du côté (A, ou B par M)
    const r = T.r(e.l);
    const nL = s0 > 0 ? e.n : [e.n[0], e.n[1], -e.n[2]];
    const fL = s0 > 0 ? e.fwd : [e.fwd[0], e.fwd[1], -e.fwd[2]];
    dummy.position.set(nL[0] * r, nL[1] * r, nL[2] * r);
    dummy.up.set(0, 1, 0);
    _hT.set(dummy.position.x + fL[0] * 6, dummy.position.y + fL[1] * 6, dummy.position.z + fL[2] * 6);
    // caméra tenue : les imperfections d'un opérateur (shared/scene/handheld.js)
    dummy.lookAt(hand.aim(dummy, _hT, ph, { amp: inside ? 0 : RENDER.handheld ?? 0, duration: R.loop.duration }, _hA));
    dummy.updateMatrixWorld(true);
    const C = s0 > 0 ? centers.A : centers.B;
    if (!free) {
      camera.position.copy(dummy.position).add(C);
      camera.quaternion.copy(dummy.quaternion);
    }
    const fov = R.camera.fov;
    if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
    camera.clearViewOffset();
    if (sub) {
      const canvas = renderer.domElement;
      camera.setViewOffset(canvas.width, canvas.height, sub.pixel[0], sub.pixel[1], canvas.width, canvas.height);
    }
    camera.updateMatrixWorld(true);
    camera.layers.set(inside ? LAYER.none : s0 > 0 ? LAYER.A : LAYER.B);
    // la bouche
    const L = lens.U;
    L.mode.value = inside ? 1 : 0;
    L.side.value = s0;
    L.camPos.value.copy(camera.position);
    L.camWorld.value.copy(camera.matrixWorld);
    L.projInv.value.copy(camera.projectionMatrixInverse);
    L.view.value.copy(camera.matrixWorldInverse);
    L.viewProj.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    L.near.value = camera.near; L.far.value = camera.far;
    L.lc.value = Math.abs(e.l); L.s0.value = s0;
    L.nC.value.set(...e.n);
    L.rc.value = T.r(Math.min(Math.abs(e.l), T.ls));
    L.rowF.value = (1 - Math.min(1, Math.abs(e.l) / T.ls)) * (L.rows.value - 1);
    // base vue → coordonnées partagées (côté B : M après la base locale)
    _m3.setFromMatrix4(dummy.matrixWorld);
    if (s0 < 0) _m3.premultiply(_M);
    L.basis.value.copy(_m3);
    G.microDetail.value = RENDER.microDetail;
    G.roughFloor.value = RENDER.roughFloor;
    // Les particules d'un monde (poudre de diamant, poussières) se montrent
    // selon la position de la caméra sur le trajet : absentes dans le col et
    // à travers la bouche (où la reprojection les disperserait), elles montent
    // sur les quatre premiers mètres après la sortie du col et s'effacent de
    // même avant d'y entrer. Rien n'apparaît d'un coup.
    motes.A.U.fade.value = sstep(T.ls, T.ls + 4, e.l);
    motes.B.U.fade.value = sstep(T.ls, T.ls + 4, -e.l);
    renderWindow(e, inside, s0);
    // exposition : du monde A (ℓ ≥ ℓs) au monde B (ℓ ≤ −ℓs)
    const w = sstep(T.ls, -T.ls, e.l);
    const grade = blendGrade(w);
    post.update({ ...RENDER, lite, dof: false }, { grade });
    post.render();
  }

  return {
    scene, camera, post, gen, worlds, lens, cubes, photons, streams, motes,
    get stage() { return { group: worlds.A.group }; },
    get R() { return R; }, get path() { return path; }, get T() { return T; },
    setRecipe, renderAt,
    // captures pendant les n prochains rendus (Infinity : jusqu'au prochain appel)
    recapture: (n = 2) => { state.capturing = n; },
    envs: () => [worlds.A.skyTex, worlds.B.skyTex],
    syncEnv: () => {},
    isReady: () => state.ready,
    progress: () => (state.total ? 1 - state.pending / state.total : 0),
    duration: () => R.loop.duration,
    warmPhases: () => [0, path?.crossU[0] ?? 0.25, 0.5, path?.crossU[1] ?? 0.75],
    applyRender: () => {},
  };
}
