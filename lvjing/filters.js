// 滤镜定义 + 自适应参数计算
// 每个滤镜写的是“想要的效果”（目标亮度、对比、色调），
// adapt() 根据每张照片自己的亮度、色偏、明暗分布算出这张照片该用的参数。

import { linOf } from './analyze.js';

const D = {
  mid: 0.46, contrast: 0.1, fade: 0, white: 1, sat: 1, vib: 0, temp: 0, tint: 0,
  sh: [0, 0, 0], hi: [0, 0, 0], hue: {}, bw: 0, bwMix: [0.3, 0.59, 0.11],
  grain: 0, vignette: 0, bloom: 0, bloomTint: [1, 1, 1], soft: 0, ca: 0, clarity: 0,
  skinKeep: 0.55, date: false,
};
// 色相分段：红 橙 黄 绿 青 蓝 紫 品红；值为 [色相偏移(度), 饱和度倍数, 亮度偏移]
const BANDS = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'magenta'];

const RAW = [
  { id: 'none', name: '原图', none: true },
  { id: 'auto', name: '智能优化', mid: 0.47, contrast: 0.08, sat: 1.04, vib: 0.15, clarity: 0.12, skinKeep: 0.3 },
  { id: 'ccd_cool', name: 'CCD 冷白', mid: 0.5, contrast: 0.26, sat: 1.05, temp: -0.03, tint: -0.008, sh: [-0.01, 0.01, 0.035], hi: [0.01, 0.015, 0.025], white: 0.985,
    bloom: 0.35, bloomTint: [0.9, 0.96, 1], ca: 0.6, grain: 0.035, vignette: 0.1, clarity: 0.18, hue: { blue: [-6, 1.1, 0], green: [8, 0.95, 0] }, date: true },
  { id: 'ccd_warm', name: 'CCD 暖闪', mid: 0.5, contrast: 0.3, sat: 1.14, temp: 0.035, sh: [0.005, 0, -0.01], hi: [0.03, 0.015, -0.01],
    bloom: 0.45, bloomTint: [1, 0.88, 0.76], ca: 0.45, grain: 0.03, vignette: 0.16, clarity: 0.12, hue: { red: [0, 1.1, 0], orange: [0, 1.05, 0.01] }, date: true },
  { id: 'fuji', name: '富士胶片', mid: 0.45, contrast: 0.2, sat: 0.86, fade: 0.02, sh: [-0.012, 0.012, 0.02], hi: [0.015, 0.01, -0.012],
    hue: { green: [10, 0.8, -0.02], cyan: [0, 0.9, 0], blue: [-4, 0.92, 0], red: [0, 1.06, 0] }, grain: 0.022, vignette: 0.08 },
  { id: 'kodak', name: '柯达暖金', mid: 0.48, contrast: 0.13, sat: 1.08, temp: 0.04, fade: 0.035, sh: [0.012, 0.002, -0.012], hi: [0.03, 0.016, -0.02],
    hue: { yellow: [-4, 1.15, 0.02], orange: [0, 1.05, 0], green: [-10, 0.9, 0] }, grain: 0.045, soft: 0.1, vignette: 0.12 },
  { id: 'jp_fresh', name: '日系清新', mid: 0.58, contrast: -0.12, sat: 0.82, temp: -0.015, tint: -0.008, fade: 0.07, white: 0.985,
    sh: [-0.005, 0.02, 0.03], hue: { green: [15, 0.85, 0.02], blue: [0, 0.9, 0.03], cyan: [0, 0.9, 0.02] }, soft: 0.08, skinKeep: 0.7 },
  { id: 'jp_cream', name: '日系奶油', mid: 0.57, contrast: -0.08, sat: 0.88, temp: 0.03, tint: 0.006, fade: 0.06, hi: [0.02, 0.014, 0],
    soft: 0.22, bloom: 0.15, bloomTint: [1, 0.93, 0.85], skinKeep: 0.65 },
  { id: 'hk', name: '港风', mid: 0.42, contrast: 0.36, sat: 1.15, temp: 0.03, sh: [-0.012, 0.022, 0], hi: [0.04, 0.012, -0.03],
    hue: { red: [-5, 1.2, 0], green: [10, 0.9, -0.02], blue: [0, 0.9, 0] }, vignette: 0.26, grain: 0.035, bloom: 0.2, bloomTint: [1, 0.85, 0.7] },
  { id: 'polaroid', name: '拍立得', mid: 0.5, contrast: 0.05, fade: 0.1, white: 0.95, sat: 0.85, sh: [-0.012, 0.01, 0.04], hi: [0.04, 0.02, -0.02],
    vignette: 0.2, grain: 0.03, soft: 0.12 },
  { id: 'teal_orange', name: '青橙电影', mid: 0.44, contrast: 0.25, sat: 1.05, fade: 0.02, sh: [-0.02, 0.02, 0.05], hi: [0.04, 0.015, -0.03],
    hue: { orange: [0, 1.1, 0], yellow: [-10, 1, 0], green: [30, 0.75, -0.02], blue: [-10, 1.1, -0.02], cyan: [0, 1.1, 0] }, vignette: 0.15, skinKeep: 0.6 },
  { id: 'vintage', name: '复古褪色', mid: 0.48, contrast: 0.05, fade: 0.12, white: 0.93, sat: 0.7, temp: 0.045, sh: [0.02, 0.01, -0.01],
    grain: 0.05, vignette: 0.25, soft: 0.1 },
  { id: 'bw', name: '黑白经典', bw: 1, mid: 0.46, contrast: 0.35, clarity: 0.2, bwMix: [0.35, 0.5, 0.15], vignette: 0.12, grain: 0.015, skinKeep: 0 },
  { id: 'bw_film', name: '黑白胶片', bw: 1, mid: 0.48, contrast: 0.18, fade: 0.05, grain: 0.07, bwMix: [0.42, 0.45, 0.13], soft: 0.1, vignette: 0.18, skinKeep: 0 },
  { id: 'night', name: '夜景氛围', mid: 0.32, contrast: 0.2, sat: 1.1, sh: [-0.01, 0, 0.04], hi: [0.04, 0.02, -0.01], bloom: 0.5, bloomTint: [1, 0.85, 0.7],
    hue: { blue: [-10, 1.15, 0], orange: [0, 1.2, 0] }, clarity: 0.1, grain: 0.02 },
  { id: 'food', name: '美食鲜亮', mid: 0.53, contrast: 0.18, sat: 1.15, vib: 0.25, temp: 0.025, clarity: 0.25,
    hue: { red: [0, 1.12, 0], orange: [0, 1.12, 0.01], yellow: [0, 1.1, 0.01], green: [0, 1.1, 0] }, vignette: 0.08 },
  { id: 'forest', name: '森系', mid: 0.48, contrast: 0.05, sat: 0.8, temp: 0.01, tint: -0.015, fade: 0.05, sh: [0, 0.015, 0],
    hue: { green: [-12, 0.8, -0.03], yellow: [0, 0.85, 0] }, grain: 0.025, soft: 0.08 },
  { id: 'scenery', name: '蓝天风景', mid: 0.46, contrast: 0.22, sat: 1.1, vib: 0.3, clarity: 0.3,
    hue: { blue: [0, 1.25, -0.06], cyan: [0, 1.15, -0.02], green: [-5, 1.1, 0] }, skyBoost: 1 },
  // ---- 第二批：市面主流风格 ----
  { id: 'fuji_cn', name: '富士经典负片', mid: 0.45, contrast: 0.28, sat: 0.8, fade: 0.03, sh: [0, 0.01, 0.03], hi: [0.03, 0.015, -0.01],
    hue: { red: [-4, 1.1, -0.02], yellow: [-6, 0.9, 0], green: [-8, 0.7, -0.03], cyan: [0, 0.8, 0], blue: [-6, 0.85, -0.02] }, grain: 0.03, vignette: 0.1 },
  { id: 'portra', name: '柯达 Portra', mid: 0.5, contrast: 0.06, sat: 0.9, temp: 0.015, fade: 0.03, sh: [0.005, 0.005, 0.01], hi: [0.02, 0.012, -0.005],
    hue: { orange: [2, 0.95, 0.02], red: [0, 0.95, 0], green: [-6, 0.85, 0], blue: [-4, 0.85, 0.01] }, soft: 0.06, grain: 0.03, skinKeep: 0.4 },
  { id: 'vsco', name: 'VSCO 低饱和', mid: 0.5, contrast: 0.04, sat: 0.72, fade: 0.08, white: 0.97, temp: 0.005, sh: [-0.005, 0.005, 0.015],
    hue: { green: [10, 0.7, 0], blue: [0, 0.8, 0.02] }, grain: 0.02 },
  { id: 'kr_pink', name: '韩系粉嫩', mid: 0.58, contrast: -0.08, sat: 0.92, tint: -0.012, fade: 0.05, hi: [0.02, 0.01, 0.015],
    hue: { red: [-6, 1.05, 0.02], orange: [0, 0.95, 0.03], magenta: [0, 1.1, 0.02] }, soft: 0.15, bloom: 0.1, bloomTint: [1, 0.9, 0.95], skinKeep: 0.5 },
  { id: 'morandi', name: '莫兰迪高级灰', mid: 0.5, contrast: -0.02, sat: 0.55, fade: 0.09, white: 0.95, temp: 0.01, sh: [0.01, 0.01, 0.01],
    hue: { green: [-6, 0.85, 0], blue: [0, 0.85, 0.02] }, grain: 0.02 },
  { id: 'moody', name: '暗调情绪', mid: 0.36, contrast: 0.3, sat: 0.75, fade: 0.04, sh: [-0.01, 0.01, 0.03], hi: [0.02, 0.012, -0.01],
    hue: { green: [-15, 0.55, -0.06], yellow: [-8, 0.8, -0.03], blue: [-5, 0.85, -0.04] }, vignette: 0.3, grain: 0.03, skinKeep: 0.5 },
  { id: 'black_gold', name: '黑金夜景', mid: 0.36, contrast: 0.3, sat: 1.05, sh: [0, -0.005, -0.02], hi: [0.03, 0.015, -0.02],
    hue: { red: [12, 0.9, 0], orange: [0, 1.25, 0.02], yellow: [-18, 1.1, 0], green: [-50, 0.25, -0.05], cyan: [0, 0.05, -0.08], blue: [0, 0.05, -0.1], purple: [0, 0.1, -0.06], magenta: [20, 0.3, -0.04] },
    bloom: 0.35, bloomTint: [1, 0.8, 0.5], vignette: 0.2, skinKeep: 0.6 },
  { id: 'cyberpunk', name: '赛博朋克', mid: 0.38, contrast: 0.25, sat: 1.2, temp: -0.03, tint: -0.02, sh: [0.01, -0.01, 0.05], hi: [0.04, -0.005, 0.04],
    hue: { red: [-15, 1.2, 0], orange: [-25, 1.1, 0], yellow: [-40, 0.8, 0], green: [60, 0.5, -0.05], cyan: [10, 1.2, 0], blue: [15, 1.2, 0] },
    bloom: 0.4, bloomTint: [0.9, 0.6, 1], vignette: 0.2, skinKeep: 0.6 },
  { id: 'golden', name: '金色夕阳', mid: 0.5, contrast: 0.15, sat: 1.12, temp: 0.06, sh: [0.01, 0, -0.02], hi: [0.05, 0.025, -0.03],
    hue: { orange: [-3, 1.15, 0.02], yellow: [-8, 1.15, 0.02], blue: [10, 0.8, 0], green: [-15, 0.85, 0] }, bloom: 0.35, bloomTint: [1, 0.75, 0.45], vignette: 0.12, skinKeep: 0.45 },
  { id: 'sea_blue', name: '清透海蓝', mid: 0.55, contrast: 0.12, temp: -0.025, vib: 0.2, fade: 0.02, hi: [0, 0.01, 0.02], clarity: 0.1,
    hue: { blue: [-8, 1.2, 0.02], cyan: [-5, 1.25, 0.03], green: [20, 0.85, 0] }, skinKeep: 0.6 },
  { id: 'us_retro', name: '美式复古', mid: 0.47, contrast: 0.18, sat: 0.95, temp: 0.035, fade: 0.08, white: 0.95, sh: [0.02, 0.01, -0.02], hi: [0.03, 0.02, -0.03],
    hue: { red: [5, 1.1, -0.02], orange: [0, 1.1, 0], blue: [10, 0.75, 0], green: [-20, 0.8, 0] }, grain: 0.06, vignette: 0.22, soft: 0.08 },
  { id: 'silhouette', name: '剪影', mid: 0.42, contrast: 0.25, sat: 1.15, temp: 0.02, sil: true, skinKeep: 0 },
];

// 分类（一个滤镜可以在几个分类里）
export const CATS = [
  ['all', '全部'],
  ['portrait', '人像', ['portra', 'jp_cream', 'jp_fresh', 'kr_pink', 'vsco', 'ccd_cool', 'ccd_warm', 'polaroid', 'fuji_cn']],
  ['film', '胶片', ['fuji', 'fuji_cn', 'kodak', 'portra', 'polaroid', 'vintage', 'us_retro', 'hk', 'bw_film']],
  ['scenery', '风景', ['scenery', 'sea_blue', 'golden', 'forest', 'teal_orange', 'fuji_cn', 'morandi', 'silhouette']],
  ['night', '夜景', ['night', 'black_gold', 'cyberpunk', 'moody', 'hk']],
  ['food', '美食', ['food', 'kodak', 'jp_cream', 'us_retro']],
  ['bw', '黑白', ['bw', 'bw_film']],
  ['creative', '创意', ['silhouette', 'cyberpunk', 'black_gold', 'teal_orange', 'moody', 'morandi', 'vsco']],
];
// 剪影背景
export const SIL_MODES = [
  { name: '原天空' },
  { name: '夕阳橙', top: [0.2, 0.16, 0.36], mid: [0.95, 0.45, 0.22], bot: [1, 0.8, 0.42] },
  { name: '蓝调', top: [0.05, 0.09, 0.25], mid: [0.2, 0.36, 0.66], bot: [0.62, 0.68, 0.86] },
  { name: '粉紫', top: [0.26, 0.18, 0.46], mid: [0.86, 0.46, 0.66], bot: [1, 0.76, 0.66] },
];

export const FILTERS = RAW.map(f => {
  const o = { ...D, ...f };
  o.hueArr = BANDS.map(b => (f.hue && f.hue[b]) || [0, 1, 0]);
  return o;
});

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// 用户“调节”面板的初始值
export const ADJ_DEFAULT = { exposure: 0, contrast: 0, highlights: 0, shadows: 0, temp: 0, tint: 0, sat: 0, clarity: 0, grain: 0, vignette: 0, soft: 0 };

// 返回：uniforms（给着色器）和 notes（自适应做了什么，给界面显示）
export function adapt(f, s, opts) {
  const { adaptive, strength, adj, region } = opts;
  const u = {
    wb: [1, 1, 1], ev: 0, personEV: 0, skyEV: 0, shadow: 0, high: 0, clarity: 0, skinSoft: 0, shoulder: 0,
    contrast: 0, pivot: 0.5, fade: 0, white: 1, sat: 1, vib: 0, temp: 0, tint: 0, bw: 0, sh: [0, 0, 0], hi: [0, 0, 0], bwMix: [0.3, 0.59, 0.11],
    hs: new Float32Array(8), hsat: new Float32Array(8).fill(1), hl: new Float32Array(8),
    strength: 0, skinKeep: 0, region: [1, 1, 1],
    postContrast: 0, postSat: 1, grain: 0, vignette: 0, bloom: 0, bloomTint: [1, 1, 1], soft: 0, ca: 0,
  };
  const notes = [];
  const k = strength; // 0..1

  if (!f.none) {
    if (adaptive && s) {
      // 1) 曝光：先判断原片是欠曝、过曝还是正常。正常的照片几乎不动，只修真正有问题的
      const evKey = Math.log2(linOf(0.46) / Math.pow(2, s.keyLog));
      const evHi = Math.log2(linOf(0.94) / linOf(Math.max(s.p97, 0.02))); // 亮部离过曝还有几档
      const lowKey = s.isNight || s.lowKey;                                // 夜景、剪影、展柜：暗是故意的
      const dusk = s.castRB < -0.3 && s.keyG < 0.3 && s.skyFrac > 0.03;     // 偏蓝、偏暗、有天空：傍晚、蓝调
      let ev;
      if (lowKey) ev = clamp(evHi * 0.3, 0, 0.3);
      else if (s.p97 < 0.8) {
        // 没有亮部：可能是拍暗了，也可能是雾天、夕阳、粉色天空这种本来就没有白色的氛围光。
        // 整张照片带明显颜色（偏暖/偏蓝）且中间调不暗 → 当作氛围，基本不动；偏蓝偏暗 → 傍晚，少提
        const tinted = Math.abs(s.castRB) > 0.35;
        ev = clamp(Math.min(Math.max(evKey * 0.8, evHi * 0.5), evHi * 0.7 + 0.2), 0, 1.4);
        if (tinted && s.keyG > 0.3) ev = Math.min(ev, 0.2);
        if (dusk) ev = Math.min(ev, 0.5);
      }
      else if (s.clip > 0.08 || s.p50 > 0.78) ev = clamp(evKey * 0.5, -1, 0);                             // 过曝
      else ev = clamp(Math.min(evKey * 0.2, Math.max(evHi, 0) + 0.2), -0.3, 0.3);                         // 正常
      // 再加上滤镜本身想要的明暗（日系更亮、夜景更暗），亮部没余量时少加
      let evIntent = Math.log2(linOf(f.mid) / linOf(0.46)) * 0.8;
      if (evIntent > 0) evIntent *= clamp(evHi / 0.6, 0.35, 1);
      ev = clamp(ev + evIntent, -1.2, 1.6);
      u.ev = ev * k;
      if (Math.abs(ev) > 0.15) notes.push(`亮度 ${ev > 0 ? '+' : ''}${ev.toFixed(1)}`);

      // 2) 局部明暗：只动真正的暗部和快要过曝的亮部，中间调不碰；暗调/剪影/大反差照片只轻提
      const p05lin = linOf(Math.max(s.p05, 0.004)) * Math.pow(2, ev);
      let shadow = clamp(Math.log2(0.015 / p05lin) * 0.35, 0, 0.6) + clamp(s.dark * 1.5, 0, 0.2);
      if (lowKey) shadow *= 0.35; else if (s.stdLog > 2.8) shadow *= 0.5;
      shadow = Math.min(shadow, 0.6);
      const p99lin = linOf(s.p99) * Math.pow(2, ev);
      const high = clamp(Math.log2(p99lin / 0.9) * 0.8, 0, 1) + clamp((s.clip - 0.01) * 4, 0, 0.4);
      u.shadow = shadow * k; u.high = high * k;
      if (shadow > 0.25) notes.push('暗部提亮');
      if (high > 0.25) notes.push('高光压回');

      // 3) 逆光人像：只看脸（皮肤）的亮度。脸本身够亮就不动，避免把黑衣服、深色外套提灰
      if (backlit(s)) {
        u.personEV = clamp(Math.log2(linOf(0.45) / Math.pow(2, s.skinKey)) * 0.6, 0, 0.8) * k;
        notes.push('人物补光');
      } else if (s.personFrac > 0.04 && s.skinKey != null && s.skinFrac > 0.004) {
        // 3b) 脸偏暗（昏暗室内、阴天）：只给人物轻轻补一点光，背景不跟着提亮，保留现场氛围
        const faceAfter = s.skinKey + ev;
        if (Math.pow(2, faceAfter) < linOf(0.38)) {
          u.personEV = clamp((Math.log2(linOf(0.42)) - faceAfter) * 0.5, 0, 0.4) * k;
          if (u.personEV > 0.12) notes.push('人脸补光');
        }
      }
      // 4) 天空过亮：单独压暗天空，找回云层
      if (s.skyFrac > 0.03 && s.skyLg > 0.8) { u.skyEV = -clamp((s.skyLg - 0.78) * 4, 0, 0.7) * k; notes.push('天空压暗'); }

      // 5) 白平衡：只纠正明显的偏色，而且只纠一部分。
      //    夕阳、暖灯、室内暖光、食物的暖调大多是想要的：小偏色不管，偏暖再减半；
      //    画面里能当参照的中性色（白墙、灰路面）太少时不纠（蓝天剪影、红日）；暗调照片不纠偏绿/偏紫
      const cast = s.castRB;
      const ref = clamp(((s.neutralFrac ?? 0.3) - 0.04) / 0.12, 0, 1);
      let corr = cast > 0 ? -clamp((cast - 0.3) * 0.25, 0, 0.15)      // 偏暖：大多是想要的，只纠一点
                          : clamp((-cast - 0.15) * 0.5, 0, 0.3);       // 偏蓝：阴天、背阴处常见，纠一半
      if (dusk || lowKey) corr = Math.min(corr, 0);                   // 傍晚的蓝、夜景的灯光色不纠
      corr *= ref * k;
      let tcorr = Math.abs(s.castG) > 0.2 && !lowKey ? -(s.castG - Math.sign(s.castG) * 0.2) * 0.3 : 0;
      tcorr = clamp(tcorr, -0.1, 0.1) * ref * k;
      u.wb = [Math.pow(2, corr / 2 - tcorr / 3), Math.pow(2, tcorr * 2 / 3), Math.pow(2, -corr / 2 - tcorr / 3)];
      if (corr < -0.04) notes.push('轻微去黄'); else if (corr > 0.04) notes.push('轻微去蓝');
      u.temp = f.temp; u.tint = f.tint;

      // 6) 对比度：原片平就稍微多加，原片反差大就稍微少加（暗调照片不减，免得黑色发灰）
      let dc = clamp((1.9 - s.stdLog) * 0.15, -0.15, 0.15);
      if (dc < 0 && lowKey) dc = 0;
      u.contrast = clamp(f.contrast + dc + (shadow + high) * 0.05, -0.45, 0.9);
      u.pivot = clamp(f.mid, 0.3, 0.65);

      // 7) 饱和度：只在原片很淡时稍补，很艳时稍减（最多 ±10%）
      u.sat = f.sat * clamp(Math.pow(0.2 / Math.max(s.chroma, 0.05), 0.15), 0.9, 1.1);
      u.vib = f.vib;

      // 8) 褪色、光晕、暗角、颗粒、清晰度按原片情况缩放
      u.fade = Math.max(f.fade - Math.max(s.p01 - 0.03, 0) * 0.8, 0);
      u.white = f.white;
      u.bloom = f.bloom * clamp(1.3 - s.clip * 10 - s.bright * 1.5, 0.25, 1.2);
      u.vignette = f.vignette * clamp((s.cornerRatio - 0.45) / 0.45, 0.2, 1);
      u.grain = f.grain * (s.p50 < 0.2 ? 0.75 : 1);
      u.clarity = f.clarity * (s.keyG < 0.25 ? 0.6 : 1) * k;
      u.skinSoft = s.skinFrac > 0.01 ? -0.18 * k : 0;
      u.shoulder = 1;
      // 有人脸时皮肤至少保留一半原色，滤镜的色调不会把脸染红染黄
      u.skinKeep = s.skinFrac > 0.01 ? Math.max(f.skinKeep, 0.5) : f.skinKeep;
      if (f.skyBoost && s.skyFrac > 0.03) { u.region[1] = 1.25; }
    } else {
      // 固定模板（和一般 App 一样，每张照片同样的参数）
      u.ev = Math.log2(linOf(f.mid) / linOf(0.46)) * 0.8 * k;
      u.contrast = f.contrast; u.pivot = 0.5; u.sat = f.sat; u.vib = f.vib; u.temp = f.temp; u.tint = f.tint;
      u.fade = f.fade; u.white = f.white; u.bloom = f.bloom; u.vignette = f.vignette; u.grain = f.grain;
      u.clarity = f.clarity * k; u.shoulder = 1; u.skinKeep = 0;
    }
    u.bw = f.bw; u.sh = f.sh; u.hi = f.hi; u.bwMix = f.bwMix; u.soft = f.soft; u.ca = f.ca; u.bloomTint = f.bloomTint;
    f.hueArr.forEach((b, i) => { u.hs[i] = b[0] / 360; u.hsat[i] = b[1]; u.hl[i] = b[2]; });
    u.strength = k;
    // 效果类按强度缩放
    u.grain *= k; u.vignette *= k; u.bloom *= k; u.soft *= k; u.ca *= k;
  }

  // 剪影
  if (f.sil) {
    const so = opts.sil || { mode: 0, depth: 90 };
    const m = SIL_MODES[so.mode] || SIL_MODES[0];
    u.sil = so.depth / 100; u.silMode = so.mode; u.silThr = s.silThr;
    if (so.mode > 0) { u.silTop = m.top; u.silMid = m.mid; u.silBot = m.bot; }
    // 原天空模式：天空本来没颜色（阴天、白天）时加一点暖色，像傍晚
    u.silWarm = adaptive ? clamp((0.2 - s.chroma) / 0.12, 0, 1) * (s.castRB < 0.3 ? 1 : 0.4) : 0.5;
    u.skinKeep = 0;
  }

  // 用户分区设置
  if (region) {
    u.region = [region.person / 100, (region.sky / 100) * u.region[1], region.bg / 100];
    if (region.skinKeep !== null && region.skinKeep !== undefined && !f.sil) u.skinKeep = region.skinKeep / 100;
  }
  if (u.bw > 0) u.skinKeep = 0;

  // 用户调节（叠加在自适应结果上）
  const a = adj;
  u.ev += a.exposure / 100 * 1.5;
  u.postContrast = a.contrast / 100 * 0.5;
  u.high += -a.highlights / 100 * 1.2;
  u.shadow += a.shadows / 100 * 1.4;
  const t = a.temp / 100 * 0.5, ti = a.tint / 100 * 0.3;
  u.wb = [u.wb[0] * Math.pow(2, t - ti / 3), u.wb[1] * Math.pow(2, ti * 2 / 3), u.wb[2] * Math.pow(2, -t - ti / 3)];
  u.postSat = a.sat <= -100 ? 0 : 1 + a.sat / 100 * (a.sat > 0 ? 0.8 : 1);
  u.clarity += a.clarity / 100 * 0.6;
  u.grain += a.grain / 100 * 0.1;
  u.vignette += a.vignette / 100 * 0.5;
  u.soft += a.soft / 100 * 0.5;
  if (Math.abs(a.exposure) + Math.abs(a.highlights) + Math.abs(a.shadows) > 0) u.shoulder = 1;
  return { u, notes };
}

// 逆光人像：有脸、脸偏暗、背景比脸亮很多
export function backlit(s) {
  return s.personFrac > 0.04 && s.skinKey !== null && s.bgKey !== null && s.skinFrac > 0.004 &&
    s.bgKey - s.skinKey > 1.2 && Math.pow(2, s.skinKey) < linOf(0.38);
}

// 照片识别结果（显示在照片上方）
export function describe(s) {
  if (!s) return [];
  const t = [];
  if (s.isNight) t.push('夜景');
  else if (s.keyG < 0.3) t.push('偏暗'); else if (s.keyG > 0.62) t.push('偏亮');
  if (s.clip > 0.03) t.push('高光过曝');
  if (s.castRB > 0.25) t.push('偏暖黄'); else if (s.castRB < -0.25) t.push('偏冷蓝');
  if (s.personFrac > 0.04) {
    t.push(backlit(s) ? '逆光人像' : '有人像');
  } else if (s.skinFrac > 0.02) t.push('有皮肤');
  if (s.skyFrac > 0.03) t.push('有天空');
  if (s.stdLog < 1.3) t.push('反差小'); else if (s.stdLog > 2.6) t.push('反差大');
  return t;
}

// ---------- 按照片特点推荐滤镜 ----------
// 返回 [{ id, why }]，最多 3 个；why 是给人看的一句理由
export function recommend(s) {
  if (!s) return [];
  const faces = s.faces || 0;
  const out = [];
  const add = (id, why, score) => { const o = out.find(x => x.id === id); if (o) { if (score > o.score) { o.score = score; o.why = why; } } else out.push({ id, why, score }); };
  const skyBright = s.skyFrac > 0.03 && s.skyLg > 0.6;
  const glow = s.bright > 0.08 && s.castRB > 0.3;              // 画面里有一大片暖色亮光（太阳、夕阳天空）
  const night = s.isNight && !glow;
  const warm = s.castRB > 0.2 && s.chroma > 0.15;
  const silFit = backlit(s) || (s.stdLog > 2.4 && (s.bright > 0.08 || skyBright) && (s.p50 < 0.4 || s.stdLog > 2.8));
  if (silFit && s.silFrac > 0.06 && s.silFrac < 0.85) add('silhouette', glow ? '逆光，主体偏暗' : '主体暗、天空亮', 8.5);
  if (glow) { add('golden', '夕阳暖光', 8); add('kodak', '夕阳暖光', 4); }
  else if (warm && !night && !faces) add('golden', '暖色调画面', 6);
  if (night) {
    const colorful = Math.abs(s.castG) > 0.2 || s.chroma > 0.2;
    add('black_gold', '夜景灯光', 7); add(colorful ? 'cyberpunk' : 'night', colorful ? '夜景彩色灯光' : '夜景', 6.5);
  } else if (Math.abs(s.castG) > 0.25 && s.chroma > 0.12) add('cyberpunk', '彩色灯光', 6);
  if (faces >= 3) { add('portra', '多人合影', 7); add('fuji_cn', '多人合影', 5); }
  else if (faces > 0) { add('portra', '人像', 7); add(s.keyG > 0.4 ? 'kr_pink' : 'jp_cream', '人像', 6); }
  if (!s.isNight && s.skyFrac > 0.08 && !glow) { add('scenery', '有天空', 6); add('sea_blue', '有天空', 5); }
  if (!faces && !s.skyFrac && warm && !s.isNight && !glow) add('food', '暖色、颜色多（像食物）', 5);
  if (s.chroma < 0.07 && !s.isNight) { add('morandi', '颜色本来就淡', 5); add('bw', '颜色本来就淡', 4.5); }
  if (s.lowKey && !night) add('moody', '暗调画面', 5);
  if (out.length < 3) { add('fuji', '常用百搭', 2); add('vsco', '常用百搭', 1.5); add('kodak', '常用百搭', 1); }
  return out.sort((a, b) => b.score - a.score).slice(0, 3);
}
