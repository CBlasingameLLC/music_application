/**
 * Does sound reach the app, and does the app notice a piano being played?
 *
 * The question the Fire tablet raised: played a digital piano near the tablet,
 * nothing responded. The unit tests cover the arithmetic (levels, onsets,
 * diagnosis) on synthesized numbers. What they cannot cover is the chain
 * between a microphone and those numbers: `getUserMedia`, the `AudioContext`,
 * the analyser, the per-frame loop, the page that shows it. This runs that chain
 * in a real Chromium, fed a synthesized piano through Chromium's fake audio
 * capture (`--use-file-for-fake-audio-capture`), the nearest thing to a
 * microphone a headless container has.
 *
 * What it does and does not prove: it proves the app's listening code works end
 * to end given a signal, and that its error path reads sensibly. It does not
 * prove a tablet's microphone delivers that signal, or that thresholds tuned on
 * a synthesized piano suit a real one in a real room. Diagnostics → Microphone
 * on the device answers those.
 *
 * Usage:  pnpm build && pnpm start -p 3311 &  then  node e2e/mic.mjs
 */

import { chromium } from 'playwright';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_PROFILE, contextOptions } from './devices.mjs';

const BASE = process.env.BASE_URL ?? 'http://localhost:3311';
const CHROME = process.env.CHROME_PATH ?? '/opt/pw-browsers/chromium';

const failures = [];
const ok = (m) => console.log(`  ok    ${m}`);
const info = (m) => console.log(`  info  ${m}`);
const bad = (m) => {
  console.log(`  FAIL  ${m}`);
  failures.push(m);
};

// --- A piano, roughly ---------------------------------------------------------

const RATE = 44100;
/** Low notes sit under middle C (261.6 Hz), high ones over it: the band split. */
const NOTES = [
  { at: 1.0, hz: 98.0, name: 'G2', hand: 'left' },
  { at: 1.8, hz: 329.63, name: 'E4', hand: 'right' },
  { at: 2.6, hz: 130.81, name: 'C3', hand: 'left' },
  { at: 3.4, hz: 392.0, name: 'G4', hand: 'right' },
  { at: 4.2, hz: 146.83, name: 'D3', hand: 'left' },
  { at: 5.0, hz: 523.25, name: 'C5', hand: 'right' },
];
const SECONDS = 7;

/**
 * Struck-string notes: a handful of slightly stretched partials, each dying away
 * at its own rate (the high ones faster), a short noise burst for the hammer, and
 * a floor of room noise underneath. Not a sample of a piano, but it has the
 * property the detector depends on: a sudden onset, then a decay.
 */
function synthesize() {
  const n = Math.floor(SECONDS * RATE);
  const out = new Float32Array(n);
  let seed = 7;
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32) * 2 - 1;

  for (let i = 0; i < n; i++) out[i] = 0.0015 * rand();

  for (const { at, hz } of NOTES) {
    const start = Math.floor(at * RATE);
    for (let i = start; i < n; i++) {
      const t = (i - start) / RATE;
      if (t > 3) break;
      let v = 0;
      for (let k = 1; k <= 7; k++) {
        const f = hz * k * Math.sqrt(1 + 0.0004 * k * k);
        if (f > RATE * 0.45) break;
        const tau = 1.2 / (0.6 + 0.4 * k);
        v += (1 / k ** 1.1) * Math.exp(-t / tau) * Math.sin(2 * Math.PI * f * t);
      }
      const hammer = t < 0.008 ? rand() * (1 - t / 0.008) * 0.4 : 0;
      out[i] += 0.3 * (v * Math.min(1, t / 0.002) + hammer);
    }
  }
  return out;
}

function wav(samples) {
  const bytes = samples.length * 2;
  const buf = Buffer.alloc(44 + bytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + bytes, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); // PCM header size
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(RATE, 24);
  buf.writeUInt32LE(RATE * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(bytes, 40);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

const dir = mkdtempSync(join(tmpdir(), 'etude-mic-'));
const file = join(dir, 'piano.wav');
writeFileSync(file, wav(synthesize()));
info(`synthesized ${NOTES.length} notes over ${SECONDS}s -> ${file}`);

const common = (allowed) => [
  '--use-fake-device-for-media-stream',
  `--use-file-for-fake-audio-capture=${file}%noloop`,
  // With this flag Chromium grants the microphone without asking; without it a
  // headless browser has nobody to ask and refuses, which is the refusal path.
  ...(allowed ? ['--use-fake-ui-for-media-stream'] : []),
];

const launch = (allowed) => chromium.launch({
  ...(process.env.CHROME_PATH === '' ? {} : { executablePath: CHROME }),
  args: common(allowed),
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The attack count out of "Attacks heard: 3 (low 1 · high 2)". */
const attacksIn = (text) => Number((/Attacks heard:\s*(\d+)/.exec(text) ?? [])[1] ?? NaN);

// --- 1. The Diagnostics microphone test, with the permission granted ---------------

let browser = await launch(true);
try {
  const ctx = await browser.newContext(contextOptions(DEFAULT_PROFILE, browser.version()));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  console.log('\n== Diagnostics → Microphone, permission granted ==');
  await page.goto(`${BASE}/diagnostics`, { waitUntil: 'networkidle' });
  await page.getByTestId('mic-test-start').click();

  try {
    await page.getByTestId('mic-meter').waitFor({ state: 'visible', timeout: 10_000 });
    ok('the test starts listening once the microphone is granted');
  } catch {
    const err = await page.getByTestId('mic-test-error').textContent().catch(() => null);
    bad(`the test never started listening${err ? `: ${err}` : ''}`);
  }

  const context = (await page.getByTestId('mic-test-context').textContent().catch(() => '')) ?? '';
  if (/^running/.test(context)) ok(`the audio engine is ${context.trim()}`);
  else bad(`audio engine not running: ${JSON.stringify(context)}`);

  // Watch the whole performance, remembering the most the meter and detector showed.
  let maxAttacks = 0;
  const pitches = new Set();
  const levelWords = new Set();
  const until = Date.now() + (SECONDS + 1) * 1000;
  while (Date.now() < until) {
    const attacks = attacksIn((await page.getByTestId('mic-attacks').textContent().catch(() => '')) ?? '');
    if (attacks > maxAttacks) maxAttacks = attacks;
    const pitch = (await page.getByTestId('mic-test-pitch').textContent().catch(() => '')) ?? '';
    if (pitch && pitch !== '—') pitches.add(pitch.replace(/\s*\(.*\)/, ''));
    const level = (await page.getByTestId('mic-level-text').textContent().catch(() => '')) ?? '';
    if (level) levelWords.add(level.split(':')[0]);
    await sleep(100);
  }
  info(`level words seen: ${[...levelWords].join(', ')}`);
  info(`pitches seen: ${[...pitches].join(', ') || '(none)'}`);

  const findings = (await page.getByTestId('mic-test-findings').innerText().catch(() => '')) ?? '';
  info(`verdict on screen: ${JSON.stringify(findings.replace(/\s+/g, ' ').slice(0, 200))}`);

  await page.getByTestId('mic-test-stop').click();
  const summary = (await page.getByTestId('mic-test-summary').textContent().catch(() => '')) ?? '';
  info(summary);

  const peak = Number((/loudest peak (-?\d+) dBFS/.exec(summary) ?? [])[1] ?? NaN);
  if (peak >= -25 && peak <= -1) ok(`a clear signal reached the app: loudest peak ${peak} dBFS`);
  else bad(`level wrong for a played piano: ${JSON.stringify(summary.slice(0, 120))}`);

  const low = Number((/low (\d+)/.exec(summary) ?? [])[1] ?? NaN);
  const high = Number((/high (\d+)/.exec(summary) ?? [])[1] ?? NaN);
  const total = low + high;
  if (total >= 4 && total <= 12) ok(`${total} attacks heard for ${NOTES.length} notes played`);
  else bad(`${total} attacks heard for ${NOTES.length} notes played (expected 4 to 12)`);
  if (low >= 1 && high >= 1) ok(`both registers heard: low ${low}, high ${high}`);
  else bad(`one register was never heard: low ${low}, high ${high}`);
  if (maxAttacks === total) ok('the live counter and the summary agree');
  else bad(`live counter peaked at ${maxAttacks}, summary says ${total}`);

  if (/audio engine running at \d+ Hz/.test(summary)) ok('the report line records the audio engine');
  else bad('the report line does not record the audio engine');

  const real = errors.filter((e) => !/favicon|DevTools/i.test(e));
  if (real.length === 0) ok('no page errors');
  else real.slice(0, 3).forEach((e) => bad(`page error: ${e.slice(0, 160)}`));

  // The summary must reach Copy report: one paste from the tablet has to say whether sound arrived.
  await page.getByTestId('copy-report').click();
  const report = await page.getByTestId('report-text').inputValue().catch(() => '');
  if (/Microphone test: \d+s; loudest peak/.test(report)) ok('Copy report carries the microphone result');
  else bad(`Copy report is missing the microphone result: ${JSON.stringify(report.slice(0, 160))}`);

  // --- 2. The Independence Lab, which is where a player would actually try it ---
  console.log('\n== Independence Lab, listening through the microphone ==');
  await page.goto(`${BASE}/play/independence`, { waitUntil: 'networkidle' });
  await page.getByTestId('new-exercise').click();
  await page.getByTestId('toggle-mic').waitFor({ state: 'visible', timeout: 10_000 });
  await page.getByTestId('toggle-mic').click();
  await page.getByTestId('mic-panel').waitFor({ state: 'visible', timeout: 10_000 });
  ok('the Lab shows a panel once it is listening');
  // The take starts straight away: the performance began when the microphone opened.
  await page.getByTestId('start-take').click();

  const labLevels = new Set();
  let labAttacks = 0;
  const labUntil = Date.now() + (SECONDS + 0.5) * 1000;
  while (Date.now() < labUntil) {
    const level = (await page.getByTestId('mic-level-text').textContent().catch(() => '')) ?? '';
    if (level) labLevels.add(level.split(':')[0]);
    const a = attacksIn((await page.getByTestId('mic-attacks').textContent().catch(() => '')) ?? '');
    if (a > labAttacks) labAttacks = a;
    await sleep(100);
  }
  info(`the Lab's meter showed: ${[...labLevels].join(', ')}`);
  if ([...labLevels].some((w) => /Good|Quiet|loud/.test(w))) ok('the Lab shows the microphone hearing sound');
  else bad('the Lab never showed any sound arriving');

  const done = (await page.getByTestId('finish-take').textContent().catch(() => '')) ?? '';
  const noted = Number((/(\d+)\s+notes/.exec(done) ?? [])[1] ?? NaN);
  if (noted >= 4) ok(`the take counted ${noted} notes from sound alone`);
  else bad(`the take counted ${noted} notes from sound alone (${JSON.stringify(done.trim())})`);
  if (labAttacks === noted) ok('the meter and the take count the same attacks');
  else info(`meter counted ${labAttacks} attacks, take counted ${noted} (a take starts after the mic)`);

  // Leaving the Lab with the microphone open must not throw; the cleanup closes it.
  await page.goto(`${BASE}/practice`, { waitUntil: 'networkidle' });
  if (errors.filter((e) => !/favicon|DevTools/i.test(e)).length === 0) ok('leaving the Lab with the microphone open raises no error');
} finally {
  await browser.close();
}

// --- 3. When the microphone cannot be had: what a person sees -----------------------
//
// The browser's own refusal is not used here, because it is not one thing: a full
// Chromium answers a refused prompt with `NotAllowedError`, Playwright's headless
// shell has no prompt to refuse and answers `NotSupportedError`, and Android's
// WebView answers `NotAllowedError` when Capacitor denies the request. What the
// app owes the person is the same wording for the same cause, so each error the
// platform can throw is thrown at it directly and the words are checked.

const CAUSES = [
  { name: 'NotAllowedError', message: 'Permission denied', says: /blocked/i },
  { name: 'NotFoundError', message: 'Requested device not found', says: /No microphone was found/ },
  { name: 'NotReadableError', message: 'Could not start audio source', says: /could not be started/ },
];

browser = await launch(true);
try {
  console.log('\n== Diagnostics → Microphone, when the microphone cannot be had ==');
  for (const cause of CAUSES) {
    const ctx = await browser.newContext(contextOptions(DEFAULT_PROFILE, browser.version()));
    const page = await ctx.newPage();
    await page.addInitScript(({ name, message }) => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException(message, name));
    }, cause);
    await page.goto(`${BASE}/diagnostics`, { waitUntil: 'networkidle' });
    await page.getByTestId('mic-test-start').click();
    await page.getByTestId('mic-test-error').waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
    const message = (await page.getByTestId('mic-test-error').textContent().catch(() => '')) ?? '';

    if (cause.says.test(message) && message.includes(`${cause.name}: ${cause.message}`)) {
      ok(`${cause.name} reads as: ${message.slice(0, 90)}…`);
    } else {
      bad(`${cause.name} does not read right: ${JSON.stringify(message)}`);
    }
    const label = (await page.getByTestId('mic-test-start').textContent().catch(() => '')) ?? '';
    if (/Test the microphone/.test(label)) ok('the button is usable again');
    else bad(`the button is stuck after ${cause.name}: ${JSON.stringify(label)}`);

    // What goes into Copy report must say it failed, with the browser's own words.
    await page.getByTestId('copy-report').click();
    const report = await page.getByTestId('report-text').inputValue().catch(() => '');
    if (/Microphone test: could not start\./.test(report) && report.includes(cause.name)) {
      ok('Copy report carries the failure and the error name');
    } else {
      bad(`Copy report does not carry the failure: ${JSON.stringify(report.slice(0, 200))}`);
    }
    await ctx.close();
  }
} finally {
  await browser.close();
}

console.log(
  `\n${failures.length === 0 ? 'ALL CHECKS PASSED' : `${failures.length} CHECK(S) FAILED`}\n`,
);
process.exit(failures.length === 0 ? 0 : 1);
