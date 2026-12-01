'use strict';
// `npm run selftest` — exercises the real pipeline inside Electron and
// prints a report: screen capture, AI answer with the screenshot, and
// transcription of a WAV file (SELFTEST_WAV or assets/selftest.wav).
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

async function runSelfTest({ config, ai, captureScreen, stt, markdown, log }) {
  const report = { startedAt: new Date().toISOString(), steps: [] };
  const step = async (name, fn) => {
    const t = Date.now();
    try {
      const detail = await fn();
      report.steps.push({ name, ok: true, ms: Date.now() - t, detail });
    } catch (e) {
      report.steps.push({ name, ok: false, ms: Date.now() - t, error: e.message });
    }
  };

  let shot;
  await step('screen capture', async () => {
    shot = await captureScreen();
    fs.writeFileSync(path.join(app.getPath('userData'), 'selftest-screen.jpg'), Buffer.from(shot.data, 'base64'));
    return { size: shot.size, bytes: shot.bytes };
  });

  await step('ai connectivity', async () => {
    if (!ai.providerReady(config)) throw new Error(`no key for provider ${config.get().ai.provider}`);
    return ai.test(config);
  });

  await step('assist with screenshot', async () => {
    if (!shot) throw new Error('no screenshot');
    let first = 0;
    const t = Date.now();
    const res = await ai.run(config, {
      action: 'ask',
      question: 'In one sentence, what application or content is visible on this screen?',
      transcript: '',
      screenshot: shot,
      onText: () => {
        if (!first) first = Date.now() - t;
      },
    });
    markdown.render(res.text);
    return { model: res.model, firstTokenMs: first, answer: res.text.trim().slice(0, 240) };
  });

  await step('answer from transcript (what to say)', async () => {
    const res = await ai.run(config, {
      action: 'say',
      transcript: 'Them: Thanks for joining. To start, can you tell me about a time you disagreed with a teammate and how you handled it?',
    });
    return { model: res.model, answer: res.text.trim().slice(0, 300) };
  });

  const wav = process.env.SELFTEST_WAV || path.join(__dirname, '..', '..', 'assets', 'selftest.wav');
  await step('transcription', async () => {
    if (!fs.existsSync(wav)) throw new Error(`no test audio at ${wav}`);
    const info = stt.describe();
    if (!info.provider) throw new Error('no transcription provider configured');
    if (info.mode === 'stream') return { skipped: 'Deepgram streams live audio; test it from the overlay' };
    const text = await stt.transcribe(info.provider, fs.readFileSync(wav));
    return { provider: info.provider, model: info.model, text };
  });

  report.ok = report.steps.every((s) => s.ok);
  const out = path.join(app.getPath('userData'), 'selftest.json');
  fs.writeFileSync(out, JSON.stringify(report, null, 2));
  console.log('\n===== InterviewMe self-test =====');
  for (const s of report.steps) console.log(`${s.ok ? 'PASS' : 'FAIL'}  ${s.name} (${s.ms} ms)  ${s.ok ? JSON.stringify(s.detail) : s.error}`);
  console.log(`report: ${out}\n`);
  log.info('selftest finished', { ok: report.ok });
  return report.ok ? 0 : 1;
}

module.exports = { runSelfTest };
