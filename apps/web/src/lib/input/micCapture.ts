'use client';

/**
 * Opening the microphone, once, the same way for everything that listens.
 *
 * Three things want an analysed microphone stream (the two-hands listener, the
 * Diagnostics test, and any future single-note listener), and the part they
 * share is exactly the part that goes wrong on a device: the permission prompt,
 * an `AudioContext` that starts suspended, and a graph that delivers silence.
 * Doing it once means a fix, or a better error message, lands everywhere.
 */

import { isNativeApp } from '@/lib/native';

export interface MicTrackSettings {
  readonly label: string;
  /** What the engine actually applied, which is not always what was asked for. */
  readonly echoCancellation: boolean | null;
  readonly noiseSuppression: boolean | null;
  readonly autoGainControl: boolean | null;
  readonly channelCount: number | null;
  readonly sampleRate: number | null;
}

export interface MicCapture {
  readonly stream: MediaStream;
  readonly context: AudioContext;
  readonly analyser: AnalyserNode;
  readonly track: MediaStreamTrack;
  readonly settings: MicTrackSettings;
  /**
   * Route the analyser into a silent output. An analyser that goes nowhere is
   * normally still processed, but this is the lever to pull when a stream
   * delivers nothing but zeros, to tell "the graph is not being driven" from
   * "the microphone is delivering silence".
   */
  addSilentSink(): void;
  close(): void;
}

const RESUME_GIVE_UP_MS = 1200;

/**
 * A reason a person can act on, with the browser's own words kept on the end.
 *
 * The raw `name: message` stays because it is what goes in a bug report, and on
 * a device nobody has tried before the exact error is worth more than a
 * friendly rewrite of it.
 */
export function describeMicError(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  const raw = error instanceof Error ? `${error.name}: ${error.message}` : String(error);

  let advice: string;
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      advice = isNativeApp()
        ? 'The microphone was blocked. Allow it when Android asks, or in Settings → Apps → Étude → Permissions → Microphone.'
        : 'The microphone was blocked. Allow it for this site in the browser’s permission settings.';
      break;
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      advice = 'No microphone was found on this device.';
      break;
    case 'NotReadableError':
    case 'TrackStartError':
      advice = 'The microphone could not be started. Another app may be using it, or the system is blocking it.';
      break;
    case 'AbortError':
      advice = 'The microphone request was interrupted.';
      break;
    default:
      advice = 'The microphone could not be opened.';
  }
  return `${advice} (${raw})`;
}

function readSettings(track: MediaStreamTrack): MicTrackSettings {
  const s = track.getSettings?.() ?? {};
  return {
    label: track.label || '(no label)',
    echoCancellation: s.echoCancellation ?? null,
    noiseSuppression: s.noiseSuppression ?? null,
    autoGainControl: s.autoGainControl ?? null,
    channelCount: s.channelCount ?? null,
    sampleRate: s.sampleRate ?? null,
  };
}

/**
 * Open the microphone and put an analyser on it.
 *
 * Echo cancellation, noise suppression and gain control are all asked off. Each
 * is tuned for speech and each fights a piano: gain control flattens the very
 * attacks an onset detector looks for, and noise suppression treats a sustained
 * note as something to remove.
 *
 * Throws what `getUserMedia` throws (a `DOMException` with a useful `name`); use
 * {@link describeMicError} to show it.
 */
export async function openMic(fftSize = 2048): Promise<MicCapture> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('This browser cannot access a microphone.');
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  });

  const track = stream.getAudioTracks()[0];
  if (!track) {
    for (const t of stream.getTracks()) t.stop();
    throw new Error('The microphone stream had no audio track.');
  }

  const context = new AudioContext();
  // Under an autoplay policy resume() can hang without ever rejecting, so it is
  // raced rather than awaited — the same trap the diagnostics page hit.
  await Promise.race([
    context.resume(),
    new Promise((resolve) => setTimeout(resolve, RESUME_GIVE_UP_MS)),
  ]);

  const analyser = context.createAnalyser();
  analyser.fftSize = fftSize;
  analyser.smoothingTimeConstant = 0;
  context.createMediaStreamSource(stream).connect(analyser);

  let sink: GainNode | null = null;
  return {
    stream,
    context,
    analyser,
    track,
    settings: readSettings(track),
    addSilentSink() {
      if (sink) return;
      sink = context.createGain();
      sink.gain.value = 0;
      analyser.connect(sink);
      sink.connect(context.destination);
    },
    close() {
      for (const t of stream.getTracks()) t.stop();
      void context.close();
    },
  };
}
