'use strict';
// Speech-to-text manager. Two modes:
//  - "stream": Deepgram over WebSocket, renderer sends raw PCM frames.
//  - "segment": renderer does voice-activity detection and sends one WAV per
//    utterance; we transcribe it with Groq / OpenAI / Gemini / a local
//    Whisper-compatible server.
const { EventEmitter } = require('events');
const { DeepgramChannel } = require('./deepgram');
const openai = require('../ai/openai');
const gemini = require('../ai/gemini');
const log = require('../logger').create('STT');

const GROQ_BASE = 'https://api.groq.com/openai/v1';

class SpeechManager extends EventEmitter {
  constructor(config) {
    super();
    this.config = config;
    this.channels = {};
    this.queues = { me: Promise.resolve(), them: Promise.resolve() };
    this.provider = null;
    this.running = false;
  }

  resolveProvider() {
    const cfg = this.config.get().stt;
    const has = (k) => !!this.config.getSecret(k);
    if (cfg.provider === 'off') return null;
    if (cfg.provider !== 'auto') return cfg.provider;
    if (has('deepgram')) return 'deepgram';
    if (has('groq')) return 'groq';
    if (has('openai')) return 'openai';
    if (has('gemini')) return 'gemini';
    return null;
  }

  describe() {
    const p = this.resolveProvider();
    const cfg = this.config.get().stt;
    const model = { deepgram: cfg.deepgramModel, groq: cfg.groqModel, openai: cfg.openaiModel, gemini: cfg.geminiModel, compatible: cfg.compatibleModel }[p];
    return { provider: p, model, mode: p === 'deepgram' ? 'stream' : 'segment' };
  }

  start() {
    const info = this.describe();
    if (!info.provider) throw new Error('No transcription provider. Add a Deepgram, Groq, OpenAI or Gemini key in Settings → Transcription.');
    const cfg = this.config.get().stt;
    if (info.provider === 'compatible' && !this.config.get().ai.compatibleBaseUrl) throw new Error('Set the compatible server base URL in Settings → AI.');
    if (info.provider !== 'compatible' && !this.config.getSecret(info.provider)) throw new Error(`No ${info.provider} API key for transcription.`);
    this.stop();
    this.provider = info.provider;
    this.running = true;
    if (info.mode === 'stream') {
      for (const speaker of ['me', 'them']) {
        const ch = new DeepgramChannel({ apiKey: this.config.getSecret('deepgram'), model: cfg.deepgramModel, language: cfg.language, speaker });
        ch.on('partial', (text) => this.emit('partial', { speaker, text }));
        ch.on('final', (text) => this.emit('final', { speaker, text }));
        ch.on('error', (err) => {
          log.error(err.message);
          this.emit('error', err);
        });
        ch.start();
        this.channels[speaker] = ch;
      }
    }
    log.info('started', info);
    return info;
  }

  frame(speaker, buf) {
    if (!this.running) return;
    this.channels[speaker]?.send(buf);
  }

  segment(speaker, wav) {
    if (!this.running) return;
    const provider = this.provider;
    this.queues[speaker] = this.queues[speaker]
      .then(() => this.transcribe(provider, wav))
      .then((text) => {
        if (text) this.emit('final', { speaker, text });
      })
      .catch((err) => {
        log.error(`${provider} transcription failed`, err.message);
        this.emit('error', err);
      });
  }

  async transcribe(provider, wav) {
    const cfg = this.config.get();
    const language = cfg.stt.language;
    switch (provider) {
      case 'groq':
        return openai.transcribe({ apiKey: this.config.getSecret('groq'), baseURL: GROQ_BASE, model: cfg.stt.groqModel, wav, language, label: 'Groq' });
      case 'openai':
        return openai.transcribe({ apiKey: this.config.getSecret('openai'), model: cfg.stt.openaiModel, wav, language, label: 'OpenAI' });
      case 'compatible':
        return openai.transcribe({ apiKey: this.config.getSecret('compatible'), baseURL: cfg.ai.compatibleBaseUrl, model: cfg.stt.compatibleModel, wav, language, label: 'Compatible server' });
      case 'gemini':
        return gemini.transcribe({ apiKey: this.config.getSecret('gemini'), model: cfg.stt.geminiModel, wav, language });
      default:
        throw new Error(`Provider ${provider} cannot transcribe segments`);
    }
  }

  stop() {
    this.running = false;
    for (const ch of Object.values(this.channels)) ch.stop();
    this.channels = {};
  }
}

module.exports = { SpeechManager };
