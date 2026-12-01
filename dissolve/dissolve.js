// Dissolve (jour 30) : la page d'accueil elle-même se dissout.
//
// HTML-in-Canvas : au premier contact, le contenu de la page passe dans un
// <canvas content="drawable"> qui couvre l'écran. Le navigateur continue de
// le mettre en page (survols, défilement, accessibilité), mais c'est ce module
// qui le peint : la page est copiée dans une texture WebGPU à chaque
// changement, puis vue à travers l'eau qu'on y verse. Au repos, le rendu est
// une recopie pixel pour pixel : la bascule ne se voit pas, dans un sens ni
// dans l'autre. Quand tout est sec et reformé, le contenu revient dans la page.
import { SIM, RENDER, MIP, OFF, NF, NA, NSTATS, FIELDS, AOFF } from './sim.wgsl.js';

export const supported = typeof HTMLCanvasElement !== 'undefined' && 'requestPaint' in HTMLCanvasElement.prototype
  && typeof GPUQueue !== 'undefined' && 'drawElementImageToTexture' in GPUQueue.prototype && !!navigator.gpu;

const mobile = matchMedia('(pointer: coarse)').matches;
// réglages (cellule en px CSS ; longueurs de la simulation en cellules)
const CFG = {
  cell: mobile ? 3 : 2,
  phiIters: mobile ? 14 : 22, psiIters: mobile ? 10 : 16, labIters: 10, omega: 1.7,
  capLen: mobile ? 22 : 30,          // longueur capillaire : au-delà, les flaques s'aplatissent
  tanA: 0.95, tanR: 0.22,            // angles d'avancée et de reculée (pente en cellule/cellule)
  pourR: mobile ? 3.2 : 4.5, pourQ: mobile ? 2500 : 6000,
  width: 1,                          // largeur de la goutte (panneau) : facteur sur le bec, 0,5 à 3
  evap: 0.10, evapDry: 0.9,
  dissolve: 0.5, reform: 1.0, swirl: 6, smear: 1.0,
  margin: mobile ? 1.0 : 1.5,          // marge de la grille hors de l'écran, en hauteurs d'écran
  lens: 1.6, caus: 2.2, hscale: 2.4,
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
      { binding: 3, visibility: C, texture: { sampleType: 'float' } },
      { binding: 4, visibility: C, sampler: { type: 'filtering' } },
    ] });
    const renLayout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: Fr, buffer: { type: 'uniform' } },
      { binding: 1, visibility: Fr, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: Fr, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: Fr, texture: { sampleType: 'float' } },
      { binding: 4, visibility: Fr, sampler: { type: 'filtering' } },
    ] });
    const simMod = device.createShaderModule({ code: SIM });
    const renMod = device.createShaderModule({ code: RENDER });
    const mipMod = device.createShaderModule({ code: MIP });
    const simPL = device.createPipelineLayout({ bindGroupLayouts: [simLayout] });
    const k = {};
    await Promise.all(['clearRows', 'pour', 'contact', 'labInit', 'labProp', 'phiRed', 'phiBlack', 'phiRed1', 'phiBlack1', 'sums', 'height', 'psiRed', 'psiBlack', 'psiRed1', 'psiBlack1', 'ink', 'caustic']
      .map(async (e) => { k[e] = await device.createComputePipelineAsync({ layout: simPL, compute: { module: simMod, entryPoint: e } }); }));
    const render = await device.createRenderPipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [renLayout] }),
      vertex: { module: renMod, entryPoint: 'vs' }, fragment: { module: renMod, entryPoint: 'fs', targets: [{ format }] },
    });
    const mip = await device.createRenderPipelineAsync({
      layout: 'auto', vertex: { module: mipMod, entryPoint: 'vs' }, fragment: { module: mipMod, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
    });
    const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' });
    const info = await simMod.getCompilationInfo?.();
    const errs = info?.messages?.filter((m) => m.type === 'error');
    if (errs?.length) console.error('dissolve', errs.map((m) => `${m.lineNum}: ${m.message}`).join('\n'));
    G = { device, format, simLayout, renLayout, k, render, mip, sampler };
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

function alloc() {
  const { device } = G;
  const cssW = S.canvas.clientWidth, cssH = S.canvas.clientHeight;
  const dpr = devicePixelRatio;
  const pw = Math.round(cssW * dpr), ph = Math.round(cssH * dpr);
  S.canvas.width = pw; S.canvas.height = ph;
  // la grille déborde de l'écran d'une marge au-dessus et au-dessous : l'eau
  // qui sort en défilant continue de vivre, et revient quand on y retourne
  const rows = Math.ceil(cssH / CFG.cell), margin = Math.ceil(rows * CFG.margin);
  const W = Math.ceil(cssW / CFG.cell) + 1, H = rows + 2 + 2 * margin, N = W * H;
  for (const b of [S.F, S.A, S.U, S.stats]) b?.destroy();
  S.page?.destroy();
  const levels = Math.min(5, Math.floor(Math.log2(Math.min(pw, ph))) + 1);
  S.page = device.createTexture({ size: [pw, ph], format: 'rgba8unorm', mipLevelCount: levels,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
  S.F = device.createBuffer({ size: NF * N * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
  S.A = device.createBuffer({ size: (NA * N + NSTATS) * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
  S.U = device.createBuffer({ size: 176, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  S.stats = device.createBuffer({ size: NSTATS * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  // les étiquettes partent « vides »
  device.queue.writeBuffer(S.A, AOFF.LAB * N * 4, new Uint32Array(N).fill(0xffffffff));
  // la caustique au repos vaut exactement 1 (1024 en virgule fixe)
  Object.assign(S, { W, H, N, pw, ph, dpr, cssW, cssH, levels, ring: 0, ping: 0, margin, origin: Math.floor(S.holder.scrollTop / CFG.cell) - margin, alive: true, quietFrames: 0, pageReady: false });
  const view = S.page.createView();
  S.simBG = device.createBindGroup({ layout: G.simLayout, entries: [
    { binding: 0, resource: { buffer: S.U } }, { binding: 1, resource: { buffer: S.F } }, { binding: 2, resource: { buffer: S.A } },
    { binding: 3, resource: view }, { binding: 4, resource: G.sampler }] });
  S.renBG = device.createBindGroup({ layout: G.renLayout, entries: [
    { binding: 0, resource: { buffer: S.U } }, { binding: 1, resource: { buffer: S.F } }, { binding: 2, resource: { buffer: S.A } },
    { binding: 3, resource: view }, { binding: 4, resource: G.sampler }] });
  S.mipBG = [];
  for (let l = 1; l < levels; l++) {
    S.mipBG.push({
      bg: device.createBindGroup({ layout: G.mip.getBindGroupLayout(0), entries: [
        { binding: 0, resource: S.page.createView({ baseMipLevel: l - 1, mipLevelCount: 1 }) }, { binding: 1, resource: G.sampler }] }),
      view: S.page.createView({ baseMipLevel: l, mipLevelCount: 1 }),
    });
  }
  // première image de la caustique : l'identité, sans attendre une passe
  S.needCausInit = true;
}

const U32 = new ArrayBuffer(176), dv = new DataView(U32);
function uniforms(o) {
  const u = (i, v) => dv.setUint32(i * 4, v, true), f = (i, v) => dv.setFloat32(i * 4, v, true);
  u(0, S.W); u(1, S.H); u(2, S.ring); u(3, o.rping);
  f(4, o.dt); f(5, o.time); f(6, CFG.cell); f(7, S.dpr);
  f(8, o.p0[0]); f(9, o.p0[1]); f(10, o.p1[0]); f(11, o.p1[1]);
  f(12, CFG.pourR * CFG.width); f(13, o.pourQ); f(14, o.pouring ? 1 : 0); f(15, o.evap);
  f(16, CFG.tanA); f(17, CFG.tanR); f(18, 1 / (CFG.capLen * CFG.capLen)); f(19, CFG.omega);
  f(20, o.frac); f(21, S.origin); u(22, o.clear0); u(23, o.clearN);
  u(24, S.ping); u(25, o.resetLab ? 1 : 0); f(26, CFG.dissolve); f(27, CFG.reform * (S.quitting ? 3 : 1));
  f(28, CFG.swirl); f(29, CFG.lens); f(30, CFG.caus); f(31, CFG.hscale);
  f(32, S.pw); f(33, S.ph); f(34, Math.min(Math.log2(CFG.cell * S.dpr), S.levels - 1)); f(35, o.drying);
  f(36, S.margin); f(37, CFG.smear); f(38, (mobile ? 7 : 10) * CFG.width); f(39, 0);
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

  // le défilement : l'eau reste collée à la page (anneau de lignes)
  const st = S.holder.scrollTop / CFG.cell;
  const origin = Math.floor(st) - S.margin, frac = st - Math.floor(st);
  let clear0 = 0, clearN = 0;
  const dRow = origin - S.origin;
  if (dRow !== 0) {
    if (Math.abs(dRow) >= S.H) { clear0 = 0; clearN = S.H; }
    else if (dRow > 0) { clear0 = S.H - dRow; clearN = dRow; }
    else { clear0 = 0; clearN = -dRow; }
    S.ring = ((S.ring + dRow) % S.H + S.H) % S.H;
    S.origin = origin;
    if (S.pointer) for (const p of [S.pointer.prev]) if (p) p[1] -= dRow;
  }
  // le bec verseur
  const ptr = S.pointer;
  let p0 = [0, 0], p1 = [0, 0], pourQ = 0;
  if (ptr?.down) {
    const c = [ptr.x / CFG.cell - 0.5, ptr.y / CFG.cell + frac + S.margin - 0.5];
    p1 = c; p0 = ptr.prev ?? c; ptr.prev = c.slice();
    const held = (now - ptr.t0) / 1000;
    pourQ = CFG.pourQ * CFG.width * CFG.width * Math.min(1 + held * held * 0.8, 14);
    S.lastTouch = now;
  }
  const idle = (now - (S.lastTouch ?? now)) / 1000 + (S.quitting ? 12 : 0);
  const drying = Math.min(Math.max((idle - 2.5) / 3, 0), 1);
  const sim = S.alive || ptr?.down;
  S.frameNo++;
  const resetLab = S.frameNo % 90 === 0;
  uniforms({ dt, time: S.time, p0, p1, pourQ, pouring: !!ptr?.down, evap: CFG.evap + drying * CFG.evapDry * (1 + idle * 0.15) + (S.quitting ? 3 : 0),
    frac, clear0, clearN, resetLab, drying, rping: sim ? 1 - S.ping : S.ping });

  const N = S.N, wg = [Math.ceil(S.W / 16), Math.ceil(S.H / 16)];
  const run = (pass, name, gy = wg[1]) => { pass.setPipeline(k[name]); pass.setBindGroup(0, S.simBG); pass.dispatchWorkgroups(wg[0], gy); };
  if (S.needCausInit || clearN) {
    const p = enc.beginComputePass();
    if (clearN) run(p, 'clearRows', Math.ceil(clearN / 16));
    p.end();
  }
  if (sim) {
    let p = enc.beginComputePass();
    run(p, 'pour'); run(p, 'contact'); run(p, 'labInit');
    for (let i = 0; i < CFG.labIters; i++) run(p, 'labProp');
    for (let i = 0; i < CFG.phiIters; i++) { run(p, 'phiRed'); run(p, 'phiBlack'); }
    for (let i = 0; i < 3; i++) { run(p, 'phiRed1'); run(p, 'phiBlack1'); }
    p.end();
    enc.clearBuffer(S.A, AOFF.SUMV * N * 4, 2 * N * 4);
    enc.clearBuffer(S.A, AOFF.CAUS * N * 4, N * 4 + NSTATS * 4);
    p = enc.beginComputePass();
    run(p, 'sums'); run(p, 'height');
    for (let i = 0; i < CFG.psiIters; i++) { run(p, 'psiRed'); run(p, 'psiBlack'); }
    for (let i = 0; i < 3; i++) { run(p, 'psiRed1'); run(p, 'psiBlack1'); }
    run(p, 'ink'); run(p, 'caustic');
    p.end();
    S.ping = 1 - S.ping;
    S.needCausInit = false;
    if (!S.reading) {
      enc.copyBufferToBuffer(S.A, NA * N * 4, S.stats, 0, NSTATS * 4);
      S.reading = true;
    }
  } else if (S.needCausInit) {
    enc.clearBuffer(S.A, AOFF.CAUS * N * 4, N * 4);
    const p = enc.beginComputePass(); run(p, 'caustic'); p.end();
    S.needCausInit = false;
  }

  const pass = enc.beginRenderPass({ colorAttachments: [{ view: S.ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }] });
  pass.setPipeline(G.render); pass.setBindGroup(0, S.renBG); pass.draw(3); pass.end();
  device.queue.submit([enc.finish()]);

  if (S.reading === true) {
    S.reading = 'pending';
    S.stats.mapAsync(GPUMapMode.READ).then(() => {
      const a = new Uint32Array(S.stats.getMappedRange().slice(0));
      S.stats.unmap(); S.reading = false;
      S.wet = a[0]; S.residue = a[1];
      const quiet = a[0] === 0 && a[1] === 0;
      S.quietFrames = quiet ? S.quietFrames + 1 : 0;
      S.alive = !quiet || S.quietFrames < 3;
    }).catch(() => { S && (S.reading = false); });
  }
  S.frames++;
  if (sim || S.pointer?.down) S.canvas.requestPaint();
  else if (S.quietFrames >= 3 && !S.pointer?.down && !S.closing && !CFG.hold && (S.quitting || now - S.lastInput > 3000)) {
    // tout est sec et reformé : la page reprend sa place
    S.closing = true;
    setTimeout(() => { if (S && S.closing && !S.pointer?.down && (S.quitting || performance.now() - S.lastInput > 3000)) deactivate(); else if (S) S.closing = false; }, S.quitting ? 60 : 400);
  } else if (S.quietFrames >= 3 && !S.recheck && !CFG.hold) {
    // sec, mais un geste récent : on revient voir quand il sera assez ancien
    S.recheck = setTimeout(() => { if (S) { S.recheck = null; S.canvas.requestPaint(); } }, Math.max(3100 - (now - S.lastInput), 100));
  }
}

// ── le panneau ──────────────────────────────────────────────────────────────
// Hors du canvas (il n'est ni dissous ni réfracté) : la largeur de la goutte,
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
  el.innerHTML = `<label><span>Goutte</span><input type="range" min="0.5" max="3" step="0.05" aria-label="Largeur de la goutte"></label><button type="button">Quitter</button>`;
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
  for (const b of [S.F, S.A, S.U, S.stats]) b.destroy();
  S.page.destroy();
  S = null;
}

// pour les outils (captures, mesures)
export const debug = { get state() { return S; }, get G() { return G; }, CFG, OFF, AOFF };
