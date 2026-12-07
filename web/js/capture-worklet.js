// AudioWorklet: mono mic capture -> linear resample to the target rate -> Int16 PCM frames.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.target = options.processorOptions?.targetRate || 16000;
    this.ratio = sampleRate / this.target; // input samples per output sample
    this.pos = 0; // fractional read position into `carry`
    this.carry = new Float32Array(0);
    this.chunk = Math.round(this.target * ((options.processorOptions?.frameMs || 40) / 1000));
    this.out = new Int16Array(this.chunk);
    this.outLen = 0;
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    const buf = new Float32Array(this.carry.length + ch.length);
    buf.set(this.carry); buf.set(ch, this.carry.length);
    let pos = this.pos;
    while (pos + 1 < buf.length) {
      const i = Math.floor(pos);
      const frac = pos - i;
      const v = Math.max(-1, Math.min(1, buf[i] + (buf[i + 1] - buf[i]) * frac));
      this.out[this.outLen++] = v < 0 ? v * 0x8000 : v * 0x7fff;
      if (this.outLen === this.chunk) {
        this.port.postMessage(this.out.buffer.slice(0));
        this.outLen = 0;
      }
      pos += this.ratio;
    }
    const keep = Math.floor(pos);
    this.carry = buf.slice(keep);
    this.pos = pos - keep;
    return true;
  }
}
registerProcessor('capture-processor', CaptureProcessor);
