// (Variante locale de shared/render/post.js pour Portal : une option de plus,
// `lens`, appliquée après l'anticrénelage temporel et le flou d'obturateur, sur
// l'image résolue : la bouche du trou de ver n'est pas une surface tramée, sa
// couleur ne doit ni être reprojetée par le TRAA ni floutée par des vitesses
// qui ne sont pas les siennes. Le reste est identique à la chaîne commune.)
//
// Chaîne de rendu : pré-passe (profondeur, normales) et occlusion ambiante
// (GTAO, appliquée à l'éclairage indirect pendant la passe de scène), passe de
// scène (MRT : couleur HDR, vitesses, réflectance), lumière indirecte en espace
// écran (cfg.gi, facultative), réflexions en espace écran (SSR), anticrénelage temporel, flou de mouvement, profondeur de champ,
// bloom, traînées anamorphiques, halation, poussière sur la lentille,
// étalonnage (balance, contraste, saturation, vignettage), tone mapping,
// aberration chromatique, anticrénelage d'image (SMAA, FXAA), grain.
//
// Version mobile (cfg.lite) : une seule passe de scène, une seule cible (ni
// pré-passe, ni normales, ni vitesses, ni réflectance), bloom en quart de
// résolution, pas de traînées, de poussière sur la lentille ni d'aberration
// chromatique ; l'étalonnage, la halation et le grain tiennent dans la passe
// finale. (L'occlusion ambiante est imitée dans les matériaux, voir
// materials.js ; les réflexions en espace écran cèdent la place à
// l'environnement.)
//
// Les réglages continus sont des uniformes ; seules les options qui changent
// la structure (activer un effet, changer d'anticrénelage) reconstruisent la
// chaîne.
import * as THREE from 'three/webgpu';
import {
  pass, mrt, output, normalView, velocity, uniform, vec2, vec3, vec4, float,
  dot, mix, max, smoothstep, length, select, screenUV, screenCoordinate, hash, uint, time, fract, renderOutput, pow, uv, floor, mx_cell_noise_float, screenSize,
  roughness, specularColorBlended, positionViewDirection, builtinAOContext, diffuseColor,
} from 'three/tsl';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { ssgi } from 'three/addons/tsl/display/SSGINode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { smaa } from 'three/addons/tsl/display/SMAANode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { chromaticAberration } from 'three/addons/tsl/display/ChromaticAberrationNode.js';
import { gaussianBlur } from 'three/addons/tsl/display/GaussianBlurNode.js';
import { asTexture } from '../../../shared/render/rtt.js';

const LUMA = vec3(0.2126, 0.7152, 0.0722);

// (entrées des effets : voir rtt.js)

export const TONE_MAPPINGS = { agx: THREE.AgXToneMapping, aces: THREE.ACESFilmicToneMapping, neutral: THREE.NeutralToneMapping };

// Poussière sur la lentille : des taches rondes et douces, de tailles et
// d'intensités variées, à deux échelles (proportions de l'écran conservées)
function lensDirt() {
  const a = screenSize.x.div(screenSize.y);
  const p = vec2(screenUV.x.mul(a), screenUV.y);
  let d = float(0);
  for (const [scale, w] of [[6, 0.7], [15, 0.45], [33, 0.3]]) {
    const q = p.mul(scale), cell = floor(q), f = fract(q);
    const h = mx_cell_noise_float(cell), h2 = mx_cell_noise_float(cell.add(17.3)), h3 = mx_cell_noise_float(cell.add(41.9));
    const c = vec2(h.mul(0.6).add(0.2), h2.mul(0.6).add(0.2));
    const r = h3.mul(0.3).add(0.12);
    d = d.add(smoothstep(r, r.mul(0.3), length(f.sub(c))).mul(step05(h3)).mul(h.mul(0.6).add(0.4)).mul(w));
  }
  return d;
}
const step05 = (x) => smoothstep(0.45, 0.55, x);

// Options (toutes absentes par défaut : le rendu des projets qui ne les
// demandent pas ne change pas) :
//   haze(depth, lite) → nœud de couleur ajouté à l'image avant l'anticrénelage
//     temporel (brume éclairée propre au projet : les faisceaux de Cocoon) ;
//   aoSamples : nombre d'échantillons du GTAO (8 suffisent sous le TRAA).
// Réglages lus dans cfg : msaa (2 ou 4 : MSAA sur la passe de scène ; absent
// ou 0 : aucun). post.cut() : la prochaine image est un raccord de plan.
export function createPost(renderer, scene, camera, { haze = null, aoSamples = 0, overlay = null, prePassScale = 1, lens = null } = {}) {
  const pipeline = new THREE.RenderPipeline(renderer);
  pipeline.outputColorTransform = false; // (tone mapping dans la chaîne, avant l'anticrénelage)
  const U = {
    aoStrength: uniform(0.8), ssrMix: uniform(1),
    blur: uniform(0.6), focus: uniform(4), focusRange: uniform(2), bokeh: uniform(2),
    exposure: uniform(1), contrast: uniform(1), saturation: uniform(1), warmth: uniform(0), vignette: uniform(0.35),
    // virage de l'humeur : teinte des ombres et des hautes lumières (voir recipe.js, grade)
    shadowTint: uniform(new THREE.Color(1, 1, 1)), highTint: uniform(new THREE.Color(1, 1, 1)),
    ca: uniform(0.2), grain: uniform(0.04), hiCap: uniform(3),
    streaks: uniform(0.3), streakLen: uniform(6), halation: uniform(0.3), dirt: uniform(0.4),
    cut: uniform(0), // (1 pendant l'image d'un raccord : vitesses nulles)
    gi: uniform(1), // (lumière indirecte en espace écran, cfg.gi)
  };
  let nodes = {};
  let key = '';

  function build(cfg) {
    const k = [!!lens, cfg.toneMapping, cfg.aa, cfg.bloom, cfg.ao, cfg.ssr, cfg.ssrRes, cfg.dof, cfg.motionBlur > 0, cfg.ca > 0, cfg.streaks > 0, cfg.dirt > 0, !!cfg.lite, !!haze, cfg.msaa | 0, !!cfg.gi, cfg.giDebug | 0].join();
    if (k === key) return;
    key = k;
    for (const n of Object.values(nodes)) n?.dispose?.();
    nodes = {};

    const useTraa = cfg.aa === 'traa', needVel = useTraa || cfg.motionBlur > 0;
    // MSAA sur la passe de scène : les arêtes et les fils fins sont lissés dans
    // chaque image, même quand l'anticrénelage temporel rejette son historique

    // Occlusion ambiante : elle n'assombrit que l'éclairage indirect (studio,
    // ambiance), jamais la lumière directe ni les reflets. Elle doit donc être
    // connue pendant la passe de scène : une pré-passe de profondeur et de
    // normales la calcule, et la passe de scène la lit dans ses matériaux.
    // (La pré-passe n'évalue pas l'éclairage : son seul rendu est la normale.)
    let normals = null, prePass = null;
    const msaa = cfg.msaa > 1;
    if (cfg.ao || msaa) {
      prePass = pass(scene, camera);
      prePass.transparent = false;
      prePass.setMRT(mrt({ output: normalView })); // (cible en demi-flottants : pas d'encodage)
      // (prePassScale : pré-passe à résolution réduite — l'occlusion est
      // calculée à demi-résolution, une pré-passe pleine refait toute la scène
      // pour rien ; pas avec le MSAA, dont elle porte la profondeur)
      if (prePassScale !== 1 && !msaa) prePass.setResolutionScale(prePassScale);
      nodes.prePass = prePass;
      normals = prePass.getTextureNode('output');
    }
    // MSAA sur la passe de scène : les arêtes et les fils fins sont lissés dans
    // chaque image, même quand l'anticrénelage temporel rejette son historique
    const scenePass = pass(scene, camera, msaa ? { samples: cfg.msaa } : {});
    nodes.scenePass = scenePass;
    if (cfg.ao) {
      const aoPass = ao(prePass.getTextureNode('depth'), normals, camera);
      aoPass.resolutionScale = 0.5;
      aoPass.radius.value = 0.35;
      aoPass.thickness.value = 0.6;
      aoPass.useTemporalFiltering = useTraa;
      if (aoSamples && aoPass.samples) aoPass.samples.value = aoSamples;
      nodes.ao = aoPass;
      scenePass.contextNode = builtinAOContext(mix(float(1), aoPass.getTextureNode().sample(screenUV).r, U.aoStrength));
    }

    const outs = { output };
    if (cfg.ssr && !normals) outs.normal = normalView;
    if (needVel) outs.velocity = velocity;
    // pour les réflexions en espace écran : la réflectance (Fresnel de Schlick
    // à partir de F0 — couleur de base d'un métal, ~4 % d'un diélectrique) et
    // la rugosité, dans une seule cible 8 bits (WebGPU limite à 32 octets par
    // pixel le total des cibles, et une cible 8 bits en compte 8)
    if (cfg.ssr) {
      const f0 = specularColorBlended, k = float(1).sub(normalView.dot(positionViewDirection).abs().clamp(0, 1)).pow(5);
      outs.refl = vec4(f0.add(vec3(1).sub(f0).mul(k)), roughness);
    }
    // lumière indirecte en espace écran (cfg.gi, facultatif) : elle a besoin de
    // la couleur diffuse des surfaces, qui teinte ce qu'elles reçoivent
    const useGi = !!cfg.gi && !cfg.lite && !!normals && !msaa;
    if (useGi) outs.diffuse = diffuseColor;
    scenePass.setMRT(mrt(outs));
    // (vitesses : seules x et y sont lues, par l'anticrénelage temporel et le flou de mouvement)
    if (outs.velocity) scenePass.getTexture('velocity').format = THREE.RGFormat;
    if (outs.refl) scenePass.getTexture('refl').type = THREE.UnsignedByteType;
    if (outs.diffuse) scenePass.getTexture('diffuse').type = THREE.UnsignedByteType;
    normals ??= outs.normal ? scenePass.getTextureNode('normal') : null;
    // (avec le MSAA, la profondeur de la passe de scène est multi-échantillonnée :
    // ni le TRAA, ni la brume, ni la SSR, ni le flou ne peuvent la lire ; ils
    // lisent celle de la pré-passe, qui a la même géométrie)
    const depth = msaa ? prePass.getTextureNode('depth') : scenePass.getTextureNode('depth');
    const base = scenePass.getTextureNode('output');

    // Flou d'obturateur centré, sur une texture. Il vient après l'anticrénelage
    // temporel : celui-ci reprojette alors une image nette, sans traînées
    // fantômes sur les barres fines.
    // (vitesse lue sous garde : NaN ou démesurée → nulle ; NDC → UV)
    const vel = needVel ? (() => { const v = scenePass.getTextureNode('velocity').xy.mul(vec2(0.5, -0.5)); return select(length(v).lessThan(0.25).and(U.cut.lessThan(0.5)), v, vec2(0)); })() : null;
    const blur = (tex) => {
      if (!(cfg.motionBlur > 0)) return tex;
      const v = vel.mul(U.blur), n = 10;
      let acc = tex.sample(uv());
      for (let i = 1; i < n; i++) acc = acc.add(tex.sample(uv().add(v.mul(i / (n - 1) - 0.5))));
      return acc.div(n);
    };

    // (sans anticrénelage temporel, le flou porte sur la passe de scène)
    let color = useTraa ? base : blur(base);
    // brume éclairée propre au projet, avant l'anticrénelage temporel qui lisse
    // son tramage
    if (haze) color = vec4(color.rgb.add(haze(depth, !!cfg.lite)), color.a);
    if (useGi) {
      // Un rebond de lumière entre ce qu'on voit : une surface colorée et
      // éclairée teinte ses voisines (le sol sous un objet, le creux d'un pli).
      // Le bruit de l'échantillonnage est lissé par l'anticrénelage temporel.
      const g = ssgi(base, depth, normals, camera);
      g.sliceCount.value = cfg.giSlices ?? 2; g.stepCount.value = cfg.giSteps ?? 8;
      g.radius.value = cfg.giRadius ?? 8; g.giIntensity.value = 10; g.aoIntensity.value = 1;
      g.backfaceLighting.value = cfg.giBackface ?? 0;
      g.useTemporalFiltering = useTraa;
      nodes.gi = g;
      // (la valeur du nœud est son occlusion ; la lumière indirecte se lit à part)
      const bounce = g.getGINode().rgb;
      color = cfg.giDebug ? vec4(bounce.mul(U.gi), 1) : vec4(color.rgb.add(scenePass.getTextureNode('diffuse').rgb.mul(bounce).mul(U.gi)), color.a);
    }
    if (cfg.ssr) {
      // Réflexions en espace écran : les objets exposés et les doublures
      // reflètent ce qui est réellement autour d'eux (parois de la cellule,
      // voisins, plateau), pas seulement l'environnement de studio. Le reflet
      // est prémultiplié par la réflectance : il s'ajoute à l'image.
      const refl = scenePass.getTextureNode('refl');
      // Reflet miroir (sans bruit), adouci par un flou selon la rugosité ;
      // la passe le pondère par un scalaire, la teinte (l'or reflète doré) est
      // rendue ensuite. Au-delà d'une rugosité moyenne, le reflet est laissé à
      // l'environnement.
      const w = max(refl.r, max(refl.g, refl.b)).mul(smoothstep(0.6, 0.25, refl.a));
      const r = ssr(base, depth, normals, { metalnessNode: w, roughnessNode: refl.a, reflectNonMetals: false, camera });
      const tint = refl.rgb.div(max(refl.r, max(refl.g, refl.b)).max(1e-3));
      r.resolutionScale = cfg.ssrRes;
      nodes.ssr = r;
      color = vec4(color.rgb.add(r.rgb.mul(tint).mul(U.ssrMix)), color.a);
    }
    // overlay(color, { scenePass, depth, cfg }) → color : une couche posée sur
    // l'image de la scène avant l'anticrénelage temporel (un volume rendu dans
    // sa propre passe, à résolution réduite) ; sans overlay, rien ne change
    if (overlay) color = overlay(color, { scenePass, depth, cfg });
    if (useTraa) {
      // garde-fou : un pixel invalide (NaN, infini) ne doit jamais entrer dans
      // l'historique, il y resterait jusqu'à son renouvellement complet
      color = select(dot(color.rgb, color.rgb).lessThan(1e8), color, vec4(0, 0, 0, 1));
      const t = traa(asTexture(color), depth, scenePass.getTextureNode('velocity'), camera);
      nodes.traa = t;
      color = blur(t.getTextureNode());
    }
    // la bouche : sur l'image résolue (voir l'en-tête)
    if (lens) color = lens(color, { depth, cfg, scenePass });
    if (cfg.dof) {
      const d = dof(asTexture(color), (msaa ? prePass : scenePass).getViewZNode(), U.focus, U.focusRange, U.bokeh);
      nodes.dof = d;
      color = d;
    }
    // Hautes lumières : épaule douce sur la composante max (la teinte est
    // conservée) — au-delà de cap/2 les valeurs tendent vers cap. Le bloom ne
    // reçoit donc jamais de pics extrêmes (pas de halos d'un reflet ponctuel).
    let c = color.rgb;
    {
      const m = max(c.r, max(c.g, c.b)).max(1e-5), k = U.hiCap.mul(0.5);
      const over = m.sub(k).max(0);
      const mt = m.min(k).add(over.div(over.div(U.hiCap.sub(k)).add(1)));
      c = c.mul(mt.div(m));
    }
    if (cfg.bloom) {
      const b = bloom(asTexture(vec4(c, 1)), cfg.bloomStrength, cfg.bloomRadius, cfg.bloomThreshold);
      if (cfg.lite) b.setResolutionScale(0.25); // (un halo large : le quart de résolution ne se voit pas)
      nodes.bloom = b;
      // halation (pellicule : un liseré rouge orangé autour des hautes lumières)
      // et poussière sur la lentille (révélée par la lumière diffusée)
      const glow = vec3(1, 0.32, 0.12).mul(U.halation);
      c = c.add(b.rgb.mul((cfg.dirt > 0 ? glow.add(lensDirt().mul(U.dirt)) : glow).add(1)));
    }
    if (cfg.streaks > 0) {
      // traînées anamorphiques : seules les lumières les plus vives (le cœur, un
      // reflet franc) s'étirent à l'horizontale, en un filet à peine bleuté
      const hi = max(c.sub(vec3(U.hiCap.mul(0.75))), vec3(0));
      const st = gaussianBlur(asTexture(vec4(hi, 1)), vec2(U.streakLen, 0), 10, { resolutionScale: 0.25 });
      nodes.streaks = st;
      c = c.add(st.rgb.mul(vec3(0.8, 0.88, 1)).mul(U.streaks));
    }

    // étalonnage (linéaire, avant tone mapping)
    c = c.mul(U.exposure);
    c = c.mul(vec3(U.warmth.mul(0.08).add(1), 1, U.warmth.mul(-0.08).add(1)));
    const l0 = dot(c, LUMA).max(1e-5);
    // contraste autour du gris moyen, sur la luminance (la teinte ne bouge pas)
    c = c.mul(pow(l0.div(0.18), U.contrast.sub(1)));
    const l = dot(c, LUMA);
    c = mix(vec3(l, l, l), c, U.saturation);
    // virage : les ombres tirent vers une teinte, les lumières vers une autre
    c = c.mul(mix(U.shadowTint, U.highTint, smoothstep(0.02, 0.55, l)));
    const ctr = screenUV.sub(0.5);
    c = c.mul(mix(float(1), smoothstep(0.95, 0.2, length(ctr.mul(vec2(1.2, 1.45)))), U.vignette));
    c = max(c, vec3(0));

    // (tone mapping et espace de sortie passés explicitement : dans le relais,
    // le moteur est partagé et son tone mapping change entre deux dessins)
    let out = renderOutput(vec4(c, 1), TONE_MAPPINGS[cfg.toneMapping] ?? THREE.AgXToneMapping, THREE.SRGBColorSpace);
    if (cfg.ca > 0) out = chromaticAberration(asTexture(out), U.ca, vec2(0.5, 0.5), 1.1);
    if (cfg.aa === 'smaa') out = smaa(asTexture(out));
    else if (cfg.aa === 'fxaa') out = fxaa(asTexture(out));
    // grain, en dernier (l'anticrénelage le lisserait) : après tone mapping,
    // plus discret dans les hautes lumières
    const pix = screenCoordinate.x.toUint().add(screenCoordinate.y.toUint().mul(uint(8191)));
    const g = hash(pix.add(fract(time.mul(0.37)).mul(1e6).toUint().mul(uint(131071)))).sub(0.5);
    const lo = dot(out.rgb, LUMA);
    out = vec4(out.rgb.add(g.mul(U.grain).mul(float(1).sub(lo.mul(0.6)))), 1);
    pipeline.outputNode = out;
    pipeline.needsUpdate = true;
  }

  function update(cfg, R) {
    build(cfg);
    U.aoStrength.value = cfg.aoStrength;
    U.blur.value = cfg.motionBlur;
    U.exposure.value = cfg.exposure * (R?.grade?.exposure ?? 1); // (exposition fixe de l'humeur)
    // (étalonnage de l'humeur, par-dessus les réglages du panneau)
    const gr = R?.grade ?? {};
    U.contrast.value = cfg.contrast * (gr.contrast ?? 1);
    U.saturation.value = cfg.saturation * (gr.saturation ?? 1);
    U.warmth.value = cfg.warmth;
    U.shadowTint.value.setRGB(...(gr.shadows ?? [1, 1, 1]));
    U.highTint.value.setRGB(...(gr.highlights ?? [1, 1, 1]));
    U.vignette.value = cfg.vignette;
    U.ca.value = cfg.ca;
    U.grain.value = cfg.grain;
    U.hiCap.value = cfg.hiCap;
    U.streaks.value = cfg.streaks ?? 0;
    U.streakLen.value = cfg.streakLen ?? 6;
    U.halation.value = cfg.halation ?? 0;
    U.dirt.value = cfg.dirt ?? 0;
    U.focus.value = cfg.focus;
    U.focusRange.value = cfg.focusRange;
    U.bokeh.value = cfg.bokeh;
    if (nodes.bloom) {
      nodes.bloom.strength.value = cfg.bloomStrength;
      nodes.bloom.radius.value = cfg.bloomRadius;
      nodes.bloom.threshold.value = cfg.bloomThreshold;
    }
    if (nodes.ao) nodes.ao.radius.value = cfg.aoRadius;
    U.gi.value = cfg.giIntensity ?? 1;
    if (nodes.ssr) {
      const r = nodes.ssr;
      U.ssrMix.value = cfg.ssrIntensity;
      r.quality.value = cfg.ssrQuality;
      r.maxDistance.value = cfg.ssrDistance;
      r.thickness.value = cfg.ssrThickness;
      r.maxLuminance.value = cfg.hiCap * 2;
      if (r.blurQuality !== cfg.ssrBlur) r.blurQuality = cfg.ssrBlur;
    }
    renderer.toneMapping = TONE_MAPPINGS[cfg.toneMapping] ?? THREE.AgXToneMapping;
  }

  // Raccord : l'image d'un nouveau plan n'hérite rien du précédent — ni flou
  // de mouvement (la caméra a « sauté »), ni historique de l'anticrénelage
  // temporel (il traînerait l'ancien plan en fantôme). TRAANode repart d'une
  // image propre quand la taille de son historique change.
  let cutPending = false;
  function render() {
    if (cutPending) {
      U.cut.value = 1;
      const h = nodes.traa?._historyRenderTarget;
      if (h) h.width = -1;
    }
    pipeline.render();
    U.cut.value = 0;
    cutPending = false;
  }
  return { pipeline, update, render, cut: () => { cutPending = true; }, U, get nodes() { return nodes; } };
}
