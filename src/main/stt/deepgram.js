'use strict';
// Deepgram live streaming: one WebSocket per audio channel (mic = "me",
// system audio = "them"), raw 16 kHz mono PCM in, interim + final words out.
// Runs in the main process so the API key never touches the renderer.
const { EventEmitter } = require('events');
const WebSocket = require('ws');
const log = require('../logger').create('DEEPGRAM');

class DeepgramChannel extends EventEmitter {
  constructor({ apiKey, model, language, speaker }) {
    super();
    this.apiKey = apiKey;
    this.model = model || 'nova-3';
    this.language = language || 'en';
    this.speaker = speaker;
    this.ws = null;
    this.active = false;
    this.finals = [];
    this.retries = 0;
    this.pending = [];
  }

  url() {
    const p = new URLSearchParams({
      model: this.model,
      encoding: 'linear16',
      sample_rate: '16000',
      channels: '1',
      interim_results: 'true',
      smart_format: 'true',
      punctuate: 'true',
      endpointing: '400',
      utterance_end_ms: '1200',
      vad_events: 'true',
      language: this.language === 'auto' ? 'multi' : this.language,
    });
    return `wss://api.deepgram.com/v1/listen?${p}`;
  }

  start() {
    this.active = true;
    this.connect();
  }

  connect() {
    const ws = new WebSocket(this.url(), { headers: { Authorization: `Token ${this.apiKey}` } });
    this.ws = ws;
    ws.on('open', () => {
      this.retries = 0;
      for (const b of this.pending.splice(0)) ws.send(b);
      this.keepAlive = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'KeepAlive' })), 8000);
      this.emit('open');
    });
    ws.on('unexpected-response', (_req, res) => {
      const code = res.statusCode;
      const msg = code === 401 ? 'Deepgram rejected the API key.' : code === 402 ? 'Deepgram account is out of credit.' : `Deepgram connection refused (HTTP ${code}).`;
      this.active = false;
      this.emit('error', new Error(msg));
    });
    ws.on('message', (data) => this.onMessage(data));
    ws.on('error', (err) => log.warn(`${this.speaker} socket error`, err.message));
    ws.on('close', () => {
      clearInterval(this.keepAlive);
      this.flush();
      if (this.active && this.retries < 5) {
        this.retries++;
        log.warn(`${this.speaker} socket closed, reconnecting (${this.retries})`);
        setTimeout(() => this.active && this.connect(), 500 * this.retries);
      }
    });
  }

  onMessage(data) {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (msg.type === 'Results') {
      const alt = msg.channel?.alternatives?.[0];
      const text = (alt?.transcript || '').trim();
      if (msg.is_final) {
        if (text) this.finals.push(text);
        if (msg.speech_final) this.flush();
        else if (this.finals.length) this.emit('partial', this.finals.join(' '));
      } else if (text) {
        this.emit('partial', [...this.finals, text].join(' '));
      }
    } else if (msg.type === 'UtteranceEnd') {
      this.flush();
    } else if (msg.type === 'Error' || msg.err_code) {
      this.emit('error', new Error(`Deepgram: ${msg.description || msg.err_msg || 'stream error'}`));
    }
  }

  flush() {
    if (!this.finals.length) return;
    const text = this.finals.join(' ').trim();
    this.finals = [];
    if (text) this.emit('final', text);
  }

  send(buf) {
    if (!this.active) return;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(buf);
    else if (this.pending.length < 100) this.pending.push(buf); // ~5 s buffer while connecting
  }

  stop() {
    this.active = false;
    clearInterval(this.keepAlive);
    const ws = this.ws;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'CloseStream' }));
      } catch {
        /* ignore */
      }
      setTimeout(() => ws.close(), 1500);
    } else if (ws) {
      ws.terminate();
    }
  }
}

module.exports = { DeepgramChannel };
