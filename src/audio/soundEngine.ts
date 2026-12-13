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
  readonly offsetSeconds?: number;
}

function createNoiseBuffer(ctx: AudioContext, durationSeconds = 0.35): AudioBuffer {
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

  const safeOffset = Math.min(
    Math.max(0, spec.offsetSeconds ?? 0),
    Math.max(0, noiseBuffer.duration - spec.decay - 0.02),
  );
  source.start(spec.startTime, safeOffset);
  source.stop(spec.startTime + spec.decay + 0.006);
}

export function createSnookerSoundEngine(initialVolume = 0.75): SnookerSoundEngine {
  let ctx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let compressor: DynamicsCompressorNode | null = null;
  let noiseBuffer: AudioBuffer | null = null;
  let noiseCursor = 0;

  let muted = false;
  let volume = Math.min(1, Math.max(0, initialVolume));

  const nextNoiseOffset = (): number => {
    noiseCursor = (noiseCursor + 0.037) % 0.16;
    return noiseCursor;
  };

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

    // 1. Solid ash-wood shaft & cue-ball mass impulse ("tock")
    playToneEnvelope(audioCtx, dest, {
      type: "triangle",
      startTime: t0,
      startFreq: 185 + trigger.brightness * 45,
      endFreq: 86,
      peakGain: trigger.gain * 0.42,
      attack: 0.0012,
      decay: 0.028,
    });

    // 2. Dry leather-chalk tip impact body (woody mid-band, zero glassy ringing)
    playNoiseBurst(audioCtx, dest, noiseBuffer, {
      startTime: t0,
      filterType: "bandpass",
      frequency: 780 + trigger.brightness * 680,
      q: 1.25,
      peakGain: trigger.gain * 0.52,
      attack: 0.0008,
      decay: 0.014,
      offsetSeconds: nextNoiseOffset(),
    });

    // 3. Tight dry chalk/ferrule transient snap on medium-to-hard shots
    playNoiseBurst(audioCtx, dest, noiseBuffer, {
      startTime: t0,
      filterType: "bandpass",
      frequency: 1950 + trigger.brightness * 900,
      q: 1.1,
      peakGain: trigger.gain * (0.14 + trigger.brightness * 0.22),
      attack: 0.0004,
      decay: 0.0055,
      offsetSeconds: nextNoiseOffset(),
    });
  };

  const playBallClack = (
    audioCtx: AudioContext,
    dest: AudioNode,
    trigger: Extract<SoundTrigger, { readonly kind: "ball_ball" }>,
  ) => {
    const t0 = audioCtx.currentTime + trigger.delaySeconds;
    const p = trigger.pitchRatio;
    const b = trigger.brightness;

    // Real 52.5mm phenolic snooker balls (142g) produce a dry, dense, ultra-short "clack"
    // centered in the woody/bone mid-high band (1.1-2.6 kHz) with < 9ms damping — NOT a ringing glass marble "ting".

    // 1. Primary dry Hertzian contact crack (broad damped mid-high noise impulse, 3.5-5.5ms)
    playNoiseBurst(audioCtx, dest, noiseBuffer, {
      startTime: t0,
      filterType: "bandpass",
      frequency: (1450 + b * 1150) * p,
      q: 0.95,
      peakGain: trigger.gain * 0.82,
      attack: 0.00025,
      decay: 0.0042 + b * 0.0022,
      offsetSeconds: nextNoiseOffset(),
    });

    // 2. Phenolic resin woody core body (heavily damped 6-9ms, slight downward pitch drop kills metallic ring)
    playToneEnvelope(audioCtx, dest, {
      type: "triangle",
      startTime: t0,
      startFreq: (1180 + b * 240) * p,
      endFreq: (960 + b * 160) * p,
      peakGain: trigger.gain * 0.34,
      attack: 0.0003,
      decay: 0.0065 + b * 0.0025,
    });

    // 3. Secondary upper bone-clack harmonic (very fast 4-6ms decay, no glass sustain)
    playToneEnvelope(audioCtx, dest, {
      type: "sine",
      startTime: t0,
      startFreq: (2080 + b * 420) * p,
      endFreq: (1820 + b * 320) * p,
      peakGain: trigger.gain * (0.14 + b * 0.14),
      attack: 0.00025,
      decay: 0.0042 + b * 0.0018,
    });

    // 4. 142g ball mass / slate bed low-mid thump (grounds the sound so it feels weighty & solid)
    playNoiseBurst(audioCtx, dest, noiseBuffer, {
      startTime: t0,
      filterType: "bandpass",
      frequency: 360 + b * 180,
      q: 1.1,
      peakGain: trigger.gain * 0.36,
      attack: 0.0006,
      decay: 0.013,
      offsetSeconds: nextNoiseOffset(),
    });

    // 5. Crisp upper transient edge only for firmer hits (dry noise, 2.8ms)
    if (b > 0.3) {
      playNoiseBurst(audioCtx, dest, noiseBuffer, {
        startTime: t0,
        filterType: "highpass",
        frequency: 2800,
        peakGain: trigger.gain * (b - 0.25) * 0.28,
        attack: 0.0002,
        decay: 0.0028,
        offsetSeconds: nextNoiseOffset(),
      });
    }
  };

  const playCushionThud = (
    audioCtx: AudioContext,
    dest: AudioNode,
    trigger: Extract<SoundTrigger, { readonly kind: "cushion" }>,
  ) => {
    const t0 = audioCtx.currentTime + trigger.delaySeconds;
    const isJaw = trigger.isJaw;

    // Deep damped vulcanized-rubber & wool cushion thud (tighter leather-backed knock on curved jaws)
    playToneEnvelope(audioCtx, dest, {
      type: "sine",
      startTime: t0,
      startFreq: (isJaw ? 152 : 98) + trigger.brightness * (isJaw ? 38 : 22),
      endFreq: isJaw ? 74 : 44,
      peakGain: trigger.gain * 0.58,
      attack: 0.0022,
      decay: isJaw ? 0.038 : 0.056,
    });

    // Thick muffled baize & rubber compression puff
    playNoiseBurst(audioCtx, dest, noiseBuffer, {
      startTime: t0,
      filterType: "lowpass",
      frequency: (isJaw ? 560 : 280) + trigger.brightness * 260,
      peakGain: trigger.gain * 0.34,
      attack: 0.002,
      decay: isJaw ? 0.03 : 0.042,
      offsetSeconds: nextNoiseOffset(),
    });
  };

  const playPocketDrop = (
    audioCtx: AudioContext,
    dest: AudioNode,
    trigger: Extract<SoundTrigger, { readonly kind: "pot" }>,
  ) => {
    const t0 = audioCtx.currentTime + trigger.delaySeconds;

    // Authentic snooker pocket: muffled leather fall -> hollow drop into cotton net & rail
    const taps: readonly {
      readonly offset: number;
      readonly f0: number;
      readonly f1: number;
      readonly noiseFreq: number;
      readonly amp: number;
      readonly dur: number;
    }[] = [
      { offset: 0, f0: 155 + trigger.speedRatio * 35, f1: 78, noiseFreq: 420, amp: 0.44, dur: 0.034 },
      { offset: 0.082, f0: 118, f1: 66, noiseFreq: 310, amp: 0.32, dur: 0.04 },
      { offset: 0.168, f0: 96, f1: 58, noiseFreq: 250, amp: 0.2, dur: 0.044 },
    ];

    for (const tap of taps) {
      const start = t0 + tap.offset;
      playToneEnvelope(audioCtx, dest, {
        type: "sine",
        startTime: start,
        startFreq: tap.f0,
        endFreq: tap.f1,
        peakGain: trigger.gain * tap.amp,
        attack: 0.0025,
        decay: tap.dur,
      });
      playNoiseBurst(audioCtx, dest, noiseBuffer, {
        startTime: start,
        filterType: "lowpass",
        frequency: tap.noiseFreq,
        peakGain: trigger.gain * tap.amp * 0.65,
        attack: 0.002,
        decay: tap.dur * 1.15,
        offsetSeconds: nextNoiseOffset(),
      });
    }

    // Soft woven cotton pocket net rustle
    playNoiseBurst(audioCtx, dest, noiseBuffer, {
      startTime: t0 + 0.015,
      filterType: "bandpass",
      frequency: 460,
      q: 0.85,
      peakGain: trigger.gain * 0.22,
      attack: 0.012,
      decay: 0.12,
      offsetSeconds: nextNoiseOffset(),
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
