'use client';

/**
 * Hearing two hands through a microphone.
 *
 * The wireless fallback. Bluetooth MIDI is the primary path and needs no code
 * — Android exposes a paired BLE-MIDI device through the same API Web MIDI
 * already reads — but if Fire OS does not expose it, this is what is left: the
 * tablet on the music stand listening to the piano.
 *
 * `MicPitchSource` cannot do this job. It uses the McLeod Pitch Method, which
 * is monophonic: given two notes at once it returns one estimate, frequently
 * neither of them. That is what the method is, not a threshold to tune. So it
 * stays as it is, for single-line ear training, and two-handed listening works
 * a different way.
 *
 * What the Independence Lab needs is not which notes were played but **when
 * each hand struck**, which is a far easier question than transcription. The
 * spectrum is split at the exercise's own register boundary — a number the
 * generator guarantees and checks — and each half is watched for an attack.
 *
 * Events therefore carry `hand` and `pitchKnown: false`. The pitch is genuinely
 * unknown, and saying so is what stops a band hit being mistaken for a
 * recognised note downstream.
 *
 * **Unverified against a real piano.** The thresholds in `BandOnsetPicker`
 * behave correctly on synthesized envelopes, including the harmonic bleed a
 * bass note pushes into the upper band, but no part of this has met a real
 * instrument in a real room. Expect to calibrate. That is what `snapshot()` is
 * for: the level it reports is the first thing to look at when nothing seems to
 * happen, because it separates a microphone that hears nothing from a detector
 * that hears and does not trigger.
 */

import { PitchDetector } from 'pitchy';
import {
  BandOnsetPicker, PeakHold, SILENCE_DB, measureLevel, midiToFrequency,
  type InputEvent, type MidiNote, type NoteSource, type NoteSourceKind,
} from '@etude/core';
import { openMic, type MicCapture, type MicTrackSettings } from './micCapture';

/** Ignore everything below this: room rumble, handling noise, HVAC. */
const MIN_HZ = 70;
/** And above this: nothing on a piano fundamentally lives up here. */
const MAX_HZ = 5000;
/** How long a band hit is reported as sounding. Onsets are what matter. */
const NOMINAL_DURATION_MS = 180;
/** A pitch reading below this clarity is the detector guessing. */
const PITCH_CLARITY = 0.9;

/** What the listener is hearing right now, for a meter and a report. */
export interface MicSnapshot {
  readonly running: boolean;
  /** `running`, `suspended`, ... — a suspended context delivers nothing. */
  readonly contextState: AudioContextState | 'closed' | 'none';
  readonly sampleRate: number;
  /** Loudest sample of the latest block, in dBFS. */
  readonly peakDb: number;
  readonly rmsDb: number;
  /** The loudest recent peak, falling slowly, for a meter you can read. */
  readonly holdDb: number;
  /** The loudest peak since listening began: what the test reports. */
  readonly maxPeakDb: number;
  /** Attacks heard in each register since listening began. */
  readonly onsets: { readonly left: number; readonly right: number };
  /** Frames in a row, up to now, in which every sample was exactly zero. */
  readonly silentFrames: number;
  /** A single-note pitch estimate, when the detector is sure of one. */
  readonly pitchHz: number | null;
  readonly clarity: number;
  readonly settings: MicTrackSettings | null;
  /** Whether the muted output had to be attached for samples to arrive. */
  readonly sinkAttached: boolean;
}

/** Frames of exact zeros (about 1.5 s at 60 fps) before the silent sink is tried. */
const SINK_AFTER_SILENT_FRAMES = 90;

export class MicBandSource implements NoteSource {
  readonly id = 'mic-bands';
  readonly kind: NoteSourceKind = 'mic';
  readonly label = 'Microphone (two hands)';
  /** A microphone hears loudness, but not how hard a key was struck. */
  readonly hasVelocity = false;

  connected = false;

  private capture: MicCapture | null = null;
  private raf: number | null = null;
  private running = false;

  private readonly listeners = new Set<(event: InputEvent) => void>();
  private readonly picker: BandOnsetPicker;
  private readonly splitPoint: MidiNote;

  private readonly hold = new PeakHold();
  private peakDb = SILENCE_DB;
  private rmsDb = SILENCE_DB;
  private holdDb = SILENCE_DB;
  private maxPeakDb = SILENCE_DB;
  private onsets = { left: 0, right: 0 };
  private silentFrames = 0;
  private pitchHz: number | null = null;
  private clarity = 0;
  private sinkAttached = false;

  constructor(splitPoint: MidiNote = 60) {
    this.splitPoint = splitPoint;
    this.picker = new BandOnsetPicker();
  }

  subscribe(listener: (event: InputEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Ask for the microphone and start listening. Throws what `getUserMedia`
   * throws on a refusal; `describeMicError` turns it into words.
   */
  async start(): Promise<void> {
    if (this.running) return;

    const capture = await openMic(2048);
    this.capture = capture;
    this.picker.reset();
    this.hold.reset();
    this.peakDb = this.rmsDb = this.holdDb = this.maxPeakDb = SILENCE_DB;
    this.onsets = { left: 0, right: 0 };
    this.silentFrames = 0;
    this.pitchHz = null;
    this.clarity = 0;
    this.sinkAttached = false;
    this.running = true;
    this.connected = true;

    this.listen(capture);
  }

  /** The latest readings. Cheap to call, so a page can poll it for a meter. */
  snapshot(): MicSnapshot {
    const capture = this.capture;
    return {
      running: this.running,
      contextState: capture ? capture.context.state : 'none',
      sampleRate: capture?.context.sampleRate ?? 0,
      peakDb: this.peakDb,
      rmsDb: this.rmsDb,
      holdDb: this.holdDb,
      maxPeakDb: this.maxPeakDb,
      onsets: { ...this.onsets },
      silentFrames: this.silentFrames,
      pitchHz: this.pitchHz,
      clarity: this.clarity,
      settings: capture?.settings ?? null,
      sinkAttached: this.sinkAttached,
    };
  }

  private listen(capture: MicCapture): void {
    const { analyser, context } = capture;

    const bins = new Float32Array(analyser.frequencyBinCount);
    const samples = new Float32Array(analyser.fftSize);
    const detector = PitchDetector.forFloat32Array(analyser.fftSize);

    const hzPerBin = context.sampleRate / analyser.fftSize;
    const boundaryHz = midiToFrequency(this.splitPoint);

    const lowFrom = Math.max(1, Math.floor(MIN_HZ / hzPerBin));
    const lowTo = Math.floor(boundaryHz / hzPerBin);
    const highTo = Math.min(bins.length - 1, Math.floor(MAX_HZ / hzPerBin));

    const tick = () => {
      if (!this.running) return;
      const now = performance.now();

      // How loud, first. This is what tells a microphone that hears nothing
      // from a detector that hears and does not trigger.
      analyser.getFloatTimeDomainData(samples);
      const level = measureLevel(samples);
      this.peakDb = level.peakDb;
      this.rmsDb = level.rmsDb;
      this.holdDb = this.hold.push(level.peakDb, now);
      if (level.peakDb > this.maxPeakDb) this.maxPeakDb = level.peakDb;

      // Exact zeros are not a quiet room — a real microphone always has noise —
      // they are a stream that is muted, blocked, or not being pulled through
      // the graph. After a while of them, try the muted output once.
      this.silentFrames = level.peakDb <= SILENCE_DB ? this.silentFrames + 1 : 0;
      if (this.silentFrames === SINK_AFTER_SILENT_FRAMES && !this.sinkAttached) {
        capture.addSilentSink();
        this.sinkAttached = true;
      }

      // One pitch estimate when the detector is sure of one: a debugging aid
      // that shows the microphone is hearing *a note*, not only noise.
      const [hz, clarity] = detector.findPitch(samples, context.sampleRate);
      this.clarity = clarity;
      this.pitchHz = clarity >= PITCH_CLARITY && hz >= MIN_HZ && hz <= MAX_HZ ? hz : null;

      analyser.getFloatFrequencyData(bins);

      // Sum linear magnitudes, not decibels. Flux is a difference, and a
      // difference of logarithms measures ratio rather than attack — a quiet
      // note would look exactly as sudden as a loud one.
      let low = 0;
      let high = 0;
      for (let i = lowFrom; i <= lowTo; i++) low += 10 ** ((bins[i] ?? -140) / 20);
      for (let i = lowTo + 1; i <= highTo; i++) high += 10 ** ((bins[i] ?? -140) / 20);

      for (const onset of this.picker.push(low, high, now)) {
        this.onsets[onset.hand] += 1;
        this.emit(onset.hand, onset.timeMs);
      }

      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private emit(hand: 'left' | 'right', timeMs: number): void {
    // A representative pitch for the band, never a claim about what was
    // played: `pitchKnown` is false and anything reading the note number for
    // correctness has to honour that.
    const midi = (hand === 'left' ? this.splitPoint - 1 : this.splitPoint) as MidiNote;

    const on: InputEvent = {
      type: 'note-on', midi, velocity: 0.7, time: timeMs,
      sourceId: this.id, hand, pitchKnown: false,
    };
    for (const listener of this.listeners) listener(on);

    // A microphone hears attacks far better than releases, so the note-off is
    // nominal. Articulation cannot be graded this way, and the Lab says so
    // rather than deriving a number from a duration that means nothing.
    setTimeout(() => {
      const off: InputEvent = {
        type: 'note-off', midi, velocity: 0, time: performance.now(),
        sourceId: this.id, hand, pitchKnown: false,
      };
      for (const listener of this.listeners) listener(off);
    }, NOMINAL_DURATION_MS);
  }

  stop(): void {
    this.running = false;
    this.connected = false;
    if (this.raf !== null) cancelAnimationFrame(this.raf);
    this.raf = null;
    this.capture?.close();
    this.capture = null;
  }
}
