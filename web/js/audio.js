// Browser audio pipeline for the $0 stack:
//  - Mic: 16 kHz PCM16 capture + energy-based Voice Activity Detection that cuts each
//    utterance into a WAV clip (hands-free), or manual push-to-talk clips.
//  - Player: queued MP3 playback (Edge neural TTS) with instant flush for barge-in,
//    plus a window.speechSynthesis fallback.
//  - BrowserSTT: Web Speech API recognition for Local Mode.
const RATE = 16000; // what Whisper uses internally
const FRAME_MS = 40;
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isMobile = isIOS || /Android/i.test(navigator.userAgent);

export function b64FromBuffer(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function bufferFromB64(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

/** Wraps Int16 PCM frames into a WAV file. */
export function encodeWav(frames, rate = RATE) {
  const samples = frames.reduce((n, f) => n + f.length, 0);
  const buf = new ArrayBuffer(44 + samples * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + samples * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, samples * 2, true);
  const out = new Int16Array(buf, 44);
  let o = 0;
  for (const f of frames) { out.set(f, o); o += f.length; }
  return buf;
}

export function micErrorMessage(err) {
  const insecure = !window.isSecureContext;
  if (insecure || !navigator.mediaDevices?.getUserMedia) {
    return 'Microphone access needs a secure page. On a phone or tablet, open the https:// address shown in Settings → Devices (accept the certificate warning once), or use http://localhost on this computer.';
  }
  switch (err?.name) {
    case 'NotAllowedError': case 'SecurityError':
      return 'Microphone permission was denied. Tap the lock/“aA” icon in the address bar, allow the microphone, then try again.';
    case 'NotFoundError': case 'OverconstrainedError':
      return 'No microphone was found. Plug in or enable a microphone and try again.';
    case 'NotReadableError':
      return 'The microphone is busy in another app (Teams, Zoom…). Close it and try again.';
    default:
      return `Could not start the microphone: ${err?.message || err}`;
  }
}

// Sensitivity = how quiet speech may be; patience = how long a pause ends your turn.
const SENS = { low: { factor: 3.6, min: 0.018 }, medium: { factor: 2.7, min: 0.011 }, high: { factor: 2.0, min: 0.007 } };
const PATIENCE = { low: 1300, medium: 900, high: 600 };

export class Mic {
  /**
   * opts: { sensitivity, patience, onSpeechStart(), onUtterance(wavBuffer, seconds), onLevel? }
   */
  constructor(opts = {}) {
    this.opts = opts;
    this.enabled = true; // false = keep the meter alive but ignore speech
    this.manual = false; // push-to-talk
    this.monologue = false; // Abitur Part 1: long pauses allowed, ~25 s chunks
    this.echoGuard = false; // tutor audio is playing: require louder speech to barge in
    this.noise = 0.004;
    this.reset();
  }

  setSensitivity(s) { this.opts.sensitivity = s; }
  setPatience(p) { this.opts.patience = p; }

  reset() {
    this.speaking = false;
    this.voicedRun = 0;
    this.silenceMs = 0;
    this.frames = [];
    this.voicedMs = 0;
    this.preroll = [];
  }

  async start() {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('insecure'), { name: 'SecurityError' });
    const audio = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    if (isMobile) audio.latency = { ideal: 0.01 };
    this.stream = await navigator.mediaDevices.getUserMedia({ audio });
    const Ctx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new Ctx();
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.source.connect(this.analyser);
    this.sink = this.ctx.createGain();
    this.sink.gain.value = 0;
    this.sink.connect(this.ctx.destination);
    try {
      if (!this.ctx.audioWorklet) throw new Error('no worklet');
      await this.ctx.audioWorklet.addModule('js/capture-worklet.js');
      this.node = new AudioWorkletNode(this.ctx, 'capture-processor', { processorOptions: { targetRate: RATE, frameMs: FRAME_MS } });
      this.node.port.onmessage = (e) => this.onFrame(new Int16Array(e.data));
      this.source.connect(this.node);
      this.node.connect(this.sink);
    } catch {
      // Fallback: ScriptProcessor + JS linear resampler.
      const proc = this.ctx.createScriptProcessor(4096, 1, 1);
      const ratio = this.ctx.sampleRate / RATE;
      let carry = new Float32Array(0); let pos = 0;
      const chunk = Math.round(RATE * FRAME_MS / 1000); let out = new Int16Array(chunk); let n = 0;
      proc.onaudioprocess = (ev) => {
        const ch = ev.inputBuffer.getChannelData(0);
        const buf = new Float32Array(carry.length + ch.length); buf.set(carry); buf.set(ch, carry.length);
        while (pos + 1 < buf.length) {
          const i = Math.floor(pos); const f = pos - i;
          const v = Math.max(-1, Math.min(1, buf[i] + (buf[i + 1] - buf[i]) * f));
          out[n++] = v < 0 ? v * 0x8000 : v * 0x7fff;
          if (n === chunk) { this.onFrame(out); out = new Int16Array(chunk); n = 0; }
          pos += ratio;
        }
        const keep = Math.floor(pos); carry = buf.slice(keep); pos -= keep;
      };
      this.source.connect(proc); proc.connect(this.sink);
      this.node = proc;
    }
    this._data = new Uint8Array(this.analyser.fftSize);
  }

  onFrame(frame) {
    let sum = 0;
    for (let i = 0; i < frame.length; i++) { const x = frame[i] / 32768; sum += x * x; }
    const rms = Math.sqrt(sum / frame.length);
    this.lastRms = rms;

    if (this.manual) {
      if (this.recording) this.frames.push(frame);
      return;
    }
    if (!this.enabled) { if (this.speaking) this.reset(); this.trackNoise(rms); return; }

    const s = SENS[this.opts.sensitivity] || SENS.medium;
    let threshold = Math.max(s.min, this.noise * s.factor);
    if (this.echoGuard) threshold *= 1.9;
    const voiced = rms > threshold;

    if (!this.speaking) {
      this.preroll.push(frame);
      if (this.preroll.length > 8) this.preroll.shift(); // ~320 ms lead-in
      if (voiced) {
        this.voicedRun++;
        if (this.voicedRun >= 3) { // 120 ms of speech -> start of an utterance
          this.speaking = true;
          this.frames = [...this.preroll];
          this.voicedMs = this.voicedRun * FRAME_MS;
          this.silenceMs = 0;
          this.opts.onSpeechStart?.();
        }
      } else {
        this.voicedRun = 0;
        this.trackNoise(rms);
      }
      return;
    }

    this.frames.push(frame);
    if (voiced) { this.voicedMs += FRAME_MS; this.silenceMs = 0; } else this.silenceMs += FRAME_MS;
    const hang = this.monologue ? 2200 : (PATIENCE[this.opts.patience] || PATIENCE.low);
    const lengthMs = this.frames.length * FRAME_MS;
    const maxMs = this.monologue ? 25000 : 45000;
    if (this.silenceMs >= hang || lengthMs >= maxMs) this.emit();
  }

  trackNoise(rms) {
    // Slowly adapt to the room's background level (never upward into speech).
    this.noise = this.noise * 0.97 + Math.min(rms, 0.05) * 0.03;
  }

  emit() {
    const frames = this.frames;
    const voicedMs = this.voicedMs;
    this.reset();
    if (voicedMs < 350) return; // a cough or a click
    const seconds = frames.length * FRAME_MS / 1000;
    this.opts.onUtterance?.(encodeWav(frames), seconds);
  }

  /** Push-to-talk */
  beginManual() { this.manual = true; this.recording = true; this.frames = []; }
  endManual() {
    if (!this.recording) return;
    this.recording = false;
    const frames = this.frames; this.frames = [];
    this.manual = this.keepManual ?? false;
    if (frames.length * FRAME_MS < 300) return;
    this.opts.onUtterance?.(encodeWav(frames), frames.length * FRAME_MS / 1000);
  }

  /** Flush a monologue chunk now (e.g. when Part 1 ends). */
  flush() { if (this.speaking) this.emit(); }

  /** 0..1 level for the waveform / orb. */
  level() {
    if (!this.analyser) return 0;
    this.analyser.getByteTimeDomainData(this._data);
    let sum = 0;
    for (let i = 0; i < this._data.length; i++) { const v = (this._data[i] - 128) / 128; sum += v * v; }
    return Math.min(1, Math.sqrt(sum / this._data.length) * 4);
  }

  waveform() {
    if (!this.analyser) return null;
    this.analyser.getByteTimeDomainData(this._data);
    return this._data;
  }

  stop() {
    try { this.node?.disconnect(); this.source?.disconnect(); } catch { /* ignore */ }
    this.stream?.getTracks().forEach((t) => t.stop());
    try { this.ctx?.close(); } catch { /* ignore */ }
    this.ctx = null; this.analyser = null;
  }
}

export class Player {
  constructor({ lang = 'en-US' } = {}) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new Ctx();
    this.gain = this.ctx.createGain();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 256;
    this.gain.connect(this.analyser);
    this.sources = new Set();
    this.nextTime = 0;
    this.muted = false;
    this.onIdle = null;
    this.gen = 0;
    this.chain = Promise.resolve();
    this.lang = lang;
    this.synthSpeaking = false;
    this._freq = new Uint8Array(this.analyser.frequencyBinCount);
    // Route through an <audio> element (better echo cancellation), except on iOS where
    // direct output is the most reliable path.
    if (!isIOS && this.ctx.createMediaStreamDestination) {
      this.dest = this.ctx.createMediaStreamDestination();
      this.analyser.connect(this.dest);
      this.el = document.createElement('audio');
      this.el.autoplay = true;
      this.el.setAttribute('playsinline', '');
      this.el.srcObject = this.dest.stream;
      this.el.style.display = 'none';
      document.body.appendChild(this.el);
    } else {
      this.analyser.connect(this.ctx.destination);
    }
  }

  async unlock() {
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    if (this.el) {
      try { await this.el.play(); } catch {
        try { this.analyser.disconnect(); } catch { /* ignore */ }
        this.analyser.connect(this.ctx.destination);
        this.el.remove(); this.el = null;
      }
    }
    // iOS/Safari only allow speechSynthesis after a user gesture: prime it silently.
    try { if (window.speechSynthesis) { const u = new SpeechSynthesisUtterance(''); u.volume = 0; speechSynthesis.speak(u); } } catch { /* ignore */ }
  }

  setMuted(m) {
    this.muted = m;
    this.gain.gain.setTargetAtTime(m ? 0 : 1, this.ctx.currentTime, 0.02);
    if (m && this.synthSpeaking) { try { speechSynthesis.cancel(); } catch { /* ignore */ } }
  }

  /** Queue one MP3 chunk (base64). Chunks play back-to-back in arrival order. */
  enqueueMp3(b64) {
    const gen = this.gen;
    const data = bufferFromB64(b64);
    this.chain = this.chain.then(async () => {
      if (gen !== this.gen) return;
      let audio;
      try { audio = await this.ctx.decodeAudioData(data); } catch { return; }
      if (gen !== this.gen) return;
      const src = this.ctx.createBufferSource();
      src.buffer = audio;
      src.connect(this.gain);
      const now = this.ctx.currentTime;
      if (this.nextTime < now + 0.02) this.nextTime = now + 0.04;
      src.start(this.nextTime);
      this.nextTime += audio.duration;
      this.sources.add(src);
      src.onended = () => {
        this.sources.delete(src);
        if (!this.playing && this.onIdle) this.onIdle();
      };
    });
    return this.chain;
  }

  /** Browser speechSynthesis fallback (offline / Edge TTS unavailable). */
  speakText(text) {
    if (!window.speechSynthesis || !text) { this.onIdle?.(); return false; }
    const u = new SpeechSynthesisUtterance(text);
    u.lang = this.lang;
    const voices = speechSynthesis.getVoices();
    const pick = voices.find((v) => v.lang === this.lang && /natural|neural|online|google|siri|enhanced/i.test(v.name))
      || voices.find((v) => v.lang === this.lang) || voices.find((v) => /^en/i.test(v.lang));
    if (pick) u.voice = pick;
    u.rate = 1; u.volume = this.muted ? 0 : 1;
    this.synthSpeaking = true;
    const done = () => { this.synthSpeaking = false; if (!this.playing && this.onIdle) this.onIdle(); };
    u.onend = done; u.onerror = done;
    speechSynthesis.speak(u);
    return true;
  }

  get playing() { return this.sources.size > 0 || this.synthSpeaking; }

  /** Instant stop (barge-in). Drops queued chunks too. */
  flush() {
    this.gen++;
    this.chain = Promise.resolve();
    for (const s of this.sources) { try { s.onended = null; s.stop(); } catch { /* ignore */ } }
    this.sources.clear();
    this.nextTime = 0;
    if (this.synthSpeaking) { this.synthSpeaking = false; try { speechSynthesis.cancel(); } catch { /* ignore */ } }
    if (this.onIdle) this.onIdle();
  }

  level() {
    if (this.synthSpeaking && !this.sources.size) return 0.35 + Math.abs(Math.sin(performance.now() / 140)) * 0.3;
    this.analyser.getByteFrequencyData(this._freq);
    let sum = 0;
    for (let i = 0; i < this._freq.length; i++) sum += this._freq[i];
    return Math.min(1, (sum / this._freq.length) / 90);
  }

  bands(n = 24) {
    if (this.synthSpeaking && !this.sources.size) {
      const t = performance.now() / 160;
      return Array.from({ length: n }, (_, i) => 0.25 + 0.35 * Math.abs(Math.sin(t + i * 0.7)));
    }
    this.analyser.getByteFrequencyData(this._freq);
    const out = new Array(n).fill(0);
    const per = Math.floor(this._freq.length * 0.7 / n) || 1;
    for (let b = 0; b < n; b++) {
      let s = 0; for (let i = 0; i < per; i++) s += this._freq[b * per + i] || 0;
      out[b] = s / per / 255;
    }
    return out;
  }

  close() {
    this.flush();
    if (this.el) { this.el.srcObject = null; this.el.remove(); }
    try { this.ctx.close(); } catch { /* ignore */ }
  }
}

/** Web Speech API recognition (Local Mode STT). Calls onFinal(text) per finished phrase. */
export class BrowserSTT {
  static supported() { return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition); }

  constructor({ lang = 'en-US', onFinal, onInterim, onSpeechStart } = {}) {
    const R = window.SpeechRecognition || window.webkitSpeechRecognition;
    this.rec = new R();
    this.rec.lang = lang;
    this.rec.continuous = true;
    this.rec.interimResults = true;
    this.active = false;
    this.rec.onspeechstart = () => onSpeechStart?.();
    this.rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) { const t = r[0].transcript.trim(); if (t) onFinal?.(t); } else interim += r[0].transcript;
      }
      if (interim) onInterim?.(interim);
    };
    // Chrome stops after silence: restart while active.
    this.rec.onend = () => { if (this.active) { try { this.rec.start(); } catch { /* ignore */ } } };
    this.rec.onerror = () => {};
  }

  start() { this.active = true; try { this.rec.start(); } catch { /* already running */ } }
  stop() { this.active = false; try { this.rec.stop(); } catch { /* ignore */ } }
}
