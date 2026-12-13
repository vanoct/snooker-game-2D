import type { PhysicsEvent } from "../core/types";

export interface SoundPlannerOptions {
  readonly muted?: boolean;
  readonly masterVolume?: number;
}

export type SoundTrigger =
  | {
      readonly kind: "cue_strike";
      readonly gain: number;
      readonly brightness: number;
      readonly delaySeconds: number;
    }
  | {
      readonly kind: "ball_ball";
      readonly gain: number;
      readonly brightness: number;
      readonly pitchRatio: number;
      readonly delaySeconds: number;
    }
  | {
      readonly kind: "cushion";
      readonly gain: number;
      readonly brightness: number;
      readonly isJaw: boolean;
      readonly delaySeconds: number;
    }
  | {
      readonly kind: "pot";
      readonly gain: number;
      readonly speedRatio: number;
      readonly delaySeconds: number;
    };

const MAX_BALL_CLACKS_PER_FRAME = 6;
const MAX_CUSHION_THUDS_PER_FRAME = 3;
const MIN_AUDIBLE_IMPULSE = 0.008;
const BALL_CLACK_STAGGER_SECONDS = 0.0028;
const CUSHION_THUD_STAGGER_SECONDS = 0.0035;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function deterministicPitchRatio(seedA: number, seedB: number): number {
  const hash = ((seedA * 31 + seedB * 17) % 13) - 6; // [-6, +6]
  return 1 + hash * 0.0065; // roughly [0.961, 1.039]
}

export function planSoundTriggers(
  events: readonly PhysicsEvent[],
  options: SoundPlannerOptions = {},
): SoundTrigger[] {
  const muted = options.muted ?? false;
  const masterVolume = clamp01(options.masterVolume ?? 1);
  if (muted || masterVolume <= 0 || events.length === 0) {
    return [];
  }

  const triggers: SoundTrigger[] = [];
  const ballCollisions: Extract<PhysicsEvent, { readonly kind: "ball_ball" }>[] = [];
  const cushionHits: Extract<PhysicsEvent, { readonly kind: "cushion" }>[] = [];

  for (const event of events) {
    if (event.kind === "cue_strike") {
      const speedNorm = clamp01(event.speed / 6.2);
      const gain = clamp01((0.16 + Math.pow(speedNorm, 0.72) * 0.78) * masterVolume);
      triggers.push({
        kind: "cue_strike",
        gain,
        brightness: 0.25 + speedNorm * 0.75,
        delaySeconds: 0,
      });
    } else if (event.kind === "ball_ball") {
      if (event.impulse >= MIN_AUDIBLE_IMPULSE) {
        ballCollisions.push(event);
      }
    } else if (event.kind === "cushion") {
      if (event.impulse >= MIN_AUDIBLE_IMPULSE) {
        cushionHits.push(event);
      }
    } else if (event.kind === "pot") {
      const speedRatio = clamp01(event.speed / 4.0);
      const gain = clamp01((0.35 + speedRatio * 0.55) * masterVolume);
      triggers.push({
        kind: "pot",
        gain,
        speedRatio,
        delaySeconds: 0,
      });
    }
  }

  // Keep loudest collisions first, cap polyphony, and apply tiny stagger so 15-red breaks cascade cleanly
  ballCollisions.sort((a, b) => b.impulse - a.impulse);
  const selectedBalls = ballCollisions.slice(0, MAX_BALL_CLACKS_PER_FRAME);
  const polyAttenuation =
    selectedBalls.length > 2 ? 1 / Math.sqrt(selectedBalls.length * 0.55) : 1;

  selectedBalls.forEach((ev, index) => {
    const norm = clamp01(ev.impulse / 0.72);
    const gain = clamp01((0.08 + Math.pow(norm, 0.65) * 0.88) * polyAttenuation * masterVolume);
    triggers.push({
      kind: "ball_ball",
      gain,
      brightness: clamp01(0.2 + Math.pow(norm, 0.6) * 0.8),
      pitchRatio: deterministicPitchRatio(ev.ballIdA, ev.ballIdB),
      delaySeconds: index * BALL_CLACK_STAGGER_SECONDS,
    });
  });

  cushionHits.sort((a, b) => b.impulse - a.impulse);
  const selectedCushions = cushionHits.slice(0, MAX_CUSHION_THUDS_PER_FRAME);
  selectedCushions.forEach((ev, index) => {
    const norm = clamp01(ev.impulse / 0.85);
    const gain = clamp01((0.1 + Math.pow(norm, 0.68) * 0.82) * masterVolume);
    triggers.push({
      kind: "cushion",
      gain,
      brightness: clamp01(0.2 + norm * 0.8),
      isJaw: ev.isJaw,
      delaySeconds: index * CUSHION_THUD_STAGGER_SECONDS,
    });
  });

  return triggers;
}
