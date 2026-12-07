// Animated voice companion: a soft, breathing orb with a face-like glow and
// state-specific motion (idle / listening / thinking / speaking).
const PALETTES = {
  pro: [[255, 170, 120], [255, 112, 150], [140, 120, 255]],
  abitur: [[110, 200, 255], [90, 130, 255], [160, 110, 240]],
};

export class Orb {
  constructor(canvas, { profile = 'pro', getMicLevel, getMicWave, getSpeakLevel, getBands } = {}) {
    this.c = canvas;
    this.g = canvas.getContext('2d');
    this.state = 'idle';
    this.palette = PALETTES[profile] || PALETTES.pro;
    this.getMicLevel = getMicLevel || (() => 0);
    this.getMicWave = getMicWave || (() => null);
    this.getSpeakLevel = getSpeakLevel || (() => 0);
    this.getBands = getBands || (() => []);
    this.level = 0;
    this.t = 0;
    this.running = true;
    this.reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    this.resize = this.resize.bind(this);
    window.addEventListener('resize', this.resize);
    this.resize();
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }

  setState(s) { this.state = s; }

  resize() {
    const r = this.c.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.c.width = Math.max(1, r.width * dpr);
    this.c.height = Math.max(1, r.height * dpr);
    this.dpr = dpr;
  }

  destroy() { this.running = false; window.removeEventListener('resize', this.resize); }

  loop(ts) {
    if (!this.running) return;
    const r = this.c.getBoundingClientRect();
    if (Math.abs(r.width * this.dpr - this.c.width) > 2 || Math.abs(r.height * this.dpr - this.c.height) > 2) this.resize();
    this.t = ts / 1000;
    let target = 0;
    if (this.state === 'listening') target = this.getMicLevel();
    else if (this.state === 'speaking') target = this.getSpeakLevel();
    this.level += (target - this.level) * 0.25;
    this.draw();
    requestAnimationFrame(this.loop);
  }

  draw() {
    const { g, c } = this;
    const w = c.width; const h = c.height;
    g.clearRect(0, 0, w, h);
    const cx = w / 2; const cy = h / 2;
    const base = Math.min(w * 0.28, h * 0.36);
    const t = this.reduced ? 0 : this.t;
    const [a, b, d] = this.palette;
    const lvl = this.level;

    let breathe = 1 + Math.sin(t * 1.4) * 0.025;
    if (this.state === 'listening') breathe = 1 + lvl * 0.18;
    if (this.state === 'speaking') breathe = 1.02 + lvl * 0.22;
    if (this.state === 'thinking') breathe = 1 + Math.sin(t * 3) * 0.03;
    const R = base * breathe;

    // Outer halo
    const halo = g.createRadialGradient(cx, cy, R * 0.6, cx, cy, R * 1.9);
    halo.addColorStop(0, `rgba(${b[0]},${b[1]},${b[2]},${0.22 + lvl * 0.25})`);
    halo.addColorStop(1, `rgba(${b[0]},${b[1]},${b[2]},0)`);
    g.fillStyle = halo;
    g.beginPath(); g.arc(cx, cy, R * 1.9, 0, Math.PI * 2); g.fill();

    // Thinking: orbiting dots
    if (this.state === 'thinking') {
      for (let i = 0; i < 3; i++) {
        const ang = t * 2.2 + (i * Math.PI * 2) / 3;
        const rr = R * 1.32;
        g.fillStyle = `rgba(${d[0]},${d[1]},${d[2]},${0.55 + 0.3 * Math.sin(t * 4 + i)})`;
        g.beginPath(); g.arc(cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr, R * 0.06, 0, Math.PI * 2); g.fill();
      }
    }

    // Blobby body: wobbling polar shape
    const pts = 90;
    const wob = this.state === 'speaking' ? 0.05 + lvl * 0.1 : this.state === 'listening' ? 0.03 + lvl * 0.08 : 0.025;
    g.beginPath();
    for (let i = 0; i <= pts; i++) {
      const ang = (i / pts) * Math.PI * 2;
      const n = Math.sin(ang * 3 + t * 1.7) * 0.5 + Math.sin(ang * 5 - t * 1.3) * 0.3 + Math.sin(ang * 2 + t * 0.9) * 0.2;
      const r = R * (1 + n * wob);
      const x = cx + Math.cos(ang) * r; const y = cy + Math.sin(ang) * r;
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.closePath();
    const body = g.createLinearGradient(cx - R, cy - R, cx + R, cy + R);
    const shift = (Math.sin(t * 0.6) + 1) / 2;
    body.addColorStop(0, `rgb(${a[0]},${a[1]},${a[2]})`);
    body.addColorStop(0.45 + shift * 0.1, `rgb(${b[0]},${b[1]},${b[2]})`);
    body.addColorStop(1, `rgb(${d[0]},${d[1]},${d[2]})`);
    g.fillStyle = body;
    g.fill();

    // Glossy highlight
    const hl = g.createRadialGradient(cx - R * 0.35, cy - R * 0.4, R * 0.05, cx - R * 0.2, cy - R * 0.25, R * 0.9);
    hl.addColorStop(0, 'rgba(255,255,255,0.55)');
    hl.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = hl; g.fill();

    // Face: two soft eyes that blink; mouth bars when speaking
    const blink = (t % 4.2) < 0.12 ? 0.15 : 1;
    const eyeY = cy - R * 0.08;
    const eyeDX = R * 0.26;
    g.fillStyle = 'rgba(255,255,255,0.92)';
    const eyeH = R * 0.13 * (this.state === 'thinking' ? 0.55 : blink);
    for (const s of [-1, 1]) {
      const lookX = this.state === 'thinking' ? Math.sin(t * 1.5) * R * 0.04 : 0;
      g.beginPath(); g.ellipse(cx + s * eyeDX + lookX, eyeY, R * 0.07, Math.max(1, eyeH), 0, 0, Math.PI * 2); g.fill();
    }
    if (this.state === 'speaking') {
      const bands = this.getBands(7);
      const bw = R * 0.055; const gap = R * 0.035; const n = bands.length || 7;
      const total = n * bw + (n - 1) * gap;
      for (let i = 0; i < n; i++) {
        const v = bands[i] ?? lvl;
        const bh = R * (0.05 + v * 0.32);
        const x = cx - total / 2 + i * (bw + gap);
        roundRect(g, x, cy + R * 0.3 - bh / 2, bw, bh, bw / 2);
      }
    } else if (this.state === 'listening') {
      // Live mic waveform under the eyes
      const wave = this.getMicWave();
      if (wave) {
        g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = Math.max(1.5, R * 0.025); g.lineCap = 'round';
        g.beginPath();
        const span = R * 0.9; const step = Math.max(1, Math.floor(wave.length / 64));
        for (let i = 0, k = 0; i < wave.length; i += step, k++) {
          const x = cx - span / 2 + (k / (wave.length / step)) * span;
          const y = cy + R * 0.3 + ((wave[i] - 128) / 128) * R * 0.35;
          if (k === 0) g.moveTo(x, y); else g.lineTo(x, y);
        }
        g.stroke();
      }
    } else {
      g.strokeStyle = 'rgba(255,255,255,0.85)'; g.lineWidth = Math.max(1.5, R * 0.03); g.lineCap = 'round';
      g.beginPath(); g.arc(cx, cy + R * 0.18, R * 0.14, 0.15 * Math.PI, 0.85 * Math.PI); g.stroke();
    }
  }
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  g.fillStyle = 'rgba(255,255,255,0.92)'; g.fill();
}
