'use client';

import { useEffect, useState } from 'react';
import {
  describeLevel, formatDb, meterFraction, pitchNameWithOctave, spellMidi,
  type MidiNote,
} from '@etude/core';
import type { MicBandSource, MicSnapshot } from '@/lib/input/micBands';

/**
 * Poll a listener for its readings, often enough for a meter to look alive and
 * rarely enough not to re-render the page sixty times a second.
 */
export function useMicSnapshot(source: MicBandSource | null, intervalMs = 100): MicSnapshot | null {
  const [snapshot, setSnapshot] = useState<MicSnapshot | null>(null);

  useEffect(() => {
    if (!source) {
      setSnapshot(null);
      return;
    }
    setSnapshot(source.snapshot());
    const id = setInterval(() => setSnapshot(source.snapshot()), intervalMs);
    return () => clearInterval(id);
  }, [source, intervalMs]);

  return snapshot;
}

/** A pitch as a note name and a frequency, or a dash when there is none. */
export function describePitch(hz: number | null): string {
  if (hz === null) return '—';
  const midi = Math.round(69 + 12 * Math.log2(hz / 440));
  return `${pitchNameWithOctave(spellMidi(midi as MidiNote))} (${hz.toFixed(1)} Hz)`;
}

/**
 * What the microphone is hearing, as a bar.
 *
 * The first thing to look at when an app "does not respond to sound": it
 * separates a microphone that hears nothing from one that hears and is not
 * being understood. The thin mark is the recent loudest peak, held for a moment
 * so a short note is still on screen when the eye gets there.
 */
export function MicMeter({ snapshot }: { snapshot: MicSnapshot }) {
  const fill = meterFraction(snapshot.peakDb);
  const held = meterFraction(snapshot.holdDb);
  const attacks = snapshot.onsets.left + snapshot.onsets.right;

  return (
    <div data-testid="mic-meter">
      <div
        className="relative h-4 overflow-hidden rounded-full bg-raised"
        role="meter"
        aria-label="Microphone level"
        aria-valuemin={-60}
        aria-valuemax={0}
        aria-valuenow={Math.max(-60, Math.round(snapshot.peakDb))}
      >
        <div
          className="absolute inset-y-0 left-0 bg-good"
          style={{ width: `${fill * 100}%` }}
          data-testid="mic-level"
        />
        <div
          className="absolute inset-y-0 w-0.5 bg-ink"
          style={{ left: `${Math.min(99.5, held * 100)}%` }}
          data-testid="mic-hold"
        />
      </div>
      <p className="mt-2 text-sm text-ink-dim" data-testid="mic-level-text">
        {describeLevel(snapshot.holdDb)}
      </p>
      <p className="mt-1 text-xs text-ink-faint">
        now {formatDb(snapshot.peakDb)} · loudest {formatDb(snapshot.maxPeakDb)}
      </p>
      <p className="mt-2 text-sm text-ink-dim" data-testid="mic-attacks">
        Attacks heard: <span className="font-semibold text-ink">{attacks}</span>
        <span className="text-ink-faint">
          {' '}(low {snapshot.onsets.left} · high {snapshot.onsets.right})
        </span>
      </p>
    </div>
  );
}
