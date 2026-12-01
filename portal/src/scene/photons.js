// La lumière qui passe par la bouche, posée sur le sol : des photons partis
// du soleil (ou de la lune) d'un monde, en un faisceau parallèle qui couvre
// la bouche, suivent leur géodésique dans le col (les mêmes fonctions que
// l'image : scene/lens.js) et tombent sur le sol du monde où ils ressortent.
// Chaque photon dépose son flux dans une carte d'éclairement (une cible
// RGBA16F vue de dessus, 32 m de côté autour de la bouche), par addition.
// C'est la méthode des cartes de photons de Jensen (1996), réduite à ses
// caustiques : le faisceau qui traverse fait une tache du jour de l'autre
// monde ; celui qui est dévié sans traverser fait un anneau de lumière
// autour de l'ombre de la bouche. Le décor est immobile : une passe au
// chargement suffit.
import * as THREE from 'three/webgpu';
import { Fn, uniform, vec2, vec3, vec4, float, int, vertexIndex, hash, normalize, cross, dot, sqrt, max, min, select, texture, If, Loop, uv, cos, sin, length } from 'three/tsl';

export const LIGHTMAP = { size: 32, res: 384 };
// cos θ uniforme entre cos α et 1 (angle solide uniforme sur la calotte)
const mix1 = (cosA, b) => cosA.add(float(1).sub(cosA).mul(b));

export function createPhotons(renderer, lens, { lite = false } = {}) {
  const n = lite ? 512 : 1024; // (n × n photons par source)
  const U = {
    srcSide: uniform(1), dstSide: uniform(1),
    sun: uniform(new THREE.Vector3(0, 1, 0)), flux: uniform(new THREE.Vector3(1, 1, 1)),
    cSrc: uniform(new THREE.Vector3()), cDst: uniform(new THREE.Vector3()), yG: uniform(0),
  };
  const nearH = texture(null); // (relief proche du monde d'arrivée : hauteur dans .x)
  const nearSize = uniform(64);
  const M3 = lens.M3;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * n * 3), 3));
  const mat = new THREE.PointsNodeMaterial({ transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false });
  mat.toneMapped = false;
  const Rs = lens.U.Rs;
  const land = Fn(() => {
    const i = vertexIndex;
    const ix = i.mod(n).toFloat(), iy = i.div(n).toFloat();
    // grille tramée sur le carré [−1, 1]² (un photon par cellule, à une
    // position tirée dans la cellule) ; hors du disque, rien
    const u = ix.add(hash(i.toFloat().mul(1.3))).div(n).mul(2).sub(1);
    const v = iy.add(hash(i.toFloat().mul(2.7).add(5.1))).div(n).mul(2).sub(1);
    const out = vec4(0, -1e4, 0, 0).toVar();
    If(u.mul(u).add(v.mul(v)).lessThan(1), () => {
      const s = normalize(U.sun);
      const e1 = normalize(cross(s, vec3(0.13, 0.08, 1)));
      const e2 = cross(s, e1);
      const oL = s.mul(Rs.add(0.5)).add(e1.mul(u.mul(Rs))).add(e2.mul(v.mul(Rs)));
      const dL = s.negate();
      const oS = select(U.srcSide.greaterThan(0), oL, M3(oL)), dS = select(U.srcSide.greaterThan(0), dL, M3(dL));
      // entrée dans la sphère
      const bq = dot(oS, dS), cq = dot(oS, oS).sub(Rs.mul(Rs));
      const t = bq.negate().sub(sqrt(max(bq.mul(bq).sub(cq), 0)));
      const P = oS.add(dS.mul(t));
      const E = lens.exitRay(normalize(P), dS, U.srcSide, float(0), Rs);
      If(E.side.equal(U.dstSide), () => {
        const pos = select(U.dstSide.greaterThan(0), E.pos, M3(E.pos)).add(U.cDst);
        const dir = select(U.dstSide.greaterThan(0), E.dir, M3(E.dir));
        If(dir.y.lessThan(-0.02), () => {
          // sol : plan au pied de la bouche, puis deux corrections par le relief
          const tt = U.yG.sub(pos.y).div(dir.y).toVar();
          for (let k = 0; k < 2; k++) {
            const q = pos.add(dir.mul(tt));
            const h = nearH.sample(vec2(q.x, q.z).div(nearSize).add(0.5)).level(0).x;
            tt.assign(h.sub(pos.y).div(dir.y));
          }
          out.assign(vec4(pos.add(dir.mul(tt)), 1));
        });
      });
    });
    return out;
  })();
  mat.positionNode = land.xyz;
  // flux par photon / aire d'un texel : un éclairement horizontal
  const cellA = (2 / n) * (2 / n), texA = (LIGHTMAP.size / LIGHTMAP.res) ** 2;
  mat.colorNode = vec4(U.flux.mul(Rs.mul(Rs).mul(cellA / texA)).mul(land.w), 1);
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(points);
  const cam = new THREE.OrthographicCamera(-LIGHTMAP.size / 2, LIGHTMAP.size / 2, LIGHTMAP.size / 2, -LIGHTMAP.size / 2, 0.1, 400);
  cam.position.set(0, 200, 0); cam.up.set(0, 0, -1); cam.lookAt(0, 0, 0);
  // (vue de dessus : x à droite, z vers le bas de l'image ; l'UV de lecture
  // est (x, z)/size + 0,5, la ligne 0 en haut — voir world.js)
  const targets = {
    A: new THREE.RenderTarget(LIGHTMAP.res, LIGHTMAP.res, { type: THREE.HalfFloatType }),
    B: new THREE.RenderTarget(LIGHTMAP.res, LIGHTMAP.res, { type: THREE.HalfFloatType }),
  };
  for (const t of Object.values(targets)) t.texture.minFilter = t.texture.magFilter = THREE.LinearFilter;

  // ── Le ciel de l'autre monde, versé par la bouche ──
  // Pour chaque texel du sol (normale verticale), on rassemble la lumière qui
  // arrive de la calotte que la bouche occupe dans son ciel : 8 × 8 directions
  // réparties uniformément en angle solide, chacune suivie dans le col ; seules
  // celles qui ressortent de l'autre côté comptent (celles qui reviennent
  // rendent à peu près le ciel d'ici qu'elles cachent, déjà compté). Le
  // soleil est laissé aux photons (luminance plafonnée).
  const G = { cDst: U.cDst, dstSide: U.dstSide, yG: U.yG };
  const gMat = new THREE.MeshBasicNodeMaterial({ transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false });
  gMat.toneMapped = false;
  gMat.outputNode = Fn(() => {
    const t = uv();
    // (texel → sol : même convention que la lecture, world.js)
    const x = t.x.sub(0.5).mul(LIGHTMAP.size), z = float(0.5).sub(t.y).mul(LIGHTMAP.size);
    const h = nearH.sample(vec2(x, z).div(nearSize).add(0.5)).level(0).x;
    const P = vec3(x, h.add(0.02), z);
    const toC = G.cDst.sub(P), dC = length(toC);
    const axis = toC.div(dC);
    const cosA = sqrt(max(float(1).sub(Rs.mul(Rs).div(dC.mul(dC))), 0));
    const e1 = normalize(cross(axis, vec3(0.31, 0.12, 0.94))), e2 = cross(axis, e1);
    const acc = vec3(0).toVar();
    Loop({ start: 0, end: 64, name: 'g' }, ({ g }) => {
      const fi = g.toFloat();
      const a = fi.mod(8).add(0.5).div(8), b = fi.div(8).floor().add(0.5).div(8);
      const ct = mix1(cosA, b), st = sqrt(max(float(1).sub(ct.mul(ct)), 0)), ph = a.mul(Math.PI * 2);
      const d = axis.mul(ct).add(e1.mul(st.mul(cos(ph)))).add(e2.mul(st.mul(sin(ph))));
      const cosN = d.y.max(0);
      const oL = P.sub(G.cDst);
      const oS = select(G.dstSide.greaterThan(0), oL, M3(oL)), dS = select(G.dstSide.greaterThan(0), d, M3(d));
      const bq = dot(oS, dS), cq = dot(oS, oS).sub(Rs.mul(Rs));
      const tt = bq.negate().sub(sqrt(max(bq.mul(bq).sub(cq), 0)));
      const E = lens.exitRay(normalize(oS.add(dS.mul(tt))), dS, G.dstSide, float(0), Rs);
      If(E.side.notEqual(G.dstSide).and(cosN.greaterThan(0)), () => {
        // côté sortie : l'autre monde (cube, niveau flou)
        const dirO = select(E.side.greaterThan(0), E.dir, M3(E.dir));
        const L = select(E.side.greaterThan(0), lens.colA.sample(dirO).level(3).rgb, lens.colB.sample(dirO).level(3).rgb);
        acc.addAssign(min(L, vec3(6)).mul(cosN));
      });
    });
    const dOmega = float(Math.PI * 2).mul(float(1).sub(cosA)).div(64);
    return vec4(acc.mul(dOmega), 1);
  })();
  const gQuad = new THREE.QuadMesh(gMat);

  // worlds : { A, B } → { sun (direction), flux (couleur × éclairement), c (centre de la bouche), h0, near (texture) }
  function bake(worlds, gather = true) {
    const tm = renderer.toneMapping, cs = renderer.outputColorSpace, cc = renderer.getClearColor(new THREE.Color()), ca = renderer.getClearAlpha();
    renderer.toneMapping = THREE.NoToneMapping; renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.setClearColor(0x000000, 0);
    const ac = renderer.autoClear;
    renderer.autoClear = false; // (les deux sources s'additionnent dans la même carte)
    for (const dst of ['A', 'B']) {
      renderer.setRenderTarget(targets[dst]);
      renderer.clear();
      U.dstSide.value = dst === 'A' ? 1 : -1;
      U.cDst.value.copy(worlds[dst].c); U.yG.value = worlds[dst].h0;
      nearH.value = worlds[dst].near;
      for (const src of ['A', 'B']) {
        U.srcSide.value = src === 'A' ? 1 : -1;
        U.sun.value.copy(worlds[src].sun);
        U.flux.value.copy(worlds[src].flux);
        U.cSrc.value.copy(worlds[src].c);
        renderer.render(scene, cam);
      }
      if (gather) gQuad.render(renderer);
    }
    renderer.setRenderTarget(null);
    renderer.autoClear = ac;
    renderer.toneMapping = tm; renderer.outputColorSpace = cs; renderer.setClearColor(cc, ca);
  }
  return { bake, targets, U };
}
