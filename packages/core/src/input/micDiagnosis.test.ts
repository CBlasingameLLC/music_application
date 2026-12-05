import { describe, expect, it } from 'vitest';
import { SILENCE_DB } from './level';
import { SETTLE_MS, diagnoseMic, formatDb, type MicReading } from './micDiagnosis';

const running = (over: Partial<MicReading> = {}): MicReading => ({
  contextState: 'running',
  maxPeakDb: -20,
  onsets: { left: 0, right: 0 },
  sinkAttached: false,
  ...over,
});

const severities = (r: MicReading, ms: number) => diagnoseMic(r, ms).map((f) => f.severity);
const text = (r: MicReading, ms: number) => diagnoseMic(r, ms).map((f) => f.text).join(' ');

describe('diagnosing a microphone test', () => {
  it('does not call anything a problem in the first moments of listening', () => {
    const findings = diagnoseMic(running({ maxPeakDb: SILENCE_DB }), 800);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.severity).toBe('info');
  });

  it('says so when the audio engine is not running, because nothing else can work', () => {
    const findings = diagnoseMic(running({ contextState: 'suspended' }), 2000);
    expect(findings[0]?.severity).toBe('bad');
    expect(findings[0]?.text).toMatch(/suspended/);
    // The level is meaningless when nothing is being processed, so there is no second opinion.
    expect(findings).toHaveLength(1);
  });

  it('tells exact silence from a quiet room: silence is a blocked microphone', () => {
    const silent = diagnoseMic(running({ maxPeakDb: SILENCE_DB }), SETTLE_MS + 500);
    expect(silent[0]?.severity).toBe('bad');
    expect(silent[0]?.text).toMatch(/Digital silence/);

    const roomNoise = diagnoseMic(running({ maxPeakDb: -65 }), SETTLE_MS + 500);
    expect(roomNoise[0]?.severity).toBe('warn');
    expect(roomNoise[0]?.text).toMatch(/room noise/);
  });

  it('records that a silent output did not help, which rules out the graph', () => {
    const t = text(running({ maxPeakDb: SILENCE_DB, sinkAttached: true }), SETTLE_MS + 500);
    expect(t).toMatch(/silent output was attached .* no difference/);
  });

  it('flags a device that only delivered samples once the silent output was attached', () => {
    const findings = diagnoseMic(running({ maxPeakDb: -20, sinkAttached: true }), SETTLE_MS + 500);
    expect(findings.some((f) => f.severity === 'warn' && /silent output/.test(f.text))).toBe(true);
  });

  it('asks for a closer, louder source when sound arrives quietly', () => {
    expect(text(running({ maxPeakDb: -40 }), 5000)).toMatch(/closer to the piano/);
  });

  it('reports a healthy signal, and counts the attacks the detector found', () => {
    const findings = diagnoseMic(running({ maxPeakDb: -18, onsets: { left: 3, right: 4 } }), 6000);
    expect(findings.map((f) => f.severity)).toEqual(['good', 'good']);
    expect(findings[1]?.text).toBe('7 attacks detected (3 low, 4 high).');
  });

  it('says "1 attack", not "1 attacks"', () => {
    expect(text(running({ maxPeakDb: -18, onsets: { left: 1, right: 0 } }), 6000)).toMatch(/1 attack detected/);
  });

  it('separates a microphone that hears from a detector that does not trigger', () => {
    // The case the whole test exists to expose: good level, no attacks.
    const t = text(running({ maxPeakDb: -15 }), SETTLE_MS + 2000);
    expect(t).toMatch(/Sound is reaching the app/);
    expect(t).toMatch(/no attack was detected/);
    expect(t).toMatch(/thresholds need tuning/);
  });

  it('gives a loud signal time to produce an attack before complaining about none', () => {
    expect(severities(running({ maxPeakDb: -15 }), SETTLE_MS + 200)).toEqual(['good']);
  });

  it('warns about clipping, which flattens the attacks the detector looks for', () => {
    const findings = diagnoseMic(running({ maxPeakDb: -0.2, onsets: { left: 1, right: 1 } }), 6000);
    expect(findings.some((f) => f.severity === 'warn' && /clipping/.test(f.text))).toBe(true);
  });
});

describe('formatting a level for a report', () => {
  it('writes silence as a word and the rest as whole decibels', () => {
    expect(formatDb(SILENCE_DB)).toBe('silence');
    expect(formatDb(Number.NEGATIVE_INFINITY)).toBe('silence');
    expect(formatDb(-23.4)).toBe('-23 dBFS');
  });
});
