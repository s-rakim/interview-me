// Audio capture for the overlay: microphone ("me") and system audio ("them"),
// each resampled to 16 kHz mono PCM16 by an AudioWorklet.
//  - stream mode: every 50 ms frame goes to the main process (Deepgram).
//  - segment mode: a small voice-activity detector cuts utterances at natural
//    pauses and hands over one WAV per utterance (Whisper-style APIs).

const SAMPLE_RATE = 16000;
const FRAME = 800; // 50 ms

const WORKLET = `
class PcmTap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Int16Array(${FRAME}); this.i = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let k = 0; k < ch.length; k++) {
      let s = ch[k]; s = s < -1 ? -1 : s > 1 ? 1 : s;
      this.buf[this.i++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.i === this.buf.length) {
        this.port.postMessage(this.buf.buffer, [this.buf.buffer]);
        this.buf = new Int16Array(${FRAME}); this.i = 0;
      }
    }
    return true;
  }
}
registerProcessor('pcm-tap', PcmTap);
`;

function rms(int16) {
  let sum = 0;
  for (let i = 0; i < int16.length; i++) {
    const v = int16[i] / 32768;
    sum += v * v;
  }
  return Math.sqrt(sum / int16.length);
}

export function wavFromPcm(chunks) {
  const samples = chunks.reduce((n, c) => n + c.length, 0);
  const buf = new ArrayBuffer(44 + samples * 2);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + samples * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, SAMPLE_RATE, true);
  v.setUint32(28, SAMPLE_RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, samples * 2, true);
  let off = 44;
  for (const c of chunks) {
    new Int16Array(buf, off, c.length).set(c);
    off += c.length * 2;
  }
  return buf;
}

// Energy-based utterance detector with an adaptive noise floor.
class Segmenter {
  constructor(onUtterance) {
    this.onUtterance = onUtterance;
    this.noise = 0.004;
    this.speaking = false;
    this.preroll = [];
    this.frames = [];
    this.loud = 0;
    this.silent = 0;
    this.voiced = 0;
  }

  push(frame, level) {
    const threshold = Math.max(0.009, this.noise * 2.8);
    if (!this.speaking) {
      this.noise = this.noise * 0.97 + Math.min(level, 0.05) * 0.03;
      this.preroll.push(frame);
      if (this.preroll.length > 6) this.preroll.shift(); // 300 ms pre-roll
      this.loud = level > threshold ? this.loud + 1 : 0;
      if (this.loud >= 2) {
        this.speaking = true;
        this.frames = [...this.preroll];
        this.preroll = [];
        this.silent = 0;
        this.voiced = this.loud;
      }
      return;
    }
    this.frames.push(frame);
    if (level > threshold * 0.7) {
      this.silent = 0;
      this.voiced++;
    } else {
      this.silent++;
    }
    if (this.silent >= 14) this.flush(); // 700 ms pause ends the utterance
    else if (this.frames.length >= 300) this.flush(true); // 15 s cap
  }

  flush(keepGoing = false) {
    const frames = this.frames;
    const voiced = this.voiced;
    this.frames = [];
    this.voiced = 0;
    this.silent = 0;
    if (!keepGoing) {
      this.speaking = false;
      this.loud = 0;
    }
    if (voiced >= 6 && frames.length) this.onUtterance(wavFromPcm(frames));
  }
}

export class AudioCapture {
  constructor({ mode, mic = true, system = true, micDeviceId = 'default', onFrame, onSegment, onLevel, onWarning }) {
    Object.assign(this, { mode, mic, system, micDeviceId, onFrame, onSegment, onLevel, onWarning });
    this.streams = [];
    this.nodes = [];
    this.ctx = null;
    this.sources = { me: false, them: false };
  }

  async start() {
    this.ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    await this.ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    this.sink = this.ctx.createGain();
    this.sink.gain.value = 0;
    this.sink.connect(this.ctx.destination);

    if (this.mic) {
      try {
        const constraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };
        if (this.micDeviceId && this.micDeviceId !== 'default') constraints.deviceId = { exact: this.micDeviceId };
        const s = await navigator.mediaDevices.getUserMedia({ audio: constraints });
        this.attach('me', s);
      } catch (e) {
        this.onWarning?.(`Microphone unavailable: ${e.message}`);
      }
    }
    if (this.system) {
      try {
        // System audio is a clean digital signal: no echo cancellation, noise
        // suppression or auto-gain (Chromium enables all three by default).
        const s = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        });
        s.getVideoTracks().forEach((t) => t.stop());
        if (s.getAudioTracks().length) this.attach('them', s);
        else this.onWarning?.('System audio is not available on this platform. Route call audio to a virtual input device and pick it as the mic.');
      } catch (e) {
        this.onWarning?.(`System audio unavailable: ${e.message}`);
      }
    }
    if (!this.sources.me && !this.sources.them) {
      this.stop();
      throw new Error('No audio source could be opened. Check microphone permission.');
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    return this.sources;
  }

  attach(speaker, stream) {
    this.streams.push(stream);
    const src = this.ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(this.ctx, 'pcm-tap');
    const seg = this.mode === 'segment' ? new Segmenter((wav) => this.onSegment?.(speaker, wav)) : null;
    let lastLevel = 0;
    node.port.onmessage = (e) => {
      const frame = new Int16Array(e.data);
      const level = rms(frame);
      if (this.mode === 'stream') this.onFrame?.(speaker, frame);
      else seg.push(frame, level);
      const now = performance.now();
      if (now - lastLevel > 90) {
        lastLevel = now;
        this.onLevel?.(speaker, level);
      }
    };
    src.connect(node);
    node.connect(this.sink);
    this.nodes.push(src, node);
    this.sources[speaker] = true;
    stream.getAudioTracks()[0]?.addEventListener('ended', () => this.onWarning?.(`${speaker === 'me' ? 'Microphone' : 'System audio'} stopped.`));
  }

  stop() {
    for (const n of this.nodes) {
      try {
        n.disconnect();
      } catch {
        /* ignore */
      }
    }
    for (const s of this.streams) s.getTracks().forEach((t) => t.stop());
    this.nodes = [];
    this.streams = [];
    if (this.ctx) this.ctx.close().catch(() => {});
    this.ctx = null;
  }
}
