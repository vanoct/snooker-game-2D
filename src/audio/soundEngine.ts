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

type SampleKey =
  | "cueSoft"
  | "cueHard"
  | "ballSoft"
  | "ballMid"
  | "ballHard"
  | "cushion"
  | "pocket";

const SAMPLE_FILES: Record<SampleKey, string> = {
  cueSoft: "audio/cue-strike-soft.wav",
  cueHard: "audio/cue-strike-hard.wav",
  ballSoft: "audio/ball-hit-soft.wav",
  ballMid: "audio/ball-hit-mid.wav",
  ballHard: "audio/ball-hit-hard.wav",
  cushion: "audio/cushion.wav",
  pocket: "audio/pocket.wav",
};

interface SamplePlaySpec {
  readonly key: SampleKey;
  readonly startTime: number;
  readonly gain: number;
  readonly playbackRate: number;
  readonly lowpassHz: number;
  readonly offsetSeconds?: number;
  readonly attackSeconds?: number;
  readonly reverbSend?: number;
}

function resolveAssetUrl(relativePath: string): string {
  const base =
    typeof import.meta !== "undefined" &&
    import.meta.env &&
    typeof import.meta.env.BASE_URL === "string"
      ? import.meta.env.BASE_URL
      : "/";
  const normalizedBase = base.endsWith("/") ? base : `${base}/`;
  return `${normalizedBase}${relativePath}`;
}

/**
 * Creates a short, warm, carpeted snooker-room impulse response (220ms) so dry
 * close-mic shots sit in a natural acoustic space instead of stopping dead.
 */
function createSnookerRoomIR(ctx: AudioContext): AudioBuffer {
  const durationSec = 0.22;
  const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  const rng = createSeededRng(0x5a73c911);

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < length; i++) {
      const t = i / length;
      // Exponential room decay with progressive air/carpet damping
      const env = Math.exp(-t * 5.6) * (1 - t);
      const white = rng() * 2 - 1;
      const dampAlpha = 0.24 * (1 - t * 0.65);
      lp += dampAlpha * (white - lp);
      data[i] = lp * env;
    }
  }
  return buffer;
}

export function createSnookerSoundEngine(initialVolume = 0.75): SnookerSoundEngine {
  let ctx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let compressor: DynamicsCompressorNode | null = null;
  let roomConvolver: ConvolverNode | null = null;
  let contextGeneration = 0;

  const rawBuffers = new Map<SampleKey, ArrayBuffer>();
  const decodedBuffers = new Map<SampleKey, AudioBuffer>();
  const decodingKeys = new Set<SampleKey>();
  let prefetchStarted = false;

  let muted = false;
  let volume = Math.min(1, Math.max(0, initialVolume));

  const syncMasterGain = () => {
    if (!ctx || !masterGain) {
      return;
    }
    const target = muted ? 0 : volume;
    masterGain.gain.setTargetAtTime(target, ctx.currentTime, 0.012);
  };

  const decodeLoadedSamples = (audioCtx: AudioContext, generation: number) => {
    for (const [key, raw] of rawBuffers.entries()) {
      if (decodedBuffers.has(key) || decodingKeys.has(key)) {
        continue;
      }
      decodingKeys.add(key);
      // Clone buffer because decodeAudioData detaches its input ArrayBuffer
      void audioCtx
        .decodeAudioData(raw.slice(0))
        .then((decoded) => {
          if (generation === contextGeneration && ctx === audioCtx) {
            decodedBuffers.set(key, decoded);
          }
        })
        .catch(() => {
          // Ignore individual decode failures cleanly so gameplay never throws
        })
        .finally(() => {
          if (generation === contextGeneration) {
            decodingKeys.delete(key);
          }
        });
    }
  };

  const startPrefetch = () => {
    if (prefetchStarted || typeof window === "undefined" || typeof fetch !== "function") {
      return;
    }
    prefetchStarted = true;
    const entries = Object.entries(SAMPLE_FILES) as [SampleKey, string][];
    for (const [key, file] of entries) {
      void fetch(resolveAssetUrl(file))
        .then((res) => (res.ok ? res.arrayBuffer() : null))
        .then((buf) => {
          if (!buf) {
            return;
          }
          rawBuffers.set(key, buf);
          if (ctx) {
            decodeLoadedSamples(ctx, contextGeneration);
          }
        })
        .catch(() => {
          // Graceful degradation when asset is unavailable
        });
    }
  };

  // Prefetch the small WAV clips immediately so they are already in RAM on first click
  startPrefetch();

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

      roomConvolver = ctx.createConvolver();
      roomConvolver.buffer = createSnookerRoomIR(ctx);
      roomConvolver.connect(compressor);

      compressor.connect(masterGain);
      masterGain.connect(ctx.destination);
      decodeLoadedSamples(ctx, contextGeneration);
    }

    return ctx;
  };

  const playSample = (audioCtx: AudioContext, dest: AudioNode, spec: SamplePlaySpec) => {
    const buffer = decodedBuffers.get(spec.key);
    if (!buffer) {
      return;
    }

    const source = audioCtx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.setValueAtTime(spec.playbackRate, spec.startTime);

    const filter = audioCtx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(spec.lowpassHz, spec.startTime);

    const gainNode = audioCtx.createGain();
    const targetGain = Math.max(0.001, spec.gain);
    if (spec.attackSeconds && spec.attackSeconds > 0) {
      gainNode.gain.setValueAtTime(0.0005, spec.startTime);
      gainNode.gain.linearRampToValueAtTime(targetGain, spec.startTime + spec.attackSeconds);
    } else {
      gainNode.gain.setValueAtTime(targetGain, spec.startTime);
    }

    source.connect(filter);
    filter.connect(gainNode);
    gainNode.connect(dest);

    const reverbAmount = spec.reverbSend ?? 0.12;
    if (roomConvolver && reverbAmount > 0.005) {
      const wetGain = audioCtx.createGain();
      wetGain.gain.setValueAtTime(reverbAmount, spec.startTime);
      gainNode.connect(wetGain);
      wetGain.connect(roomConvolver);
    }

    const safeOffset = Math.min(
      Math.max(0, spec.offsetSeconds ?? 0),
      Math.max(0, buffer.duration - 0.02),
    );
    source.start(spec.startTime, safeOffset);
  };

  const dispatchTrigger = (audioCtx: AudioContext, dest: AudioNode, trigger: SoundTrigger) => {
    const startTime = audioCtx.currentTime + trigger.delaySeconds;

    if (trigger.kind === "cue_strike") {
      const useHard = trigger.brightness >= 0.55;
      playSample(audioCtx, dest, {
        key: useHard ? "cueHard" : "cueSoft",
        startTime,
        gain: trigger.gain * 0.92,
        playbackRate: useHard
          ? 0.94 + trigger.brightness * 0.08
          : 0.92 + trigger.brightness * 0.12,
        lowpassHz: useHard
          ? 4800 + trigger.brightness * 10500
          : 2800 + trigger.brightness * 7500,
        reverbSend: 0.22,
      });
    } else if (trigger.kind === "ball_ball") {
      const b = trigger.brightness;
      const key: SampleKey = b < 0.42 ? "ballSoft" : b < 0.76 ? "ballMid" : "ballHard";
      const lowpassHz =
        key === "ballSoft"
          ? 2400 + b * 7500
          : key === "ballMid"
            ? 5000 + b * 9500
            : 10500 + b * 7500;

      playSample(audioCtx, dest, {
        key,
        startTime,
        gain: trigger.gain,
        playbackRate: trigger.pitchRatio,
        lowpassHz,
        reverbSend: 0.14,
      });
    } else if (trigger.kind === "cushion") {
      const isJaw = trigger.isJaw;
      // Keep cushion thuds noticeably softer (-10 dB) than crisp phenolic ball-ball clacks
      playSample(audioCtx, dest, {
        key: "cushion",
        startTime,
        gain: trigger.gain * (isJaw ? 0.38 : 0.31),
        playbackRate: isJaw
          ? 1.15 + trigger.brightness * 0.14
          : 0.93 + trigger.brightness * 0.1,
        lowpassHz: isJaw
          ? 1100 + trigger.brightness * 2200
          : 550 + trigger.brightness * 1250,
        reverbSend: 0.1,
      });
    } else if (trigger.kind === "pot") {
      const s = trigger.speedRatio;
      if (s < 0.32) {
        // Gentle roll-in pot: skip initial sharp back-wall crack, soft muffled leather-net drop
        playSample(audioCtx, dest, {
          key: "pocket",
          startTime,
          gain: trigger.gain * 0.85,
          playbackRate: 0.8 + s * 0.28,
          lowpassHz: 750 + s * 2200,
          offsetSeconds: 0.015,
          attackSeconds: 0.012,
          reverbSend: 0.12,
        });
      } else if (s < 0.62) {
        // Medium clean pot: natural balanced drop into leather pocket & cotton net
        const t = (s - 0.32) / 0.3;
        playSample(audioCtx, dest, {
          key: "pocket",
          startTime,
          gain: trigger.gain * 0.92,
          playbackRate: 0.94 + t * 0.1,
          lowpassHz: 3200 + t * 8800,
          reverbSend: 0.16,
        });
      } else {
        // Power pot / smash: crisp leather back-wall slam + energetic fast pocket drop + rail rattle
        const t = (s - 0.62) / 0.38;
        // 1. Sharp back-of-pocket leather/brass slap right at entry
        playSample(audioCtx, dest, {
          key: "ballHard",
          startTime,
          gain: trigger.gain * (0.45 + t * 0.35),
          playbackRate: 0.76 + t * 0.1,
          lowpassHz: 2400 + t * 2000,
          reverbSend: 0.18,
        });
        playSample(audioCtx, dest, {
          key: "cushion",
          startTime,
          gain: trigger.gain * (0.42 + t * 0.25),
          playbackRate: 1.38 + t * 0.16,
          lowpassHz: 3600 + t * 3200,
          reverbSend: 0.16,
        });
        // 2. Fast energetic pocket drop immediately following back-wall slam
        playSample(audioCtx, dest, {
          key: "pocket",
          startTime: startTime + 0.01,
          gain: trigger.gain * (0.95 + t * 0.12),
          playbackRate: 1.06 + t * 0.18,
          lowpassHz: 15000,
          reverbSend: 0.22,
        });
        // 3. Subtle secondary pocket-rail settle rattle on heavy smashes
        if (s >= 0.76) {
          playSample(audioCtx, dest, {
            key: "cushion",
            startTime: startTime + 0.095,
            gain: trigger.gain * (0.18 + t * 0.12),
            playbackRate: 1.24 + t * 0.12,
            lowpassHz: 2000,
            reverbSend: 0.14,
          });
        }
      }
    }
  };

  return {
    unlock() {
      startPrefetch();
      const audioCtx = ensureContext();
      if (audioCtx && audioCtx.state !== "running") {
        void audioCtx.resume();
      }
      if (audioCtx && rawBuffers.size > decodedBuffers.size) {
        decodeLoadedSamples(audioCtx, contextGeneration);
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
        dispatchTrigger(audioCtx, dest, trigger);
      }
    },
    dispose() {
      contextGeneration++;
      decodedBuffers.clear();
      decodingKeys.clear();
      if (ctx) {
        void ctx.close();
        ctx = null;
        masterGain = null;
        compressor = null;
        roomConvolver = null;
      }
    },
  };
}
