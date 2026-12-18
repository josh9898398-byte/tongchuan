// 今天吃什么 · 主程序（所有数据存在手机本地，不联网、不调 AI）
'use strict';

const KEY = 'jtcsm-v1';
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DAY = 864e5;

// ---------------- 本地存储 ----------------
const S = load();
function load() {
  let d = {};
  try { d = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { d = {}; }
  return Object.assign({
    history: [],                 // {t, mode:'takeout'|'cook', id, name, level}
    takeout: { meal: autoMeal(), budget: 0, cat: '随便', treat: false },
    cook: { n: 2, time: 0, cat: '都行', treat: false },
    menu: [],                    // 当前菜单的菜谱 id
    list: [],                    // {key, amts:[], done}
    pantryBuy: [],               // 常备调料里，这次要买的
    noProtein: [],               // 不吃的肉类
    noWords: '',                 // 不吃的食材关键词，用逗号隔开
    platforms: JSON.parse(JSON.stringify(DEFAULT_PLATFORMS)),
    tab: 'takeout'
  }, d);
}
function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} }

function autoMeal() {
  const h = new Date().getHours();
  if (h < 15) return 'lunch';
  if (h < 21) return 'dinner';
  return 'night';
}
const MEALS = { lunch: '午餐', dinner: '晚餐', night: '夜宵' };
const BUDGETS = ['不限', '≈R$30 内', '≈R$30–50', '≈R$50+'];
const LEVELS = { 1: ['l1', '很健康'], 2: ['l2', '均衡'], 3: ['l3', '放纵餐'] };
const CATS = { meat: '肉蛋海鲜', veg: '蔬菜水果', staple: '主食豆类', pantry: '调料干货' };

// ---------------- 小工具 ----------------
let toastT;
function toast(msg) {
  const el = $('#toast'); el.textContent = msg; el.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('show'), 2600);
}
async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) {
    const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', '');
    ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (e2) {}
    ta.remove(); return ok;
  }
}
function linkFor(p, q) { return p.url ? p.url.replace('{q}', encodeURIComponent(q)) : ''; }
function weightedPick(arr, wfn, n) {
  const pool = arr.map(x => ({ x, w: Math.max(0.0001, wfn(x)) })); const out = [];
  while (out.length < n && pool.length) {
    const total = pool.reduce((a, b) => a + b.w, 0); let r = Math.random() * total; let i = 0;
    for (; i < pool.length - 1; i++) { r -= pool[i].w; if (r <= 0) break; }
    out.push(pool[i].x); pool.splice(i, 1);
  }
  return out;
}
function daysAgo(id, mode) {
  const h = S.history.filter(x => x.id === id && (!mode || x.mode === mode));
  if (!h.length) return Infinity;
  return (Date.now() - Math.max(...h.map(x => x.t))) / DAY;
}
function lastEntry() { return S.history.length ? S.history[S.history.length - 1] : null; }
function noWords() { return S.noWords.split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean); }
function recipeBlocked(r) {
  if (S.noProtein.includes(r.protein)) return true;
  const w = noWords(); if (!w.length) return false;
  return r.ing.some(([k]) => { const g = ING[k]; return g && w.some(x => g.zh.includes(x) || g.pt.includes(x.toLowerCase())); });
}
function treatsThisMonth() {
  const d = new Date(); const start = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  return S.history.filter(x => x.t >= start && x.level === 3).length;
}
function weekCount(mode) {
  const d = new Date(); const dow = (d.getDay() + 6) % 7; // 周一开始
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate() - dow).getTime();
  return S.history.filter(x => x.t >= start && x.mode === mode).length;
}
function addHistory(mode, item) {
  S.history.push({ t: Date.now(), mode, id: item.id, name: item.zh, level: item.level });
  if (S.history.length > 400) S.history = S.history.slice(-400);
  save(); renderHeader();
}

// ---------------- 顶部 ----------------
function renderHeader() {
  const d = new Date(); const wd = '日一二三四五六'[d.getDay()];
  $('#sub').textContent = `${d.getMonth() + 1}月${d.getDate()}日 周${wd} · ${MEALS[autoMeal()]}时间`;
  $('#streak').innerHTML = `本周自己做 <b>${weekCount('cook')}</b> 次<br>点外卖 <b>${weekCount('takeout')}</b> 次`;
  const n = S.list.filter(x => !x.done && !isPantry(x)).length; const b = $('#listBadge');
  b.hidden = !n; b.textContent = n;
}

// ---------------- 选项按钮 ----------------
function chips(name, options, current) {
  return `<div class="chips">${options.map(([v, label]) =>
    `<button class="chip${String(v) === String(current) ? ' on' : ''}" data-set="${name}" data-v="${esc(v)}">${esc(label)}</button>`).join('')}</div>`;
}
function bindChips(root, obj, after) {
  root.querySelectorAll('[data-set]').forEach(b => b.onclick = () => {
    const k = b.dataset.set; const v = b.dataset.v; obj[k] = isNaN(+v) || v === '' ? v : +v;
    save(); after();
  });
}

// ================= 点外卖 =================
let TO = { picks: [], idx: 0, note: '' };
function takeoutCandidates(relax) {
  const o = S.takeout; let c = TAKEOUT.filter(x => o.treat ? true : x.level <= 2);
  c = c.filter(x => !S.noProtein.includes(x.protein));
  c = c.filter(x => x.meals.includes(o.meal));
  if (relax < 2 && o.budget) c = c.filter(x => x.budget === o.budget);
  if (relax < 1 && o.cat !== '随便') c = c.filter(x => x.cat === o.cat);
  c = c.filter(x => daysAgo(x.id, 'takeout') >= 3);
  return c;
}
function pickTakeout() {
  let c, relax = 0;
  for (; relax < 3; relax++) { c = takeoutCandidates(relax); if (c.length) break; }
  if (!c.length) c = TAKEOUT.filter(x => x.level <= (S.takeout.treat ? 3 : 2));
  TO.note = relax === 1 ? '这个口味里最近都吃过了，放宽了口味。' : relax >= 2 ? '条件太严，放宽了口味和预算。' : '';
  const last = lastEntry(); const lastTo = S.history.filter(x => x.mode === 'takeout').slice(-1)[0];
  const lastToItem = lastTo && TAKEOUT.find(x => x.id === lastTo.id);
  TO.picks = weightedPick(c, x => {
    let w = 1;
    if (x.level === 1) w *= 1.3;
    if (S.takeout.treat && x.level === 3) w *= 3;
    if (daysAgo(x.id, 'takeout') < 7) w *= 0.3;
    const lp = last && (TAKEOUT.find(y => y.id === last.id) || RECIPES.find(y => y.id === last.id));
    if (lp && lp.protein === x.protein) w *= 0.5;
    if (lastToItem && lastToItem.cat === x.cat) w *= 0.7;
    return w;
  }, 3);
  TO.idx = 0;
}
function viewTakeout() {
  const o = S.takeout; const v = $('#view');
  v.innerHTML = `
  <div class="card">
    <div class="opt"><label>哪一顿</label>${chips('meal', Object.entries(MEALS), o.meal)}</div>
    <div class="opt"><label>预算（大概，以店里价格为准）</label>${chips('budget', BUDGETS.map((b, i) => [i, b]), o.budget)}</div>
    <div class="opt"><label>想吃什么口味</label>${chips('cat', ['随便', '中餐', '巴西', '日式', '轻食', '汤'].map(x => [x, x]), o.cat)}</div>
    <div class="switch"><span>放纵一下（本月已放纵 ${treatsThisMonth()} 次，建议每月 1–2 次）</span><input type="checkbox" id="treat" ${o.treat ? 'checked' : ''}></div>
  </div>
  <button class="big" id="go">${TO.picks.length ? '换一个' : '帮我选'}</button>
  <div id="res"></div>`;
  bindChips(v, o, () => { TO.picks = []; viewTakeout(); });
  $('#treat').onchange = e => { o.treat = e.target.checked; TO.picks = []; save(); viewTakeout(); };
  $('#go').onclick = () => spinTakeout();
  if (TO.picks.length) renderTakeoutResult();
}
function spinTakeout() {
  pickTakeout();
  const res = $('#res'); const pool = takeoutCandidates(2).concat(TAKEOUT.filter(x => x.level <= 2));
  if (!TO.picks.length) { res.innerHTML = '<div class="empty"><div class="e">🤔</div>没有符合条件的，去「记录」里看看是不是排除太多了。</div>'; return; }
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { renderTakeoutResult(); return; }
  let i = 0; $('#go').disabled = true;
  const tick = () => {
    const x = pool[Math.floor(Math.random() * pool.length)];
    res.innerHTML = `<div class="card pick spin"><div class="name">${esc(x.zh)}</div><div class="pt">${esc(x.pt)}</div></div>`;
    if (++i < 12) setTimeout(tick, 40 + i * 9); else { $('#go').disabled = false; $('#go').textContent = '换一个'; renderTakeoutResult(); }
  };
  tick();
}
function platButtons(q, list) {
  return list.map((p, i) => p.url
    ? `<a class="plat" style="background:${esc(p.color || '#555')}" href="${esc(linkFor(p, q))}" target="_blank" rel="noopener">${esc(p.name)} 搜</a>`
    : `<button class="plat" style="background:${esc(p.color || '#555')};color:#2b2118" data-copy="${esc(q)}" data-pname="${esc(p.name)}">${esc(p.name)} 复制词</button>`).join('');
}
function bindCopy(root) {
  root.querySelectorAll('[data-copy]').forEach(b => b.onclick = async () => {
    const ok = await copy(b.dataset.copy);
    toast(ok ? `已复制「${b.dataset.copy}」，打开 ${b.dataset.pname || 'App'} 粘贴到搜索框` : '复制没成功，请手动输入：' + b.dataset.copy);
  });
}
function renderTakeoutResult() {
  const x = TO.picks[TO.idx]; if (!x) return; const [lc, lt] = LEVELS[x.level];
  const others = TO.picks.filter((_, i) => i !== TO.idx);
  const res = $('#res');
  res.innerHTML = `
  <div class="card pick">
    <div class="small">${TO.note ? esc(TO.note) : '今天就吃'}</div>
    <div class="name">${esc(x.zh)}</div>
    <div class="pt">${esc(x.pt)}</div>
    <div class="tags"><span class="tag ${lc}">${lt}</span><span class="tag">${esc(x.cat)}</span><span class="tag">${esc(x.protein)}</span><span class="tag">${BUDGETS[x.budget]}</span></div>
    <div class="why"><b>为什么：</b>${esc(x.why)}<br><b>点单时：</b>${esc(x.tip)}</div>
    <div class="row">${platButtons(x.q, S.platforms.takeout)}</div>
    <div class="alt">搜索词 <button data-copy="${esc(x.q)}" data-pname="外卖 App">${esc(x.q)} · 复制</button></div>
    <div class="alt">搜不到就换个词：${x.alt.map(a => S.platforms.takeout[0] && S.platforms.takeout[0].url
      ? `<a href="${esc(linkFor(S.platforms.takeout[0], a))}" target="_blank" rel="noopener">${esc(a)}</a>`
      : `<button data-copy="${esc(a)}">${esc(a)}</button>`).join('') || '—'}</div>
    <div class="row" style="margin-top:12px"><button class="btn green" id="eat">就吃这个 ✓</button></div>
  </div>
  ${others.length ? '<h2>也可以</h2>' + others.map(o => `<button class="card mini" style="width:100%;text-align:left" data-alt="${o.id}"><div><div class="t">${esc(o.zh)}</div><div class="s">${esc(o.pt)} · ${LEVELS[o.level][1]}</div></div><span class="muted">换成它 ›</span></button>`).join('') : ''}`;
  bindCopy(res);
  res.querySelectorAll('[data-alt]').forEach(b => b.onclick = () => { TO.idx = TO.picks.findIndex(p => p.id === b.dataset.alt); renderTakeoutResult(); });
  $('#eat').onclick = () => { addHistory('takeout', x); toast(`记下了：${x.zh}。点开上面的按钮去下单吧`); $('#eat').textContent = '已记下 ✓'; $('#eat').disabled = true; };
}

// ================= 自己做 =================
function cookPool(o, exclude) {
  return RECIPES.filter(r => (o.treat ? true : r.level <= 2) && !recipeBlocked(r) && !exclude.includes(r.id)
    && (o.time ? r.mins <= o.time : true) && (o.cat === '都行' ? true : r.cat === o.cat));
}
function slotsFor(n) { return n === 1 ? ['main'] : n === 2 ? ['main', 'side'] : ['main', 'main', 'side']; }
function fits(r, slot) { return slot === 'main' ? (r.type === 'main' || r.type === 'one') : (r.type === 'veg' || r.type === 'soup'); }
function pickRecipe(slot, chosen) {
  const o = S.cook; const ex = chosen.map(r => r.id);
  let pool = cookPool(o, ex).filter(r => fits(r, slot));
  if (!pool.length) pool = cookPool(Object.assign({}, o, { time: 0 }), ex).filter(r => fits(r, slot));
  if (!pool.length) pool = cookPool(Object.assign({}, o, { time: 0, cat: '都行' }), ex).filter(r => fits(r, slot));
  const fresh = pool.filter(r => daysAgo(r.id, 'cook') >= 7); if (fresh.length) pool = fresh;
  const proteins = chosen.map(r => r.protein);
  return weightedPick(pool, r => {
    let w = 1;
    if (proteins.includes(r.protein) && r.protein !== '素') w *= 0.15;
    if (r.level === 1) w *= 1.2;
    if (o.treat && r.level === 3) w *= 3;
    if (r.type === 'one' && chosen.length) w *= 0.3;
    return w;
  }, 1)[0];
}
function makeMenu() {
  const chosen = [];
  slotsFor(S.cook.n).forEach(s => { const r = pickRecipe(s, chosen); if (r) chosen.push(r); });
  S.menu = chosen.map(r => r.id); save();
}
function viewCook() {
  const o = S.cook; const v = $('#view'); const menu = S.menu.map(id => RECIPES.find(r => r.id === id)).filter(Boolean);
  v.innerHTML = `
  <div class="card">
    <div class="opt"><label>这顿做几道</label>${chips('n', [[1, '1 道'], [2, '1 荤 1 素'], [3, '2 荤 1 素']], o.n)}</div>
    <div class="opt"><label>有多少时间</label>${chips('time', [[0, '不限'], [20, '20 分钟内'], [40, '40 分钟内']], o.time)}</div>
    <div class="opt"><label>菜系</label>${chips('cat', ['都行', '中国菜', '巴西菜'].map(x => [x, x]), o.cat)}</div>
    <div class="switch"><span>放纵一下（可乐鸡翅这类）</span><input type="checkbox" id="treat" ${o.treat ? 'checked' : ''}></div>
  </div>
  <button class="big" id="go">${menu.length ? '整个换一套' : '生成菜单'}</button>
  <div id="menu">${menu.map(recipeCard).join('')}</div>
  ${menu.length ? `<div class="row" style="margin:4px 0 12px"><button class="btn main" id="toList">🛒 生成购物清单</button><button class="btn green" id="cooked">今天做了 ✓</button></div>
  <p class="small" style="text-align:center">少油少盐少糖 · 1–2 人份 · 食材都能在马瑙斯超市买到</p>` : ''}`;
  bindChips(v, o, viewCook);
  $('#treat').onchange = e => { o.treat = e.target.checked; save(); };
  $('#go').onclick = () => { makeMenu(); viewCook(); };
  v.querySelectorAll('[data-swap]').forEach(b => b.onclick = () => {
    const i = S.menu.indexOf(b.dataset.swap); const old = RECIPES.find(r => r.id === b.dataset.swap);
    const others = S.menu.filter(id => id !== old.id).map(id => RECIPES.find(r => r.id === id));
    const slot = (old.type === 'veg' || old.type === 'soup') ? 'side' : 'main';
    const r = pickRecipe(slot, others.concat([old]));
    if (r) { S.menu[i] = r.id; save(); viewCook(); } else toast('没有别的可换了，试试放宽时间或菜系');
  });
  if (menu.length) {
    $('#toList').onclick = () => { buildList(menu); setTab('list'); toast('清单好了，家里有的打个勾'); };
    $('#cooked').onclick = () => { menu.forEach(r => addHistory('cook', r)); toast('记下了，一周内不会再推这几道'); $('#cooked').disabled = true; $('#cooked').textContent = '已记下 ✓'; };
  }
}
function recipeCard(r) {
  const [lc, lt] = LEVELS[r.level];
  return `<div class="card recipe">
    <div class="head"><div><div class="name">${esc(r.zh)}</div><div class="pt">${esc(r.pt)}</div></div>
      <button class="btn ghost" data-swap="${r.id}" style="flex:none;padding:6px 10px;font-size:13px">换一道</button></div>
    <div class="tags"><span class="tag ${lc}">${lt}</span><span class="tag">${esc(r.cat)}</span><span class="tag">⏱ ${r.mins} 分钟</span><span class="tag">${({ main: '主菜', veg: '素菜', soup: '汤', one: '一碗搞定' })[r.type]}</span></div>
    <details><summary>食材（${r.ing.length} 样）›</summary><ul class="ingl">${r.ing.map(([k, a]) => `<li>${esc(ING[k].zh)} ${esc(a)} <span>${esc(ING[k].pt)}</span></li>`).join('')}</ul></details>
    <details><summary>做法（${r.steps.length} 步）›</summary><ol>${r.steps.map(s => `<li>${esc(s)}</li>`).join('')}</ol></details>
    <div class="tip">💡 ${esc(r.tip)}</div>
  </div>`;
}

// ================= 购物清单 =================
function buildList(menu) {
  const map = {};
  menu.forEach(r => r.ing.forEach(([k, a]) => { (map[k] = map[k] || { key: k, amts: [], from: [] }).amts.push(a); map[k].from.push(r.zh); }));
  S.list = Object.values(map).map(x => Object.assign(x, { done: false }));
  save(); renderHeader();
}
function isPantry(it) { return ING[it.key].pantry && !S.pantryBuy.includes(it.key); }
function viewList() {
  const v = $('#view');
  if (!S.list.length) { v.innerHTML = '<div class="empty"><div class="e">🛒</div>还没有清单。<br>去「自己做」生成菜单，再点「生成购物清单」。</div>'; return; }
  const buy = S.list.filter(it => !isPantry(it)); const home = S.list.filter(isPantry);
  const grocery = S.platforms.grocery[0];
  const groups = Object.keys(CATS).map(c => [c, buy.filter(it => ING[it.key].cat === c)]).filter(([, a]) => a.length);
  const left = buy.filter(it => !it.done).length;
  v.innerHTML = `
  <div class="card" style="display:flex;justify-content:space-between;align-items:center">
    <div><b style="font-size:18px">还要买 ${left} 样</b><div class="small">买好或家里有的，点左边的框勾掉</div></div>
    <button class="btn ghost" id="clear" style="flex:none">清空</button>
  </div>
  ${groups.map(([c, a]) => `<div class="group"><h3>${CATS[c]}</h3>${a.map(it => itemRow(it, grocery)).join('')}</div>`).join('')}
  ${home.length ? `<div class="group"><h3>家里常备（默认不买，要买就点「要买」）</h3>${home.map(it => `<div class="item"><div class="txt"><div class="zh">${esc(ING[it.key].zh)}</div><div class="ptn">${esc(ING[it.key].pt)}</div></div><button class="btn ghost" data-buy="${it.key}" style="flex:none;padding:6px 10px;font-size:13px">要买</button></div>`).join('')}</div>` : ''}
  <div class="row" style="margin-top:16px"><button class="btn" id="cpPt">复制清单（葡语）</button><button class="btn" id="cpZh">复制清单（中文）</button></div>
  <p class="small" style="text-align:center">葡语清单可以直接发给超市的 WhatsApp，或贴到备忘录里</p>`;
  v.querySelectorAll('[data-done]').forEach(cb => cb.onchange = () => { const it = S.list.find(x => x.key === cb.dataset.done); it.done = cb.checked; save(); renderHeader(); viewList(); });
  v.querySelectorAll('[data-buy]').forEach(b => b.onclick = () => { S.pantryBuy.push(b.dataset.buy); save(); viewList(); });
  bindCopy(v);
  $('#clear').onclick = () => { if (confirm('清空购物清单？')) { S.list = []; save(); renderHeader(); viewList(); } };
  const text = lang => Object.keys(CATS).flatMap(c => buy.filter(it => !it.done && ING[it.key].cat === c)).map(it => lang === 'pt' ? `- ${ING[it.key].pt}` : `- ${ING[it.key].zh}（${it.amts.join(' + ')}）`).join('\n');
  $('#cpPt').onclick = async () => toast(await copy('Lista de compras:\n' + text('pt')) ? '已复制葡语清单' : '复制没成功');
  $('#cpZh').onclick = async () => toast(await copy('购物清单：\n' + text('zh')) ? '已复制中文清单' : '复制没成功');
}
function itemRow(it, grocery) {
  const g = ING[it.key]; const q = g.pt;
  const btn = grocery && grocery.url ? `<a class="go" href="${esc(linkFor(grocery, q))}" target="_blank" rel="noopener">${esc(grocery.name.split(' ')[0])}</a>`
    : `<button class="go" data-copy="${esc(q)}" data-pname="${esc(grocery ? grocery.name : '买菜 App')}">复制</button>`;
  return `<div class="item${it.done ? ' done' : ''}"><input type="checkbox" data-done="${it.key}" ${it.done ? 'checked' : ''} aria-label="${esc(g.zh)}">
    <div class="txt"><div class="zh">${esc(g.zh)} <span class="amt">${esc(it.amts.join(' + '))}</span></div><div class="ptn">${esc(q)}</div></div>${it.done ? '' : btn}</div>`;
}

// ================= 记录和设置 =================
function viewMe() {
  const v = $('#view'); const h = S.history.slice().reverse().slice(0, 30);
  const P = ['鸡', '牛', '猪', '鱼', '虾', '蛋'];
  v.innerHTML = `
  <div class="stats">
    <div class="stat"><b>${weekCount('cook')}</b><span>本周自己做</span></div>
    <div class="stat"><b>${weekCount('takeout')}</b><span>本周点外卖</span></div>
    <div class="stat"><b>${treatsThisMonth()}</b><span>本月放纵餐</span></div>
  </div>
  <h2>最近吃过</h2>
  <div class="card">${h.length ? h.map(x => `<div class="hist"><div>${x.mode === 'cook' ? '🍳' : '🛵'} ${esc(x.name)}<div class="d">${new Date(x.t).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</div></div><button data-del="${x.t}" aria-label="删除">×</button></div>`).join('') : '<p class="muted">还没有记录。选好外卖点「就吃这个」，做完饭点「今天做了」，就会记在这里，下次不会老推同样的。</p>'}</div>
  <h2>不吃的东西</h2>
  <div class="card">
    <div class="opt"><label>不吃这些肉（点一下排除）</label><div class="chips">${P.map(p => `<button class="chip${S.noProtein.includes(p) ? ' on' : ''}" data-np="${p}">${S.noProtein.includes(p) ? '不吃' : ''}${p}</button>`).join('')}</div></div>
    <div class="setrow"><label>不吃的食材（用逗号隔开，比如：香菜，茄子）</label><input class="field" id="nw" value="${esc(S.noWords)}"></div>
  </div>
  <h2>平台链接</h2>
  <div class="card">
    <p class="small" style="margin-top:0">{q} 会换成搜索词。留空就只复制关键词，自己去 App 里粘贴。以后用美团、饿了么，改这里就行。</p>
    ${S.platforms.takeout.map((p, i) => `<div class="setrow"><label>外卖 · ${esc(p.name)}</label><input class="field" data-pl="takeout" data-i="${i}" value="${esc(p.url)}" placeholder="留空 = 复制关键词"></div>`).join('')}
    ${S.platforms.grocery.map((p, i) => `<div class="setrow"><label>买菜 · ${esc(p.name)}</label><input class="field" data-pl="grocery" data-i="${i}" value="${esc(p.url)}" placeholder="留空 = 复制关键词"></div>`).join('')}
    <button class="btn ghost" id="resetPl">恢复默认链接</button>
  </div>
  <div class="row" style="margin:8px 0 20px"><button class="btn ghost" id="wipe">清除全部记录</button></div>
  <p class="small" style="text-align:center">今天吃什么 v1.0 · 数据只存在这台手机上</p>`;
  v.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { S.history = S.history.filter(x => String(x.t) !== b.dataset.del); save(); renderHeader(); viewMe(); });
  v.querySelectorAll('[data-np]').forEach(b => b.onclick = () => { const p = b.dataset.np; S.noProtein = S.noProtein.includes(p) ? S.noProtein.filter(x => x !== p) : S.noProtein.concat(p); save(); viewMe(); });
  $('#nw').onchange = e => { S.noWords = e.target.value; save(); toast('记住了'); };
  v.querySelectorAll('[data-pl]').forEach(inp => inp.onchange = () => {
    const val = inp.value.trim();
    if (val && !/^https:\/\/[^\s]+$/.test(val)) { toast('链接要以 https:// 开头'); inp.value = S.platforms[inp.dataset.pl][inp.dataset.i].url; return; }
    S.platforms[inp.dataset.pl][inp.dataset.i].url = val; save(); toast('链接已保存');
  });
  $('#resetPl').onclick = () => { S.platforms = JSON.parse(JSON.stringify(DEFAULT_PLATFORMS)); save(); viewMe(); toast('已恢复默认'); };
  $('#wipe').onclick = () => { if (confirm('清除所有吃饭记录？清单和设置会保留。')) { S.history = []; save(); renderHeader(); viewMe(); } };
}

// ---------------- 切换页面 ----------------
const VIEWS = { takeout: viewTakeout, cook: viewCook, list: viewList, me: viewMe };
function setTab(t) {
  S.tab = VIEWS[t] ? t : 'takeout'; save();
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === S.tab));
  VIEWS[S.tab](); window.scrollTo(0, 0);
}
document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => setTab(b.dataset.tab));
S.takeout.meal = autoMeal();
renderHeader(); setTab(S.tab);
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
