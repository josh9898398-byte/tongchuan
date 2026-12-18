import { Engine } from './engine.js';
import { analyze, resampleMask, countFaces } from './analyze.js';
import { FILTERS, ADJ_DEFAULT, adapt, describe, CATS, SIL_MODES, recommend } from './filters.js';

const $ = s => document.querySelector(s);
const PREVIEW_MAX = 2048, ANALYSIS_MAX = 512, MAX_AREA = 16_700_000;

// 是否支持 Display P3 宽色域（iPhone 照片是 P3）
window.__p3 = (() => { try { const c = document.createElement('canvas').getContext('2d', { colorSpace: 'display-p3' }); return c && c.getContextAttributes && c.getContextAttributes().colorSpace === 'display-p3'; } catch (e) { return false; } })();
const ctx2d = (c, read) => c.getContext('2d', { ...(window.__p3 ? { colorSpace: 'display-p3' } : {}), ...(read ? { willReadFrequently: true } : {}) });
const mkImageData = (data, w, h) => { try { return new ImageData(data, w, h, window.__p3 ? { colorSpace: 'display-p3' } : undefined); } catch (e) { return new ImageData(data, w, h); } };

const state = {
  file: null, fullW: 0, fullH: 0, prevW: 0, prevH: 0, prevPixels: null,
  stats: null, filter: FILTERS.find(f => f.id === 'auto'), strength: 80, adaptive: true,
  adj: { ...ADJ_DEFAULT }, region: { person: 100, sky: 100, bg: 100, skinKeep: null },
  points: [], sel: -1, tab: 'filter', showMask: false, bypass: false, date: false, dateTouched: false, dateText: '',
  personModel: null, notes: [],
  cat: 'all', sil: { mode: 0, depth: 90 }, rec: [], faces: 0,
  order: loadOrder(), showRec: localStorage.getItem('zsy-show-rec') !== '0',
};

// ---------- 滤镜顺序（存在手机上）----------
function loadOrder() {
  const def = FILTERS.filter(f => !f.none).map(f => f.id);
  let saved = [];
  try { saved = JSON.parse(localStorage.getItem('zsy-filter-order') || '[]'); } catch (e) {}
  const ok = saved.filter(id => def.includes(id));
  return [...ok, ...def.filter(id => !ok.includes(id))];
}
function saveOrder() { try { localStorage.setItem('zsy-filter-order', JSON.stringify(state.order)); } catch (e) {} }
function moveFilter(id, to) {
  const o = state.order, i = o.indexOf(id); if (i < 0) return;
  o.splice(i, 1); o.splice(Math.max(0, Math.min(o.length, to)), 0, id); saveOrder();
}

const view = $('#view');
let engine;
try { engine = new Engine(view); } catch (e) { $('#empty').innerHTML = `<div class="big">这个浏览器打不开</div><div class="small">${e.message}<br>请用 iPhone 自带 Safari（iOS 15 以上）。</div>`; }

// ---------- 通用滑块 ----------
function slider(parent, { label, min, max, value, step = 1, fmt = v => v, onInput, def = 0 }) {
  const el = document.createElement('div'); el.className = 'sl';
  el.innerHTML = `<div class="top"><span class="lab">${label}</span><span class="val"></span></div><input type="range" min="${min}" max="${max}" step="${step}">`;
  const inp = el.querySelector('input'), val = el.querySelector('.val');
  const set = v => { inp.value = v; val.textContent = fmt(+v); };
  set(value);
  inp.addEventListener('input', () => { val.textContent = fmt(+inp.value); onInput(+inp.value); });
  let last = 0;
  el.querySelector('.lab').addEventListener('click', () => { const t = Date.now(); if (t - last < 350) { set(def); onInput(def); } last = t; });
  parent.appendChild(el);
  return { el, set };
}
const signed = v => (v > 0 ? '+' : '') + Math.round(v);

// ---------- 读图 ----------
async function decode(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    return img;
  } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
function drawScaled(img, w, h, read = true) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = ctx2d(c, read); x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, w, h);
  return c;
}
function fit(w, h, maxSide) { const s = Math.min(1, maxSide / Math.max(w, h)); return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))]; }

async function exifDate(file) {
  try {
    const buf = new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i++) s += buf[i] >= 32 && buf[i] < 127 ? String.fromCharCode(buf[i]) : ' ';
    const m = s.match(/(20\d\d|19\d\d):(\d\d):(\d\d) \d\d:\d\d:\d\d/);
    if (m) return [m[1], m[2], m[3]];
  } catch (e) {}
  const d = new Date(file.lastModified || Date.now());
  return [String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')];
}

async function openFile(file) {
  if (!engine) return;
  busy(true, '读取照片…');
  try {
    const img = await decode(file);
    state.file = file;
    let W = img.naturalWidth, H = img.naturalHeight;
    const lim = Math.min(engine.maxTex, 16384);
    if (W * H > MAX_AREA) { const s = Math.sqrt(MAX_AREA / (W * H)); W = Math.floor(W * s); H = Math.floor(H * s); }
    if (Math.max(W, H) > lim) { const s = lim / Math.max(W, H); W = Math.floor(W * s); H = Math.floor(H * s); }
    state.fullW = W; state.fullH = H;
    const [pw, ph] = fit(W, H, PREVIEW_MAX);
    const pc = drawScaled(img, pw, ph);
    state.prevW = pw; state.prevH = ph;
    state.prevPixels = new Uint8Array(ctx2d(pc, true).getImageData(0, 0, pw, ph).data.buffer);
    engine.setImage(state.prevPixels, pw, ph);
    const [aw, ah] = fit(pw, ph, ANALYSIS_MAX);
    state.analysisCanvas = drawScaled(pc, aw, ah);
    state.faceSrc = pc;
    const d = await exifDate(file);
    state.dateText = `'${d[0].slice(2)} ${+d[1]} ${+d[2]}`;
    state.points = []; state.sel = -1; state.faces = 0;
    runAnalysis(null);
    $('#empty').style.display = 'none'; $('#wrap').style.display = 'block'; $('#compareBtn').style.display = 'block';
    $('#saveBtn').disabled = false;
    layout(); buildStrip(); applyFilterDefaults(); refreshPanels(); render();
    busy(false);
    detectPerson(); // 后台加载人物识别，完成后自动更新
  } catch (e) {
    busy(false); alert('打不开这张照片：' + e.message);
  }
}

function runAnalysis(personMask) {
  const c = state.analysisCanvas, w = c.width, h = c.height;
  const data = ctx2d(c, true).getImageData(0, 0, w, h).data;
  const a = analyze(data, w, h, personMask);
  a.stats.faces = state.faces || 0;
  state.stats = a.stats;
  state.rec = recommend(a.stats);
  thumbVer++;
  engine.setAnalysis(a);
}

// ---------- 人物识别（MediaPipe，本地运行）----------
async function getSegmenter() {
  if (state.personModel) return state.personModel;
  const { FilesetResolver, ImageSegmenter } = await import('./lib/vision_bundle.js');
  const base = new URL('./', location.href).href;
  const fileset = await FilesetResolver.forVisionTasks(base + 'lib/wasm');
  state.personModel = await ImageSegmenter.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: base + 'models/selfie_segmenter.tflite', delegate: 'CPU' },
    runningMode: 'IMAGE', outputCategoryMask: false, outputConfidenceMasks: true,
  });
  return state.personModel;
}
// 人脸检测：人物模型会把杯子、树、食物、雕像当成人，所以只有找到人脸才按人像处理
async function getFaceDetector() {
  if (state.faceModel) return state.faceModel;
  const { FilesetResolver, FaceDetector } = await import('./lib/vision_bundle.js');
  const base = new URL('./', location.href).href;
  const fileset = await FilesetResolver.forVisionTasks(base + 'lib/wasm');
  state.faceModel = await FaceDetector.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: base + 'models/face_detector.tflite', delegate: 'CPU' },
    runningMode: 'IMAGE', minDetectionConfidence: 0.6,
  });
  return state.faceModel;
}
async function detectPerson() {
  const file = state.file;
  setBadgeExtra('识别人物中…');
  try {
    const seg = await getSegmenter();
    if (file !== state.file) return;
    let hasFace = true;
    try { const fd = await getFaceDetector(); if (file !== state.file) return; state.faces = countFaces(fd, state.faceSrc, state.faceSrc.width, state.faceSrc.height); hasFace = state.faces > 0; }
    catch (e) { console.warn('face model', e); }
    const c = state.analysisCanvas;
    const res = seg.segment(c);
    const m = res.confidenceMasks[res.confidenceMasks.length - 1];
    const arr = m.getAsFloat32Array(); const mw = m.width, mh = m.height;
    const person = resampleMask(arr, mw, mh, c.width, c.height);
    res.close && res.close();
    let sum = 0; for (let i = 0; i < person.length; i++) sum += person[i];
    runAnalysis(!hasFace ? false : sum / person.length > 0.01 ? person : null);
    state.personOk = true;
    setBadgeExtra('');
    buildStrip(); refreshPanels(); render();
  } catch (e) {
    console.warn('person model', e);
    state.personOk = false;
    setBadgeExtra('人物识别没加载成功，先用颜色估算');
    setTimeout(() => setBadgeExtra(''), 4000);
  }
}

// ---------- 参数 ----------
function uniforms(f = state.filter, strength = state.strength / 100, withUser = true) {
  return adapt(f, state.stats, {
    adaptive: state.adaptive, strength,
    adj: withUser ? state.adj : ADJ_DEFAULT,
    region: withUser ? state.region : null,
    sil: state.sil,
  });
}
function pointsUniform() {
  return state.points.map(p => ({ x: p.x, y: p.y, r: p.r, ev: p.ev, sat: p.sat, temp: p.temp }));
}

// ---------- 布局与渲染 ----------
function layout() {
  if (!state.prevW) return;
  const st = $('#stage').getBoundingClientRect();
  const availW = st.width - 16, availH = st.height - 16;
  const s = Math.min(availW / state.prevW, availH / state.prevH);
  const cw = Math.floor(state.prevW * s), ch = Math.floor(state.prevH * s);
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  view.style.width = cw + 'px'; view.style.height = ch + 'px';
  const k = Math.min(1, PREVIEW_MAX / Math.max(cw * dpr, ch * dpr));
  view.width = Math.round(cw * dpr * k); view.height = Math.round(ch * dpr * k);
  state.cssW = cw; state.cssH = ch;
  drawPoints(); drawDate();
}
let raf = 0;
function render() {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    if (!state.stats) return;
    const { u, notes } = uniforms();
    state.notes = notes;
    engine.render(u, { bypass: state.bypass, showMask: state.showMask, points: pointsUniform() });
    drawBadges();
  });
}

let badgeExtra = '';
function setBadgeExtra(t) { badgeExtra = t; drawBadges(); }
function drawBadges() {
  const b = $('#badges'); b.innerHTML = '';
  const add = (t, cls) => { const s = document.createElement('span'); s.textContent = t; if (cls) s.className = cls; b.appendChild(s); };
  if (state.bypass) { add('原图'); return; }
  describe(state.stats).forEach(t => add(t));
  if (state.adaptive && !state.filter.none && state.notes.length) add('已自动：' + state.notes.join(' · '), 'do');
  if (!state.adaptive && !state.filter.none) add('固定模板（没有自适应）');
  const r = state.rec.find(x => x.id === state.filter.id);
  if (r) add('推荐理由：' + r.why, 'rec');
  if (badgeExtra) add(badgeExtra);
}

// ---------- 滤镜条 ----------
let thumbVer = 0;
const items = new Map();
function itemFor(f) {
  if (items.has(f.id)) return items.get(f.id);
  const it = document.createElement('div'); it.className = 'fItem'; it.dataset.id = f.id;
  it.innerHTML = `<div class="tw"><canvas width="136" height="136"></canvas><b class="recTag">荐</b></div><div class="nm">${f.name}</div>`;
  // 点一下选滤镜；按住半秒浮起，左右拖动换位置
  it.addEventListener('click', e => { if (dragJustEnded) { e.preventDefault(); return; } selectFilter(f); });
  it.addEventListener('contextmenu', e => e.preventDefault());
  holdToDrag(it, () => startStripDrag(it));
  items.set(f.id, it);
  return it;
}
function stripIds() {
  const recIds = state.showRec && state.stats ? state.rec.map(r => r.id) : [];
  if (state.cat === 'all') return ['none', ...recIds, ...state.order.filter(id => !recIds.includes(id))];
  const cat = CATS.find(c => c[0] === state.cat);
  return ['none', 'auto', ...state.order.filter(id => cat[2].includes(id))];
}
function buildStrip() {
  const strip = $('#strip');
  const recIds = state.showRec ? state.rec.map(r => r.id) : [];
  const ids = stripIds();
  strip.replaceChildren(...ids.map(id => itemFor(FILTERS.find(f => f.id === id))));
  [...strip.children].forEach((it, i) => it.classList.toggle('rec', state.cat === 'all' && i >= 1 && i <= recIds.length));
  [...strip.children].forEach(it => it.classList.toggle('on', it.dataset.id === state.filter.id));
  if (!state.stats) return;
  const T = 136, w = state.prevW, h = state.prevH;
  const crop = w > h ? [(1 - h / w) / 2, 0, h / w, 1] : [0, (1 - w / h) / 2, 1, w / h];
  const key = thumbVer + '_' + state.adaptive + '_' + state.sil.mode;
  [...strip.children].forEach(it => {
    if (it.dataset.key === key) return;
    const f = FILTERS.find(x => x.id === it.dataset.id);
    const { u } = uniforms(f, 0.8, false);
    const px = engine.renderPixels(u, T, T, { crop, fullW: state.fullW, fullH: state.fullH });
    it.querySelector('canvas').getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px.buffer), T, T), 0, 0);
    it.dataset.key = key;
  });
}
function buildCats() {
  const box = $('#cats'); box.innerHTML = '';
  CATS.forEach(([id, name]) => {
    const b = document.createElement('button'); b.className = 'chip' + (state.cat === id ? ' on' : ''); b.textContent = name;
    b.onclick = () => { state.cat = id; buildCats(); buildStrip(); $('#strip').scrollLeft = 0; };
    box.appendChild(b);
  });
  const so = document.createElement('button'); so.className = 'chip sort'; so.textContent = '排序';
  so.onclick = openSort; box.appendChild(so);
}
let toastT = 0;
function toast(t) { const el = $('#toast'); el.textContent = t; el.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => { el.style.display = 'none'; }, 1800); }

// ---------- 拖动换位置（手指和鼠标都能用）----------
// 滤镜条：按住约半秒不动 → 浮起，然后左右拖；还没到半秒就移动手指 → 当作正常左右滑动
let dragJustEnded = false, lastTouch = 0;
function holdToDrag(el, onStart) {
  let timer = 0, sx = 0, sy = 0, armed = false;
  const cancel = () => { clearTimeout(timer); armed = false; };
  el.addEventListener('touchstart', e => {
    lastTouch = Date.now(); if (rd || e.touches.length > 1) return;
    const t = e.touches[0]; sx = t.clientX; sy = t.clientY; armed = true;
    timer = setTimeout(() => { if (armed) { armed = false; onStart(); dragMove(sx, sy); } }, 450);
  }, { passive: true });
  el.addEventListener('touchmove', e => {
    const t = e.touches[0];
    if (rd) { e.preventDefault(); dragMove(t.clientX, t.clientY); return; }
    if (armed && Math.hypot(t.clientX - sx, t.clientY - sy) > 8) cancel();
  }, { passive: false });
  el.addEventListener('touchend', e => { cancel(); if (rd) { e.preventDefault(); dragEnd(); } });
  el.addEventListener('touchcancel', () => { cancel(); if (rd) dragEnd(); });
  el.addEventListener('mousedown', e => {
    if (Date.now() - lastTouch < 800 || e.button !== 0) return;
    sx = e.clientX; sy = e.clientY; armed = true;
    const mm = ev => { if (rd) dragMove(ev.clientX, ev.clientY); else if (armed && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 8) cancel(); };
    const mu = () => { cancel(); window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); if (rd) dragEnd(); };
    window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
    timer = setTimeout(() => { if (armed) { armed = false; onStart(); dragMove(sx, sy); } }, 450);
  });
}
// 排序列表：按住右边的把手直接拖
function handleDrag(h, row) {
  h.addEventListener('touchstart', e => { lastTouch = Date.now(); e.preventDefault(); startListDrag(row); dragMove(e.touches[0].clientX, e.touches[0].clientY); }, { passive: false });
  h.addEventListener('touchmove', e => { if (rd) { e.preventDefault(); dragMove(e.touches[0].clientX, e.touches[0].clientY); } }, { passive: false });
  h.addEventListener('touchend', () => { if (rd) dragEnd(); });
  h.addEventListener('touchcancel', () => { if (rd) dragEnd(); });
  h.addEventListener('mousedown', e => {
    if (Date.now() - lastTouch < 800 || e.button !== 0) return;
    e.preventDefault(); startListDrag(row); dragMove(e.clientX, e.clientY);
    const mm = ev => dragMove(ev.clientX, ev.clientY);
    const mu = () => { window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); dragEnd(); };
    window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
  });
}

let rd = null;
// 滤镜条里能拖的：原图、推荐的、分类里固定的「智能」不能拖
function stripMovable(el) {
  if (!el) return false;
  if (el.classList.contains('rec') || el.dataset.id === 'none') return false;
  if (state.cat !== 'all' && el.dataset.id === 'auto') return false;
  return true;
}
function startStripDrag(el) {
  if (!stripMovable(el)) { toast(el.dataset.id === 'none' ? '原图固定在最前面' : '这里是自动推荐的，要拖就去后面找它'); return; }
  const strip = $('#strip');
  rd = { el, box: strip, axis: 'x', list: () => [...strip.children].filter(stripMovable), x: 0, y: 0, raf: 0 };
  el.classList.add('lifted'); strip.classList.add('dragging');
  if (navigator.vibrate) navigator.vibrate(15);
  autoScroll();
}
function startListDrag(row) {
  const L = $('#sortList');
  rd = { el: row, box: L, axis: 'y', list: () => [...L.children], x: 0, y: 0, raf: 0 };
  row.classList.add('lifted'); L.classList.add('dragging');
  autoScroll();
}
function dragMove(x, y) {
  if (!rd) return; rd.x = x; rd.y = y; placeAt();
}
// 手指经过别的滤镜一半的位置，就把浮起的那个挪过去
function placeAt() {
  const { el, axis } = rd, p = axis === 'x' ? rd.x : rd.y;
  const others = rd.list().filter(o => o !== el);
  let before = null;
  for (const o of others) {
    const r = o.getBoundingClientRect(), mid = axis === 'x' ? r.left + r.width / 2 : r.top + r.height / 2;
    if (p < mid) { before = o; break; }
  }
  if (before) { if (el.nextElementSibling !== before) before.before(el); }
  else { const last = others[others.length - 1]; if (last && last.nextElementSibling !== el) last.after(el); }
}
// 拖到边上时自动滚动
function autoScroll() {
  if (!rd) return;
  const r = rd.box.getBoundingClientRect(), edge = 44;
  const p = rd.axis === 'x' ? rd.x : rd.y, a = rd.axis === 'x' ? r.left : r.top, b = rd.axis === 'x' ? r.right : r.bottom;
  let v = 0;
  if (p && p < a + edge) v = -Math.ceil((a + edge - p) / 4);
  else if (p && p > b - edge) v = Math.ceil((p - (b - edge)) / 4);
  if (v) { if (rd.axis === 'x') rd.box.scrollLeft += v; else rd.box.scrollTop += v; placeAt(); }
  rd.raf = requestAnimationFrame(autoScroll);
}
function dragEnd() {
  if (!rd) return;
  const { el, box, axis } = rd; cancelAnimationFrame(rd.raf); rd = null;
  el.classList.remove('lifted'); box.classList.remove('dragging');
  dragJustEnded = true; setTimeout(() => { dragJustEnded = false; }, 350);
  const id = el.dataset.id;
  if (axis === 'y') {
    state.order = [...box.children].map(r => r.dataset.id); saveOrder(); buildSortList(); buildStrip();
    return;
  }
  // 滤镜条：按松手后旁边是谁，放进总顺序（分类里拖也会改总顺序）
  const seq = [...box.children].filter(stripMovable).map(e => e.dataset.id);
  const k = seq.indexOf(id), o = state.order.filter(x => x !== id);
  if (seq[k + 1]) o.splice(o.indexOf(seq[k + 1]), 0, id);
  else if (seq[k - 1]) o.splice(o.indexOf(seq[k - 1]) + 1, 0, id);
  else o.push(id);
  state.order = o; saveOrder(); buildStrip();
}

// ---------- 排序页 ----------
function openSort() { buildSortList(); $('#sortSheet').classList.remove('hidden'); }
function buildSortList() {
  const L = $('#sortList'); L.innerHTML = '';
  $('#recToggle').checked = state.showRec;
  state.order.forEach((id, i) => {
    const f = FILTERS.find(x => x.id === id);
    const row = document.createElement('div'); row.className = 'sRow';
    const src = items.get(id)?.querySelector('canvas');
    const c = document.createElement('canvas'); c.width = c.height = 68;
    if (src && state.stats) c.getContext('2d').drawImage(src, 0, 0, 68, 68);
    const nm = document.createElement('div'); nm.className = 'sName'; nm.textContent = `${i + 1}. ${f.name}`;
    row.dataset.id = id;
    const top = document.createElement('button'); top.className = 'pill'; top.textContent = '置顶'; top.disabled = i === 0;
    top.onclick = () => { moveFilter(id, 0); buildSortList(); buildStrip(); };
    const h = document.createElement('div'); h.className = 'handle'; h.innerHTML = '<span></span><span></span><span></span>';
    row.append(c, nm, top, h);
    handleDrag(h, row);
    L.appendChild(row);
  });
}
$('#sortDone').onclick = () => $('#sortSheet').classList.add('hidden');
$('#sortReset').onclick = () => { localStorage.removeItem('zsy-filter-order'); state.order = loadOrder(); buildSortList(); buildStrip(); };
$('#recToggle').onchange = e => { state.showRec = e.target.checked; localStorage.setItem('zsy-show-rec', state.showRec ? '1' : '0'); buildStrip(); };

// ---------- 剪影设置 ----------
let silDepthSl;
function buildSil() {
  const row = $('#silModes'); row.innerHTML = '';
  SIL_MODES.forEach((m, i) => {
    const b = document.createElement('button'); b.className = 'chip' + (state.sil.mode === i ? ' on' : ''); b.textContent = m.name;
    b.onclick = () => { state.sil.mode = i; buildSil(); render(); const it = items.get('silhouette'); if (it) { it.dataset.key = ''; buildStrip(); } };
    row.appendChild(b);
  });
  $('#silRow').style.display = state.filter.sil ? 'block' : 'none';
}

function selectFilter(f) {
  state.filter = f;
  state.region.skinKeep = null;
  applyFilterDefaults();
  [...$('#strip').children].forEach(it => it.classList.toggle('on', it.dataset.id === f.id));
  buildSil(); refreshPanels(); render();
}
function applyFilterDefaults() {
  if (!state.dateTouched) { state.date = !!state.filter.date; $('#dateToggle').checked = state.date; drawDate(); }
}

// ---------- 面板 ----------
let strengthSl;
function buildPanels() {
  strengthSl = slider($('#strengthSlot'), { label: '滤镜强度', min: 0, max: 100, value: state.strength, def: 80, fmt: v => v + '%', onInput: v => { state.strength = v; render(); } });
  $('#adaptiveToggle').addEventListener('change', e => { state.adaptive = e.target.checked; buildStrip(); render(); });
  silDepthSl = slider($('#silDepth'), { label: '剪影深浅', min: 0, max: 100, value: state.sil.depth, def: 90, fmt: v => v + '%', onInput: v => { state.sil.depth = v; render(); } });

  const A = [
    ['exposure', '曝光'], ['contrast', '对比度'], ['highlights', '高光'], ['shadows', '阴影'], ['temp', '色温'], ['tint', '色调（绿↔粉）'],
    ['sat', '饱和度'], ['clarity', '清晰度'], ['grain', '颗粒', 0, 100], ['vignette', '暗角'], ['soft', '柔光', 0, 100],
  ];
  const list = $('#adjustList');
  const resetRow = document.createElement('div'); resetRow.className = 'btnRow';
  resetRow.innerHTML = '<button class="pill" id="resetAdj">全部还原</button><span class="small">双击名字可单独还原</span>';
  list.appendChild(resetRow);
  state.adjSl = {};
  A.forEach(([k, label, min = -100, max = 100]) => {
    state.adjSl[k] = slider(list, { label, min, max, value: state.adj[k], fmt: signed, onInput: v => { state.adj[k] = v; render(); } });
  });
  $('#resetAdj').addEventListener('click', () => { state.adj = { ...ADJ_DEFAULT }; Object.entries(state.adjSl).forEach(([k, s]) => s.set(0)); render(); });

  const R = $('#regionList');
  state.regSl = {
    skinKeep: slider(R, { label: '皮肤保持原色（越高越自然）', min: 0, max: 100, value: 55, def: 55, fmt: v => v + '%', onInput: v => { state.region.skinKeep = v; render(); } }),
    person: slider(R, { label: '人物上的滤镜强度', min: 0, max: 150, value: 100, def: 100, fmt: v => v + '%', onInput: v => { state.region.person = v; render(); } }),
    sky: slider(R, { label: '天空上的滤镜强度', min: 0, max: 150, value: 100, def: 100, fmt: v => v + '%', onInput: v => { state.region.sky = v; render(); } }),
    bg: slider(R, { label: '背景上的滤镜强度', min: 0, max: 150, value: 100, def: 100, fmt: v => v + '%', onInput: v => { state.region.bg = v; render(); } }),
  };
  $('#maskToggle').addEventListener('change', e => { state.showMask = e.target.checked; render(); });
  $('#dateToggle').addEventListener('change', e => { state.date = e.target.checked; state.dateTouched = true; drawDate(); });
}
function refreshPanels() {
  const f = state.filter;
  const keep = state.region.skinKeep ?? Math.round((f.bw ? 0 : f.skinKeep) * 100);
  state.regSl.skinKeep.set(keep);
  const s = state.stats;
  if (s) {
    const person = s.personFrac > 0.04 ? (s.hasPersonModel ? '已识别（智能识别）' : '已识别') : (s.skinFrac > 0.02 ? '只找到皮肤（按颜色）' : '没有识别到');
    $('#regionInfo').innerHTML = `人物：${person}　天空：${s.skyFrac > 0.03 ? '已识别' : '没有识别到'}<br>打开「显示识别区域」可以看：红=皮肤 绿=人物 黄=天空`;
  }
  buildLocalPanel();
}

// ---------- 局部调整点 ----------
function buildLocalPanel() {
  const L = $('#localList'); L.innerHTML = '';
  const p = state.points[state.sel];
  if (!p) {
    if (state.points.length) {
      const r = document.createElement('div'); r.className = 'btnRow';
      r.innerHTML = '<button class="pill" id="clearPts">清除全部调整点</button>'; L.appendChild(r);
      $('#clearPts').onclick = () => { state.points = []; state.sel = -1; drawPoints(); buildLocalPanel(); render(); };
    }
    return;
  }
  const r = document.createElement('div'); r.className = 'btnRow';
  r.innerHTML = `<span class="small">调整点 ${state.sel + 1}</span><button class="pill" id="delPt">删除这个点</button>`; L.appendChild(r);
  $('#delPt').onclick = () => { state.points.splice(state.sel, 1); state.sel = -1; drawPoints(); buildLocalPanel(); render(); };
  slider(L, { label: '范围大小', min: 5, max: 80, value: Math.round(p.r * 100), def: 25, fmt: v => v, onInput: v => { p.r = v / 100; drawPoints(); render(); } });
  slider(L, { label: '亮度', min: -100, max: 100, value: Math.round(p.ev / 1.5 * 100), fmt: signed, onInput: v => { p.ev = v / 100 * 1.5; render(); } });
  slider(L, { label: '饱和度', min: -100, max: 100, value: Math.round(p.sat * 100), fmt: signed, onInput: v => { p.sat = v / 100; render(); } });
  slider(L, { label: '色温（冷↔暖）', min: -100, max: 100, value: Math.round(p.temp * 100), fmt: signed, onInput: v => { p.temp = v / 100; render(); } });
}
function drawPoints() {
  const box = $('#points'); box.innerHTML = '';
  if (state.tab !== 'local') return;
  const short = Math.min(state.cssW, state.cssH);
  state.points.forEach((p, i) => {
    const d = document.createElement('div'); d.className = 'pt' + (i === state.sel ? ' sel' : '');
    d.style.left = p.x * state.cssW + 'px'; d.style.top = p.y * state.cssH + 'px'; box.appendChild(d);
    if (i === state.sel) {
      const r = document.createElement('div'); r.className = 'ring'; const R = p.r * short;
      r.style.left = (p.x * state.cssW - R) + 'px'; r.style.top = (p.y * state.cssH - R) + 'px'; r.style.width = r.style.height = 2 * R + 'px';
      box.appendChild(r);
    }
  });
}
function drawDate() {
  const el = $('#dateStamp');
  if (!state.date || !state.cssW) { el.style.display = 'none'; return; }
  const short = Math.min(state.cssW, state.cssH);
  el.textContent = state.dateText; el.style.display = 'block';
  el.style.fontSize = short * 0.045 + 'px';
  el.style.right = state.cssW * 0.04 + 'px'; el.style.bottom = state.cssH * 0.04 + 'px';
}

// ---------- 手势 ----------
let drag = null, holdTimer = 0;
view.addEventListener('pointerdown', e => {
  if (!state.stats) return;
  const r = view.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
  if (state.tab === 'local') {
    const hit = state.points.findIndex(p => Math.hypot((p.x - x) * r.width, (p.y - y) * r.height) < 24);
    if (hit >= 0) state.sel = hit;
    else if (state.points.length < 4) { state.points.push({ x, y, r: 0.25, ev: 0.4, sat: 0, temp: 0 }); state.sel = state.points.length - 1; }
    else { state.sel = -1; }
    drag = state.sel >= 0 ? { i: state.sel } : null;
    view.setPointerCapture(e.pointerId);
    drawPoints(); buildLocalPanel(); render();
  } else {
    holdTimer = setTimeout(() => { state.bypass = true; render(); }, 180);
  }
});
view.addEventListener('pointermove', e => {
  if (!drag) return;
  const r = view.getBoundingClientRect();
  const p = state.points[drag.i]; p.x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); p.y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
  drawPoints(); render();
});
const endPress = () => { drag = null; clearTimeout(holdTimer); if (state.bypass) { state.bypass = false; render(); } };
view.addEventListener('pointerup', endPress); view.addEventListener('pointercancel', endPress);
const cmp = $('#compareBtn');
cmp.addEventListener('pointerdown', e => { e.preventDefault(); state.bypass = true; render(); });
['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => cmp.addEventListener(ev, () => { state.bypass = false; render(); }));
cmp.addEventListener('contextmenu', e => e.preventDefault());

document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => {
  state.tab = b.dataset.tab;
  document.querySelectorAll('#tabs button').forEach(x => x.classList.toggle('on', x === b));
  document.querySelectorAll('.pane').forEach(p => p.classList.toggle('on', p.dataset.pane === state.tab));
  drawPoints();
}));
document.querySelector('.pane[data-pane=filter]').classList.add('on');

$('#openBtn').addEventListener('click', () => $('#fileInput').click());
$('#fileInput').addEventListener('change', e => { const f = e.target.files[0]; if (f) openFile(f); e.target.value = ''; });
window.addEventListener('resize', () => { layout(); render(); });

function busy(on, t = '处理中…') { const b = $('#busy'); b.textContent = t; b.style.display = on ? 'flex' : 'none'; }

// ---------- 导出全尺寸 ----------
let exported = null;
async function exportImage() {
  busy(true, '正在生成原尺寸照片…');
  await new Promise(r => setTimeout(r, 30));
  try {
    const img = await decode(state.file);
    const W = state.fullW, H = state.fullH;
    let c = drawScaled(img, W, H);
    let px = new Uint8Array(ctx2d(c, true).getImageData(0, 0, W, H).data.buffer);
    c.width = c.height = 1; c = null;
    engine.setImage(px, W, H); px = null;
    const { u } = uniforms();
    const out = engine.renderPixels(u, W, H, { fullW: W, fullH: H, points: pointsUniform() });
    engine.setImage(state.prevPixels, state.prevW, state.prevH);
    const oc = document.createElement('canvas'); oc.width = W; oc.height = H;
    const ox = ctx2d(oc, false);
    ox.putImageData(mkImageData(new Uint8ClampedArray(out.buffer), W, H), 0, 0);
    if (state.date) {
      const short = Math.min(W, H), fs = Math.round(short * 0.045);
      ox.font = `bold ${fs}px "Courier New", monospace`; ox.textAlign = 'right'; ox.textBaseline = 'bottom';
      ox.shadowColor = 'rgba(255,110,20,0.9)'; ox.shadowBlur = fs * 0.25; ox.fillStyle = '#ff9a2e';
      ox.fillText(state.dateText, W - W * 0.04, H - H * 0.04);
    }
    const blob = await new Promise(r => oc.toBlob(r, 'image/jpeg', 0.95));
    oc.width = oc.height = 1;
    if (!blob) throw new Error('生成图片失败（可能照片太大）');
    const name = (state.file.name || 'photo').replace(/\.[^.]+$/, '') + '_' + state.filter.name.replace(/\s/g, '') + '.jpg';
    exported = new File([blob], name, { type: 'image/jpeg' });
    const url = URL.createObjectURL(blob);
    $('#resultImg').src = url;
    $('#sheet').classList.remove('hidden');
  } catch (e) {
    engine.setImage(state.prevPixels, state.prevW, state.prevH);
    alert('保存失败：' + e.message);
  } finally { busy(false); render(); }
}
$('#saveBtn').addEventListener('click', exportImage);
$('#shareBtn').addEventListener('click', async () => {
  if (!exported) return;
  if (navigator.canShare && navigator.canShare({ files: [exported] })) {
    try { await navigator.share({ files: [exported] }); } catch (e) { /* 用户取消 */ }
  } else {
    const a = document.createElement('a'); a.href = URL.createObjectURL(exported); a.download = exported.name; a.click();
  }
});
$('#closeSheet').addEventListener('click', () => { $('#sheet').classList.add('hidden'); });

buildPanels();
buildCats();
buildStrip();
buildSil();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

// 测试用接口
window.__app = { state, openFile, selectFilter, FILTERS, exportImage, engine, uniforms, render, detectPerson, buildStrip, moveFilter, openSort };
