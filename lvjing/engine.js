// WebGL2 渲染：一次着色器完成自适应校正 + 滤镜 + 分区 + 局部调整 + 颗粒/暗角/光晕

const VS = `#version 300 es
in vec2 aPos; out vec2 vUv;
void main(){ vUv = aPos*0.5+0.5; gl_Position = vec4(aPos,0.,1.); }`;

const FS = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uImg, uBase, uMask, uBlur;
uniform vec4 uCrop; uniform float uFlip; uniform vec2 uImgSize;
uniform float uBypass, uShowMask;
uniform vec3 uWB; uniform float uEV, uPersonEV, uSkyEV, uShadow, uHigh, uClarity, uSkinSoft, uShoulder;
uniform float uContrast, uPivot, uFade, uWhite, uSat, uVib, uTemp, uTint, uBW;
uniform vec3 uSh, uHi, uBWMix;
uniform float uHS[8]; uniform float uHSat[8]; uniform float uHL[8];
uniform float uStrength, uSkinKeep; uniform vec3 uRegion;
uniform float uPostContrast, uPostSat, uGrain, uVignette, uBloom, uSoft, uCA;
uniform vec3 uBloomTint;
uniform float uSil, uSilMode, uSilThr, uSilWarm; uniform vec3 uSilTop, uSilMid, uSilBot;
uniform int uNPts; uniform vec4 uPt[4]; uniform vec4 uPtAdj[4];

vec3 toLin(vec3 c){ c=clamp(c,0.,1.); return mix(c/12.92, pow((c+0.055)/1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toGam(vec3 c){ c=max(c,0.); return mix(c*12.92, 1.055*pow(c, vec3(1./2.4))-0.055, step(0.0031308, c)); }
float luma(vec3 c){ return dot(c, vec3(0.2126,0.7152,0.0722)); }
float sCurve(float x, float c, float p){ x=clamp(x,0.,1.); float e=max(0.2,1.+c); if(x<p) return p*pow(x/p,e); return 1.-(1.-p)*pow((1.-x)/(1.-p),e); }
vec3 sCurve3(vec3 v,float c,float p){ return vec3(sCurve(v.r,c,p),sCurve(v.g,c,p),sCurve(v.b,c,p)); }
vec3 rgb2hsv(vec3 c){ vec4 K=vec4(0.,-1./3.,2./3.,-1.); vec4 p=mix(vec4(c.bg,K.wz),vec4(c.gb,K.xy),step(c.b,c.g)); vec4 q=mix(vec4(p.xyw,c.r),vec4(c.r,p.yzx),step(p.x,c.r)); float d=q.x-min(q.w,q.y); float e=1e-10; return vec3(abs(q.z+(q.w-q.y)/(6.*d+e)), d/(q.x+e), q.x); }
vec3 hsv2rgb(vec3 c){ vec4 K=vec4(1.,2./3.,1./3.,3.); vec3 p=abs(fract(c.xxx+K.xyz)*6.-K.www); return c.z*mix(K.xxx, clamp(p-K.xxx,0.,1.), c.y); }
float hash(vec2 p){ p=fract(p*vec2(443.897,441.423)); p+=dot(p,p.yx+19.19); return fract((p.x+p.y)*p.x); }
float vnoise(vec2 p){ vec2 i=floor(p), f=fract(p); vec2 u=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),u.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),u.x), u.y); }

void main(){
  vec2 v = vec2(vUv.x, uFlip>0.5 ? 1.-vUv.y : vUv.y);
  vec2 uv = uCrop.xy + v*uCrop.zw;
  vec3 src = texture(uImg, uv).rgb;
  if(uBypass>0.5){ o=vec4(src,1.); return; }
  vec2 asp = vec2(uImgSize.x/min(uImgSize.x,uImgSize.y), uImgSize.y/min(uImgSize.x,uImgSize.y));
  vec2 dc = (uv-0.5)*asp; float rad = length(dc)/length(asp*0.5);
  if(uCA>0.001){ vec2 off=(uv-0.5)*uCA*0.006; src.r=texture(uImg, uv+off).r; src.b=texture(uImg, uv-off).b; }
  vec4 m = texture(uMask, uv); float skin=m.r, sky=m.g, person=m.b;

  // 局部调整点
  float pEV=0., pSat=0., pTemp=0.;
  for(int i=0;i<4;i++){ if(i>=uNPts) break;
    vec2 d=(uv-uPt[i].xy)*asp; float w=1.-smoothstep(uPt[i].z*0.45, uPt[i].z, length(d));
    pEV+=w*uPtAdj[i].x; pSat+=w*uPtAdj[i].y; pTemp+=w*uPtAdj[i].z; }

  // ===== 自适应校正（线性空间）=====
  // 原片接近爆掉的地方（任一通道接近 255）颜色已经不可信：少压暗、不改白平衡，避免变灰变青
  float clipAny = smoothstep(0.86, 1.0, max(src.r, max(src.g, src.b)));
  vec3 lin = toLin(src) * mix(uWB, vec3(1.), clipAny);
  float ev = uEV + uPersonEV*person + uSkyEV*sky + pEV;
  float L = max(luma(lin), 1e-5);
  float base = texture(uBase, uv).r + log2(max(luma(uWB),1e-4)) + ev;
  float mid = -2.47;
  float y = base + uShadow*smoothstep(0.8,5.,mid-base) - uHigh*smoothstep(1.2,3.,base-mid);
  float det = clamp(log2(L)+ev-base, -3., 3.);
  float cl = mix(uClarity, uSkinSoft, skin);
  float gain = exp2(ev + y - base + det*cl);
  if(gain < 1.) gain = mix(gain, 1., clipAny*0.75);
  lin *= gain;
  L = luma(lin);
  if(uShoulder>0.5 && L>0.7){ float Ls = 0.7+0.3*(1.-exp(-(L-0.7)/0.3)); lin *= Ls/L; }
  vec3 pre = toGam(min(lin, vec3(1.2)));
  pre = clamp(pre, 0., 1.);


  // ===== 滤镜风格（伽马空间）=====
  vec3 p = pre;
  p += vec3(uTemp, -uTint*0.5, -uTemp) ; p.g += uTint;
  p = sCurve3(clamp(p,0.,1.), uContrast, uPivot);
  float lum = luma(p);
  p += uSh * (1.-smoothstep(0.,0.55,lum)) + uHi * smoothstep(0.45,1.,lum);
  vec3 hsv = rgb2hsv(clamp(p,0.,1.));
  float centers[8] = float[8](0.,30.,60.,120.,180.,225.,270.,320.);
  float widths[8] = float[8](30.,25.,30.,45.,35.,35.,35.,35.);
  float hdeg = hsv.x*360.; float ws=0., sh=0., ss=0., sl=0.;
  for(int i=0;i<8;i++){ float d=abs(hdeg-centers[i]); d=min(d,360.-d); float w=max(0.,1.-d/widths[i]); w=w*w*(3.-2.*w);
    ws+=w; sh+=w*uHS[i]; ss+=w*uHSat[i]; sl+=w*uHL[i]; }
  if(ws>0.001){ sh/=ws; ss/=ws; sl/=ws; float sw=smoothstep(0.04,0.25,hsv.y);
    hsv.x=fract(hsv.x+sh*sw); hsv.y=clamp(hsv.y*mix(1.,ss,sw),0.,1.); hsv.z=clamp(hsv.z+sl*sw,0.,1.); }
  p = hsv2rgb(hsv);
  float g = luma(p);
  float curS = max(p.r,max(p.g,p.b))-min(p.r,min(p.g,p.b));
  p = g + (p-g)*uSat*(1.+uVib*(1.-curS));
  p = mix(p, vec3(dot(clamp(p,0.,1.), uBWMix)), uBW);
  p = uFade + clamp(p,0.,1.)*(uWhite-uFade);
  // 皮肤保持自然：皮肤上只用滤镜的明暗，颜色保留校正后的原色
  float yl = luma(p);
  p = mix(p, yl + (pre-luma(pre)), skin*uSkinKeep*(1.-uBW));
  // 分区强度
  float rs = mix(uRegion.z, uRegion.x, person); rs = mix(rs, uRegion.y, sky);
  vec3 col = mix(pre, p, clamp(uStrength*rs, 0., 1.5));
  col = clamp(col,0.,1.);

  // ===== 用户对比、饱和、局部饱和/色温 =====
  col = sCurve3(col, uPostContrast, 0.5);
  float gg = luma(col);
  col = gg + (col-gg)*max(0.,uPostSat*(1.+pSat));
  col += vec3(pTemp, 0., -pTemp)*0.12;

  // ===== 剪影：前景压黑，背景加浓或换成渐变天空 =====
  if(uSil>0.001){
    float fgm = m.a;
    float lr = log2(max(luma(toLin(src)),1e-5));
    float hard = 1.-smoothstep(uSilThr-0.3, uSilThr+0.3, lr);     // 原图分辨率的亮暗分界，让边缘（头发、树枝）更利落
    float zone = 1.-abs(2.*fgm-1.);
    float fg = clamp(mix(fgm, hard, zone*0.85), 0., 1.);
    float gl0 = luma(col);
    vec3 bg;
    if(uSilMode<0.5){
      bg = gl0 + (col-gl0)*1.4;
      bg += vec3(0.06,0.015,-0.05)*uSilWarm;
      bg = sCurve3(clamp(bg,0.,1.), 0.22, 0.5);
    } else {
      float t = uv.y;
      vec3 gr = t<0.55 ? mix(uSilTop, uSilMid, smoothstep(0.,0.55,t)) : mix(uSilMid, uSilBot, smoothstep(0.55,0.95,t));
      bg = gr * (0.72 + 0.56*gl0);
    }
    bg = clamp(bg,0.,1.);
    vec3 dark = vec3(0.025,0.022,0.03) + bg*0.05;
    vec3 fgc = mix(col, dark, uSil);
    col = mix(bg, fgc, fg);
  }

  // ===== 光晕、柔光、暗角、颗粒 =====
  vec4 bl = texture(uBlur, uv);
  vec3 cl2 = toLin(clamp(col,0.,1.));
  cl2 += uBloomTint * bl.a * uBloom * exp2(uEV) * 1.6;
  col = toGam(cl2);
  vec3 blG = toGam(bl.rgb*uWB*exp2(uEV));
  col = mix(col, max(col, blG), uSoft);
  col *= 1. - uVignette*smoothstep(0.35, 1.05, rad);
  if(uGrain>0.0005){
    vec2 gp = uv*asp*900.;
    float n = (vnoise(gp) + 0.5*vnoise(gp*2.03+17.3))/1.5 - 0.5;
    float lw = 0.55 + 1.8*gg*(1.-gg);
    col += n*uGrain*lw*2.2;
  }
  col = clamp(col,0.,1.);
  if(uShowMask>0.5){ col = mix(col, vec3(1.,0.35,0.35), skin*0.55); col = mix(col, vec3(1.,0.9,0.2), sky*0.6); col = mix(col, vec3(0.3,1.,0.45), person*(1.-skin)*0.35); }
  o = vec4(col, 1.);
}`;

export class Engine {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('这个浏览器不支持 WebGL2');
    this.gl = gl;
    try { if ('drawingBufferColorSpace' in gl && window.__p3) gl.drawingBufferColorSpace = 'display-p3'; } catch (e) {}
    const prog = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]]) {
      const sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
      gl.attachShader(prog, sh);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    this.prog = prog; gl.useProgram(prog);
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'aPos'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.loc = {};
    const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(prog, i); const name = info.name.replace(/\[0\]$/, ''); this.loc[name] = gl.getUniformLocation(prog, info.name); }
    this.tex = {};
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  }
  _tex(name, unit, w, h, ifmt, fmt, type, data, linear = true) {
    const gl = this.gl;
    if (this.tex[name]) gl.deleteTexture(this.tex[name]);
    const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, type, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, linear ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, linear ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.tex[name] = t;
  }
  setImage(pixels, w, h) { const gl = this.gl; this._tex('img', 0, w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, pixels); this.imgW = w; this.imgH = h; }
  setAnalysis(a) {
    const gl = this.gl;
    this._tex('base', 1, a.w, a.h, gl.R16F, gl.RED, gl.FLOAT, a.base);
    this._tex('mask', 2, a.w, a.h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, a.mask);
    this._tex('blur', 3, a.bw, a.bh, gl.RGBA16F, gl.RGBA, gl.FLOAT, a.blur);
  }
  _bind() {
    const gl = this.gl;
    [['img', 0, 'uImg'], ['base', 1, 'uBase'], ['mask', 2, 'uMask'], ['blur', 3, 'uBlur']].forEach(([n, u, nm]) => {
      gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, this.tex[n]); gl.uniform1i(this.loc[nm], u);
    });
  }
  _uniforms(u, o) {
    const gl = this.gl, L = this.loc;
    const f = (n, v) => L[n] && gl.uniform1f(L[n], v);
    const v3 = (n, v) => L[n] && gl.uniform3fv(L[n], v);
    gl.uniform4fv(L.uCrop, o.crop || [0, 0, 1, 1]); f('uFlip', o.flip ? 1 : 0);
    gl.uniform2fv(L.uImgSize, [o.fullW || this.imgW, o.fullH || this.imgH]);
    f('uBypass', o.bypass ? 1 : 0); f('uShowMask', o.showMask ? 1 : 0);
    v3('uWB', u.wb); f('uEV', u.ev); f('uPersonEV', u.personEV); f('uSkyEV', u.skyEV); f('uShadow', u.shadow); f('uHigh', u.high);
    f('uClarity', u.clarity); f('uSkinSoft', u.skinSoft); f('uShoulder', u.shoulder);
    f('uContrast', u.contrast); f('uPivot', u.pivot); f('uFade', u.fade); f('uWhite', u.white); f('uSat', u.sat); f('uVib', u.vib);
    f('uTemp', u.temp); f('uTint', u.tint); f('uBW', u.bw); v3('uSh', u.sh); v3('uHi', u.hi); v3('uBWMix', u.bwMix);
    gl.uniform1fv(L.uHS, u.hs); gl.uniform1fv(L.uHSat, u.hsat); gl.uniform1fv(L.uHL, u.hl);
    f('uStrength', u.strength); f('uSkinKeep', u.skinKeep); v3('uRegion', u.region);
    f('uPostContrast', u.postContrast); f('uPostSat', u.postSat); f('uGrain', u.grain); f('uVignette', u.vignette);
    f('uSil', u.sil || 0); f('uSilMode', u.silMode || 0); f('uSilThr', u.silThr ?? -3); f('uSilWarm', u.silWarm || 0);
    v3('uSilTop', u.silTop || [0, 0, 0]); v3('uSilMid', u.silMid || [0, 0, 0]); v3('uSilBot', u.silBot || [0, 0, 0]);
    f('uBloom', u.bloom); f('uSoft', u.soft); f('uCA', u.ca); v3('uBloomTint', u.bloomTint);
    const pts = (o.points || []).slice(0, 4);
    gl.uniform1i(L.uNPts, pts.length);
    const P = new Float32Array(16), A = new Float32Array(16);
    pts.forEach((p, i) => { P.set([p.x, p.y, p.r, 0], i * 4); A.set([p.ev, p.sat, p.temp, 0], i * 4); });
    gl.uniform4fv(L.uPt, P); gl.uniform4fv(L.uPtAdj, A);
  }
  // 画到屏幕上的画布
  render(u, o = {}) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this._bind(); this._uniforms(u, { ...o, flip: true });
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  // 渲染到像素数组（缩略图、导出用），按条分块，省显存
  renderPixels(u, w, h, o = {}) {
    const gl = this.gl;
    const out = new Uint8Array(w * h * 4);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    const tileH = Math.max(1, Math.min(h, Math.floor(4 * 1024 * 1024 / w)));
    const rt = gl.createTexture(); gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, rt);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, tileH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rt, 0);
    const crop = o.crop || [0, 0, 1, 1];
    for (let y0 = 0; y0 < h; y0 += tileH) {
      const th = Math.min(tileH, h - y0);
      gl.viewport(0, 0, w, th);
      this._bind();
      this._uniforms(u, { ...o, flip: false, crop: [crop[0], crop[1] + crop[3] * y0 / h, crop[2], crop[3] * th / h] });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.readPixels(0, 0, w, th, gl.RGBA, gl.UNSIGNED_BYTE, out.subarray(y0 * w * 4, (y0 + th) * w * 4));
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.deleteTexture(rt);
    return out;
  }
}
