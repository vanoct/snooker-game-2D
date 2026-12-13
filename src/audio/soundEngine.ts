import type { PhysicsEvent } from "../core/types";
import { planSoundTriggers, type SoundTrigger } from "./soundPlanner";

export interface SnookerSoundEngine {
  unlock(): void;
  setMuted(muted: boolean): void;
  setVolume(volume: number): void;
  playEvents(events: readonly PhysicsEvent[]): void;
  dispose(): void;
}

function createNoiseBuffer(ctx: AudioContext, durationSeconds = 0.25): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * durationSeconds));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  // Deterministic LCG noise buffer so audio initialization needs no external files
  let state = 0x13579bdf;
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    data[i] = (state / 4294967296) * 2 - 1;
  }
  return buffer;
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
    const bodyOsc = audioCtx.createOscillator();
    const bodyGain = audioCtx.createGain();
    bodyOsc.type = "triangle";
    bodyOsc.frequency.setValueAtTime(175 + trigger.brightness * 55, t0);
    bodyOsc.frequency.exponentialRampToValueAtTime(78, t0 + 0.032);
    bodyGain.gain.setValueAtTime(0.0001, t0);
    bodyGain.gain.linearRampToValueAtTime(trigger.gain * 0.48, t0 + 0.0015);
    bodyGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.042);
    bodyOsc.connect(bodyGain);
    bodyGain.connect(dest);
    bodyOsc.start(t0);
    bodyOsc.stop(t0 + 0.045);

    // 2. Leather chalk tip bandpass thump
    if (noiseBuffer) {
      const noise = audioCtx.createBufferSource();
      noise.buffer = noiseBuffer;
      const filter = audioCtx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(950 + trigger.brightness * 1200, t0);
      filter.Q.setValueAtTime(1.8, t0);

      const nGain = audioCtx.createGain();
      nGain.gain.setValueAtTime(0.0001, t0);
      nGain.gain.linearRampToValueAtTime(trigger.gain * 0.45, t0 + 0.001);
      nGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.022);

      noise.connect(filter);
      filter.connect(nGain);
      nGain.connect(dest);
      noise.start(t0);
      noise.stop(t0 + 0.025);
    }

    // 3. Subtle crisp phenolic tip click
    const clickOsc = audioCtx.createOscillator();
    const clickGain = audioCtx.createGain();
    clickOsc.type = "sine";
    clickOsc.frequency.setValueAtTime(2800 + trigger.brightness * 650, t0);
    clickGain.gain.setValueAtTime(0.0001, t0);
    clickGain.gain.linearRampToValueAtTime(trigger.gain * 0.16, t0 + 0.0008);
    clickGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.011);
    clickOsc.connect(clickGain);
    clickGain.connect(dest);
    clickOsc.start(t0);
    clickOsc.stop(t0 + 0.013);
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
      const osc = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(baseFreq * trigger.pitchRatio, t0);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(trigger.gain * weight, t0 + 0.0007);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + decay);
      osc.connect(g);
      g.connect(dest);
      osc.start(t0);
      osc.stop(t0 + decay + 0.004);
    }

    // Crisp transient contact crack
    if (noiseBuffer) {
      const noise = audioCtx.createBufferSource();
      noise.buffer = noiseBuffer;
      const filter = audioCtx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(2600 + trigger.brightness * 3200, t0);
      filter.Q.setValueAtTime(1.4, t0);

      const nGain = audioCtx.createGain();
      nGain.gain.setValueAtTime(0.0001, t0);
      nGain.gain.linearRampToValueAtTime(trigger.gain * 0.48, t0 + 0.0006);
      nGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.0085);

      noise.connect(filter);
      filter.connect(nGain);
      nGain.connect(dest);
      noise.start(t0);
      noise.stop(t0 + 0.011);
    }
  };

  const playCushionThud = (
    audioCtx: AudioContext,
    dest: AudioNode,
    trigger: Extract<SoundTrigger, { readonly kind: "cushion" }>,
  ) => {
    const t0 = audioCtx.currentTime + trigger.delaySeconds;
    const isJaw = trigger.isJaw;

    // Deep damped rubber cushion thud (slightly tighter/brighter on curved leather jaw)
    const osc = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    osc.type = "sine";
    const startFreq = (isJaw ? 185 : 112) + trigger.brightness * (isJaw ? 55 : 28);
    const endFreq = isJaw ? 92 : 50;
    const duration = isJaw ? 0.044 : 0.062;

    osc.frequency.setValueAtTime(startFreq, t0);
    osc.frequency.exponentialRampToValueAtTime(endFreq, t0 + duration);

    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(trigger.gain * 0.56, t0 + 0.0025);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    osc.connect(g);
    g.connect(dest);
    osc.start(t0);
    osc.stop(t0 + duration + 0.005);

    // Muted baize & rubber impact puff
    if (noiseBuffer) {
      const noise = audioCtx.createBufferSource();
      noise.buffer = noiseBuffer;
      const filter = audioCtx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime((isJaw ? 720 : 340) + trigger.brightness * 360, t0);

      const nGain = audioCtx.createGain();
      nGain.gain.setValueAtTime(0.0001, t0);
      nGain.gain.linearRampToValueAtTime(trigger.gain * 0.28, t0 + 0.002);
      nGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.045);

      noise.connect(filter);
      filter.connect(nGain);
      nGain.connect(dest);
      noise.start(t0);
      noise.stop(t0 + 0.05);
    }
  };

  const playPocketDrop = (
    audioCtx: AudioContext,
    dest: AudioNode,
    trigger: Extract<SoundTrigger, { readonly kind: "pot" }>,
  ) => {
    const t0 = audioCtx.currentTime + trigger.delaySeconds;

    // Two-stage authentic pocket drop: leather throat knock -> descending ball-rail settle taps
    const taps: readonly { readonly offset: number; readonly f0: number; readonly f1: number; readonly amp: number; readonly dur: number }[] = [
      { offset: 0, f0: 245 + trigger.speedRatio * 60, f1: 125, amp: 0.46, dur: 0.045 },
      { offset: 0.072, f0: 185, f1: 105, amp: 0.3, dur: 0.05 },
      { offset: 0.148, f0: 150, f1: 88, amp: 0.2, dur: 0.055 },
    ];

    for (const tap of taps) {
      const start = t0 + tap.offset;
      const osc = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(tap.f0, start);
      osc.frequency.exponentialRampToValueAtTime(tap.f1, start + tap.dur);

      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(trigger.gain * tap.amp, start + 0.003);
      g.gain.exponentialRampToValueAtTime(0.0001, start + tap.dur);

      osc.connect(g);
      g.connect(dest);
      osc.start(start);
      osc.stop(start + tap.dur + 0.005);
    }

    // Soft pocket net/leather rustle
    if (noiseBuffer) {
      const noise = audioCtx.createBufferSource();
      noise.buffer = noiseBuffer;
      const filter = audioCtx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(520, t0);
      filter.Q.setValueAtTime(0.9, t0);

      const nGain = audioCtx.createGain();
      nGain.gain.setValueAtTime(0.0001, t0);
      nGain.gain.linearRampToValueAtTime(trigger.gain * 0.24, t0 + 0.01);
      nGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.14);

      noise.connect(filter);
      filter.connect(nGain);
      nGain.connect(dest);
      noise.start(t0);
      noise.stop(t0 + 0.15);
    }
  };

  return {
    unlock() {
      const audioCtx = ensureContext();
      if (audioCtx && audioCtx.state === "suspended") {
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
      if (muted || volume <= 0 || events.length === 0) {
        return;
      }
      const audioCtx = ctx;
      const dest = compressor;
      if (!audioCtx || !dest || audioCtx.state !== "running") {
        return;
      }

      // Pass masterVolume: 1 to planner because hardware masterGain already scales output smoothly
      const triggers = planSoundTriggers(events, { muted: false, masterVolume: 1 });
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
