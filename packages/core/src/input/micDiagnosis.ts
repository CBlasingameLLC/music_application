/**
 * What a microphone test's numbers mean, in plain words.
 *
 * "The app did not respond to sound" has half a dozen causes that look the same
 * from the outside and need different fixes: permission refused, the audio
 * engine suspended, a stream of exact zeros, a room too quiet, a signal that
 * arrives and trips no detector. A person looking at a level meter can tell some
 * of those apart and not others. This reads the readings and says which it is.
 *
 * Pure, like the numbers it reads. The thresholds are for a tablet's built-in
 * microphone a metre or so from a piano; they are coarse on purpose, and the
 * raw readings are always shown beside the advice so a wrong call can be seen.
 */

import { SILENCE_DB, describeLevel } from './level';

/** The part of a listener's snapshot the diagnosis needs. */
export interface MicReading {
  /** `running` is the only state in which samples are being processed. */
  readonly contextState: string;
  /** The loudest peak since listening began, in dBFS. */
  readonly maxPeakDb: number;
  /** Attacks detected in each register since listening began. */
  readonly onsets: { readonly left: number; readonly right: number };
  /** Whether the muted output had to be attached to get samples at all. */
  readonly sinkAttached: boolean;
}

export type FindingSeverity = 'good' | 'info' | 'warn' | 'bad';

export interface MicFinding {
  readonly severity: FindingSeverity;
  readonly text: string;
}

/** Listening for less than this is too soon to call anything a problem. */
export const SETTLE_MS = 3000;
/** Below this the "signal" is digital silence or as good as. */
const SILENT_DB = -90;
const ROOM_NOISE_DB = -50;
const FAINT_DB = -30;
const CLIPPING_DB = -1;

export function diagnoseMic(reading: MicReading, listeningMs: number): MicFinding[] {
  const out: MicFinding[] = [];
  const { contextState, maxPeakDb, onsets, sinkAttached } = reading;
  const attacks = onsets.left + onsets.right;

  if (contextState !== 'running' && listeningMs >= 1500) {
    out.push({
      severity: 'bad',
      text:
        `The audio engine is "${contextState}", so no samples are being processed. ` +
        'Stop and start the test again; if it stays that way the engine is being held back by the system.',
    });
    return out;
  }

  if (listeningMs < SETTLE_MS && maxPeakDb <= ROOM_NOISE_DB) {
    out.push({ severity: 'info', text: 'Listening. Play a few notes, or clap, near the tablet.' });
    return out;
  }

  if (maxPeakDb <= SILENT_DB) {
    out.push({
      severity: 'bad',
      text:
        'Digital silence: the app has a microphone stream but every sample is zero. A working ' +
        'microphone always hears some room noise, so the microphone is muted or blocked outside the ' +
        'app: a privacy switch on the tablet, another app holding the microphone, or a permission ' +
        'that was granted without audio behind it.',
    });
    if (sinkAttached) {
      out.push({
        severity: 'info',
        text: 'A silent output was attached to rule out the audio graph, and it made no difference.',
      });
    }
    return out;
  }

  if (sinkAttached) {
    out.push({
      severity: 'warn',
      text:
        'Samples only arrived after a silent output was attached to the audio graph. The app should ' +
        'always do that on this device; report it.',
    });
  }

  if (maxPeakDb <= ROOM_NOISE_DB) {
    out.push({
      severity: 'warn',
      text: 'Only room noise so far. Play some notes or clap close to the tablet, and turn the piano up.',
    });
    return out;
  }

  if (maxPeakDb < FAINT_DB) {
    out.push({
      severity: 'warn',
      text:
        'Sound is arriving but quietly. Move the tablet closer to the piano’s speakers, or raise the ' +
        'piano’s volume, then try again.',
    });
  } else {
    out.push({ severity: 'good', text: `Sound is reaching the app. ${describeLevel(maxPeakDb)}.` });
  }

  if (maxPeakDb > CLIPPING_DB) {
    out.push({
      severity: 'warn',
      text: 'The signal is at or near clipping, which flattens the attacks the detector looks for. Turn the piano down or move away.',
    });
  }

  if (maxPeakDb >= FAINT_DB) {
    if (attacks > 0) {
      out.push({
        severity: 'good',
        text: `${attacks} attack${attacks === 1 ? '' : 's'} detected (${onsets.left} low, ${onsets.right} high).`,
      });
    } else if (listeningMs >= SETTLE_MS + 1000) {
      out.push({
        severity: 'warn',
        text:
          'Sound is arriving but no attack was detected, so the detector’s thresholds need tuning for ' +
          'this room and piano. The numbers above are what is needed to do that.',
      });
    }
  }

  return out;
}

/** A level as text, with a floor that reads as what it is. */
export function formatDb(db: number): string {
  if (!Number.isFinite(db) || db <= SILENCE_DB) return 'silence';
  return `${db.toFixed(0)} dBFS`;
}
