import { describe, expect, it } from 'vitest';
import {
  PeakHold, SILENCE_DB, describeLevel, measureLevel, meterFraction,
} from './level';

/** A sine of the given amplitude, long enough that RMS has settled. */
function sine(amplitude: number, samples = 2048, cycles = 32): Float32Array {
  const out = new Float32Array(samples);
  for (let i = 0; i < samples; i++) out[i] = amplitude * Math.sin((2 * Math.PI * cycles * i) / samples);
  return out;
}

describe('measuring a level', () => {
  it('reads a full-scale sine as 0 dBFS peak and about -3 dBFS RMS', () => {
    const { peakDb, rmsDb } = measureLevel(sine(1));
    expect(peakDb).toBeCloseTo(0, 1);
    // RMS of a sine is 1/sqrt(2) of its peak: 20*log10(0.7071) = -3.01.
    expect(rmsDb).toBeCloseTo(-3.01, 1);
  });

  it('puts a tenth of full scale at -20 dBFS', () => {
    expect(measureLevel(sine(0.1)).peakDb).toBeCloseTo(-20, 1);
  });

  it('reads the loudest sample whatever its sign', () => {
    const negative = new Float32Array([0, 0.1, -0.5, 0.2]);
    expect(measureLevel(negative).peakDb).toBeCloseTo(20 * Math.log10(0.5), 5);
  });

  it('reads digital silence as the floor, not minus infinity', () => {
    const { peakDb, rmsDb } = measureLevel(new Float32Array(2048));
    expect(peakDb).toBe(SILENCE_DB);
    expect(rmsDb).toBe(SILENCE_DB);
  });

  it('treats an empty block, which is what an unstarted stream gives, as silence', () => {
    expect(measureLevel(new Float32Array(0))).toEqual({ peakDb: SILENCE_DB, rmsDb: SILENCE_DB });
  });

  it('never goes below the floor for a vanishingly small signal', () => {
    expect(measureLevel(new Float32Array([1e-12, -1e-12])).peakDb).toBe(SILENCE_DB);
  });
});

describe('the peak hold', () => {
  it('jumps up to a louder reading at once', () => {
    const hold = new PeakHold();
    hold.push(-40, 0);
    expect(hold.push(-10, 16)).toBe(-10);
  });

  it('falls back at the stated rate, not instantly', () => {
    const hold = new PeakHold(20);
    hold.push(-10, 0);
    // One second of nothing louder: 20 dB lower.
    expect(hold.push(SILENCE_DB, 1000)).toBeCloseTo(-30, 5);
  });

  it('is not pulled below a quieter reading that arrives while it is falling', () => {
    const hold = new PeakHold(20);
    hold.push(-10, 0);
    // After half a second the hold is at -20; a -15 reading is louder, so it wins.
    expect(hold.push(-15, 500)).toBe(-15);
  });

  it('stops falling at the floor', () => {
    const hold = new PeakHold(1000);
    hold.push(-10, 0);
    expect(hold.push(SILENCE_DB, 60_000)).toBe(SILENCE_DB);
  });

  it('starts from silence again after a reset', () => {
    const hold = new PeakHold();
    hold.push(-6, 0);
    hold.reset();
    expect(hold.push(SILENCE_DB, 10)).toBe(SILENCE_DB);
  });
});

describe('placing a level on a meter', () => {
  it('maps the floor to 0 and full scale to 1', () => {
    expect(meterFraction(-60)).toBe(0);
    expect(meterFraction(0)).toBe(1);
    expect(meterFraction(-30)).toBeCloseTo(0.5, 5);
  });

  it('clamps readings outside the range', () => {
    expect(meterFraction(-100)).toBe(0);
    expect(meterFraction(6)).toBe(1);
  });

  it('draws a non-finite reading as empty rather than as NaN', () => {
    expect(meterFraction(Number.NaN)).toBe(0);
    expect(meterFraction(Number.NEGATIVE_INFINITY)).toBe(0);
  });
});

describe('describing a level', () => {
  it('separates no signal at all from a quiet one, which is the point of it', () => {
    expect(describeLevel(SILENCE_DB)).toMatch(/^Silent/);
    expect(describeLevel(-55)).toMatch(/^Very quiet/);
    expect(describeLevel(-40)).toMatch(/^Quiet/);
  });

  it('calls a healthy and a clipping signal what they are', () => {
    expect(describeLevel(-18)).toMatch(/^Good/);
    expect(describeLevel(-1)).toMatch(/^Very loud/);
  });
});
