// La bouche du trou de ver, sur l'image : chaque pixel dont le rayon entre dans
// la sphère de rayon Rs suit sa géodésique (tables de gen/wormhole.js) et
// ressort, d'un côté ou de l'autre, en un point et dans une direction connus ;
// sa couleur est alors celle que voit ce rayon dans le monde de sortie,
// cherchée dans la capture cubique de ce monde (couleur et distance, prises du
// centre de la bouche) par une marche qui corrige la parallaxe.
//
// Deux modes :
//   dehors — la caméra est dans un monde ; seuls les pixels dont le rayon
//            touche la sphère (et que rien ne cache) sont remplacés ;
//   dedans — la caméra est dans le col (|ℓ| < ℓs) : tous les pixels suivent
//            leur géodésique depuis la caméra (ligne de table interpolée).
//
// Coordonnées « partagées » (gen/wormhole.js) : côté A, le repère local de la
// bouche ; côté B, son image par M = diag(1, 1, −1). Les deux mondes ont leur
// origine au pied de leur bouche et des axes alignés : local = monde − centre.
import * as THREE from 'three/webgpu';
import {
  Fn, If, uniform, texture, cubeTexture, vec2, vec3, vec4, float, int, ivec2, normalize, dot, cross, sqrt, max, min, abs,
  clamp, log, exp, cos, sin, length, select, mix, screenUV, textureLoad, fwidth, log2, Loop, perspectiveDepthToViewZ, smoothstep,
} from 'three/tsl';
import { WMAX, KREF } from '../gen/wormhole.js';
import { asTexture } from '../../../shared/render/rtt.js';

const M3 = (v) => vec3(v.x, v.y, v.z.negate()); // (l'identification M)

export function createLens() {
  const U = {
    mode: uniform(0), side: uniform(1),
    camPos: uniform(new THREE.Vector3()), camWorld: uniform(new THREE.Matrix4()), projInv: uniform(new THREE.Matrix4()),
    viewProj: uniform(new THREE.Matrix4()), view: uniform(new THREE.Matrix4()),
    near: uniform(0.1), far: uniform(9000),
    // dans le col
    lc: uniform(0), s0: uniform(1), nC: uniform(new THREE.Vector3(0, 0, 1)), basis: uniform(new THREE.Matrix3()), rc: uniform(1), rowF: uniform(0),
    // forme du col
    rho: uniform(1), Rs: uniform(1.4), rows: uniform(48), N: uniform(1024),
    // centres des bouches (monde de chaque côté)
    cA: uniform(new THREE.Vector3()), cB: uniform(new THREE.Vector3()),
    cubeRes: uniform(1024), debug: uniform(0),
    // fenêtre : l'autre monde rendu à chaque image, quand la bouche remplit l'écran
    winOn: uniform(0), winMix: uniform(1), winSide: uniform(1), winViewProj: uniform(new THREE.Matrix4()),
    // lueur : la lumière de l'autre monde diffusée par l'air autour de la bouche
    glowA: uniform(new THREE.Vector3()), glowB: uniform(new THREE.Vector3()),
  };
  const win = texture(null);
  const tables = texture(null);
  const colA = cubeTexture(null), colB = cubeTexture(null), distA = cubeTexture(null), distB = cubeTexture(null);

  // Δφ dans la table : canal ch (0 traverse, 1 rebrousse, 2 s'éloigne), ligne
  // fractionnaire rowF, paramètre b ; interpolation bilinéaire à la main
  // (texture float32 non filtrable)
  const dphi = (b, ch, rowF, rc = U.rc) => {
    const rho = U.rho;
    const c0 = log(max(float(1e-30), float(1).sub(b.div(rho)))).negate().div(WMAX);
    const Lr = log(max(float(1e-30), b.sub(rho).div(max(float(1e-30), rc.sub(rho))))).negate();
    const c1 = sqrt(max(float(0), Lr.div(Lr.add(KREF))));
    const c2 = b.div(rc).clamp(0, 1).asin().div(Math.PI / 2);
    const c = select(ch.equal(int(0)), c0, select(ch.equal(int(1)), c1, c2)).clamp(0, 1);
    const x = c.mul(U.N.sub(1)), j0 = min(x.floor(), U.N.sub(2)), tx = x.sub(j0);
    const i0 = min(rowF.floor(), U.rows.sub(2)), ty = rowF.sub(i0);
    const at = (i, j) => {
      const v = tables.load(ivec2(int(j), int(i)));
      return select(ch.equal(int(0)), v.x, select(ch.equal(int(1)), v.y, v.z));
    };
    const a = mix(at(i0, j0), at(i0, j0.add(1)), tx), bb = mix(at(i0.add(1), j0), at(i0.add(1), j0.add(1)), tx);
    return mix(a, bb, ty);
  };

  // Sortie d'un rayon en coordonnées partagées : départ au point n·r (n
  // unitaire), direction d ; renvoie (point de sortie sur la sphère Rs,
  // direction de sortie, côté de sortie) — côté de départ s0.
  const exitRay = (n, d, s0, rowF, rc = U.rc) => {
    const dr = dot(d, n);
    const tv = d.sub(n.mul(dr));
    const st = length(tv);
    const e2 = select(st.greaterThan(1e-7), tv.div(max(st, 1e-7)), normalize(cross(n, vec3(0, 1, 0.31))));
    const b = rc.mul(st.min(1));
    const inward = dr.lessThan(0);
    const ch = select(inward, select(b.lessThan(U.rho), int(0), int(1)), int(2));
    const ph = dphi(b, ch, rowF, rc);
    const through = inward.and(b.lessThan(U.rho));
    const side = select(through, s0.negate(), s0);
    const q = n.mul(cos(ph)).add(e2.mul(sin(ph)));
    const tq = n.mul(sin(ph).negate()).add(e2.mul(cos(ph)));
    const sa = b.div(U.Rs), ca = sqrt(max(float(0), float(1).sub(sa.mul(sa))));
    return { pos: q.mul(U.Rs), dir: q.mul(ca).add(tq.mul(sa)), side };
  };

  // Ce que voit un rayon (origine o, direction d, coordonnées locales du
  // monde de sortie) dans la capture cubique de ce monde : marche le long du
  // rayon, la distance stockée dans le cube dit quand on passe derrière une
  // surface ; puis la couleur du cube à cet endroit.
  const marchCube = (col, dist) => Fn(([o, d, lod]) => {
    const t = float(0.02).toVar(), tPrev = float(0).toVar(), hit = int(0).toVar();
    Loop({ start: 0, end: 22, name: 'k' }, () => {
      If(hit.equal(int(0)), () => {
        const p = o.add(d.mul(t));
        const D = dist.sample(p).level(0).x;
        If(length(p).greaterThan(D), () => { hit.assign(int(1)); }).Else(() => { tPrev.assign(t); t.assign(t.mul(1.9).add(0.04)); });
      });
    });
    // affinage par dichotomie entre tPrev et t
    const lo = tPrev.toVar(), hi = t.toVar();
    If(hit.equal(int(1)), () => {
      Loop({ start: 0, end: 14, name: 'r' }, () => {
        const m = lo.add(hi).mul(0.5);
        const p = o.add(d.mul(m));
        If(length(p).greaterThan(dist.sample(p).level(0).x), () => { hi.assign(m); }).Else(() => { lo.assign(m); });
      });
    });
    const tEnd = select(hit.equal(int(1)), hi, float(1e4));
    const pEnd = select(hit.equal(int(1)), o.add(d.mul(hi)), d.mul(1e4));
    return vec4(col.sample(pEnd).level(lod).rgb, tEnd);
  });
  const lookA = marchCube(colA, distA), lookB = marchCube(colB, distB);

  // La couleur d'un rayon qui sort par le côté `side` (point et direction en
  // coordonnées partagées, relatifs au centre de la bouche)
  const sample = Fn(([pos, dir, side, lod]) => {
    const out = vec4(0).toVar();
    If(side.greaterThan(0), () => { out.assign(lookA(pos, dir, lod)); }).Else(() => { out.assign(lookB(M3(pos), M3(dir), lod)); });
    return out;
  });

  // le nœud de la chaîne d'image
  function node(colorIn, { depth }) {
    const src = asTexture(colorIn); // (relue ailleurs qu'au pixel : reprojection)
    return Fn(() => {
      const uvv = screenUV;
      const res = src.sample(uvv).toVar();
      const ndc = vec4(uvv.x.mul(2).sub(1), float(1).sub(uvv.y.mul(2)), 1, 1);
      const vv = U.projInv.mul(ndc);
      const dirV = normalize(vv.xyz.div(vv.w));
      const inside = U.mode.greaterThan(0.5);
      // ── dehors : rayon du monde courant vers la sphère ──
      const D = normalize(U.camWorld.mul(vec4(dirV, 0)).xyz);
      const C = select(U.side.greaterThan(0), U.cA, U.cB);
      const oL = U.camPos.sub(C), oS = select(U.side.greaterThan(0), oL, M3(oL)), dS = select(U.side.greaterThan(0), D, M3(D));
      const bq = dot(oS, dS), cq = dot(oS, oS).sub(U.Rs.mul(U.Rs));
      const disc = bq.mul(bq).sub(cq);
      const tIn = bq.negate().sub(sqrt(max(disc, 0)));
      const hitOut = disc.greaterThan(0).and(tIn.greaterThan(0));
      const P = oS.add(dS.mul(max(tIn, 0)));
      const nOut = normalize(P);
      // ── dedans : la caméra en (ℓc, nC), direction dans la base partagée ──
      const dIn = normalize(U.basis.mul(dirV));
      // un seul calcul de sortie pour les deux cas (sans branche : les
      // dérivées écran du niveau de détail restent définies)
      const n = select(inside, U.nC, nOut), d = select(inside, dIn, dS);
      const s0 = select(inside, U.s0, U.side);
      const rowF = select(inside, U.rowF, float(0));
      // (dehors, le départ est sur la sphère : rc = Rs)
      const E = exitRay(n, d, s0, rowF, select(inside, U.rc, U.Rs));
      // niveau de détail du cube : variation de la direction de sortie d'un pixel à l'autre
      const fw = length(fwidth(E.dir)).max(1e-6);
      const lod = log2(fw.mul(U.cubeRes).mul(0.6)).clamp(0, 8);
      // ce qui est devant la bouche (dehors) : la profondeur tramée
      const zr = perspectiveDepthToViewZ(depth.sample(uvv).x, U.near, U.far).negate().div(dirV.z.negate().max(1e-4));
      const visible = inside.or(hitOut.and(zr.greaterThan(tIn)));
      If(visible, () => {
        const c = sample(E.pos, E.dir, E.side, lod).toVar();
        // la fenêtre : le point touché (distance donnée par le cube), vu par
        // la caméra de la fenêtre ; image nette, grains et ombres à jour
        If(U.winOn.greaterThan(0.5).and(E.side.equal(U.winSide)), () => {
          const Hs = E.pos.add(E.dir.mul(c.w.min(6000)));
          const Hw = select(E.side.greaterThan(0), Hs, M3(Hs)).add(select(E.side.greaterThan(0), U.cA, U.cB));
          const cl = U.winViewProj.mul(vec4(Hw, 1));
          const uw = vec2(cl.x.div(cl.w).mul(0.5).add(0.5), float(0.5).sub(cl.y.div(cl.w).mul(0.5)));
          const inW = uw.x.greaterThan(0.001).and(uw.x.lessThan(0.999)).and(uw.y.greaterThan(0.001)).and(uw.y.lessThan(0.999)).and(cl.w.greaterThan(0));
          // (fondu enchaîné cube → fenêtre pendant que la bouche grandit : rien
          // n'apparaît d'un coup, ni particules ni paillettes nettes)
          If(inW, () => { c.assign(vec4(mix(c.rgb, win.sample(uw).rgb, U.winMix), c.w)); });
        });
        // Un rayon qui ressort dans le monde courant (dehors) touche un point
        // que la caméra voit peut-être directement : on reprend alors le
        // pixel de l'image tramée (même ombre, même occlusion, même
        // anticrénelage que le reste). Au bord de la bouche, où la déviation
        // s'annule, c'est le pixel lui-même : aucun cercle ne se voit.
        If(inside.not().and(E.side.equal(s0)), () => {
          const pL = E.pos.add(E.dir.mul(c.w));
          const pW = select(U.side.greaterThan(0), pL, M3(pL)).add(C);
          const clip = U.viewProj.mul(vec4(pW, 1));
          const uv2 = vec2(clip.x.div(clip.w).mul(0.5).add(0.5), float(0.5).sub(clip.y.div(clip.w).mul(0.5)));
          const onScreen = uv2.x.greaterThan(0.002).and(uv2.x.lessThan(0.998)).and(uv2.y.greaterThan(0.002)).and(uv2.y.lessThan(0.998)).and(clip.w.greaterThan(0));
          // le point tramé à uv2 (reconstruit depuis la profondeur) doit être
          // sur le rayon de sortie, à 0,7° près : un critère d’angle, qui
          // tient sur un sol vu en rasant, où la distance le long du rayon
          // varie très vite avec la direction
          const v2 = U.projInv.mul(vec4(uv2.x.mul(2).sub(1), float(1).sub(uv2.y.mul(2)), 1, 1));
          const dV2 = normalize(v2.xyz.div(v2.w));
          const zd = perspectiveDepthToViewZ(depth.sample(uv2).x, U.near, U.far).negate();
          const pR = U.camWorld.mul(vec4(dV2.mul(zd.div(dV2.z.negate().max(1e-4))), 1)).xyz;
          const Q = select(U.side.greaterThan(0), E.pos, M3(E.pos)).add(C), dW = select(U.side.greaterThan(0), E.dir, M3(E.dir));
          const rel = pR.sub(Q);
          const along = dot(rel, dW);
          const perp = length(rel.sub(dW.mul(along)));
          const sky = c.w.greaterThan(5000).and(zd.greaterThan(5000));
          const same = along.greaterThan(0).and(perp.lessThan(along.mul(0.012).add(0.03))).or(sky);
          If(onScreen.and(same), () => { c.assign(vec4(select(U.debug.greaterThan(1.5), vec3(0, 1, 0), src.sample(uv2).rgb), c.w)); })
            .Else(() => { If(U.debug.greaterThan(1.5), () => { c.assign(vec4(select(onScreen, vec3(1, 0, 0), vec3(1, 0, 1)), c.w)); }); });
        });
        res.assign(vec4(select(U.debug.greaterThan(0.5).and(U.debug.lessThan(1.5)), select(E.side.greaterThan(0), vec3(0.2, 0.4, 1), vec3(1, 0.5, 0.1)), c.rgb), 1));
      });
      // La lueur autour de la bouche (dehors) : la lumière qui en sort est
      // diffusée par l'air froid ou poussiéreux ; elle décroît avec la
      // distance du rayon de vue au bord de la sphère, devant ce qui la cache.
      If(inside.not(), () => {
        const toC = C.sub(U.camPos);
        const tc = dot(toC, D);
        const dPerp = length(toC.sub(D.mul(tc)));
        const g = select(U.side.greaterThan(0), U.glowA, U.glowB);
        const k = exp(dPerp.sub(U.Rs).max(0).div(U.Rs.mul(0.3)).negate()).mul(smoothstep(U.Rs.mul(0.6), U.Rs.mul(1.02), dPerp).mul(0.75).add(0.25));
        const front = tc.greaterThan(0).and(zr.greaterThan(tc.sub(U.Rs)));
        If(front, () => { res.assign(vec4(res.rgb.add(g.mul(k)), 1)); });
      });
      return res;
    })();
  }

  // Reflet de la bouche dans un miroir (l'eau du salar) : le rayon réfléchi
  // part du point pW (monde du côté side) dans la direction dW ; s'il entre
  // dans la sphère, il suit sa géodésique comme un rayon de la caméra.
  // Renvoie (couleur, touché).
  const mirror = Fn(([pW, dW, side]) => {
    const out = vec4(0).toVar();
    const C = select(side.greaterThan(0), U.cA, U.cB);
    const oL = pW.sub(C), oS = select(side.greaterThan(0), oL, M3(oL)), dS = select(side.greaterThan(0), dW, M3(dW));
    const bq = dot(oS, dS), cq = dot(oS, oS).sub(U.Rs.mul(U.Rs));
    const disc = bq.mul(bq).sub(cq);
    const t = bq.negate().sub(sqrt(max(disc, 0)));
    If(disc.greaterThan(0).and(t.greaterThan(0)), () => {
      const E = exitRay(normalize(oS.add(dS.mul(t))), dS, side, float(0), U.Rs);
      out.assign(vec4(sample(E.pos, E.dir, E.side, float(1.5)).rgb, 1));
    });
    return out;
  });

  return { U, tables, colA, colB, distA, distB, node, exitRay, M3, win, mirror };
}
