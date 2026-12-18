// 照片分析：亮度分布、色偏、饱和度、皮肤/天空/人物区域、局部明暗底图
// 全部在手机本地计算，不上传任何数据。

const toLin = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
const LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) LUT[i] = toLin(i / 255);
export const toGamma = v => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(Math.max(v, 0), 1 / 2.4) - 0.055);
export const linOf = toLin;

// 分离式盒式模糊（边缘按实际数量归一化）
export function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0, cnt = 0;
    for (let x = 0; x <= Math.min(r, w - 1); x++) { sum += src[row + x]; cnt++; }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / cnt;
      const add = x + r + 1, rem = x - r;
      if (add < w) { sum += src[row + add]; cnt++; }
      if (rem >= 0) { sum -= src[row + rem]; cnt--; }
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0, cnt = 0;
    for (let y = 0; y <= Math.min(r, h - 1); y++) { sum += tmp[y * w + x]; cnt++; }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / cnt;
      const add = y + r + 1, rem = y - r;
      if (add < h) { sum += tmp[add * w + x]; cnt++; }
      if (rem >= 0) { sum -= tmp[rem * w + x]; cnt--; }
    }
  }
  return out;
}

// 引导滤波：保边平滑（用于局部明暗底图和区域边缘）
export function guided(I, p, w, h, r, eps) {
  const n = w * h;
  const II = new Float32Array(n), Ip = new Float32Array(n);
  for (let i = 0; i < n; i++) { II[i] = I[i] * I[i]; Ip[i] = I[i] * p[i]; }
  const mI = boxBlur(I, w, h, r), mp = boxBlur(p, w, h, r), mII = boxBlur(II, w, h, r), mIp = boxBlur(Ip, w, h, r);
  const a = new Float32Array(n), b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = mII[i] - mI[i] * mI[i], c = mIp[i] - mI[i] * mp[i];
    a[i] = c / (v + eps); b[i] = mp[i] - a[i] * mI[i];
  }
  const ma = boxBlur(a, w, h, r), mb = boxBlur(b, w, h, r);
  const q = new Float32Array(n);
  for (let i = 0; i < n; i++) q[i] = ma[i] * I[i] + mb[i];
  return q;
}

function percentile(hist, total, p) {
  let acc = 0; const target = total * p;
  for (let i = 0; i < hist.length; i++) { acc += hist[i]; if (acc >= target) return i / (hist.length - 1); }
  return 1;
}

// 把人物分割结果（任意尺寸）重采样到分析尺寸
export function resampleMask(src, sw, sh, w, h) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(sh - 1, Math.max(0, (y + 0.5) * sh / h - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(sw - 1, Math.max(0, (x + 0.5) * sw / w - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), tx = fx - x0;
      const a = src[y0 * sw + x0] * (1 - tx) + src[y0 * sw + x1] * tx;
      const b = src[y1 * sw + x0] * (1 - tx) + src[y1 * sw + x1] * tx;
      out[y * w + x] = a * (1 - ty) + b * ty;
    }
  }
  return out;
}

// data: RGBA Uint8 (分析图，长边约 512)；person: Float32 / null（没跑人物识别）/ false（识别过，照片里没有人脸）
const PERSON_MIN_SKIN = 0.05;
export function analyze(data, w, h, person) {
  const n = w * h;
  const noFace = person === false; if (noFace) person = null;
  const R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n), L = new Float32Array(n), Lg = new Float32Array(n);
  const logL = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = LUT[data[i * 4]], g = LUT[data[i * 4 + 1]], b = LUT[data[i * 4 + 2]];
    R[i] = r; G[i] = g; B[i] = b;
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    L[i] = l; Lg[i] = toGamma(l);
    logL[i] = Math.log2(Math.max(l, 1 / 1024));
  }

  // ---- 皮肤（颜色模型 × 人物区域）----
  let skin = new Float32Array(n);
  let skinInP = 0, pSum0 = 0;
  for (let i = 0; i < n; i++) {
    const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    const Y = 0.299 * r + 0.587 * g + 0.114 * b;
    const Cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    const Cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
    const d = ((Cb - 108) / 11) ** 2 + ((Cr - 150) / 10) ** 2;
    let s = Math.exp(-0.5 * d);
    if (!(r > g && g >= b * 0.9) || Y < 35 || Y > 250) s *= 0.15;
    s = s > 0.25 ? Math.min(1, s * 1.4) : s * 0.4;
    if (person) { skinInP += s * person[i]; pSum0 += person[i]; }
    skin[i] = s;
  }
  // 人物模型偶尔会把杯子、树、食物、雕像认成人：人物区域里几乎没有皮肤颜色时，不当人像处理
  const skinInPerson = pSum0 > 0 ? skinInP / pSum0 : 0;
  if (person && skinInPerson < PERSON_MIN_SKIN) person = null;
  // 确认没有人脸时不找皮肤（否则粉色天空、橙色沙发、食物会被当成皮肤）
  for (let i = 0; i < n; i++) skin[i] = noFace ? 0 : person ? skin[i] * Math.min(1, person[i] * 1.3) : skin[i] * 0.7;
  skin = boxBlur(skin, w, h, 1);

  // ---- 天空（亮、偏蓝或灰白、平滑、和顶部相连）----
  const grad = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const dx = x < w - 1 ? Math.abs(Lg[i + 1] - Lg[i]) : 0;
    const dy = y < h - 1 ? Math.abs(Lg[i + w] - Lg[i]) : 0;
    grad[i] = dx + dy;
  }
  const gradB = boxBlur(grad, w, h, 2);
  const cand = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const r = data[i * 4] / 255, g = data[i * 4 + 1] / 255, b = data[i * 4 + 2] / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), sat = mx > 0 ? (mx - mn) / mx : 0;
    const blue = b > r + 0.04 && b >= g - 0.04 && Lg[i] > 0.35;
    const overcast = Lg[i] > 0.72 && sat < 0.14;
    const smooth = gradB[i] < 0.035;
    const notPerson = !person || person[i] < 0.4;
    if ((blue || overcast) && smooth && notPerson && (skin[i] < 0.3)) cand[i] = 1;
  }
  const skyBin = new Float32Array(n);
  const queue = new Int32Array(n); let qh = 0, qt = 0;
  const seedRows = Math.max(1, Math.round(h * 0.12));
  for (let y = 0; y < seedRows; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (cand[i]) { skyBin[i] = 1; queue[qt++] = i; }
  }
  while (qh < qt) {
    const i = queue[qh++]; const x = i % w, y = (i / w) | 0;
    const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
    for (const j of nb) {
      if (j < 0 || skyBin[j] || !cand[j]) continue;
      if (Math.abs(Lg[j] - Lg[i]) > 0.05) continue;
      skyBin[j] = 1; queue[qt++] = j;
    }
  }
  let skyCount = 0; for (let i = 0; i < n; i++) skyCount += skyBin[i];
  let sky = skyCount / n > 0.02 ? boxBlur(skyBin, w, h, 2) : new Float32Array(n);

  // 用图像亮度做引导，让区域边缘贴合物体
  const guide = Lg;
  const rr = Math.max(4, Math.round(Math.max(w, h) / 64));
  if (person) person = clamp01(guided(guide, person, w, h, rr, 0.004));
  skin = clamp01(guided(guide, skin, w, h, Math.max(2, rr >> 1), 0.006));
  if (skyCount / n > 0.02) sky = clamp01(guided(guide, sky, w, h, rr, 0.004));

  // ---- 局部明暗底图：对数亮度的保边平滑 ----
  const lnorm = new Float32Array(n);
  for (let i = 0; i < n; i++) lnorm[i] = (logL[i] + 10) / 10;
  const baseR = Math.max(6, Math.round(Math.max(w, h) / 22));
  const baseN = guided(lnorm, lnorm, w, h, baseR, 0.003);
  const base = new Float32Array(n);
  for (let i = 0; i < n; i++) base[i] = baseN[i] * 10 - 10;

  // ---- 剪影前景：人物 + 比天空暗得多的部分（大津法自动找亮暗分界）----
  const SB = 128, sh0 = new Float64Array(SB);
  for (let i = 0; i < n; i++) sh0[Math.max(0, Math.min(SB - 1, Math.floor((base[i] + 10) / 10 * SB)))]++;
  let sAll = 0; for (let i = 0; i < SB; i++) sAll += i * sh0[i];
  let wB = 0, sBk = 0, best = -1, bi = SB >> 1;
  for (let i = 0; i < SB; i++) {
    wB += sh0[i]; if (!wB) continue; const wF = n - wB; if (!wF) break;
    sBk += i * sh0[i]; const mB = sBk / wB, mF = (sAll - sBk) / wF; const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > best) { best = v; bi = i; }
  }
  const silThr = (bi + 0.5) / SB * 10 - 10;
  let fg = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = Math.min(1, Math.max(0, (base[i] - (silThr - 0.5)) / 1.0)); const dk = (1 - t * t * (3 - 2 * t)) * (1 - sky[i]);
    fg[i] = person ? Math.max(person[i], dk) : dk;
  }
  fg = clamp01(guided(guide, fg, w, h, Math.max(3, rr >> 1), 0.003));
  let fgSum = 0; for (let i = 0; i < n; i++) fgSum += fg[i];

  // ---- 模糊图（柔光、光晕用），尺寸缩小 4 倍 ----
  const bw = Math.max(8, Math.round(w / 4)), bh = Math.max(8, Math.round(h / 4));
  const sR = new Float32Array(bw * bh), sG = new Float32Array(bw * bh), sB = new Float32Array(bw * bh), sH = new Float32Array(bw * bh);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    let r = 0, g = 0, b = 0, hl = 0, c = 0;
    for (let yy = Math.floor(y * h / bh); yy < Math.floor((y + 1) * h / bh); yy++)
      for (let xx = Math.floor(x * w / bw); xx < Math.floor((x + 1) * w / bw); xx++) {
        const i = yy * w + xx; r += R[i]; g += G[i]; b += B[i];
        hl += Math.max(0, L[i] - 0.55) * 2.2; c++;
      }
    const k = y * bw + x; sR[k] = r / c; sG[k] = g / c; sB[k] = b / c; sH[k] = hl / c;
  }
  const br = Math.max(2, Math.round(bw / 40));
  let bR = sR, bG = sG, bB = sB, bH = sH;
  for (let k = 0; k < 3; k++) { bR = boxBlur(bR, bw, bh, br); bG = boxBlur(bG, bw, bh, br); bB = boxBlur(bB, bw, bh, br); bH = boxBlur(bH, bw, bh, br * 2); }
  const blur = new Float32Array(bw * bh * 4);
  for (let i = 0; i < bw * bh; i++) { blur[i * 4] = bR[i]; blur[i * 4 + 1] = bG[i]; blur[i * 4 + 2] = bB[i]; blur[i * 4 + 3] = bH[i]; }

  // ---- 统计 ----
  const hist = new Float64Array(256); let total = 0;
  let wsum = 0, logSum = 0, logSq = 0;
  let clip = 0, dark = 0, bright = 0;
  let nr = 0, ng = 0, nb = 0, ncount = 0;
  let chroma = 0, ccount = 0;
  let personSum = 0, skinW = 0, skinLog = 0, personW = 0, personLog = 0, bgW = 0, bgLog = 0, skyW = 0, skyLg = 0;
  let cornerSum = 0, cornerN = 0, centerSum = 0, centerN = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const lg = Lg[i];
    hist[Math.min(255, Math.round(lg * 255))]++; total++;
    if (lg > 0.97) clip++;
    if (lg < 0.06) dark++;
    if (lg > 0.85) bright++;
    const dxn = (x / w - 0.5) * 2, dyn = (y / h - 0.5) * 2;
    const dist = Math.min(1, Math.sqrt(dxn * dxn + dyn * dyn) / 1.414);
    const p = person ? person[i] : 0;
    let wt = (1 + 0.8 * (1 - dist)) * (1 + 2 * skin[i]) * (1 - 0.6 * sky[i]);
    const lc = Math.max(-9, Math.min(0, logL[i]));
    wsum += wt; logSum += wt * lc; logSq += wt * lc * lc;
    const r = data[i * 4] / 255, g = data[i * 4 + 1] / 255, b = data[i * 4 + 2] / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (lg > 0.08) { chroma += mx - mn; ccount++; }
    const sat = mx > 0 ? (mx - mn) / mx : 0;
    if (sat < 0.3 && lg > 0.15 && lg < 0.92 && mx < 0.97 && skin[i] < 0.3 && sky[i] < 0.3) { nr += R[i]; ng += G[i]; nb += B[i]; ncount++; }
    skinW += skin[i]; skinLog += skin[i] * lc;
    if (person) {
      personSum += p; const pw = p * (0.15 + skin[i]); personW += pw; personLog += pw * lc;
      const bgw = (1 - p) * (1 - sky[i]); bgW += bgw; bgLog += bgw * lc;
    }
    skyW += sky[i]; skyLg += sky[i] * lg;
    if (dist > 0.85) { cornerSum += L[i]; cornerN++; }
    if (dist < 0.35) { centerSum += L[i]; centerN++; }
  }
  const keyLog = logSum / wsum;
  const stdLog = Math.sqrt(Math.max(0, logSq / wsum - keyLog * keyLog));
  const castRB = ncount > n * 0.02 ? Math.log2((nr + 1e-4) / (nb + 1e-4)) : 0;
  const castG = ncount > n * 0.02 ? Math.log2((ng + 1e-4) / ((nr + nb) / 2 + 1e-4)) : 0;
  const stats = {
    w, h,
    keyLog,
    keyG: toGamma(Math.pow(2, keyLog)),
    stdLog,
    p01: percentile(hist, total, 0.01), p05: percentile(hist, total, 0.05), p50: percentile(hist, total, 0.5),
    p95: percentile(hist, total, 0.95), p97: percentile(hist, total, 0.97), p99: percentile(hist, total, 0.99),
    clip: clip / n, dark: dark / n, bright: bright / n,
    castRB, castG,
    chroma: ccount ? chroma / ccount : 0.2,
    skinFrac: skinW / n,
    skinKey: skinW > n * 0.004 ? skinLog / skinW : null,
    personFrac: person ? personSum / n : 0,
    personKey: person && personW > 1 ? personLog / personW : null,
    bgKey: person && bgW > 1 ? bgLog / bgW : null,
    skyFrac: skyW / n,
    skyLg: skyW > 1 ? skyLg / skyW : 0,
    cornerRatio: centerN && cornerN ? (cornerSum / cornerN) / (centerSum / centerN + 1e-4) : 1,
    hasPersonModel: !!person,
    skinInPerson,
    neutralFrac: ncount / n,
    silThr, silFrac: fgSum / n,
  };
  // 夜景：整体很暗又有亮灯。画面里有一大片亮天空的是白天的逆光/剪影，不算夜景
  stats.isNight = stats.p50 < 0.2 && stats.p99 > 0.75 && !(stats.skyFrac > 0.05 && stats.skyLg > 0.7);
  // 暗调：大面积纯黑（剪影、展柜、暗角落），多半是故意的，不该大幅提亮
  stats.lowKey = stats.dark > 0.25 || stats.p50 < 0.12;

  const mask = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    mask[i * 4] = Math.round(skin[i] * 255);
    mask[i * 4 + 1] = Math.round(sky[i] * 255);
    mask[i * 4 + 2] = Math.round((person ? person[i] : 0) * 255);
    mask[i * 4 + 3] = Math.round(fg[i] * 255);
  }
  return { stats, w, h, base, mask, blur, bw, bh };
}

function clamp01(a) { for (let i = 0; i < a.length; i++) a[i] = a[i] < 0 ? 0 : a[i] > 1 ? 1 : a[i]; return a; }

// ---------- 人脸计数：整图 + 3x3 重叠切块（找远处、合影里的小脸） ----------
// detector：MediaPipe FaceDetector（full-range 模型，minDetectionConfidence 0.6）
export function countFaces(detector, img, W, H) {
  const boxes = [];
  const add = (dets, ox, oy, sx, sy, minScore) => {
    for (const d of dets) {
      if (d.categories[0].score < minScore) continue;
      const b = d.boundingBox;
      const r = { x: ox + b.originX * sx, y: oy + b.originY * sy, w: b.width * sx, h: b.height * sy };
      if (!boxes.some(q => iou(q, r) > 0.3)) boxes.push(r);
    }
  };
  const c = document.createElement('canvas'); const g = c.getContext('2d');
  const run = (sx, sy, sw, sh, side) => {
    const s = Math.min(1, side / Math.max(sw, sh));
    c.width = Math.round(sw * s); c.height = Math.round(sh * s);
    g.drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
    return { dets: detector.detect(c).detections, k: 1 / s };
  };
  let r = run(0, 0, W, H, 1024); add(r.dets, 0, 0, r.k, r.k, 0.6);
  if (boxes.length < 2) { // 没找到或只有一张：再切块找小脸，门槛更高防误判
    const tw = W / 2, th = H / 2;
    for (let iy = 0; iy < 3; iy++) for (let ix = 0; ix < 3; ix++) {
      r = run(ix * tw / 2, iy * th / 2, tw, th, 512); add(r.dets, ix * tw / 2, iy * th / 2, r.k, r.k, 0.7);
    }
  }
  return boxes.length;
}
function iou(a, b) {
  const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const i = x * y; return i / (a.w * a.h + b.w * b.h - i || 1);
}
