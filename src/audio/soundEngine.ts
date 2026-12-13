import { createSeededRng } from "../core/prng";
import type { PhysicsEvent } from "../core/types";
import { planSoundTriggers, type SoundTrigger } from "./soundPlanner";

export interface SnookerSoundEngine {
  unlock(): void;
  setMuted(muted: boolean): void;
  setVolume(volume: number): void;
  playEvents(events: readonly PhysicsEvent[]): void;
  dispose(): void;
}

interface ToneEnvelopeSpec {
  readonly type: OscillatorType;
  readonly startTime: number;
  readonly startFreq: number;
  readonly endFreq?: number;
  readonly peakGain: number;
  readonly attack: number;
  readonly decay: number;
}

interface NoiseBurstSpec {
  readonly startTime: number;
  readonly filterType: BiquadFilterType;
  readonly frequency: number;
  readonly q?: number;
  readonly peakGain: number;
  readonly attack: number;
  readonly decay: number;
}

function createNoiseBuffer(ctx: AudioContext, durationSeconds = 0.25): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * durationSeconds));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  // Deterministic PRNG noise buffer so audio initialization needs no external files
  const rng = createSeededRng(0x13579bdf);
  for (let i = 0; i < length; i++) {
    data[i] = rng() * 2 - 1;
  }
  return buffer;
}

function playToneEnvelope(
  audioCtx: AudioContext,
  dest: AudioNode,
  spec: ToneEnvelopeSpec,
): void {
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();

  osc.type = spec.type;
  osc.frequency.setValueAtTime(spec.startFreq, spec.startTime);
  if (spec.endFreq !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(spec.endFreq, spec.startTime + spec.decay);
  }

  gain.gain.setValueAtTime(0.0001, spec.startTime);
  gain.gain.linearRampToValueAtTime(Math.max(0.0002, spec.peakGain), spec.startTime + spec.attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, spec.startTime + spec.decay);

  osc.connect(gain);
  gain.connect(dest);
  osc.start(spec.startTime);
  osc.stop(spec.startTime + spec.decay + 0.004);
}

function playNoiseBurst(
  audioCtx: AudioContext,
  dest: AudioNode,
  noiseBuffer: AudioBuffer | null,
  spec: NoiseBurstSpec,
): void {
  if (!noiseBuffer) {
    return;
  }
  const source = audioCtx.createBufferSource();
  source.buffer = noiseBuffer;

  const filter = audioCtx.createBiquadFilter();
  filter.type = spec.filterType;
  filter.frequency.setValueAtTime(spec.frequency, spec.startTime);
  if (spec.q !== undefined) {
    filter.Q.setValueAtTime(spec.q, spec.startTime);
  }

  const gain = audioCtx.createGain();
  gain.gain.setValueAtTime(0.0001, spec.startTime);
  gain.gain.linearRampToValueAtTime(Math.max(0.0002, spec.peakGain), spec.startTime + spec.attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, spec.startTime + spec.decay);

  source.connect(filter);
  filter.connect(gain);
  gain.connect(dest);
  source.start(spec.startTime);
  source.stop(spec.startTime + spec.decay + 0.006);
}

export function createSnookerSoundEngine(initialVolume = 0.75): SnookerSoundEngine {
  let ctx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let compressor: DynamicsCompressorNode | null = null;
  let noiseBuffer: AudioBuffer | null = null;

  let muted = false;
  let volume = Math.min(1, Math.max(0, initialVolume));

  const syncMasterGain = () => {
    if (!ctx || !masterGain) {
      return;
    }
    const target = muted ? 0 : volume;
    masterGain.gain.setTargetAtTime(target, ctx.currentTime, 0.012);
  };

  const ensureContext = (): AudioContext | null => {
    if (typeof window === "undefined") {
      return null;
    }
    if (!ctx) {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) {
        return null;
      }
      ctx = new AudioCtor();
      compressor = ctx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(-10, ctx.currentTime);
      compressor.knee.setValueAtTime(14, ctx.currentTime);
      compressor.ratio.setValueAtTime(6, ctx.currentTime);
      compressor.attack.setValueAtTime(0.002, ctx.currentTime);
      compressor.release.setValueAtTime(0.08, ctx.currentTime);

      masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(muted ? 0 : volume, ctx.currentTime);

      compressor.connect(masterGain);
      masterGain.connect(ctx.destination);
      noiseBuffer = createNoiseBuffer(ctx);
    }
    return ctx;
  };

  const playCueStrike = (
    audioCtx: AudioContext,
    dest: AudioNode,
    trigger: Extract<SoundTrigger, { readonly kind: "cue_strike" }>,
  ) => {
    const t0 = audioCtx.currentTime + trigger.delaySeconds;

    // 1. Ash shaft & cue-tip low-mid punch
    playToneEnvelope(audioCtx, dest, {
      type: "triangle",
      startTime: t0,
      startFreq: 175 + trigger.brightness * 55,
      endFreq: 78,
      peakGain: trigger.gain * 0.48,
      attack: 0.0015,
      decay: 0.042,
    });

    // 2. Leather chalk tip bandpass thump
    playNoiseBurst(audioCtx, dest, noiseBuffer, {
      startTime: t0,
      filterType: "bandpass",
      frequency: 950 + trigger.brightness * 1200,
      q: 1.8,
      peakGain: trigger.gain * 0.45,
      attack: 0.001,
      decay: 0.022,
    });

    // 3. Subtle crisp phenolic tip click
    playToneEnvelope(audioCtx, dest, {
      type: "sine",
      startTime: t0,
      startFreq: 2800 + trigger.brightness * 650,
      peakGain: trigger.gain * 0.16,
      attack: 0.0008,
      decay: 0.011,
    });
  };

  const playBallClack = (
    audioCtx: AudioContext,
    dest: AudioNode,
    trigger: Extract<SoundTrigger, { readonly kind: "ball_ball" }>,
  ) => {
    const t0 = audioCtx.currentTime + trigger.delaySeconds;
    const decay = 0.016 + trigger.brightness * 0.018;

    // Phenolic resin sphere resonant partials (Aramith 1G acoustic signature)
    const partials: readonly (readonly [number, number])[] = [
      [2680, 0.42],
      [4450, 0.28 * (0.45 + trigger.brightness * 0.55)],
      [6900, 0.14 * trigger.brightness],
    ];

    for (const [baseFreq, weight] of partials) {
      playToneEnvelope(audioCtx, dest, {
        type: "sine",
        startTime: t0,
        startFreq: baseFreq * trigger.pitchRatio,
        peakGain: trigger.gain * weight,
        attack: 0.0007,
        decay,
      });
    }

    // Crisp transient contact crack
    playNoiseBurst(audioCtx, dest, noiseBuffer, {
      startTime: t0,
      filterType: "bandpass",
      frequency: 2600 + trigger.brightness * 3200,
      q: 1.4,
      peakGain: trigger.gain * 0.48,
      attack: 0.0006,
      decay: 0.0085,
    });
  };

  const playCushionThud = (
    audioCtx: AudioContext,
    dest: AudioNode,
    trigger: Extract<SoundTrigger, { readonly kind: "cushion" }>,
  ) => {
    const t0 = audioCtx.currentTime + trigger.delaySeconds;
    const isJaw = trigger.isJaw;

    // Deep damped rubber cushion thud (slightly tighter/brighter on curved leather jaw)
    playToneEnvelope(audioCtx, dest, {
      type: "sine",
      startTime: t0,
      startFreq: (isJaw ? 185 : 112) + trigger.brightness * (isJaw ? 55 : 28),
      endFreq: isJaw ? 92 : 50,
      peakGain: trigger.gain * 0.56,
      attack: 0.0025,
      decay: isJaw ? 0.044 : 0.062,
    });

    // Muted baize & rubber impact puff
    playNoiseBurst(audioCtx, dest, noiseBuffer, {
      startTime: t0,
      filterType: "lowpass",
      frequency: (isJaw ? 720 : 340) + trigger.brightness * 360,
      peakGain: trigger.gain * 0.28,
      attack: 0.002,
      decay: 0.045,
    });
  };

  const playPocketDrop = (
    audioCtx: AudioContext,
    dest: AudioNode,
    trigger: Extract<SoundTrigger, { readonly kind: "pot" }>,
  ) => {
    const t0 = audioCtx.currentTime + trigger.delaySeconds;

    // Two-stage authentic pocket drop: leather throat knock -> descending ball-rail settle taps
    const taps: readonly {
      readonly offset: number;
      readonly f0: number;
      readonly f1: number;
      readonly amp: number;
      readonly dur: number;
    }[] = [
      { offset: 0, f0: 245 + trigger.speedRatio * 60, f1: 125, amp: 0.46, dur: 0.045 },
      { offset: 0.072, f0: 185, f1: 105, amp: 0.3, dur: 0.05 },
      { offset: 0.148, f0: 150, f1: 88, amp: 0.2, dur: 0.055 },
    ];

    for (const tap of taps) {
      playToneEnvelope(audioCtx, dest, {
        type: "triangle",
        startTime: t0 + tap.offset,
        startFreq: tap.f0,
        endFreq: tap.f1,
        peakGain: trigger.gain * tap.amp,
        attack: 0.003,
        decay: tap.dur,
      });
    }

    // Soft pocket net/leather rustle
    playNoiseBurst(audioCtx, dest, noiseBuffer, {
      startTime: t0,
      filterType: "bandpass",
      frequency: 520,
      q: 0.9,
      peakGain: trigger.gain * 0.24,
      attack: 0.01,
      decay: 0.14,
    });
  };

  return {
    unlock() {
      if (ctx && ctx.state === "running") {
        return;
      }
      const audioCtx = ensureContext();
      if (audioCtx && audioCtx.state !== "running") {
        void audioCtx.resume();
      }
    },
    setMuted(nextMuted: boolean) {
      muted = nextMuted;
      syncMasterGain();
    },
    setVolume(nextVolume: number) {
      volume = Math.min(1, Math.max(0, nextVolume));
      syncMasterGain();
    },
    playEvents(events: readonly PhysicsEvent[]) {
      const audioCtx = ctx;
      const dest = compressor;
      if (!audioCtx || !dest || audioCtx.state !== "running") {
        return;
      }

      const triggers = planSoundTriggers(events, { muted: muted || volume <= 0 });
      for (const trigger of triggers) {
        if (trigger.kind === "cue_strike") {
          playCueStrike(audioCtx, dest, trigger);
        } else if (trigger.kind === "ball_ball") {
          playBallClack(audioCtx, dest, trigger);
        } else if (trigger.kind === "cushion") {
          playCushionThud(audioCtx, dest, trigger);
        } else if (trigger.kind === "pot") {
          playPocketDrop(audioCtx, dest, trigger);
        }
      }
    },
    dispose() {
      if (ctx) {
        void ctx.close();
        ctx = null;
        masterGain = null;
        compressor = null;
        noiseBuffer = null;
      }
    },
  };
}
