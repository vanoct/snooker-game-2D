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

export function createSnookerSoundEngine(initialVolume = 0.75): SnookerSoundEngine {
  let ctx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let compressor: DynamicsCompressorNode | null = null;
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
    gainNode.gain.setValueAtTime(Math.max(0.001, spec.gain), spec.startTime);

    source.connect(filter);
    filter.connect(gainNode);
    gainNode.connect(dest);
    source.start(spec.startTime);
  };

  const dispatchTrigger = (audioCtx: AudioContext, dest: AudioNode, trigger: SoundTrigger) => {
    const startTime = audioCtx.currentTime + trigger.delaySeconds;

    if (trigger.kind === "cue_strike") {
      const useHard = trigger.brightness >= 0.55;
      playSample(audioCtx, dest, {
        key: useHard ? "cueHard" : "cueSoft",
        startTime,
        gain: trigger.gain * 0.95,
        playbackRate: useHard
          ? 0.95 + trigger.brightness * 0.1
          : 0.94 + trigger.brightness * 0.14,
        lowpassHz: useHard
          ? 5200 + trigger.brightness * 11000
          : 3000 + trigger.brightness * 8000,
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
      });
    } else if (trigger.kind === "cushion") {
      const isJaw = trigger.isJaw;
      playSample(audioCtx, dest, {
        key: "cushion",
        startTime,
        gain: trigger.gain * (isJaw ? 0.92 : 1.0),
        playbackRate: isJaw
          ? 1.18 + trigger.brightness * 0.14
          : 0.94 + trigger.brightness * 0.12,
        lowpassHz: isJaw
          ? 1800 + trigger.brightness * 4200
          : 950 + trigger.brightness * 2800,
      });
    } else if (trigger.kind === "pot") {
      playSample(audioCtx, dest, {
        key: "pocket",
        startTime,
        gain: trigger.gain * 0.96,
        playbackRate: 0.95 + trigger.speedRatio * 0.14,
        lowpassHz: 14000,
      });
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
      }
    },
  };
}
