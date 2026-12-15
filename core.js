/* 葡中同传 · 核心逻辑（不碰页面，方便测试） */
(function (root) {
  'use strict';
  const C = {};

  /* ---------- 语言 ---------- */
  C.base = function (code) {
    const c = String(code || '').toLowerCase();
    if (c.startsWith('zh') || c.startsWith('cmn') || c.startsWith('yue')) return 'zh';
    if (c.startsWith('pt')) return 'pt';
    if (c.startsWith('en')) return 'en';
    return c ? c.slice(0, 2) : '';
  };
  // 可选的语言组合：开始前选一组，只在这两种语言之间翻
  C.PAIRS = { 'zh-pt': ['zh', 'pt'], 'zh-en': ['zh', 'en'], 'pt-en': ['pt', 'en'] };
  C.pairOf = function (p) { return C.PAIRS[p] || C.PAIRS['zh-pt']; };
  C.other = function (l, pair) { const P = C.pairOf(pair); return l === P[0] ? P[1] : P[0]; };
  // 识别出的语言不在这组里（比如葡语被认成英语）时，归到这组里最可能的那种
  C.fit = function (l, pair) {
    const P = C.pairOf(pair);
    if (P.includes(l)) return l;
    if (P.includes('pt') && l !== 'zh') return 'pt';
    if (P.includes('en') && l !== 'zh') return 'en';
    return P.includes('zh') ? 'zh' : P[0];
  };
  C.langLabel = function (l) { return l === 'zh' ? '中' : l === 'pt' ? '葡' : l === 'en' ? '英' : (l || '?').toUpperCase(); };
  C.langName = function (l) { return l === 'zh' ? '中文' : l === 'pt' ? '葡语' : l === 'en' ? '英语' : l; };
  C.langNative = function (l) { return l === 'zh' ? '中文' : l === 'pt' ? 'Português' : 'English'; };
  C.LOCALE = { zh: 'zh-CN', pt: 'pt-BR', en: 'en-US' };          // 识别、朗读用
  C.MT = { zh: 'zh-Hans', pt: 'pt', en: 'en' };                   // 微软翻译用
  C.GEMINI_TARGET = { zh: 'zh-Hans', pt: 'pt-BR', en: 'en' };     // Gemini 同传目标

  /* ---------- 音频：重采样、分块、编码 ---------- */
  // 把麦克风的采样率（常见 48000 / 44100）线性插值降到 16000
  C.Resampler = class {
    constructor(inRate, outRate) {
      this.step = inRate / (outRate || 16000);
      this.t = 0;          // 下一个输出点在当前输入块里的位置，可以是 -1..0（指上一块的最后一个点）
      this.last = 0;
    }
    process(input) {
      const n = input.length;
      if (!n) return new Float32Array(0);
      const out = [];
      let t = this.t;
      while (t < n - 1) {
        const i = Math.floor(t), f = t - i;
        const a = i < 0 ? this.last : input[i];
        const b = input[i + 1];
        out.push(a + (b - a) * f);
        t += this.step;
      }
      this.t = t - n;
      this.last = input[n - 1];
      return Float32Array.from(out);
    }
  };

  C.floatToInt16 = function (f32) {
    const o = new Int16Array(f32.length);
    for (let i = 0; i < f32.length; i++) {
      const s = Math.max(-1, Math.min(1, f32[i]));
      o[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return o;
  };

  C.int16ToFloat = function (i16) {
    const o = new Float32Array(i16.length);
    for (let i = 0; i < i16.length; i++) o[i] = i16[i] / 0x8000;
    return o;
  };

  // 攒够 100 毫秒（16k 下 1600 个点）再发
  C.Chunker = class {
    constructor(size) { this.size = size || 1600; this.buf = new Int16Array(this.size); this.len = 0; }
    push(i16, emit) {
      let p = 0;
      while (p < i16.length) {
        const take = Math.min(this.size - this.len, i16.length - p);
        this.buf.set(i16.subarray(p, p + take), this.len);
        this.len += take; p += take;
        if (this.len === this.size) { emit(this.buf.slice()); this.len = 0; }
      }
    }
  };

  const B64 = typeof btoa === 'function' ? btoa : (s) => Buffer.from(s, 'binary').toString('base64');
  const UNB64 = typeof atob === 'function' ? atob : (s) => Buffer.from(s, 'base64').toString('binary');

  C.bytesToB64 = function (u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return B64(s);
  };
  C.int16ToB64 = function (i16) { return C.bytesToB64(new Uint8Array(i16.buffer, i16.byteOffset, i16.byteLength)); };
  C.b64ToInt16 = function (b64) {
    const s = UNB64(b64);
    const u8 = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
    return new Int16Array(u8.buffer, 0, u8.length >> 1);
  };
  C.rms = function (f32) {
    let s = 0;
    for (let i = 0; i < f32.length; i++) s += f32[i] * f32[i];
    return Math.sqrt(s / (f32.length || 1));
  };

  /* ---------- Gemini 同传：消息格式 ---------- */
  C.GEMINI_WS = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

  C.geminiSetup = function (o) {
    const gen = {
      responseModalities: ['AUDIO'],
      translationConfig: { targetLanguageCode: C.GEMINI_TARGET[o.target] || 'zh-Hans', echoTargetLanguage: false }
    };
    if (o.voice) gen.speechConfig = { voiceConfig: { prebuiltVoiceConfig: { voiceName: o.voice } } };
    const m = String(o.model || 'gemini-4-live-translate').trim();
    return {
      setup: {
        model: m.startsWith('models/') ? m : 'models/' + m,
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        generationConfig: gen
      }
    };
  };
  C.geminiAudio = function (b64) { return { realtimeInput: { audio: { data: b64, mimeType: 'audio/pcm;rate=16000' } } }; };

  // 判断关闭原因：额度用完 / Key 不对 / 其他
  C.classifyClose = function (code, reason) {
    const r = String(reason || '').toLowerCase();
    if (/quota|exceed|exhaust|rate limit|resource_exhausted|billing|429/.test(r)) return 'quota';
    if (/api key|api_key|permission|unauthori|invalid.*key|key.*invalid|403|401/.test(r)) return 'badkey';
    if (/not found|not supported|unknown name|invalid json|model/.test(r) && code === 1008) return 'badmodel';
    return 'other';
  };

  /*
   * 一路 Gemini 会话（目标语言 target）收到的内容拼成一条条记录。
   * 两路同时开：一路翻成中文、一路翻成葡语。echoTargetLanguage=false 时，
   * 听到本来就是目标语言的话，这一路不出声，所以这一路也不显示它。
   */
  C.GeminiAssembler = class {
    constructor(target, emit, opt) {
      this.target = target;          // 'zh' | 'pt'
      this.emit = emit;              // emit(type, entry)  type: 'update' | 'final' | 'drop'
      this.idleMs = (opt && opt.idleMs) || 3500;
      this.now = (opt && opt.now) || (() => Date.now());
      this.pair = (opt && opt.pair) || 'zh-pt';
      this.seq = 0;
      this.cur = null;
    }
    _new() {
      this.cur = { id: 'g' + this.target + '-' + Date.now().toString(36) + '-' + (this.seq++), t: this.now(), src: '', srcText: '', dstText: '', dst: this.target, final: false, shown: false, last: this.now() };
      return this.cur;
    }
    _visible(e) { return !!e.dstText.trim() || (!!e.src && e.src !== this.target); }
    _touch(e) {
      e.last = this.now();
      if (e.src === this.target) return;           // 另一路会负责
      if (this._visible(e)) { e.shown = true; this.emit('update', e); }
    }
    handle(msg) {
      const sc = msg && msg.serverContent;
      if (!sc) return;
      const it = sc.inputTranscription, ot = sc.outputTranscription;
      if (it && (it.text || it.languageCode)) {
        const e = this.cur || this._new();
        if (it.languageCode) e.src = C.fit(C.base(it.languageCode), this.pair);
        e.srcText += it.text || '';
        this._touch(e);
      }
      if (ot && ot.text) {
        const e = this.cur || this._new();
        e.dstText += ot.text;
        if (!e.src) e.src = C.other(this.target, this.pair);
        this._touch(e);
      }
      if (sc.turnComplete || sc.generationComplete) this.finish();
    }
    // 定时调用：太久没新内容就收尾
    tick() { if (this.cur && this.now() - this.cur.last > this.idleMs) this.finish(); }
    finish() {
      const e = this.cur; this.cur = null;
      if (!e) return;
      if (e.src === this.target || !this._visible(e)) { if (e.shown) this.emit('drop', e); return; }
      e.final = true; this.emit('final', e);
    }
    // 这一路是不是该出声（听到的是外语）
    speaking() { return !!(this.cur && this.cur.src !== this.target); }
  };

  /* ---------- 浏览器识别：把临时结果变成一句句 ---------- */
  // iPhone Safari 有时一直不给"最终结果"，所以停顿一会儿也算一句
  C.Committer = class {
    constructor(commit, opt) {
      this.commit = commit;               // commit(text)
      this.wait = (opt && opt.wait) || 1300;
      this.done = 0;                      // 已经提交的字数
      this.text = '';
      this.timer = null;
      this.setT = (opt && opt.setTimeout) || ((f, ms) => setTimeout(f, ms));
      this.clrT = (opt && opt.clearTimeout) || ((h) => clearTimeout(h));
    }
    reset() { this.done = 0; this.text = ''; if (this.timer) this.clrT(this.timer); this.timer = null; }
    // results: [{transcript, isFinal}]，是从这次识别开始的全部结果
    update(results) {
      const full = results.map(r => r.transcript).join('');
      const allFinal = results.length > 0 && results.every(r => r.isFinal);
      if (full.length < this.done) this.done = 0;   // 识别器重新开始了
      this.text = full;
      if (this.timer) this.clrT(this.timer);
      this.timer = null;
      if (allFinal) this.flush();
      else this.timer = this.setT(() => this.flush(), this.wait);
      return this.pending();
    }
    pending() { return this.text.slice(this.done); }
    flush() {
      if (this.timer) this.clrT(this.timer);
      this.timer = null;
      const t = this.text.slice(this.done).trim();
      this.done = this.text.length;
      if (t) this.commit(t);
    }
  };

  /* ---------- 记录、总结 ---------- */
  C.pad = (n) => String(n).padStart(2, '0');
  C.hhmmss = function (ms) { const d = new Date(ms); return C.pad(d.getHours()) + ':' + C.pad(d.getMinutes()) + ':' + C.pad(d.getSeconds()); };
  C.dateStr = function (ms) { const d = new Date(ms); return d.getFullYear() + '-' + C.pad(d.getMonth() + 1) + '-' + C.pad(d.getDate()); };

  C.transcriptText = function (entries) {
    return entries.filter(e => (e.srcText || e.dstText)).map(e => {
      const s = (e.srcText || '').trim(), d = (e.dstText || '').trim();
      return '[' + C.hhmmss(e.t) + '] ' + C.langLabel(e.src) + '：' + s + (d ? '\n           ' + C.langLabel(e.dst || C.other(e.src, e.pair)) + '：' + d : '');
    }).join('\n');
  };

  C.summaryPrompt = function (entries, opt) {
    const pt = opt && opt.portuguese;
    return [
      '你是会议记录助手。下面是一段' + ((opt && opt.pairName) || '中文和巴西葡语') + '对话的同声传译记录。每条是：时间、说话的语言、原文，下一行是机器译文。',
      '语音识别和机器翻译都可能有错字或错译，请结合上下文理解，以原文为准。',
      '',
      '请用简体中文输出，格式如下：',
      '## 一句话概括',
      '## 主要内容（分条）',
      '## 达成的决定',
      '## 待办事项（谁、做什么、什么时候前；记录里没说的写"未提及"）',
      '## 关键信息（数字、日期、单号、物料号、金额、地名等，原样列出）',
      '## 需要再确认的地方（听不清、可能译错、各方说法不一致的）',
      pt ? '\n最后再加一部分：## Resumo em português —— 用巴西葡语写同样内容的简短版本，方便直接发给巴西同事。' : '',
      '',
      '只根据记录写，不要编造记录里没有的内容。记录如下：',
      '',
      C.transcriptText(entries)
    ].join('\n');
  };

  C.markdownExport = function (s) {
    const lines = ['# 同传记录 ' + C.dateStr(s.start) + ' ' + C.hhmmss(s.start).slice(0, 5), '',
      '- 开始：' + C.hhmmss(s.start) + (s.end ? '　结束：' + C.hhmmss(s.end) : ''),
      '- 方式：' + (s.engineName || s.engine || ''), ''];
    if (s.summary) lines.push('## 总结', '', s.summary.trim(), '');
    lines.push('## 逐句记录', '', '```', C.transcriptText(s.entries || []), '```', '');
    return lines.join('\n');
  };

  C.monthKey = function (ms) { const d = new Date(ms || Date.now()); return d.getFullYear() + '-' + C.pad(d.getMonth() + 1); };

  // DeepSeek 等 OpenAI 兼容接口的地址
  C.chatUrl = function (base) {
    let b = String(base || 'https://api.deepseek.com').trim().replace(/\/+$/, '');
    if (/\/chat\/completions$/.test(b)) return b;
    return b + '/chat/completions';
  };

  root.SC = C;
  if (typeof module !== 'undefined') module.exports = C;
})(typeof window !== 'undefined' ? window : globalThis);
