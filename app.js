/* 葡中同传 · 页面和三种翻译方式 */
(() => {
  'use strict';
  const C = window.SC;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
  };

  /* ---------- 设置 ---------- */
  const DEF = {
    engine: 'gemini', pair: 'zh-pt', voiceOn: false, speakZh: true, speakPt: true, speakEn: true, headset: false, fontSize: 20, wsLang: 'pt',
    geminiKey: '', geminiModel: 'gemini-4-live-translate', geminiVoice: '',
    azSpeechKey: '', azSpeechRegion: '', msKey: '', msRegion: '',
    sumEngine: 'gemini', geminiSumModel: 'gemini-3.5-flash-lite', dsKey: '', dsBase: 'https://api.deepseek.com', dsModel: 'deepseek-flash',
    sumPt: false, ttsRate: '1.1'
  };
  const S = Object.assign({}, DEF, LS.get('sc.settings', {}));
  const save = () => LS.set('sc.settings', S);
  const KEY_FIELDS = ['geminiKey', 'azSpeechKey', 'msKey', 'dsKey'];
  const TEXT_FIELDS = ['geminiKey', 'geminiModel', 'geminiVoice', 'azSpeechKey', 'azSpeechRegion', 'msKey', 'msRegion', 'geminiSumModel', 'dsKey', 'dsBase', 'dsModel'];

  const ENGINES = {
    gemini: { name: 'Gemini 免费同传', desc: '自动分辨选中的两种语言，边说边翻，声音最自然。免费；谷歌可能用内容改进产品，敏感会议换方式 2 或 3。' },
    azure: { name: '微软语音翻译', desc: '也能自动分辨选中的两种语言，内容不拿去训练。每月免费 5 小时（按开着麦克风的时间算），用完当月停用，不会扣钱。' },
    browser: { name: '浏览器识别 + 微软翻译', desc: '识别不限时长，翻译每月免费 200 万字符。一次只听一种语言：换人说话时点一下下面的语言按钮。' }
  };

  /* ---------- 小工具 ---------- */
  class UserErr extends Error {}
  let statusTimer = null;
  function status(msg, isErr, action) {
    const el = $('#status');
    el.className = isErr ? 'err' : '';
    el.textContent = msg || '';
    if (action) {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = action.label; b.onclick = action.run;
      el.appendChild(b);
    }
    if (statusTimer) { clearTimeout(statusTimer); statusTimer = null; }
  }
  function flash(msg) { status(msg); statusTimer = setTimeout(() => status(running ? '正在同传…' : ''), 3000); }

  function loadScript(src) {
    return new Promise((ok, bad) => {
      if (document.querySelector('script[data-src="' + src + '"]')) return ok();
      const s = document.createElement('script');
      s.src = src; s.dataset.src = src; s.onload = () => ok(); s.onerror = () => bad(new UserErr('加载 ' + src + ' 失败，请检查网络'));
      document.head.appendChild(s);
    });
  }

  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); return true; } catch (e) {
      const ta = document.createElement('textarea'); ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      ta.remove(); return ok;
    }
  }
  function download(name, text) {
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  }
  function openLink(url) {
    const a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
  }

  /* ---------- 屏幕常亮 ---------- */
  let wake = null;
  async function keepAwake(on) {
    try {
      if (on && 'wakeLock' in navigator && document.visibilityState === 'visible') wake = await navigator.wakeLock.request('screen');
      if (!on && wake) { await wake.release(); wake = null; }
    } catch (e) { wake = null; }
  }

  /* ---------- 朗读（方式 2、3 用浏览器自带声音） ---------- */
  const TTS = {
    voices: [], waiting: 0, idleCbs: [],
    load() { try { this.voices = speechSynthesis.getVoices() || []; } catch (e) { this.voices = []; } },
    pick(l) {
      if (!this.voices.length) this.load();
      const v = this.voices;
      if (l === 'zh') return v.find(x => /^zh[-_]CN/i.test(x.lang)) || v.find(x => /^zh/i.test(x.lang)) || null;
      if (l === 'en') return v.find(x => /^en[-_]US/i.test(x.lang)) || v.find(x => /^en/i.test(x.lang)) || null;
      return v.find(x => /^pt[-_]BR/i.test(x.lang)) || v.find(x => /^pt/i.test(x.lang)) || null;
    },
    unlock() { try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } catch (e) { /* 不支持朗读 */ } },
    busy() { try { return speechSynthesis.speaking || speechSynthesis.pending || this.waiting > 0; } catch (e) { return false; } },
    say(text, l) {
      if (!('speechSynthesis' in window) || !text) return;
      if (this.waiting >= 3) { speechSynthesis.cancel(); this.waiting = 0; }   // 积压太多只读最新的
      const u = new SpeechSynthesisUtterance(text);
      u.lang = C.LOCALE[l] || 'pt-BR';
      const v = this.pick(l); if (v) u.voice = v;
      u.rate = parseFloat(S.ttsRate) || 1;
      this.waiting++;
      const done = () => { this.waiting = Math.max(0, this.waiting - 1); if (!this.busy()) { const cbs = this.idleCbs.splice(0); cbs.forEach(f => f()); } };
      u.onend = done; u.onerror = done;
      speechSynthesis.speak(u);
    },
    onIdle(f) { if (!this.busy()) f(); else this.idleCbs.push(f); },
    stop() { try { speechSynthesis.cancel(); } catch (e) { /* ignore */ } this.waiting = 0; this.idleCbs = []; }
  };
  if ('speechSynthesis' in window) { TTS.load(); try { speechSynthesis.onvoiceschanged = () => TTS.load(); } catch (e) { /* ignore */ } }
  const wantSpeak = (dst) => S.voiceOn && (dst === 'zh' ? S.speakZh : dst === 'en' ? S.speakEn : S.speakPt);

  /* ---------- 当前这次同传 ---------- */
  let running = false, eng = null, sess = null, viewing = null, tickTimer = null;
  const live = new Map();   // id -> 元素

  function newSession() {
    sess = { id: 's' + Date.now(), start: Date.now(), end: 0, engine: S.engine, engineName: ENGINES[S.engine].name, pair: S.pair, entries: [], summary: '' };
    viewing = sess;
    $('#entries').innerHTML = ''; $('#sumBox').innerHTML = ''; live.clear();
    $('#empty').hidden = true;
  }

  const logEl = $('#log');
  const nearBottom = () => logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 120;

  function renderEntry(e) {
    let el = live.get(e.id);
    const stick = nearBottom();
    if (!el) {
      el = document.createElement('div');
      el.innerHTML = '<div class="meta"></div><div class="s"></div><div class="d"></div>';
      $('#entries').appendChild(el); live.set(e.id, el);
    }
    el.className = 'e ' + (['zh', 'pt', 'en'].includes(e.src) ? e.src : 'pt') + (e.final ? '' : ' live');
    el.children[0].textContent = C.hhmmss(e.t) + ' · ' + C.langLabel(e.src) + ' → ' + C.langLabel(e.dst || C.other(e.src, S.pair));
    el.children[1].textContent = e.srcText || '';
    el.children[2].textContent = e.dstText || '';
    if (stick) logEl.scrollTop = logEl.scrollHeight;
  }
  function dropEntry(e) { const el = live.get(e.id); if (el) el.remove(); live.delete(e.id); }
  function finalEntry(e) {
    const rec = { id: e.id, t: e.t, src: e.src, dst: e.dst || C.other(e.src, S.pair), pair: S.pair, srcText: (e.srcText || '').trim(), dstText: (e.dstText || '').trim(), final: true };
    if (!rec.srcText && !rec.dstText) { dropEntry(e); return; }
    renderEntry(rec);
    if (sess) {
      const i = sess.entries.findIndex(x => x.id === rec.id);
      if (i >= 0) sess.entries[i] = rec; else sess.entries.push(rec);
    }
  }

  /* ---------- 历史 ---------- */
  const HKEY = 'sc.history';
  function saveSession(s) {
    if (!s || !s.entries.length) return;
    const h = LS.get(HKEY, []);
    const i = h.findIndex(x => x.id === s.id);
    const copy = JSON.parse(JSON.stringify(s));
    if (i >= 0) h[i] = copy; else h.unshift(copy);
    while (h.length > 40) h.pop();
    if (!LS.set(HKEY, h)) {           // 存满了就删掉最旧的再试
      while (h.length > 1) { h.pop(); if (LS.set(HKEY, h)) break; }
    }
  }

  /* ---------- 麦克风（方式 1 用） ---------- */
  const Mic = {
    ctx: null, stream: null, src: null, node: null, sink: null,
    async start(onFrame) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
      this.src = this.ctx.createMediaStreamSource(this.stream);
      this.sink = this.ctx.createGain(); this.sink.gain.value = 0; this.sink.connect(this.ctx.destination);
      if (this.ctx.audioWorklet) {
        const code = "class P extends AudioWorkletProcessor{process(i){const c=i[0]&&i[0][0];if(c)this.port.postMessage(c.slice(0));return true}}registerProcessor('sc-cap',P);";
        const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
        await this.ctx.audioWorklet.addModule(url);
        this.node = new AudioWorkletNode(this.ctx, 'sc-cap');
        this.node.port.onmessage = (ev) => onFrame(ev.data);
      } else {
        this.node = this.ctx.createScriptProcessor(4096, 1, 1);
        this.node.onaudioprocess = (ev) => onFrame(ev.inputBuffer.getChannelData(0).slice(0));
      }
      this.src.connect(this.node); this.node.connect(this.sink);
      return this.ctx.sampleRate;
    },
    stop() {
      try { this.src && this.src.disconnect(); this.node && this.node.disconnect(); } catch (e) { /* ignore */ }
      if (this.stream) this.stream.getTracks().forEach(t => t.stop());
      if (this.ctx) this.ctx.close().catch(() => {});
      this.ctx = this.stream = this.src = this.node = this.sink = null;
    }
  };

  // 播放 Gemini 返回的语音
  class Player {
    constructor(ctx) { this.ctx = ctx; this.t = 0; this.srcs = new Set(); this.gain = ctx.createGain(); this.gain.connect(ctx.destination); }
    play(f32, rate) {
      if (!f32.length) return;
      const b = this.ctx.createBuffer(1, f32.length, rate || 24000);
      b.copyToChannel(f32, 0);
      const s = this.ctx.createBufferSource(); s.buffer = b; s.connect(this.gain);
      const now = this.ctx.currentTime;
      let at = Math.max(now + 0.03, this.t);
      if (at - now > 8) { this.flush(); at = now + 0.03; }       // 落后太多就跳过，跟上现场
      s.start(at); this.t = at + b.duration;
      this.srcs.add(s); s.onended = () => this.srcs.delete(s);
    }
    busy() { return this.t > 0 && this.ctx && this.ctx.currentTime < this.t + 0.35; }
    flush() { for (const s of this.srcs) { try { s.stop(); } catch (e) { /* ignore */ } } this.srcs.clear(); this.t = 0; }
  }

  /* ---------- 方式 1：Gemini 同传（两路：译成中文、译成葡语） ---------- */
  class GeminiLink {
    constructor(target, onMsg, onState) {
      this.target = target; this.onMsg = onMsg; this.onState = onState;
      this.ws = null; this.next = null; this.ready = false; this.stopped = false; this.fails = 0;
    }
    open() {
      const ws = new WebSocket(C.GEMINI_WS + '?key=' + encodeURIComponent(S.geminiKey.trim()));
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => ws.send(JSON.stringify(C.geminiSetup({ target: this.target, model: S.geminiModel, voice: S.geminiVoice.trim() })));
      ws.onmessage = (ev) => {
        let m;
        try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data)); } catch (e) { return; }
        if (m.setupComplete) {
          if (ws === this.next) {           // 换新连接完成
            const old = this.ws; this.ws = ws; this.next = null;
            setTimeout(() => { try { old && old.close(1000); } catch (e) { /* ignore */ } }, 4000);
          }
          this.ready = true; this.fails = 0; this.onState('ready');
        }
        if (m.goAway) this.rotate();
        this.onMsg(m);
      };
      ws.onclose = (ev) => {
        if (this.stopped) return;
        if (ws === this.next) { this.next = null; return; }
        if (ws !== this.ws) return;                    // 已换掉的旧连接
        this.ready = false;
        const kind = C.classifyClose(ev.code, ev.reason);
        if (kind !== 'other') { this.stopped = true; this.onState('fatal', { kind, code: ev.code, reason: ev.reason }); return; }
        this.fails++;
        if (this.fails > 6) { this.stopped = true; this.onState('fatal', { kind, code: ev.code, reason: ev.reason }); return; }
        this.onState('retry', { code: ev.code, reason: ev.reason });
        setTimeout(() => { if (!this.stopped) this.ws = this.open(); }, Math.min(8000, 700 * this.fails));
      };
      return ws;
    }
    start() { this.ws = this.open(); }
    rotate() { if (!this.next && !this.stopped) this.next = this.open(); }
    send(json) { const w = this.ws; if (this.ready && w && w.readyState === 1) w.send(json); }
    stop() { this.stopped = true; for (const w of [this.ws, this.next]) { try { w && w.close(1000); } catch (e) { /* ignore */ } } }
  }

  async function startGemini() {
    if (!S.geminiKey.trim()) throw new UserErr('还没填 Gemini Key：点右上角「设置」填好再开始。');
    if (!window.WebSocket) throw new UserErr('这个浏览器不支持，请用 Safari 或 Chrome。');
    const links = {}, asm = {};
    let player = null, readyCount = 0, chunker = new C.Chunker(1600), resampler = null, dead = false;

    const onEntry = (type, e) => {
      if (type === 'update') renderEntry(e);
      else if (type === 'final') finalEntry(e);
      else if (type === 'drop') dropEntry(e);
    };
    const onState = (tgt) => (st, info) => {
      if (dead) return;
      if (st === 'ready') {
        readyCount = P.filter(l => links[l].ready).length;
        status(readyCount === 2 ? '已连上，开始说话吧。' : '正在连接 Gemini…（' + readyCount + '/2）');
      } else if (st === 'retry') {
        status('网络断了一下，正在重连…');
      } else if (st === 'fatal') {
        dead = true;
        const r = info.reason ? '（' + info.reason + '）' : '（代码 ' + info.code + '）';
        let msg;
        if (info.kind === 'quota') msg = 'Gemini 免费额度暂时用完了或被限流' + r + '。可以换成方式 3 继续。';
        else if (info.kind === 'badkey') msg = 'Gemini Key 不对或没有权限' + r + '，请到「设置」检查。';
        else if (info.kind === 'badmodel') msg = '同传模型名称可能不对' + r + '，可以在「设置」换成 gemini-3.5-live-translate-preview 试试。';
        else msg = '连不上 Gemini' + r + '，多次重连都失败了。';
        stopAll(true);
        status(msg, true, { label: '换成方式 3', run: () => { setEngine('browser'); start(); } });
      }
    };

    const P = C.pairOf(S.pair);
    for (const tgt of P) {
      asm[tgt] = new C.GeminiAssembler(tgt, onEntry, { pair: S.pair });
      links[tgt] = new GeminiLink(tgt, (m) => {
        asm[tgt].handle(m);
        const parts = m.serverContent && m.serverContent.modelTurn && m.serverContent.modelTurn.parts;
        if (parts && player && wantSpeak(tgt) && (!asm[tgt].cur || asm[tgt].speaking())) {   // 说的本来就是这种语言时不出声
          for (const p of parts) {
            const d = p.inlineData;
            if (d && d.data && /audio/.test(d.mimeType || 'audio')) {
              const rate = parseInt((/rate=(\d+)/.exec(d.mimeType || '') || [])[1], 10) || 24000;
              player.play(C.int16ToFloat(C.b64ToInt16(d.data)), rate);
            }
          }
        }
      }, onState(tgt));
    }

    status('正在打开麦克风…');
    const rate = await Mic.start((f32) => {
      if (!resampler) return;
      const lvl = C.rms(f32); meter(lvl);
      const gate = S.voiceOn && !S.headset && player && player.busy();   // 外放时先不收音，免得把译文又翻回去
      const out = C.floatToInt16(resampler.process(gate ? new Float32Array(f32.length) : f32));
      chunker.push(out, (chunk) => {
        const json = JSON.stringify(C.geminiAudio(C.int16ToB64(chunk)));
        links[P[0]].send(json); links[P[1]].send(json);
      });
    });
    resampler = new C.Resampler(rate, 16000);
    player = new Player(Mic.ctx);
    status('正在连接 Gemini…');
    links[P[0]].start(); links[P[1]].start();
    tickTimer = setInterval(() => { asm[P[0]].tick(); asm[P[1]].tick(); }, 500);

    return {
      stop() {
        dead = true;
        P.forEach(l => links[l].stop());
        P.forEach(l => asm[l].finish());
        if (player) player.flush();
        Mic.stop();
      },
      resume() { if (Mic.ctx && Mic.ctx.state !== 'running') Mic.ctx.resume().catch(() => {}); }
    };
  }

  /* ---------- 方式 2：微软语音翻译（自动分辨语言） ---------- */
  async function startAzure() {
    const key = S.azSpeechKey.trim(), region = S.azSpeechRegion.trim().toLowerCase();
    if (!key || !region) throw new UserErr('还没填微软语音的 Key 和区域：点右上角「设置」填好再开始。');
    status('正在加载微软语音组件…');
    await loadScript('lib/speech-sdk.min.js');
    const sdk = window.SpeechSDK;
    if (!sdk) throw new UserErr('微软语音组件没加载成功，请刷新页面再试。');
    const cfg = sdk.SpeechTranslationConfig.fromEndpoint(new URL('wss://' + region + '.stt.speech.microsoft.com/speech/universal/v2'), key);
    const P = C.pairOf(S.pair);
    P.forEach(l => cfg.addTargetLanguage(C.MT[l]));
    cfg.setProperty(sdk.PropertyId.SpeechServiceConnection_LanguageIdMode, 'Continuous');
    const auto = sdk.AutoDetectSourceLanguageConfig.fromLanguages(P.map(l => C.LOCALE[l]));
    try { if (sdk.LanguageIdMode) auto.mode = sdk.LanguageIdMode.Continuous; } catch (e) { /* 旧版本没有 */ }
    const rec = sdk.TranslationRecognizer.FromConfig(cfg, auto, sdk.AudioConfig.fromDefaultMicrophoneInput());
    let cur = null, n = 0, dead = false;
    const muted = () => S.voiceOn && !S.headset && TTS.busy();
    const langOf = (r) => { try { const b = C.base(sdk.AutoDetectSourceLanguageResult.fromResult(r).language); return b ? C.fit(b, S.pair) : ''; } catch (e) { return ''; } };
    const tr = (r, dst) => { try { return r.translations.get(C.MT[dst]) || ''; } catch (e) { return ''; } };

    rec.recognizing = (s, e) => {
      if (muted()) return;
      const l = langOf(e.result) || (cur && cur.src) || P[0];
      if (!cur) cur = { id: 'a' + Date.now().toString(36) + (n++), t: Date.now() };
      cur.src = l; cur.dst = C.other(l, S.pair); cur.srcText = e.result.text; cur.dstText = tr(e.result, cur.dst); cur.final = false;
      renderEntry(cur);
    };
    rec.recognized = (s, e) => {
      const r = e.result;
      if (muted()) { if (cur) dropEntry(cur); cur = null; return; }
      if (r.reason === sdk.ResultReason.TranslatedSpeech && r.text) {
        const l = langOf(r) || (cur && cur.src) || P[0];
        const ent = cur || { id: 'a' + Date.now().toString(36) + (n++), t: Date.now() };
        ent.src = l; ent.dst = C.other(l, S.pair); ent.srcText = r.text; ent.dstText = tr(r, ent.dst);
        finalEntry(ent);
        if (wantSpeak(ent.dst)) TTS.say(ent.dstText, ent.dst);
      } else if (cur) dropEntry(cur);
      cur = null;
    };
    rec.canceled = (s, e) => {
      if (dead || e.reason !== sdk.CancellationReason.Error) return;
      dead = true;
      const d = e.errorDetails || '', code = e.errorCode;
      let msg;
      if (code === sdk.CancellationErrorCode.AuthenticationFailure || /401|403|auth/i.test(d)) msg = '微软语音 Key 或区域不对，请到「设置」检查（' + d + '）。';
      else if (code === sdk.CancellationErrorCode.TooManyRequests || /quota|429|exceed/i.test(d)) msg = '微软语音本月免费的 5 小时可能用完了（' + d + '）。可以换成方式 1 或 3。';
      else msg = '微软语音出错了：' + d;
      stopAll(true);
      status(msg, true, { label: '换成方式 3', run: () => { setEngine('browser'); start(); } });
    };
    rec.sessionStarted = () => { if (!dead) status('已连上，开始说话吧。'); };

    status('正在连接微软语音…');
    await new Promise((ok, bad) => rec.startContinuousRecognitionAsync(ok, (err) => bad(new UserErr('微软语音启动失败：' + err))));
    meterFake(true);
    return {
      stop() {
        dead = true; meterFake(false);
        if (cur) dropEntry(cur);
        try { rec.stopContinuousRecognitionAsync(() => rec.close(), () => rec.close()); } catch (e) { /* ignore */ }
        TTS.stop();
      },
      resume() {}
    };
  }

  /* ---------- 方式 3：浏览器识别 + 微软翻译 ---------- */
  async function msTranslate(text, from, to) {
    const key = S.msKey.trim();
    if (!key) throw new UserErr('还没填微软翻译 Key');
    const url = 'https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&from=' + C.MT[from] + '&to=' + C.MT[to];
    const h = { 'Ocp-Apim-Subscription-Key': key, 'Content-Type': 'application/json' };
    if (S.msRegion.trim()) h['Ocp-Apim-Subscription-Region'] = S.msRegion.trim();
    const res = await fetch(url, { method: 'POST', headers: h, body: JSON.stringify([{ Text: text }]) });
    if (!res.ok) {
      let d = ''; try { d = (await res.json()).error.message; } catch (e) { d = res.statusText; }
      if (res.status === 401) throw new UserErr('微软翻译 Key 或区域不对：' + d);
      if (res.status === 403) throw new UserErr('微软翻译本月免费额度可能用完了：' + d);
      if (res.status === 429) throw new UserErr('微软翻译请求太快，稍等一下：' + d);
      throw new UserErr('微软翻译出错（' + res.status + '）：' + d);
    }
    const j = await res.json();
    const m = C.monthKey(); const u = LS.get('sc.msChars', {}); u[m] = (u[m] || 0) + text.length; LS.set('sc.msChars', u);
    return (j[0] && j[0].translations[0] && j[0].translations[0].text) || '';
  }

  async function startBrowser() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) throw new UserErr('这个浏览器不支持语音识别。iPhone 请用 Safari，电脑请用 Chrome 或 Edge。');
    if (!S.msKey.trim()) throw new UserErr('还没填微软翻译 Key：点右上角「设置」填好再开始。');
    let rec = null, stopped = false, paused = false, liveE = null, n = 0, errCount = 0;
    const com = new C.Committer((text) => commit(text));

    function showLive(p) {
      if (!p) { if (liveE) { dropEntry(liveE); liveE = null; } return; }
      if (!liveE) liveE = { id: 'w' + Date.now().toString(36) + (n++), t: Date.now() };
      liveE.src = S.wsLang; liveE.dst = C.other(S.wsLang, S.pair); liveE.srcText = p; liveE.dstText = ''; liveE.final = false;
      renderEntry(liveE);
    }
    async function commit(text) {
      const e = liveE || { id: 'w' + Date.now().toString(36) + (n++), t: Date.now() };
      liveE = null;
      e.src = S.wsLang; e.dst = C.other(e.src, S.pair); e.srcText = text; e.dstText = ''; e.final = false;
      renderEntry(e);
      try {
        e.dstText = await msTranslate(text, e.src, e.dst);
        finalEntry(e);
        if (wantSpeak(e.dst)) speak(e.dstText, e.dst);
      } catch (err) {
        e.dstText = '（没翻译成功）'; finalEntry(e);
        status(err.message, true);
      }
    }
    function speak(text, l) {
      if (!S.headset && rec) { paused = true; com.flush(); try { rec.onend = null; rec.abort(); } catch (e) { /* ignore */ } rec = null; }
      TTS.say(text, l);
      TTS.onIdle(() => { if (paused && !stopped) { paused = false; make(); } });
    }
    function make() {
      if (stopped) return;
      com.reset();
      const r = new SR();
      r.lang = C.LOCALE[S.wsLang] || 'pt-BR';
      r.continuous = true; r.interimResults = true; r.maxAlternatives = 1;
      r.onresult = (ev) => {
        errCount = 0;
        const arr = [];
        for (let i = 0; i < ev.results.length; i++) arr.push({ transcript: ev.results[i][0].transcript, isFinal: ev.results[i].isFinal });
        showLive(com.update(arr));
      };
      r.onerror = (ev) => {
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
          stopAll(true);
          status('没有麦克风或语音识别权限。iPhone：设置 > Safari > 麦克风 选「询问」或「允许」，再检查 设置 > 屏幕使用时间 里没有限制 Siri 与听写。', true);
        } else if (ev.error === 'language-not-supported') {
          stopAll(true); status('这个浏览器不支持这种语言的识别。', true);
        } else if (ev.error !== 'no-speech' && ev.error !== 'aborted') {
          errCount++;
          if (errCount > 8) { stopAll(true); status('语音识别一直出错（' + ev.error + '），请检查网络后重新开始。', true); }
        }
      };
      r.onend = () => {
        com.flush();
        if (stopped || paused || rec !== r) return;
        setTimeout(() => { if (!stopped && !paused && rec === r) make(); }, 250);   // iPhone 会自己停，自动接上
      };
      rec = r;
      try { r.start(); } catch (e) { setTimeout(() => { if (rec === r && !stopped) make(); }, 500); }
    }
    make();
    meterFake(true);
    status('已开始。现在听的是：' + C.langName(S.wsLang) + '。换人说话时点上面的按钮。');
    return {
      stop() {
        stopped = true; meterFake(false);
        com.flush();
        if (rec) { try { rec.onend = null; rec.stop(); } catch (e) { /* ignore */ } }
        rec = null; TTS.stop();
        if (liveE) { dropEntry(liveE); liveE = null; }
      },
      switchLang() {
        if (stopped) return;
        com.flush();
        if (rec) { try { rec.onend = null; rec.abort(); } catch (e) { /* ignore */ } }
        rec = null;
        if (!paused) make();
        flash('现在听的是：' + C.langName(S.wsLang));
      },
      resume() { if (!stopped && !paused && !rec) make(); }
    };
  }

  /* ---------- 音量条 ---------- */
  const meterBar = $('#meter i');
  let fakeTimer = null;
  function meter(lvl) { meterBar.style.width = Math.min(100, Math.round(lvl * 400)) + '%'; }
  function meterFake(on) {
    if (fakeTimer) { clearInterval(fakeTimer); fakeTimer = null; }
    meter(0);
    if (on) fakeTimer = setInterval(() => { meterBar.style.width = (8 + Math.random() * 10) + '%'; }, 700);
  }

  /* ---------- 开始 / 停止 ---------- */
  let clock = null;
  function tickClock() {
    if (!sess) return;
    const s = Math.floor(((sess.end || Date.now()) - sess.start) / 1000);
    $('#timer').textContent = (s >= 3600 ? Math.floor(s / 3600) + ':' : '') + C.pad(Math.floor(s / 60) % 60) + ':' + C.pad(s % 60);
  }
  function setRunningUI(on) {
    const b = $('#go'); b.textContent = on ? '停止' : '开始'; b.classList.toggle('on', on);
    $('#engine').disabled = on;
    document.querySelectorAll('#pairBox button').forEach(b => { b.disabled = on; });
  }

  async function start() {
    if (running) return;
    TTS.unlock();
    newSession();
    running = true; setRunningUI(true);
    clock = setInterval(tickClock, 1000); tickClock();
    const autosave = setInterval(() => saveSession(sess), 10000);
    sess._autosave = autosave;
    keepAwake(true);
    try {
      eng = S.engine === 'gemini' ? await startGemini() : S.engine === 'azure' ? await startAzure() : await startBrowser();
      if (!running) { eng.stop(); eng = null; }
    } catch (e) {
      stopAll(true);
      const name = e && e.name;
      if (name === 'NotAllowedError') status('麦克风被拒绝了。iPhone：设置 > Safari > 麦克风 改成「询问」或「允许」，再刷新页面。', true);
      else if (name === 'NotFoundError') status('没找到麦克风。', true);
      else status((e && e.message) || String(e), true);
    }
  }

  // quiet=true：出错时停下，不改状态文字
  function stopAll(quiet) {
    if (!running) return;
    running = false;
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
    if (eng) { try { eng.stop(); } catch (e) { /* ignore */ } eng = null; }
    if (clock) { clearInterval(clock); clock = null; }
    meter(0);
    keepAwake(false);
    setRunningUI(false);
    if (sess) {
      clearInterval(sess._autosave); delete sess._autosave;
      // 等最后一句翻完再存
      setTimeout(() => {
        sess.end = Date.now(); tickClock();
        sess.entries.sort((a, b) => a.t - b.t);
        saveSession(sess);
        renderSummaryBox(sess);
        if (!quiet) status(sess.entries.length ? '已停止。可以在下面生成总结。' : '已停止，这次没有记录到内容。');
      }, 1200);
    }
  }

  /* ---------- 总结 ---------- */
  async function summarize(s, how) {
    const prompt = C.summaryPrompt(s.entries, { portuguese: S.sumPt, pairName: pairName(s.pair) });
    if (how === 'gemini') {
      if (!S.geminiKey.trim()) throw new UserErr('还没填 Gemini Key');
      const model = (S.geminiSumModel || 'gemini-3.5-flash-lite').trim().replace(/^models\//, '');
      const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': S.geminiKey.trim() },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }] })
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) {
        const m = (j.error && j.error.message) || res.statusText;
        if (res.status === 429) throw new UserErr('Gemini 免费额度暂时用完了：' + m + '。可以改用 DeepSeek，或点「复制到 ChatGPT / 豆包」。');
        if (res.status === 404) throw new UserErr('找不到总结模型「' + model + '」，请在「设置」里换一个名字：' + m);
        throw new UserErr('Gemini 总结出错（' + res.status + '）：' + m);
      }
      const parts = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
      const t = parts.filter(p => !p.thought).map(p => p.text || '').join('').trim();
      if (!t) throw new UserErr('Gemini 没有返回内容，可以再试一次。');
      return t;
    }
    if (!S.dsKey.trim()) throw new UserErr('还没填 DeepSeek Key');
    let res;
    try {
      res = await fetch(C.chatUrl(S.dsBase), {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + S.dsKey.trim() },
        body: JSON.stringify({ model: S.dsModel.trim() || 'deepseek-flash', messages: [{ role: 'user', content: prompt }], stream: false })
      });
    } catch (e) {
      throw new UserErr('连不上 DeepSeek（可能是浏览器不让网页直接调用它）。可以改用 Gemini，或点「复制到 ChatGPT / 豆包」。');
    }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new UserErr('DeepSeek 出错（' + res.status + '）：' + ((j.error && j.error.message) || res.statusText));
    return ((j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '').trim();
  }

  function pairName(p) { const P = C.pairOf(p); return C.langName(P[0]).replace('葡语', '巴西葡语') + '和' + C.langName(P[1]).replace('葡语', '巴西葡语'); }
  function fileName(s) { const d = new Date(s.start); return '同传记录-' + C.dateStr(s.start) + '-' + C.pad(d.getHours()) + C.pad(d.getMinutes()) + '.md'; }

  function renderSummaryBox(s) {
    const box = $('#sumBox');
    if (!s || !s.entries.length) { box.innerHTML = ''; return; }
    box.innerHTML =
      '<div class="sum">' +
      '<h2>总结</h2>' +
      '<div class="row">' +
      '<select id="sumHow" aria-label="用哪个总结"><option value="gemini">用 Gemini（免费）</option><option value="deepseek">用 DeepSeek</option></select>' +
      '<button type="button" id="sumGo">生成总结</button></div>' +
      '<div class="row" style="margin-top:8px"><button type="button" id="cpGpt">复制到 ChatGPT</button><button type="button" id="cpDb">复制到豆包</button></div>' +
      '<pre id="sumOut"' + (s.summary ? '' : ' hidden') + '></pre>' +
      '<div class="row" style="margin-top:8px"><button type="button" id="cpSum">复制总结</button><button type="button" id="cpAll">复制全部记录</button><button type="button" id="dl">下载 .md 文件</button></div>' +
      '</div>';
    $('#sumHow').value = S.sumEngine;
    $('#sumOut').textContent = s.summary || '';
    $('#sumGo').onclick = async () => {
      const b = $('#sumGo'); b.disabled = true; b.textContent = '生成中…';
      try {
        s.summary = await summarize(s, $('#sumHow').value);
        $('#sumOut').hidden = false; $('#sumOut').textContent = s.summary;
        saveSession(s); status('总结好了。');
      } catch (e) { status((e && e.message) || String(e), true); }
      b.disabled = false; b.textContent = '重新生成';
    };
    const toWeb = async (url, name) => {
      const ok = await copyText(C.summaryPrompt(s.entries, { portuguese: S.sumPt, pairName: pairName(s.pair) }));
      status(ok ? '已复制要求和记录，到 ' + name + ' 里粘贴发送就行。' : '复制失败，请用「复制全部记录」。', !ok);
      if (ok) openLink(url);
    };
    $('#cpGpt').onclick = () => toWeb('https://chatgpt.com/', 'ChatGPT');
    $('#cpDb').onclick = () => toWeb('https://www.doubao.com/chat/', '豆包');
    $('#cpSum').onclick = async () => { const ok = await copyText(s.summary || ''); flash(s.summary ? (ok ? '总结已复制' : '复制失败') : '还没有总结'); };
    $('#cpAll').onclick = async () => { const ok = await copyText(C.markdownExport(s)); flash(ok ? '记录已复制' : '复制失败'); };
    $('#dl').onclick = () => download(fileName(s), C.markdownExport(s));
  }

  function openSession(s) {
    if (running) return;
    sess = s; viewing = s;
    $('#entries').innerHTML = ''; live.clear();
    $('#empty').hidden = true;
    s.entries.forEach(e => renderEntry(e));
    renderSummaryBox(s);
    tickClock();
    status('正在看 ' + C.dateStr(s.start) + ' ' + C.hhmmss(s.start).slice(0, 5) + ' 的记录。点「开始」会开新的一次。');
  }

  /* ---------- 页面控件 ---------- */
  function setEngine(v) {
    S.engine = ENGINES[v] ? v : 'gemini'; save();
    $('#engine').value = S.engine;
    $('#engineDesc').textContent = ENGINES[S.engine].desc;
    $('#langBox').hidden = S.engine !== 'browser';
  }
  function setVoice(on) {
    S.voiceOn = !!on; save();
    $('#outText').setAttribute('aria-pressed', String(!S.voiceOn));
    $('#outVoice').setAttribute('aria-pressed', String(S.voiceOn));
    $('#voiceOpts').hidden = !S.voiceOn;
    if (!S.voiceOn) TTS.stop();
  }
  function setLang(l) {
    const P = C.pairOf(S.pair);
    S.wsLang = P.includes(l) ? l : P[1]; save();
    document.querySelectorAll('#langBox button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.l === S.wsLang)));
    if (running && eng && eng.switchLang) eng.switchLang();
  }
  function setPair(p) {
    S.pair = C.PAIRS[p] ? p : 'zh-pt'; save();
    const P = C.pairOf(S.pair);
    document.querySelectorAll('#pairBox button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.p === S.pair)));
    $('#pairSub').textContent = C.langNative(P[0]) + ' ⇄ ' + C.langNative(P[1]);
    // 方式 3 的语言按钮跟着这组变
    $('#langBox').innerHTML = P.map(l => '<button type="button" data-l="' + l + '" aria-pressed="false">' + C.langNative(l) + '</button>').join('');
    document.querySelectorAll('#langBox button').forEach(b => { b.onclick = () => setLang(b.dataset.l); });
    // 只显示这组里用得到的"播放"选项
    $('#speakZh').parentElement.hidden = !P.includes('zh');
    $('#speakPt').parentElement.hidden = !P.includes('pt');
    $('#speakEn').parentElement.hidden = !P.includes('en');
    setLang(S.wsLang);
  }
  function setFont(px) {
    S.fontSize = Math.max(14, Math.min(40, px)); save();
    logEl.style.setProperty('--fs', S.fontSize + 'px');
  }

  $('#engine').onchange = (e) => setEngine(e.target.value);
  $('#outText').onclick = () => setVoice(false);
  $('#outVoice').onclick = () => { setVoice(true); TTS.unlock(); };
  for (const id of ['speakZh', 'speakPt', 'speakEn', 'headset']) {
    const el = $('#' + id); el.checked = !!S[id];
    el.onchange = () => { S[id] = el.checked; save(); };
  }
  document.querySelectorAll('#pairBox button').forEach(b => { b.onclick = () => { if (!running) setPair(b.dataset.p); }; });
  $('#go').onclick = () => { if (running) stopAll(false); else start(); };
  $('#fsUp').onclick = () => setFont(S.fontSize + 2);
  $('#fsDown').onclick = () => setFont(S.fontSize - 2);

  // 电脑上：空格键切换语言（方式 3）
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || S.engine !== 'browser' || !running) return;
    const t = e.target; if (t && /INPUT|SELECT|TEXTAREA|BUTTON/.test(t.tagName)) return;
    e.preventDefault(); setLang(C.other(S.wsLang, S.pair));
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && running) {
      keepAwake(true);
      if (eng && eng.resume) eng.resume();
    }
  });
  window.addEventListener('pagehide', () => { if (sess) saveSession(sess); });

  /* ---------- 设置面板 ---------- */
  function openSheet(id) { $(id).classList.add('show'); }
  document.querySelectorAll('.overlay').forEach(o => {
    o.addEventListener('click', (e) => { if (e.target === o || e.target.hasAttribute('data-close')) o.classList.remove('show'); });
  });
  function fillSettings() {
    for (const f of TEXT_FIELDS) $('#' + f).value = S[f] || '';
    $('#sumEngine').value = S.sumEngine; $('#ttsRate').value = String(S.ttsRate); $('#sumPt').checked = !!S.sumPt;
    const u = LS.get('sc.msChars', {})[C.monthKey()] || 0;
    $('#msUsage').textContent = '这台设备本月用了微软翻译约 ' + u.toLocaleString() + ' 字符（免费 200 万；别的设备和 SubLoop 用的不算在这里）。';
  }
  for (const f of TEXT_FIELDS) $('#' + f).addEventListener('input', (e) => { S[f] = e.target.value; save(); });
  $('#sumEngine').onchange = (e) => { S.sumEngine = e.target.value; save(); };
  $('#ttsRate').onchange = (e) => { S.ttsRate = e.target.value; save(); };
  $('#sumPt').onchange = (e) => { S.sumPt = e.target.checked; save(); };
  $('#btnSet').onclick = () => { fillSettings(); openSheet('#setSheet'); };
  $('#clearKeys').onclick = () => {
    for (const k of KEY_FIELDS) S[k] = '';
    save(); fillSettings(); flash('这台设备上的 Key 都清除了');
  };

  $('#testGemini').onclick = async () => {
    const out = $('#testGeminiOut'); out.textContent = '检查中…';
    try {
      const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', { headers: { 'x-goog-api-key': S.geminiKey.trim() } });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { out.textContent = 'Key 不能用：' + ((j.error && j.error.message) || res.status); return; }
      const names = (j.models || []).map(m => m.name.replace(/^models\//, ''));
      const want = S.geminiModel.trim().replace(/^models\//, ''), sumM = S.geminiSumModel.trim().replace(/^models\//, '');
      const lt = names.filter(n => /translate/.test(n));
      out.textContent = 'Key 可以用。同传模型「' + want + '」' + (names.includes(want) ? '找到了' : '没在列表里' + (lt.length ? '，可以试：' + lt.join('、') : '')) +
        '；总结模型「' + sumM + '」' + (names.includes(sumM) ? '找到了。' : '没在列表里。');
    } catch (e) { out.textContent = '连不上谷歌：' + e.message; }
  };
  $('#testMs').onclick = async () => {
    const out = $('#testMsOut'); out.textContent = '检查中…';
    try { const t = await msTranslate('Bom dia', 'pt', 'zh'); out.textContent = '可以用：Bom dia → ' + t; } catch (e) { out.textContent = e.message; }
  };
  $('#testAz').onclick = async () => {
    const out = $('#testAzOut'); out.textContent = '检查中…';
    const region = S.azSpeechRegion.trim().toLowerCase();
    if (!S.azSpeechKey.trim() || !region) { out.textContent = '先填 Key 和区域'; return; }
    try {
      const res = await fetch('https://' + region + '.api.cognitive.microsoft.com/sts/v1.0/issueToken', { method: 'POST', headers: { 'Ocp-Apim-Subscription-Key': S.azSpeechKey.trim() } });
      out.textContent = res.ok ? 'Key 和区域可以用。' : 'Key 或区域不对（' + res.status + '）。';
    } catch (e) { out.textContent = '检查不了（' + e.message + '）。可以直接点「开始」试试。'; }
  };

  /* ---------- 历史面板 ---------- */
  function renderHistory() {
    const h = LS.get(HKEY, []);
    const box = $('#histList');
    if (!h.length) { box.innerHTML = '<p class="note">还没有记录。</p>'; return; }
    box.innerHTML = h.map((s, i) => {
      const mins = Math.max(1, Math.round(((s.end || s.start) - s.start) / 60000));
      const first = (s.entries[0] && (s.entries[0].dstText || s.entries[0].srcText)) || '';
      return '<div class="hist"><div><b>' + esc(C.dateStr(s.start) + ' ' + C.hhmmss(s.start).slice(0, 5)) + '</b>' +
        esc(s.engineName || '') + ' · 约 ' + mins + ' 分钟 · ' + s.entries.length + ' 句' + (s.summary ? ' · 有总结' : '') +
        '<br><span class="note">' + esc(first.slice(0, 40)) + '</span></div>' +
        '<button type="button" data-open="' + i + '">打开</button><button type="button" data-del="' + i + '">删除</button></div>';
    }).join('');
    box.querySelectorAll('[data-open]').forEach(b => { b.onclick = () => { const s = LS.get(HKEY, [])[+b.dataset.open]; if (s) { $('#histSheet').classList.remove('show'); openSession(s); } }; });
    box.querySelectorAll('[data-del]').forEach(b => {
      b.onclick = () => {
        if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = '再点一次删除'; return; }
        const arr = LS.get(HKEY, []); arr.splice(+b.dataset.del, 1); LS.set(HKEY, arr); renderHistory();
      };
    });
  }
  $('#btnHist').onclick = () => { renderHistory(); openSheet('#histSheet'); };

  /* ---------- 启动 ---------- */
  setEngine(S.engine); setVoice(S.voiceOn); setPair(S.pair); setFont(S.fontSize);
  if (!S.geminiKey && !S.msKey && !S.azSpeechKey) status('第一次用：先点右上角「设置」填 Key。');
  if (location.protocol === 'http:' && !/^(localhost|127\.)/.test(location.hostname)) status('这个网址不是 https，浏览器不会给麦克风权限。', true);
  window.__sc = { S, C, stopAll, start, get sess() { return sess; }, get viewing() { return viewing; } };
})();
