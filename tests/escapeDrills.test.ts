import { describe, expect, it } from "vitest";
import { ESCAPE_DRILLS } from "../src/core/escapeDrills";
import { createPracticeSession } from "../src/core/practiceSession";
import { RACK_PRESET_LABELS_ZH } from "../src/core/rack";
import { isSnookeredOnBallOn } from "../src/core/rules";
import type { BallOn, ColorBallKind, RackPresetId } from "../src/core/types";

describe("Escape drill presets", () => {
  function verifyEscape(
    preset: RackPresetId,
    blocker: ColorBallKind,
    angleDegrees: number,
    power: number,
    cushions: readonly { nx: number; ny: number }[],
    options?: {
      readonly expectedBallOn?: BallOn;
      readonly expectedFirstHitKind?: "red" | ColorBallKind;
    },
  ) {
    const expectedBallOn: BallOn = options?.expectedBallOn ?? { kind: "red" };
    const expectedFirstHitKind = options?.expectedFirstHitKind ?? "red";
    const session = createPracticeSession({ seed: 2026, mode: "rule-break" });
    const start = session.loadPreset(preset);
    const cue = start.balls.find((ball) => ball.kind === "cue")!;
    expect(start.phase).toBe("AIMING");
    expect(start.cuePlacementArea).toBeNull();
    expect(cue.potted).toBe(false);
    expect(session.placeCueBall(1.2, 1.3)).toBe(false);
    expect(session.placeBall(0, 1.2, 1.3)).toBe(false);
    expect(start.rules.ballOn).toEqual(expectedBallOn);
    expect(isSnookeredOnBallOn(start.balls, start.rules.ballOn, start.table)).toBe(true);
    const targetBalls = start.balls.filter((ball) => ball.kind === expectedFirstHitKind && !ball.potted);
    expect(targetBalls.length).toBeGreaterThan(0);
    for (const targetBall of targetBalls) {
      const centerAngle = Math.atan2(targetBall.y - cue.y, targetBall.x - cue.x);
      const halfAngle = Math.asin(
        2 * start.table.ballRadius / Math.hypot(targetBall.x - cue.x, targetBall.y - cue.y),
      );
      // Check the center and both nearly tangent shots, then the directions between them.
      for (const fraction of [-0.999, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 0.999]) {
        expect(session.computeAimPreview(centerAngle + fraction * halfAngle)?.hit)
          .toMatchObject({ kind: "ball", ballKind: blocker });
      }
    }

    session.strike({ angleRad: angleDegrees * Math.PI / 180, power });
    const end = session.runUntilSettled();
    expect(end.phase).toBe("AIMING");
    expect(end.rules.lastOutcome).toMatchObject({ firstBallHitKind: expectedFirstHitKind, isFoul: false });
    const firstContact = end.shotEvents.findIndex((event) => event.kind === "ball_ball"
      && (event.ballIdA === 0 || event.ballIdB === 0));
    expect(firstContact).toBeGreaterThan(0);
    expect(end.shotEvents.slice(0, firstContact).filter((event) => event.kind === "cushion" && event.ballId === 0))
      .toMatchObject(cushions.map((cushion) => ({ ...cushion, isJaw: false })));
    const reset = session.resetRack();
    expect(reset.activePreset).toBe(preset);
    expect(reset.balls).toEqual(start.balls);
    expect(reset.phase).toBe("AIMING");
    expect(reset.cuePlacementArea).toBeNull();
    expect(reset.rules.lastOutcome).toBeNull();
    return { session, start, end };
  }

  it("loads a two-cushion escape blocked by black and enables a legal top-right escape", () => {
    verifyEscape("escape-two-cushions", "black", -50, 0.65, [{ nx: 0, ny: 1 }, { nx: -1, ny: 0 }]);
  });

  it("allows a thin contact with a red close to the long cushion", () => {
    const { start, end } = verifyEscape("escape-cushion-thin", "blue", -10.7, 0.4, [{ nx: 0, ny: 1 }]);
    const red = start.balls.find((ball) => ball.kind === "red" && !ball.potted)!;
    const radius = start.table.ballRadius;
    expect(red.y - radius).toBeLessThan(radius);

    // Recover the cue centre at both contacts from the recorded cushion point
    // and the midpoint of the ball-ball contact. Require a cut greater than 60°.
    const cushion = end.shotEvents.find((event) => event.kind === "cushion")!;
    const contact = end.shotEvents.find((event) => event.kind === "ball_ball")!;
    const cueAtCushion = { x: cushion.x + cushion.nx * radius, y: cushion.y + cushion.ny * radius };
    const cueAtRed = { x: 2 * contact.x - red.x, y: 2 * contact.y - red.y };
    const incoming = { x: cueAtRed.x - cueAtCushion.x, y: cueAtRed.y - cueAtCushion.y };
    const normal = { x: red.x - cueAtRed.x, y: red.y - cueAtRed.y };
    const cutCosine = (incoming.x * normal.x + incoming.y * normal.y)
      / (Math.hypot(incoming.x, incoming.y) * Math.hypot(normal.x, normal.y));
    expect(cutCosine).toBeGreaterThan(0);
    expect(cutCosine).toBeLessThan(0.5);
  });

  it("keeps the original brown-blue layout and allows escape off either long cushion", () => {
    const { start } = verifyEscape("snooker-escape", "brown", -47, 0.6, [{ nx: 0, ny: 1 }]);
    expect(start.balls.find((ball) => ball.kind === "cue")).toMatchObject({
      x: start.table.baulkLineX - 0.20, y: start.table.height / 2,
    });
    expect(start.balls.find((ball) => ball.kind === "red" && !ball.potted)).toMatchObject({
      x: 2.42, y: start.table.height / 2,
    });
    verifyEscape("snooker-escape", "brown", 47, 0.6, [{ nx: 0, ny: -1 }]);
  });

  it("allows a three-cushion escape around pink", () => {
    verifyEscape("escape-three-cushions", "pink", 129, 0.7, [
      { nx: 0, ny: -1 }, { nx: 1, ny: 0 }, { nx: 0, ny: 1 },
    ]);
  });

  it.each([
    ["escape-baulk-yellow", "yellow", 45.5, 0.5, [{ nx: 0, ny: -1 }]],
    ["escape-baulk-green", "green", -161, 0.5, [{ nx: 1, ny: 0 }, { nx: 0, ny: 1 }]],
  ] as const)("allows an escape from inside the D-zone in %s", (preset, blocker, angle, power, cushions) => {
    const { start } = verifyEscape(preset, blocker, angle, power, cushions);
    const cue = start.balls.find((ball) => ball.kind === "cue")!;
    expect(cue.x).toBeLessThanOrEqual(start.table.baulkLineX);
    expect(Math.hypot(cue.x - start.table.baulkLineX, cue.y - start.table.height / 2))
      .toBeLessThan(start.table.dZoneRadius);
  });

  it.each([
    ["escape-black-top-cushion", "black", 30, 0.4, [{ nx: -1, ny: 0 }]],
    ["escape-baulk-return", "brown", 169, 0.4, [{ nx: 1, ny: 0 }]],
    ["escape-z-two-cushions", "blue", -64, 0.6, [{ nx: 0, ny: 1 }, { nx: 0, ny: -1 }]],
    ["escape-middle-jaw-around", "blue", 136.5, 0.65, [{ nx: 0, ny: -1 }, { nx: 1, ny: 0 }]],
    ["escape-pack-cushion-thin", "pink", 60.5, 0.65, [{ nx: 0, ny: -1 }, { nx: -1, ny: 0 }]],
  ] as const)("allows a legal classic escape in %s", (preset, blocker, angle, power, cushions) => {
    verifyEscape(preset, blocker, angle, power, cushions);
  });

  it("allows a colour-clearance escape targeting yellow when no reds remain", () => {
    const { start } = verifyEscape(
      "escape-colors-yellow",
      "blue",
      126,
      0.45,
      [{ nx: 0, ny: -1 }],
      { expectedBallOn: { kind: "color", color: "yellow" }, expectedFirstHitKind: "yellow" },
    );
    expect(start.rules.ballOn).toEqual({ kind: "color", color: "yellow" });
    expect(start.rules.redsRemaining).toBe(0);
    expect(start.rules.remainingPoints).toBe(27);
  });

  it("re-enters D-zone placement after scratching in an escape drill and restores fixed cue on reset or preset reload", () => {
    const session = createPracticeSession({ seed: 2026, mode: "rule-break" });
    const start = session.loadPreset("snooker-escape");
    expect(start.phase).toBe("AIMING");
    expect(start.cuePlacementArea).toBeNull();

    session.strike({ angleRad: -164 * Math.PI / 180, power: 0.6 });
    const foul = session.runUntilSettled();
    expect(foul.phase).toBe("FOUL_DECISION");
    expect(foul.balls.find((ball) => ball.kind === "cue")?.potted).toBe(true);
    expect(session.resolveFoulDecision("continue")).toBe(true);

    const placing = session.getSnapshot();
    expect(placing.phase).toBe("PLACING_CUE_BALL");
    expect(placing.cuePlacementArea).toBe("d-zone");
    const clampedPreview = session.previewCueBallPlacement(2.5, 0.72);
    expect(clampedPreview.x).toBeLessThanOrEqual(placing.table.baulkLineX + 1e-9);
    expect(Math.hypot(clampedPreview.x - placing.table.baulkLineX, clampedPreview.y - placing.table.height / 2))
      .toBeLessThanOrEqual(placing.table.dZoneRadius + 1e-9);
    expect(clampedPreview.isValid).toBe(true);
    expect(session.placeCueBall(clampedPreview.x, clampedPreview.y)).toBe(true);
    expect(session.getSnapshot().phase).toBe("AIMING");
    expect(session.getSnapshot().cuePlacementArea).toBeNull();

    const reset = session.resetRack();
    expect(reset.phase).toBe("AIMING");
    expect(reset.cuePlacementArea).toBeNull();
    expect(reset.balls).toEqual(start.balls);

    session.strike({ angleRad: -164 * Math.PI / 180, power: 0.6 });
    expect(session.runUntilSettled().phase).toBe("FOUL_DECISION");
    expect(session.resolveFoulDecision("continue")).toBe(true);
    expect(session.getSnapshot().cuePlacementArea).toBe("d-zone");

    const reloadedSame = session.loadPreset("snooker-escape");
    expect(reloadedSame.phase).toBe("AIMING");
    expect(reloadedSame.cuePlacementArea).toBeNull();
    expect(reloadedSame.balls).toEqual(start.balls);

    session.strike({ angleRad: -164 * Math.PI / 180, power: 0.6 });
    expect(session.runUntilSettled().phase).toBe("FOUL_DECISION");
    expect(session.resolveFoulDecision("continue")).toBe(true);
    expect(session.getSnapshot().cuePlacementArea).toBe("d-zone");

    const reloaded = session.loadPreset("escape-black-top-cushion");
    expect(reloaded.phase).toBe("AIMING");
    expect(reloaded.cuePlacementArea).toBeNull();
    expect(reloaded.balls.find((ball) => ball.kind === "cue")?.potted).toBe(false);
  });

  it("offers twelve distinct legal layouts with fixed cue in rule-break mode and draggable balls in free-table mode", () => {
    expect(ESCAPE_DRILLS).toHaveLength(12);
    expect(ESCAPE_DRILLS[0].id).toBe("snooker-escape");
    expect(RACK_PRESET_LABELS_ZH["snooker-escape"]).toBe("解球/自由球");

    const ruleSession = createPracticeSession({ seed: 2026, mode: "rule-break" });
    const freeSession = createPracticeSession({ seed: 2026, mode: "free-table" });
    const layouts = new Set<string>();
    const ids = new Set<string>();
    for (const drill of ESCAPE_DRILLS) {
      ids.add(drill.id);
      expect(drill.label.trim()).not.toBe("");
      expect(drill.hint.trim()).not.toBe("");
      if (drill.id !== "snooker-escape") {
        expect(RACK_PRESET_LABELS_ZH[drill.id]).toBe(drill.label);
      }

      const ruleStart = ruleSession.loadPreset(drill.id);
      expect(ruleStart.activePreset).toBe(drill.id);
      expect(ruleStart.phase).toBe("AIMING");
      expect(ruleStart.cuePlacementArea).toBeNull();
      expect(ruleStart.balls).toHaveLength(22);
      const ruleBalls = ruleStart.balls.filter((ball) => !ball.potted);
      expect(ruleBalls.filter((ball) => ball.kind !== "red" && ball.kind !== "cue")).toHaveLength(6);
      if (drill.id === "escape-colors-yellow") {
        expect(ruleStart.rules.redsRemaining).toBe(0);
        expect(ruleStart.rules.ballOn).toEqual({ kind: "color", color: "yellow" });
        expect(ruleStart.rules.remainingPoints).toBe(27);
      } else {
        expect(ruleBalls.some((ball) => ball.kind === "red")).toBe(true);
      }
      expect(isSnookeredOnBallOn(ruleStart.balls, ruleStart.rules.ballOn, ruleStart.table)).toBe(true);
      expect(ruleSession.placeCueBall(1.2, 1.3)).toBe(false);
      expect(ruleSession.placeBall(0, 1.2, 1.3)).toBe(false);
      const ruleReset = ruleSession.resetRack();
      expect(ruleReset.phase).toBe("AIMING");
      expect(ruleReset.cuePlacementArea).toBeNull();
      expect(ruleReset.balls).toEqual(ruleStart.balls);

      const freeStart = freeSession.loadPreset(drill.id);
      expect(freeStart.activePreset).toBe(drill.id);
      expect(freeStart.phase).toBe("AIMING");
      expect(freeStart.balls).toEqual(ruleStart.balls);
      const freeBalls = freeStart.balls.filter((ball) => !ball.potted);
      for (const ball of freeBalls) {
        expect(freeSession.previewBallPlacement(ball.id, ball.x, ball.y)).toMatchObject({
          x: ball.x, y: ball.y, isValid: true,
        });
      }
      layouts.add(JSON.stringify(freeBalls.map(({ id, x, y }) => ({ id, x, y }))));
      expect(freeSession.placeBall(0, 1.2, 1.3)).toBe(true);
      expect(freeSession.resetRack().balls).toEqual(freeStart.balls);
    }
    expect(layouts.size).toBe(12);
    expect(ids.size).toBe(12);
  });
});
