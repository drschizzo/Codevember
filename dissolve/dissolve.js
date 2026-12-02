// Dissolve (jour 30) : la page d'accueil elle-même se dissout.
//
// HTML-in-Canvas : au premier contact, le contenu de la page passe dans un
// <canvas content="drawable"> qui couvre l'écran. Le navigateur continue de
// le mettre en page (survols, défilement, accessibilité), mais c'est ce module
// qui le peint : la page est copiée dans une texture WebGPU à chaque
// changement, et devient la paroi du fond d'un bassin. Sous le doigt, l'encre
// des lettres se décolle et tombe dans l'eau ; quand on lâche, elle remonte à
// sa place. Au repos, le rendu est une recopie pixel pour pixel : la bascule
// ne se voit pas, dans un sens ni dans l'autre.
import { SIM, ARGS, RENDER, MIP, PSTRIDE, NSTATS, NFF, UBYTES } from './ink.wgsl.js';

export const supported = typeof HTMLCanvasElement !== 'undefined' && 'requestPaint' in HTMLCanvasElement.prototype
  && typeof GPUQueue !== 'undefined' && 'drawElementImageToTexture' in GPUQueue.prototype && !!navigator.gpu;

const mobile = matchMedia('(pointer: coarse)').matches;
// réglages (longueurs en px CSS, temps en s)
const CFG = {
  fc: mobile ? 6 : 4,                // pas de la grille de l'eau
  dc: mobile ? 3 : 2,                // pas de la teinture
  cap: mobile ? 1 << 19 : 1 << 21,   // pixels partis au plus
  pIters: mobile ? 24 : 36, omega: 1.8,
  brushR: mobile ? 34 : 42,          // rayon du doigt
  width: 1,                          // facteur du panneau, 0,5 à 3
  liftRate: 14, cascade: 1.2,         // arrachement sous le doigt, par l'eau chargée d'encre
  grav: 1700, vort: 0.5, visc: 140, drag: 2,
  finR: mobile ? 26 : 30,            // le doigt : rayon de l'eau qu'il entraîne
  absorb: 1.6, scatter: 1.0, light: 0.06, schlieren: 260, shadow: 2.2,
  marginY: mobile ? 0.5 : 0.75,      // l'eau déborde de l'écran (en hauteurs d'écran), au-dessus et au-dessous
  reformAfter: 2.2,                  // secondes sans contact avant l'évaporation
  growth: 1.3, nucl: 0.03,            // cristallisation : par voisin encré présent, germes (par seconde)
  evapMax: 6,                        // au-delà (s d'évaporation), ce qui reste revient d'un coup
};

let G = null;          // GPU, préparé une fois
let S = null;          // état d'une session de dissolution
let preparing = null;

export function prepare() {
  if (!supported) return Promise.resolve(null);
  return (preparing ??= (async () => {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return null;
    const device = await adapter.requestDevice({
      requiredLimits: { maxStorageBufferBindingSize: Math.min(adapter.limits.maxStorageBufferBindingSize, 512 << 20), maxBufferSize: Math.min(adapter.limits.maxBufferSize, 512 << 20) },
    });
    const format = navigator.gpu.getPreferredCanvasFormat();
    const C = GPUShaderStage.COMPUTE, Fr = GPUShaderStage.FRAGMENT;
    const simLayout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: C, buffer: { type: 'uniform' } },
      { binding: 1, visibility: C, buffer: { type: 'storage' } },
      { binding: 2, visibility: C, buffer: { type: 'storage' } },
      { binding: 3, visibility: C, buffer: { type: 'storage' } },
      { binding: 4, visibility: C, texture: { sampleType: 'float' } },
      { binding: 5, visibility: C, sampler: { type: 'filtering' } },
      { binding: 7, visibility: C, buffer: { type: 'storage' } },
    ] });
    const argsLayout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: C, buffer: { type: 'uniform' } },
      { binding: 2, visibility: C, buffer: { type: 'storage' } },
      { binding: 6, visibility: C, buffer: { type: 'storage' } },
    ] });
    const renLayout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: Fr, buffer: { type: 'uniform' } },
      { binding: 1, visibility: Fr, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: Fr, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: Fr, texture: { sampleType: 'float' } },
      { binding: 4, visibility: Fr, sampler: { type: 'filtering' } },
      { binding: 7, visibility: Fr, buffer: { type: 'read-only-storage' } },
    ] });
    const simMod = device.createShaderModule({ code: SIM });
    const argsMod = device.createShaderModule({ code: ARGS });
    const renMod = device.createShaderModule({ code: RENDER });
    const mipMod = device.createShaderModule({ code: MIP });
    for (const [n, m] of [['sim', simMod], ['args', argsMod], ['render', renMod]]) {
      const info = await m.getCompilationInfo?.();
      const errs = info?.messages?.filter((x) => x.type === 'error');
      if (errs?.length) console.error('dissolve', n, errs.map((x) => `${x.lineNum}: ${x.message}`).join('\n'));
    }
    const simPL = device.createPipelineLayout({ bindGroupLayouts: [simLayout] });
    const k = {};
    await Promise.all(['lift', 'records', 'regrow', 'dye', 'rhoConv', 'lightCol', 'advect', 'curl', 'confine', 'divergence', 'pRed', 'pBlack', 'project']
      .map(async (e) => { k[e] = await device.createComputePipelineAsync({ layout: simPL, compute: { module: simMod, entryPoint: e } }); }));
    k.args = await device.createComputePipelineAsync({ layout: device.createPipelineLayout({ bindGroupLayouts: [argsLayout] }), compute: { module: argsMod, entryPoint: 'args' } });
    const render = await device.createRenderPipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [renLayout] }),
      vertex: { module: renMod, entryPoint: 'vs' }, fragment: { module: renMod, entryPoint: 'fs', targets: [{ format }] },
    });
    const mip = await device.createRenderPipelineAsync({
      layout: 'auto', vertex: { module: mipMod, entryPoint: 'vs' }, fragment: { module: mipMod, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
    });
    const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' });
    G = { device, format, simLayout, argsLayout, renLayout, k, render, mip, sampler };
    return G;
  })());
}

// ── la bascule ──────────────────────────────────────────────────────────────

function swapIn() {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('layoutsubtree', ''); canvas.setAttribute('content', 'drawable');
  canvas.className = 'dissolve-canvas';
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;display:block;touch-action:none';
  const holder = document.createElement('div');
  holder.setAttribute('drawable', '');
  holder.style.cssText = 'width:100%;height:100%;overflow-y:auto;overflow-x:hidden;background:var(--bg)';
  const wrap = document.querySelector('.wrap');
  const y = scrollY;
  // barres de défilement superposées : reporter le défilement les ferait
  // apparaître un instant ; on les masque jusqu'au premier geste de défilement
  const overlay = innerWidth === document.documentElement.clientWidth;
  if (overlay) {
    holder.style.scrollbarWidth = 'none';
    const show = () => { holder.style.scrollbarWidth = ''; for (const t of ['wheel', 'keydown', 'touchmove']) removeEventListener(t, show, true); };
    for (const t of ['wheel', 'keydown', 'touchmove']) addEventListener(t, show, { capture: true, passive: true });
  }
  holder.append(wrap); canvas.append(holder); document.body.append(canvas);
  document.documentElement.style.overflow = 'hidden';
  holder.scrollTop = y;
  return { canvas, holder, wrap };
}

function swapOut() {
  const y = S.holder.scrollTop;
  document.body.prepend(S.wrap);
  S.canvas.remove();
  document.documentElement.style.overflow = '';
  scrollTo(0, y);
}

// ── la session ──────────────────────────────────────────────────────────────

const BG = (() => { const l = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4); return [5, 5, 6].map((v) => l(v / 255)); })();

function alloc() {
  const { device } = G;
  const cssW = S.canvas.clientWidth, cssH = S.canvas.clientHeight;
  const dpr = devicePixelRatio;
  const pw = Math.round(cssW * dpr), ph = Math.round(cssH * dpr);
  S.canvas.width = pw; S.canvas.height = ph;
  for (const b of [S.F, S.D, S.A, S.PB, S.U, S.IND, S.stats]) b?.destroy();
  S.page?.destroy();
  // l'écran au pixel CSS, l'eau au pas fc, la page entière au pixel CSS (un bit)
  const SW = Math.ceil(cssW), SH = Math.ceil(cssH);
  // l'eau est collée à la page et déborde de l'écran : ce qui sort en défilant
  // continue de vivre, et revient quand on y retourne
  const mY = Math.ceil(cssH * CFG.marginY / 12) * 12;
  const FW = Math.ceil(cssW / CFG.fc), FH = Math.ceil((cssH + 2 * mY) / CFG.fc);
  const DW = Math.ceil(cssW / CFG.dc), DH = Math.ceil((cssH + 2 * mY) / CFG.dc);
  const LWW = Math.ceil(SW / 32), LH = Math.min(Math.ceil(S.holder.scrollHeight) + SH, 1 << 16);
  const oINJ = 0, oLIFT = oINJ + 4 * DW * DH, oST = oLIFT + LWW * LH;
  const levels = Math.min(3, Math.floor(Math.log2(Math.min(pw, ph))) + 1);
  S.page = device.createTexture({ size: [pw, ph], format: 'rgba8unorm', mipLevelCount: levels,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
  const ST = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
  S.F = device.createBuffer({ size: NFF * FW * FH * 4, usage: ST });
  S.D = device.createBuffer({ size: 8 * DW * DH * 4, usage: ST });
  S.A = device.createBuffer({ size: (oST + NSTATS) * 4, usage: ST });
  S.PB = device.createBuffer({ size: CFG.cap * PSTRIDE, usage: ST });
  S.U = device.createBuffer({ size: UBYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  S.IND = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT });
  S.stats = device.createBuffer({ size: NSTATS * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  Object.assign(S, { mY, lastScroll: S.holder.scrollTop, SW, SH, FW, FH, DW, DH, LWW, LH, oINJ, oLIFT, oST, evapT: 0, pw, ph, dpr, cssW, cssH, levels, ping: 0, alive: false, quietFrames: 0, pageReady: false, count: 0, live: 0 });
  const view = S.page.createView();
  S.simBG = device.createBindGroup({ layout: G.simLayout, entries: [
    { binding: 0, resource: { buffer: S.U } }, { binding: 1, resource: { buffer: S.F } }, { binding: 2, resource: { buffer: S.A } },
    { binding: 3, resource: { buffer: S.PB } }, { binding: 4, resource: view }, { binding: 5, resource: G.sampler }, { binding: 7, resource: { buffer: S.D } }] });
  S.argsBG = device.createBindGroup({ layout: G.argsLayout, entries: [
    { binding: 0, resource: { buffer: S.U } }, { binding: 2, resource: { buffer: S.A } }, { binding: 6, resource: { buffer: S.IND } }] });
  S.renBG = device.createBindGroup({ layout: G.renLayout, entries: [
    { binding: 0, resource: { buffer: S.U } }, { binding: 1, resource: { buffer: S.F } }, { binding: 2, resource: { buffer: S.A } },
    { binding: 3, resource: view }, { binding: 4, resource: G.sampler }, { binding: 7, resource: { buffer: S.D } }] });
  S.mipBG = [];
  for (let l = 1; l < levels; l++) {
    S.mipBG.push({
      bg: device.createBindGroup({ layout: G.mip.getBindGroupLayout(0), entries: [
        { binding: 0, resource: S.page.createView({ baseMipLevel: l - 1, mipLevelCount: 1 }) }, { binding: 1, resource: G.sampler }] }),
      view: S.page.createView({ baseMipLevel: l, mipLevelCount: 1 }),
    });
  }
}

const U32 = new ArrayBuffer(UBYTES), dv = new DataView(U32);
function uniforms(o) {
  const u = (i, v) => dv.setUint32(i * 4, v, true), f = (i, v) => dv.setFloat32(i * 4, v, true);
  u(0, S.SW); u(1, S.SH); u(2, S.FW); u(3, S.FH);
  u(4, S.LWW); u(5, S.LH); u(6, CFG.cap); u(7, S.oINJ);
  u(8, S.oLIFT); u(9, S.oST); u(10, S.frameNo); u(11, S.ping);
  f(12, o.dt); f(13, S.time); f(14, CFG.fc); f(15, S.dpr);
  f(16, S.holder.scrollTop); f(17, S.pw); f(18, S.ph); f(19, Math.min(Math.log2(S.dpr), S.levels - 1));
  f(20, o.p0[0]); f(21, o.p0[1]); f(22, o.p1[0]); f(23, o.p1[1]);
  f(24, CFG.brushR * CFG.width * (1 + Math.min(o.held, 4) * 0.35)); f(25, o.down ? 1 : 0); f(26, 0); f(27, CFG.grav);
  f(28, CFG.vort); f(29, CFG.cascade); f(30, CFG.liftRate); f(31, CFG.finR * Math.sqrt(CFG.width));
  f(32, BG[0]); f(33, BG[1]); f(34, BG[2]); f(35, CFG.absorb);
  f(36, CFG.scatter); f(37, CFG.light); f(38, CFG.schlieren); f(39, CFG.shadow);
  f(40, CFG.omega); f(41, o.held); f(42, S.quitting ? 1 : 0); f(43, 0);
  u(44, S.DW); u(45, S.DH); f(46, CFG.dc); u(47, o.sim ? 1 - S.ping : S.ping);
  f(48, CFG.visc); f(49, 0); f(50, S.mY); f(51, o.sd);
  f(52, o.evap); f(53, o.force ? 1 : 0); f(54, CFG.growth * (1 + 0.5 * o.evap)); f(55, CFG.nucl * (1 + o.evap ** 3)); f(56, o.thin); f(57, S.pv[0]); f(58, S.pv[1]); f(59, CFG.drag);
  G.device.queue.writeBuffer(S.U, 0, U32);
}

function snapshot(enc) {
  G.device.queue.drawElementImageToTexture({ source: S.holder }, { texture: S.page, size: [S.pw, S.ph] });
  for (const m of S.mipBG) {
    const p = enc.beginRenderPass({ colorAttachments: [{ view: m.view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
    p.setPipeline(G.mip); p.setBindGroup(0, m.bg); p.draw(3); p.end();
  }
}

function frame(ev) {
  const { device, k } = G;
  const now = performance.now();
  const dt = Math.min(Math.max((now - (S.last ?? now)) / 1000, 1 / 240), 1 / 30) || 1 / 60;
  S.last = now; S.time += dt;
  if (S.canvas.clientWidth !== S.cssW || S.canvas.clientHeight !== S.cssH || devicePixelRatio !== S.dpr) alloc();
  const enc = device.createCommandEncoder();
  const changed = !S.pageReady || !ev?.changedElements || ev.changedElements.length > 0;
  if (changed) { snapshot(enc); S.pageReady = true; }
  try { S.canvas.updateElementGeometry(S.holder, {}); } catch {}

  // le doigt
  const ptr = S.pointer;
  let p0 = [0, 0], p1 = [0, 0], held = 0;
  if (ptr?.down) {
    const c = [ptr.x, ptr.y];
    p1 = c; p0 = ptr.prev ?? c; ptr.prev = c.slice();
    held = (now - ptr.t0) / 1000;
    S.lastTouch = now;
  } else if (ptr) ptr.prev = null;
  // la vitesse du doigt, lissée (constante de temps 60 ms) et bornée : l'eau
  // suit le geste, pas le bruit d'un événement à l'autre
  const raw = ptr?.down ? [(p1[0] - p0[0]) / dt, (p1[1] - p0[1]) / dt] : [0, 0];
  const a = 1 - Math.exp(-dt / 0.06);
  S.pv = (S.pv ?? [0, 0]).map((v, i) => Math.max(-1500, Math.min(1500, v + (raw[i] - v) * a)));
  if (!ptr?.down) S.pv = [0, 0];

  // l'évaporation : quelques secondes sans contact (tout de suite, et trois
  // fois plus vite, en quittant) ; un contact l'interrompt là où elle en est
  const idle = (now - (S.lastTouch ?? now)) / 1000;
  if (ptr?.down) S.evapT = 0;
  else if (S.quitting || idle > CFG.reformAfter) S.evapT += dt * (S.quitting ? 3 : 1);
  const evap = S.evapT, force = evap > CFG.evapMax;
  // la fumée suit la part de l'encre encore dehors : ce qui s'est redéposé
  // sur la page n'est plus dans l'eau
  let thin = 1;
  if (evap > 0) {
    S.peak = Math.max(S.peak ?? 0, S.live);
    const rem = S.peak > 0 ? S.live / S.peak : 0;
    // au carré : la fumée se dissipe en avance sur les lettres qui se reforment
    thin = S.remPrev > 0 ? Math.min(Math.max((rem / S.remPrev) ** 2, 0.88), 1) : (rem > 0 ? 1 : 0.88);
    thin *= Math.exp(-dt * 0.3);
    S.remPrev = rem;
    S.zeroSince = S.live === 0 ? (S.zeroSince ?? S.time) : null;
  } else { S.peak = 0; S.remPrev = 1; S.zeroSince = null; }
  // l'eau vit tant qu'il y a de l'encre dehors, ou qu'elle s'évapore encore
  const sim = S.alive || !!ptr?.down || (evap > 0 && S.count > 0);
  S.frameNo++;
  // le défilement depuis la dernière image simulée : l'eau le suit
  const sd = sim ? S.holder.scrollTop - S.lastScroll : 0;
  if (sim) S.lastScroll = S.holder.scrollTop;
  uniforms({ dt, p0, p1, held, down: !!ptr?.down, sim, sd, evap, force, thin });

  const fw = [Math.ceil(S.FW / 16), Math.ceil(S.FH / 16)];
  const run = (p, name, gx, gy = 1) => { p.setPipeline(k[name]); p.setBindGroup(0, S.simBG); p.dispatchWorkgroups(gx, gy); };
  const records = (p) => { p.setPipeline(k.records); p.setBindGroup(0, S.simBG); p.dispatchWorkgroupsIndirect(S.IND, 0); };
  if (sim) {
    enc.clearBuffer(S.A, 0, S.oLIFT * 4);
    enc.clearBuffer(S.A, (S.oST + 1) * 4, (NSTATS - 1) * 4);
    let p = enc.beginComputePass();
    run(p, 'lift', Math.ceil(S.SW / 16), Math.ceil(S.SH / 16));
    if (evap > 0) run(p, 'regrow', Math.ceil(S.SW / 16), Math.ceil(S.SH / 16));
    p.setPipeline(k.args); p.setBindGroup(0, S.argsBG); p.dispatchWorkgroups(1);
    p.end();
    p = enc.beginComputePass();
    records(p);
    run(p, 'dye', Math.ceil(S.DW / 16), Math.ceil(S.DH / 16));
    run(p, 'rhoConv', ...fw);
    run(p, 'lightCol', Math.ceil(S.FW / 64));
    run(p, 'advect', ...fw);
    run(p, 'curl', ...fw); run(p, 'confine', ...fw);
    run(p, 'divergence', ...fw);
    for (let i = 0; i < CFG.pIters; i++) { run(p, 'pRed', ...fw); run(p, 'pBlack', ...fw); }
    run(p, 'project', ...fw);
    p.end();
  }
  if (sim && !S.reading) { enc.copyBufferToBuffer(S.A, S.oST * 4, S.stats, 0, NSTATS * 4); S.reading = S.frameNo; }
  const pass = enc.beginRenderPass({ colorAttachments: [{ view: S.ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
  pass.setPipeline(G.render); pass.setBindGroup(0, S.renBG); pass.draw(3); pass.end();
  device.queue.submit([enc.finish()]);
  if (sim) S.ping = 1 - S.ping;   // la vitesse calculée devient la courante

  if (typeof S.reading === 'number') {
    const asked = S.reading;
    S.reading = 'pending';
    S.stats.mapAsync(GPUMapMode.READ).then(() => {
      const a = new Uint32Array(S.stats.getMappedRange().slice(0));
      S.stats.unmap(); S.reading = false;
      S.count = a[0]; S.live = a[1];
      const quiet = a[1] === 0;
      // évaporée : tout est revenu ; ce qui reste de l'eau (presque rien) s'efface
      if (quiet && S.zeroSince != null && S.time - S.zeroSince > 0.7 && asked > (S.evapFrame ?? Infinity)) dry();
      S.quietFrames = quiet ? S.quietFrames + 1 : 0;
      S.alive = !quiet || S.quietFrames < 3;
    }).catch(() => { S && (S.reading = false); });
  }
  S.evapFrame = evap > 0 ? (S.evapFrame ?? S.frameNo) : null;
  S.frames++;
  if (sim || S.pointer?.down) S.canvas.requestPaint();
  else if (S.quietFrames >= 3 && !S.pointer?.down && !S.closing && !CFG.hold && (S.quitting || now - S.lastInput > 3000)) {
    // tout est rentré : la page reprend sa place
    S.closing = true;
    setTimeout(() => { if (S && S.closing && !S.pointer?.down && (S.quitting || performance.now() - S.lastInput > 3000)) deactivate(); else if (S) S.closing = false; }, S.quitting ? 60 : 400);
  } else if (S.quietFrames >= 3 && !S.recheck && !CFG.hold) {
    S.recheck = setTimeout(() => { if (S) { S.recheck = null; S.canvas.requestPaint(); } }, Math.max(3100 - (now - S.lastInput), 100));
  }
}

function dry() {
  const { device } = G;
  const enc = device.createCommandEncoder();
  enc.clearBuffer(S.D); enc.clearBuffer(S.F);
  enc.clearBuffer(S.A, S.oST * 4, 4);       // les enregistrements des pixels partis repartent de zéro
  device.queue.submit([enc.finish()]);
  S.count = 0; S.evapT = 0; S.evapFrame = null; S.zeroSince = null;
  S.canvas.requestPaint();
}

// ── le panneau ──────────────────────────────────────────────────────────────
// Hors du canvas (il n'est ni dissous ni réfracté) : le rayon du doigt,
// et la sortie.

const PANEL_CSS = `
.dissolve-panel { position: fixed; right: max(16px, env(safe-area-inset-right)); bottom: max(16px, env(safe-area-inset-bottom)); z-index: 10;
  display: flex; align-items: center; gap: 14px; padding: 8px 8px 8px 16px; border: 1px solid rgba(255, 240, 220, .12); border-radius: 999px;
  background: rgba(10, 10, 12, .72); backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px);
  color: #8f8a82; font: 300 12.5px/1 Inter, system-ui, sans-serif; letter-spacing: .02em;
  opacity: 0; transform: translateY(6px); transition: opacity .5s ease, transform .5s ease; }
.dissolve-panel.on { opacity: 1; transform: none; }
.dissolving .dissolve-panel, .dissolving .dissolve-panel * { cursor: auto !important; }
.dissolving .dissolve-panel button, .dissolving .dissolve-panel input { cursor: pointer !important; }
.dissolve-panel label { display: flex; align-items: center; gap: 10px; }
.dissolve-panel span { color: #e9c48a; font-size: 10.5px; letter-spacing: .16em; text-transform: uppercase; }
.dissolve-panel input { width: 110px; accent-color: #e9c48a; }
.dissolve-panel button { font: inherit; color: #ece8e1; background: none; border: 1px solid rgba(255, 240, 220, .14); border-radius: 999px; padding: 7px 14px; transition: border-color .2s, color .2s; }
.dissolve-panel button:hover, .dissolve-panel button:focus-visible { border-color: rgba(233, 196, 138, .5); color: #e9c48a; outline: none; }
.dissolve-panel.quitting button { color: #8f8a82; }
@media (max-width: 560px) { .dissolve-panel { left: 50%; right: auto; transform: translate(-50%, 6px); } .dissolve-panel.on { transform: translate(-50%, 0); } .dissolve-panel input { width: 90px; } }
`;
const KEY = 'codevember.dissolve.width';

function panel() {
  if (!document.getElementById('dissolve-panel-css')) {
    const st = document.createElement('style'); st.id = 'dissolve-panel-css'; st.textContent = PANEL_CSS; document.head.append(st);
  }
  try { const v = parseFloat(localStorage.getItem(KEY)); if (v >= 0.5 && v <= 3) CFG.width = v; } catch {}
  const el = document.createElement('div');
  el.className = 'dissolve-panel'; el.setAttribute('role', 'group'); el.setAttribute('aria-label', 'Dissolve');
  el.innerHTML = `<label><span>Largeur</span><input type="range" min="0.5" max="3" step="0.05" aria-label="Rayon du doigt"></label><button type="button">Quitter</button>`;
  const input = el.querySelector('input'), btn = el.querySelector('button');
  input.value = String(CFG.width);
  input.addEventListener('input', () => { CFG.width = +input.value; try { localStorage.setItem(KEY, input.value); } catch {} });
  btn.addEventListener('click', () => quit());
  document.body.append(el);
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('on')));
  return el;
}

// ── gestes ──────────────────────────────────────────────────────────────────

function inPanel(e) { return !!(S?.panel && e.target instanceof Node && S.panel.contains(e.target)); }
function onDown(e) {
  if (!S || e.button > 0 || inPanel(e)) return;
  e.preventDefault(); e.stopPropagation();
  S.pointer = { id: e.pointerId, x: e.clientX, y: e.clientY, down: true, t0: performance.now(), prev: null };
  S.alive = true; S.closing = false; S.quietFrames = 0; S.quitting = false;
  S.panel?.classList.remove('quitting');
  S.canvas.requestPaint();
}
function onMove(e) {
  if (!S?.pointer || e.pointerId !== S.pointer.id) return;
  S.pointer.x = e.clientX; S.pointer.y = e.clientY;
}
function onUp(e) {
  if (!S?.pointer || e.pointerId !== S.pointer.id) return;
  S.pointer.down = false; S.lastTouch = performance.now();
}
function onInput() { if (!S) return; S.lastInput = performance.now(); S.closing = false; S.canvas.requestPaint(); }
function onClick(e) { if (S && !inPanel(e)) { e.preventDefault(); e.stopPropagation(); } }
function onDrag(e) { if (S && !inPanel(e)) e.preventDefault(); }
function onKey(e) { if (S && e.key === 'Escape') quit(); }

// sortir : l'eau sèche et la page se reforme en accéléré, puis redevient une page
export function quit() {
  if (!S) return;
  if (S.pointer) S.pointer.down = false;
  S.quitting = true; S.closing = false;
  S.panel?.classList.add('quitting');
  S.canvas.requestPaint();
}

export async function activate(at) {
  if (S) { if (at) onDown(at); return S; }
  if (!G) await prepare();
  if (!G || S) return S;
  const { canvas, holder, wrap } = swapIn();
  const ctx = canvas.getContext('webgpu');
  ctx.configure({ device: G.device, format: G.format, alphaMode: 'opaque' });
  S = { canvas, holder, wrap, ctx, time: 0, frames: 0, frameNo: 0, lastTouch: performance.now(), lastInput: performance.now() };
  alloc();
  canvas.onpaint = (e) => { if (S) frame(e); };
  addEventListener('pointerdown', onDown, true);
  addEventListener('pointermove', onMove, true);
  addEventListener('pointerup', onUp, true);
  addEventListener('pointercancel', onUp, true);
  addEventListener('click', onClick, true);
  addEventListener('keydown', onKey);
  addEventListener('dragstart', onDrag, true);
  for (const t of ['wheel', 'keydown', 'pointermove', 'scroll']) addEventListener(t, onInput, { capture: true, passive: true });
  addEventListener('selectstart', onDrag, true);
  document.documentElement.classList.add('dissolving');
  S.panel = panel();
  if (at) onDown(at);
  canvas.requestPaint();
  return S;
}

// le doigt s'est levé avant que la page soit passée dans le canvas
export function release(id) { if (S?.pointer && (id == null || S.pointer.id === id)) { S.pointer.down = false; S.lastTouch = performance.now(); } }

export function deactivate() {
  if (!S) return;
  removeEventListener('pointerdown', onDown, true);
  removeEventListener('pointermove', onMove, true);
  removeEventListener('pointerup', onUp, true);
  removeEventListener('pointercancel', onUp, true);
  removeEventListener('click', onClick, true);
  removeEventListener('keydown', onKey);
  removeEventListener('dragstart', onDrag, true);
  for (const t of ['wheel', 'keydown', 'pointermove', 'scroll']) removeEventListener(t, onInput, true);
  removeEventListener('selectstart', onDrag, true);
  document.documentElement.classList.remove('dissolving');
  const pn = S.panel; pn.classList.remove('on'); setTimeout(() => pn.remove(), 500);
  swapOut();
  for (const b of [S.F, S.D, S.A, S.PB, S.U, S.IND, S.stats]) b.destroy();
  S.page.destroy();
  S = null;
}

// pour les outils (captures, mesures)
export const debug = { get state() { return S; }, get G() { return G; }, CFG };
