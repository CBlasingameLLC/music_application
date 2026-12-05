/**
 * How loud is the microphone hearing something?
 *
 * The question a person asks when an app "does not respond to sound" is not
 * about notes at all: it is whether any sound is arriving. A level reading
 * answers that on its own, before pitch or onsets come into it, and it is the
 * one measurement that tells a muted or denied microphone (silence, to the
 * last digit) from a working one with thresholds that need tuning.
 *
 * Pure and DOM-free like the onset picker: the page hands it the samples an
 * `AnalyserNode` produced, and what comes back can be tested without a device.
 */

/** Below this a reading is "nothing", and `-Infinity` would not draw or sort. */
export const SILENCE_DB = -120;

export interface Level {
  /** The largest sample, in dB relative to full scale (0 dBFS is a clipped wave). */
  readonly peakDb: number;
  /** Root-mean-square, in dBFS: what loudness is closer to than the peak. */
  readonly rmsDb: number;
}

function toDb(amplitude: number): number {
  if (!(amplitude > 0)) return SILENCE_DB;
  return Math.max(SILENCE_DB, 20 * Math.log10(amplitude));
}

/**
 * Peak and RMS of a block of time-domain samples (floats in -1..1, as
 * `AnalyserNode.getFloatTimeDomainData` returns them).
 *
 * An empty block is silence, not an error: it is what a stream that has not
 * delivered anything yet looks like.
 */
export function measureLevel(samples: ArrayLike<number>): Level {
  const n = samples.length;
  if (n === 0) return { peakDb: SILENCE_DB, rmsDb: SILENCE_DB };

  let peak = 0;
  let sumSquares = 0;
  for (let i = 0; i < n; i++) {
    const v = samples[i] ?? 0;
    const a = v < 0 ? -v : v;
    if (a > peak) peak = a;
    sumSquares += v * v;
  }
  return { peakDb: toDb(peak), rmsDb: toDb(Math.sqrt(sumSquares / n)) };
}

/**
 * A peak meter's "hold": it jumps up to a new peak at once and falls back
 * slowly, so a short note's loudest moment is still on screen when the eye gets
 * there. Without it a meter flickers faster than it can be read.
 */
export class PeakHold {
  private held = SILENCE_DB;
  private lastMs: number | null = null;

  /** @param fallDbPerSecond How fast the held value drops when nothing louder arrives. */
  constructor(private readonly fallDbPerSecond = 24) {}

  /** Feed one reading; returns the held value. */
  push(peakDb: number, timeMs: number): number {
    if (this.lastMs !== null) {
      const dt = Math.max(0, timeMs - this.lastMs) / 1000;
      this.held = Math.max(SILENCE_DB, this.held - this.fallDbPerSecond * dt);
    }
    this.lastMs = timeMs;
    if (peakDb > this.held) this.held = peakDb;
    return this.held;
  }

  reset(): void {
    this.held = SILENCE_DB;
    this.lastMs = null;
  }
}

/** Where a level sits on a meter, 0 to 1, between a quiet floor and full scale. */
export function meterFraction(db: number, floorDb = -60): number {
  if (!Number.isFinite(db)) return 0;
  return Math.min(1, Math.max(0, (db - floorDb) / -floorDb));
}

/**
 * What a level reading means to a person, in words. The thresholds are for a
 * tablet's built-in microphone a metre or so from a piano: not studio numbers,
 * and deliberately coarse. The point is the first line, which separates "no
 * signal at all" from "signal, but quiet".
 */
export function describeLevel(peakDb: number): string {
  if (peakDb <= -90) return 'Silent: nothing is reaching the microphone';
  if (peakDb < -50) return 'Very quiet: room noise only';
  if (peakDb < -30) return 'Quiet: faint, but present';
  if (peakDb < -6) return 'Good: a clear signal';
  return 'Very loud: close to clipping';
}
