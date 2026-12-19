// Continuous looped Web Audio API synthesizer for Speaker components in the circuit.
// Captures a short window (~10 cycles of the AC source frequency) of true (simTime, current)
// samples, extracts a seamless zero-crossing loop with equal-power overlap crossfade,
// and repeats it continuously with zero pauses while crossfading in fresh captures as they arrive.

export type AudioPlaybackPhase = 'idle' | 'buffering' | 'playing';

export interface AudioEngineStatus {
  enabled: boolean;
  phase: AudioPlaybackPhase;
  bufferedSec: number;
  targetSec: number;
  progress: number; // 0..1 toward minimum playable waveform
}

export interface MelodyNoteContext {
  noteIdx: number;
  noteElapsed: number;
  noteDur: number;
  freq: number;
}

interface TimedSample {
  t: number;
  v: number;
}

const TARGET_CYCLES = 30;       // Capture ~30 cycles of the fundamental frequency
const MIN_TARGET_SEC = 0.045;   // Minimum 45ms capture (prevents tiny buffer overhead at high freqs)
const MAX_TARGET_SEC = 0.6;     // Maximum 600ms capture (keeps updates responsive at low freqs)
const FALLBACK_TARGET_SEC = 0.18; // 180ms default when no AC source frequency is known
const MAX_SAMPLE_COUNT = 24000;
const LOOP_SWAP_MIN_MS = 65;    // Throttle source swaps at fast sim speeds
const SWAP_XFADE_SEC = 0.025;   // 25ms crossfade when updating to a newer captured loop

export class SpeakerAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private activeGain: GainNode | null = null;
  private samples: TimedSample[] = [];
  private fundamentalFreq: number | null = null;
  private baseTargetSec: number = FALLBACK_TARGET_SEC;
  private melodyNoteSec: number | null = null;
  private currentNoteIdx: number | null = null;
  private currentNoteFreq: number | null = null;
  private noteHasPlayedClean = false;
  private noteDone = false;
  private targetSec: number = FALLBACK_TARGET_SEC;
  private enabled = false;
  private phase: AudioPlaybackPhase = 'idle';
  private smoothedGain = 1.0;
  private hasSmoothedGain = false;
  private onStatusChange?: (status: AudioEngineStatus) => void;
  private lastEmitMs = 0;
  private lastSwapMs = 0;

  constructor(onStatusChange?: (status: AudioEngineStatus) => void) {
    this.onStatusChange = onStatusChange;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  private recomputeTargetSec() {
    const nextTarget =
      this.melodyNoteSec !== null
        ? Math.max(0.018, Math.min(this.baseTargetSec, this.melodyNoteSec * 0.85))
        : this.baseTargetSec;
    if (Math.abs(nextTarget - this.targetSec) > 1e-4) {
      this.targetSec = nextTarget;
      this.emitStatus(true);
    }
  }

  public setFundamentalFrequency(freqHz: number | null) {
    const valid = freqHz !== null && Number.isFinite(freqHz) && freqHz > 0 ? freqHz : null;
    this.fundamentalFreq = valid;
    this.baseTargetSec = valid
      ? Math.max(MIN_TARGET_SEC, Math.min(MAX_TARGET_SEC, TARGET_CYCLES / valid))
      : FALLBACK_TARGET_SEC;
    this.recomputeTargetSec();
  }

  public setMelodyNoteDuration(noteDurSec: number | null) {
    const valid =
      noteDurSec !== null && Number.isFinite(noteDurSec) && noteDurSec > 0 ? noteDurSec : null;
    this.melodyNoteSec = valid;
    this.recomputeTargetSec();
  }

  public getStatus(): AudioEngineStatus {
    const bufferedSec = this.getBufferedDuration();
    return {
      enabled: this.enabled,
      phase: this.phase,
      bufferedSec,
      targetSec: this.targetSec,
      progress: Math.min(1, bufferedSec / this.targetSec),
    };
  }

  private getBufferedDuration(): number {
    if (this.samples.length < 2) return 0;
    return Math.max(0, this.samples[this.samples.length - 1].t - this.samples[0].t);
  }

  private getCaptureWindowSec(): number {
    // Keep slight headroom so we can locate clean rising zero-crossings and overlap-crossfade
    const defaultWindow = Math.max(this.targetSec * 1.4, this.targetSec + 0.012);
    if (this.melodyNoteSec !== null) {
      return Math.min(this.melodyNoteSec * 0.95, defaultWindow);
    }
    return defaultWindow;
  }

  private emitStatus(force = false) {
    if (!this.onStatusChange) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!force && now - this.lastEmitMs < 80) return;
    this.lastEmitMs = now;
    this.onStatusChange(this.getStatus());
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    if (!this.masterGain) {
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.85;
      this.masterGain.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  public setEnabled(enable: boolean) {
    this.enabled = enable;
    if (enable) {
      this.ensureContext();
      if (this.getBufferedDuration() >= this.targetSec) {
        this.refreshLoopFromBuffer(true);
      } else {
        this.phase = 'buffering';
        this.emitStatus(true);
      }
    } else {
      this.stopPlayback();
      this.phase = 'idle';
      this.hasSmoothedGain = false;
      this.emitStatus(true);
    }
  }

  public pushSample(simTimeSec: number, speakerCurrentAmps: number, melodyCtx?: MelodyNoteContext) {
    if (!Number.isFinite(simTimeSec) || !Number.isFinite(speakerCurrentAmps)) return;

    // Reset capture if simulation time jumped backwards (e.g., reset or preset switch)
    if (this.samples.length > 0 && simTimeSec <= this.samples[this.samples.length - 1].t) {
      this.samples = [];
      this.currentNoteIdx = null;
      this.noteHasPlayedClean = false;
      this.noteDone = false;
    }

    let activeTarget = this.targetSec;
    let isFirstCaptureOfNote = false;
    let shouldMarkNoteDoneAfterSwap = false;

    if (melodyCtx) {
      if (melodyCtx.noteIdx !== this.currentNoteIdx) {
        this.currentNoteIdx = melodyCtx.noteIdx;
        this.currentNoteFreq = melodyCtx.freq;
        this.noteHasPlayedClean = false;
        this.noteDone = false;
        this.samples = [];
      }

      // Compute the clean steady-state window inside this note (mirrors solver envelope
      // plus a brief post-attack settle margin so coupling-cap/inductor transients fade out)
      const attackDur = Math.min(0.01, melodyCtx.noteDur * 0.12);
      const releaseDur = Math.min(0.025, melodyCtx.noteDur * 0.15);
      const cleanRaw = Math.max(0, melodyCtx.noteDur - attackDur - releaseDur);
      const settleAfterAttack = Math.min(0.002, cleanRaw * 0.12);
      const cleanStart = attackDur + settleAfterAttack;
      const cleanEnd = Math.max(cleanStart, melodyCtx.noteDur - releaseDur);
      const cleanLen = cleanEnd - cleanStart;

      // Ignore samples across note attack/release transitions
      if (melodyCtx.noteElapsed < cleanStart || melodyCtx.noteElapsed > cleanEnd) {
        return;
      }

      // If we already captured a clean loop for this short note, keep playing it until the next note
      if (this.noteDone) {
        return;
      }

      const noteBaseTarget = Math.max(
        MIN_TARGET_SEC,
        Math.min(MAX_TARGET_SEC, TARGET_CYCLES / Math.max(20, melodyCtx.freq))
      );
      activeTarget = Math.max(0.006, Math.min(noteBaseTarget, cleanLen * 0.85));
      if (Math.abs(activeTarget - this.targetSec) > 1e-4) {
        this.targetSec = activeTarget;
      }
      isFirstCaptureOfNote = !this.noteHasPlayedClean;
      const remainingSteady = cleanEnd - melodyCtx.noteElapsed;
      shouldMarkNoteDoneAfterSwap = remainingSteady < activeTarget * 1.15;
    } else if (this.currentNoteIdx !== null) {
      this.currentNoteIdx = null;
      this.currentNoteFreq = null;
      this.noteHasPlayedClean = false;
      this.noteDone = false;
      this.recomputeTargetSec();
      activeTarget = this.targetSec;
    }

    this.samples.push({ t: simTimeSec, v: speakerCurrentAmps });

    // Keep only the most recent capture window (~1.4x target cycles) for fresh, fast updates
    const keepSec = this.getCaptureWindowSec();
    const minT = simTimeSec - keepSec;
    if (this.samples.length > MAX_SAMPLE_COUNT) {
      this.samples.splice(0, this.samples.length - MAX_SAMPLE_COUNT);
    } else if (this.samples[0].t < minT) {
      let dropCount = 0;
      while (dropCount < this.samples.length - 2 && this.samples[dropCount + 1].t < minT) {
        dropCount++;
      }
      if (dropCount > 0) {
        this.samples.splice(0, dropCount);
      }
    }

    if (!this.enabled) return;

    const buffered = this.getBufferedDuration();
    if (this.phase === 'buffering') {
      if (buffered >= activeTarget) {
        const swapped = this.refreshLoopFromBuffer(true);
        if (swapped && melodyCtx) {
          this.noteHasPlayedClean = true;
          if (shouldMarkNoteDoneAfterSwap) this.noteDone = true;
        }
      } else {
        this.emitStatus(false);
      }
    } else if (this.phase === 'playing' && buffered >= activeTarget) {
      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (isFirstCaptureOfNote || nowMs - this.lastSwapMs >= LOOP_SWAP_MIN_MS) {
        const swapped = this.refreshLoopFromBuffer(false);
        if (swapped && melodyCtx) {
          this.noteHasPlayedClean = true;
          if (shouldMarkNoteDoneAfterSwap) this.noteDone = true;
        }
      }
    }
  }

  private buildLoopAudioBuffer(ctx: AudioContext, chunk: TimedSample[]): AudioBuffer | null {
    if (chunk.length < 4) return null;

    const tEnd = chunk[chunk.length - 1].t;
    const tStart = Math.max(chunk[0].t, tEnd - this.getCaptureWindowSec());
    const duration = tEnd - tStart;
    if (duration < 0.004) return null;

    const sampleRate = ctx.sampleRate;
    const rawCount = Math.max(32, Math.round(duration * sampleRate));
    const rawData = new Float32Array(rawCount);

    // Resample (simTime, current) onto real-time audio sample rate
    let j = 0;
    let rawSum = 0;
    const lastIdx = chunk.length - 1;

    for (let i = 0; i < rawCount; i++) {
      const targetT = tStart + i / sampleRate;
      while (j < lastIdx - 1 && chunk[j + 1].t < targetT) {
        j++;
      }
      const p0 = chunk[j];
      const p1 = chunk[Math.min(j + 1, lastIdx)];
      const dt = p1.t - p0.t;
      const frac = dt > 1e-12 ? Math.max(0, Math.min(1, (targetT - p0.t) / dt)) : 0;
      const raw = p0.v + (p1.v - p0.v) * frac;
      rawData[i] = raw;
      rawSum += raw;
    }

    // Zero-phase DC removal (avoids the recursive DC blocker's startup transient ramp
    // that otherwise creates a repeating step/chirp at every loop wrap)
    const rawMean = rawSum / rawCount;
    const dcData = new Float32Array(rawCount);
    let maxAbs = 0;
    for (let i = 0; i < rawCount; i++) {
      const v = rawData[i] - rawMean;
      dcData[i] = v;
      const absVal = Math.abs(v);
      if (absVal > maxAbs) maxAbs = absVal;
    }

    // Skip the earliest few ms if we have extra headroom; preserve every cycle for melody notes
    const settleStart =
      this.currentNoteIdx !== null || (this.melodyNoteSec !== null && this.melodyNoteSec <= 0.08)
        ? 0
        : Math.min(
            Math.floor(rawCount * 0.2),
            rawCount > Math.round(this.targetSec * sampleRate) + 64
              ? rawCount - Math.round(this.targetSec * sampleRate) - 64
              : 0
          );

    // Smooth gain tracking across loop updates so level changes feel natural
    const targetGain = Math.min(2.0, 0.55 / Math.max(0.05, maxAbs));
    if (!this.hasSmoothedGain) {
      this.smoothedGain = targetGain;
      this.hasSmoothedGain = true;
    } else {
      this.smoothedGain += (targetGain - this.smoothedGain) * 0.35;
    }

    const limData = new Float32Array(rawCount);
    for (let i = 0; i < rawCount; i++) {
      limData[i] = 0.7 * Math.tanh(dcData[i] * this.smoothedGain);
    }

    // Determine overlap crossfade length (~25% of one cycle, bounded safely)
    const matchFreq = this.currentNoteFreq ?? this.fundamentalFreq;
    const periodSec = matchFreq ? 1 / matchFreq : 0.01;
    const desiredFade = Math.min(
      Math.round(0.004 * sampleRate),
      Math.max(16, Math.round(periodSec * 0.25 * sampleRate))
    );
    const maxFade = Math.max(8, Math.floor((rawCount - settleStart) / 6));
    const xfadeLen = Math.min(desiredFade, maxFade);

    // Find rising zero-crossings for phase-aligned seamless looping
    const crossings: number[] = [];
    const scanEnd = rawCount - xfadeLen - 1;
    for (let i = Math.max(1, settleStart); i < scanEnd; i++) {
      if (limData[i - 1] <= 0 && limData[i] > 0) {
        crossings.push(i);
      }
    }

    let loopStart = settleStart;
    let loopEnd = rawCount - xfadeLen;
    if (crossings.length >= 2) {
      // Compare candidate (start, end) rising zero-crossing pairs by waveform MSE over
      // the overlap window so both value, slope, and fractional phase align cleanly.
      const matchLen = Math.min(
        xfadeLen,
        Math.max(16, Math.round(periodSec * 0.5 * sampleRate))
      );
      const startCount = Math.min(4, crossings.length - 1);
      const minBaseLen = Math.round(periodSec * sampleRate * 0.8);
      let bestStart = crossings[0];
      let bestEnd = crossings[crossings.length - 1];
      let bestScore = Infinity;

      for (let si = 0; si < startCount; si++) {
        const s = crossings[si];
        const minLoopLen = Math.max(
          minBaseLen,
          Math.floor((rawCount - s - xfadeLen) * 0.45)
        );
        for (let ei = crossings.length - 1; ei > si; ei--) {
          const e = crossings[ei];
          const len = e - s;
          if (len < minLoopLen) break;
          if (e + matchLen >= rawCount) continue;

          let mse = 0;
          for (let m = 0; m < matchLen; m++) {
            const diff = limData[s + m] - limData[e + m];
            mse += diff * diff;
          }
          mse /= matchLen;
          // Tiny preference for longer loops when waveform match error is virtually identical
          const score = mse * (1 + 0.08 * (1 - len / Math.max(1, rawCount)));
          if (score < bestScore) {
            bestScore = score;
            bestStart = s;
            bestEnd = e;
          }
        }
      }
      loopStart = bestStart;
      loopEnd = bestEnd;
    }

    const loopLen = loopEnd - loopStart;
    if (loopLen < 16) return null;

    const audioBuffer = ctx.createBuffer(1, loopLen, sampleRate);
    const out = audioBuffer.getChannelData(0);
    for (let i = 0; i < loopLen; i++) {
      out[i] = limData[loopStart + i];
    }

    // Unity-sum raised-cosine linear crossfade (tailGain + headGain === 1.0 identically)
    // from the tail continuation past loopEnd into loopStart. Unlike equal-power crossfade,
    // this prevents the +3 dB amplitude bulge/chirp on phase-aligned coherent waveforms.
    const fade = Math.min(xfadeLen, rawCount - loopEnd, Math.floor(loopLen / 3));
    for (let k = 0; k < fade; k++) {
      const alpha = (k + 0.5) / fade;
      const headGain = 0.5 * (1 - Math.cos(Math.PI * alpha));
      const tailGain = 1 - headGain;
      out[k] = limData[loopEnd + k] * tailGain + limData[loopStart + k] * headGain;
    }

    return audioBuffer;
  }

  private refreshLoopFromBuffer(isInitialStart: boolean): boolean {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) {
      this.phase = 'idle';
      this.enabled = false;
      this.emitStatus(true);
      return false;
    }

    const chunk = this.samples;
    const buffer = this.buildLoopAudioBuffer(ctx, chunk);
    if (!buffer) {
      if (isInitialStart) {
        this.phase = 'buffering';
        this.emitStatus(true);
      }
      return false;
    }

    // Clear consumed buffer so the next cycles are gathered fresh for the next update
    this.samples = [];
    this.lastSwapMs = typeof performance !== 'undefined' ? performance.now() : Date.now();

    const newSource = ctx.createBufferSource();
    newSource.buffer = buffer;
    newSource.loop = true;

    const newGain = ctx.createGain();
    const now = ctx.currentTime;

    newSource.connect(newGain);
    newGain.connect(this.masterGain);

    if (this.activeSource && this.activeGain) {
      // Smoothly crossfade from previous repeating loop to the fresh loop
      const oldSource = this.activeSource;
      const oldGain = this.activeGain;

      newGain.gain.setValueAtTime(0, now);
      newGain.gain.linearRampToValueAtTime(1, now + SWAP_XFADE_SEC);

      oldGain.gain.cancelScheduledValues(now);
      oldGain.gain.setValueAtTime(oldGain.gain.value, now);
      oldGain.gain.linearRampToValueAtTime(0, now + SWAP_XFADE_SEC);

      newSource.start(now);
      try {
        oldSource.stop(now + SWAP_XFADE_SEC + 0.015);
      } catch {
        // ignore if already stopped
      }
      window.setTimeout(() => {
        try {
          oldSource.disconnect();
          oldGain.disconnect();
        } catch {
          // ignore
        }
      }, Math.ceil((SWAP_XFADE_SEC + 0.04) * 1000));
    } else {
      // Short fade-in on initial start so Audio never pops
      newGain.gain.setValueAtTime(0, now);
      newGain.gain.linearRampToValueAtTime(1, now + 0.012);
      newSource.start(now);
    }

    this.activeSource = newSource;
    this.activeGain = newGain;
    this.phase = 'playing';
    this.emitStatus(true);
    return true;
  }

  public clearBuffer() {
    this.samples = [];
    this.currentNoteIdx = null;
    this.currentNoteFreq = null;
    this.noteHasPlayedClean = false;
    this.noteDone = false;
    this.hasSmoothedGain = false;
    this.stopPlayback();
    this.phase = this.enabled ? 'buffering' : 'idle';
    this.emitStatus(true);
  }

  private stopPlayback() {
    if (this.activeSource) {
      const src = this.activeSource;
      const g = this.activeGain;
      this.activeSource = null;
      this.activeGain = null;
      try {
        src.stop();
      } catch {
        // ignore if already stopped
      }
      src.disconnect();
      if (g) g.disconnect();
    }
  }

  public stop() {
    this.enabled = false;
    this.phase = 'idle';
    this.currentNoteIdx = null;
    this.currentNoteFreq = null;
    this.noteHasPlayedClean = false;
    this.noteDone = false;
    this.hasSmoothedGain = false;
    this.stopPlayback();
    this.samples = [];
    this.emitStatus(true);
  }
}
