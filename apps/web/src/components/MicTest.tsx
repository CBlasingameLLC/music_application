'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { describeLevel, diagnoseMic, formatDb, type MicFinding } from '@etude/core';
import { MicBandSource, type MicSnapshot } from '@/lib/input/micBands';
import { describeMicError } from '@/lib/input/micCapture';
import { MicMeter, describePitch, useMicSnapshot } from './MicMeter';

/**
 * Does sound reach the app?
 *
 * The question behind "it did not respond when I played". Pressing the button
 * asks for the microphone exactly as the Independence Lab does — same code,
 * same constraints — and then shows what arrives: the permission result, the
 * audio engine's state, a level meter, the attacks the detector finds, and a
 * verdict in words. The one-line summary goes into **Copy report**, so a single
 * paste from the tablet says which of the possible causes it is.
 */

const SEVERITY_CLASS: Record<MicFinding['severity'], string> = {
  good: 'text-good',
  info: 'text-ink-dim',
  warn: 'text-warn',
  bad: 'text-bad',
};

/** The numbers, on one line, for the report. */
export function summariseMicTest(s: MicSnapshot, durationMs: number): string {
  const attacks = s.onsets.left + s.onsets.right;
  const settings = s.settings
    ? `echoCancellation ${s.settings.echoCancellation}, noiseSuppression ${s.settings.noiseSuppression}, ` +
      `autoGainControl ${s.settings.autoGainControl}`
    : 'settings unknown';
  return [
    `Microphone test: ${(durationMs / 1000).toFixed(0)}s`,
    `loudest peak ${formatDb(s.maxPeakDb)} (${describeLevel(s.maxPeakDb).split(':')[0]})`,
    `${attacks} attacks (low ${s.onsets.left} / high ${s.onsets.right})`,
    `last pitch ${describePitch(s.pitchHz)}`,
    `audio engine ${s.contextState} at ${s.sampleRate} Hz`,
    `silent output needed: ${s.sinkAttached ? 'yes' : 'no'}`,
    settings,
  ].join('; ');
}

type Phase = 'idle' | 'requesting' | 'listening';

export function MicTest({ onSummary }: { onSummary: (summary: string | null) => void }) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState<MicBandSource | null>(null);
  const [summary, setSummary] = useState<string | null>(null);

  const startedAt = useRef(0);
  const sourceRef = useRef<MicBandSource | null>(null);
  const live = useMicSnapshot(source);
  // What the last reading was while it was live, kept for the summary because
  // a stopped listener has no analyser left to ask.
  const lastLive = useRef<MicSnapshot | null>(null);
  if (live) lastLive.current = live;

  const stop = useCallback(() => {
    const src = sourceRef.current;
    if (!src) return;
    const final = lastLive.current ?? src.snapshot();
    const text = summariseMicTest(final, performance.now() - startedAt.current);
    src.stop();
    sourceRef.current = null;
    setSource(null);
    setPhase('idle');
    setSummary(text);
    onSummary(text);
  }, [onSummary]);

  const start = useCallback(async () => {
    if (sourceRef.current || phase === 'requesting') return;
    setError(null);
    setSummary(null);
    setPhase('requesting');
    // A split at middle C: the same boundary a typical Independence exercise uses.
    const src = new MicBandSource(60);
    try {
      await src.start();
    } catch (e) {
      setPhase('idle');
      const message = describeMicError(e);
      setError(message);
      const text = `Microphone test: could not start. ${message}`;
      setSummary(text);
      onSummary(text);
      return;
    }
    sourceRef.current = src;
    lastLive.current = null;
    startedAt.current = performance.now();
    setSource(src);
    setPhase('listening');
  }, [phase, onSummary]);

  // Leaving the page must not leave the microphone open: Android keeps its
  // "microphone in use" indicator on, and the battery pays for it.
  useEffect(() => () => {
    sourceRef.current?.stop();
    sourceRef.current = null;
  }, []);

  const listeningMs = phase === 'listening' ? performance.now() - startedAt.current : 0;
  const findings = live && phase === 'listening' ? diagnoseMic(live, listeningMs) : [];

  return (
    <section className="panel p-5" data-testid="mic-test">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="font-semibold">Microphone</h2>
        {phase === 'listening' ? (
          <button
            type="button"
            onClick={stop}
            className="tap rounded-lg bg-raised px-5 text-sm"
            data-testid="mic-test-stop"
          >
            Stop
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void start()}
            disabled={phase === 'requesting'}
            className="tap rounded-lg bg-accent px-5 text-sm font-bold text-accent-ink disabled:opacity-50"
            data-testid="mic-test-start"
          >
            {phase === 'requesting' ? 'Waiting for permission…' : 'Test the microphone'}
          </button>
        )}
      </div>

      <p className="mt-2 text-sm text-ink-faint">
        Shows whether sound reaches the app, with the piano playing near the tablet. This is the
        same listening the Independence Lab uses. Nothing is recorded or kept.
      </p>

      {error && (
        <p className="mt-3 text-sm text-bad" data-testid="mic-test-error">{error}</p>
      )}

      {phase === 'listening' && live && (
        <div className="mt-4 space-y-4">
          <MicMeter snapshot={live} />

          <ul className="space-y-1" data-testid="mic-test-findings">
            {findings.map((f) => (
              <li key={f.text} className={`text-sm ${SEVERITY_CLASS[f.severity]}`}>{f.text}</li>
            ))}
          </ul>

          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs text-ink-faint">
            <dt>Audio engine</dt>
            <dd data-testid="mic-test-context">{live.contextState} · {live.sampleRate} Hz</dd>
            <dt>Pitch (rough)</dt>
            <dd data-testid="mic-test-pitch">{describePitch(live.pitchHz)}</dd>
            <dt>Input</dt>
            <dd>{live.settings?.label ?? '—'}</dd>
            <dt>Processing</dt>
            <dd>
              {live.settings
                ? `echo cancellation ${live.settings.echoCancellation}, noise suppression ` +
                  `${live.settings.noiseSuppression}, gain control ${live.settings.autoGainControl}`
                : '—'}
            </dd>
          </dl>
        </div>
      )}

      {summary && phase !== 'listening' && (
        <p
          className="mt-4 select-text rounded-xl bg-raised px-4 py-3 text-xs text-ink-dim"
          data-testid="mic-test-summary"
        >
          {summary}
        </p>
      )}
    </section>
  );
}
