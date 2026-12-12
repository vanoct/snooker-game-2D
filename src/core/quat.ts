import type { Quat } from "./types";

export const IDENTITY_QUAT: Quat = Object.freeze({ w: 1, x: 0, y: 0, z: 0 });

export function normalizeQuat(q: Quat): Quat {
  const len = Math.hypot(q.w, q.x, q.y, q.z);
  if (len <= 1e-12) {
    return IDENTITY_QUAT;
  }
  return {
    w: q.w / len,
    x: q.x / len,
    y: q.y / len,
    z: q.z / len,
  };
}

export function multiplyQuat(a: Quat, b: Quat): Quat {
  return {
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  };
}

export function integrateQuat(
  quat: Quat,
  omegaX: number,
  omegaY: number,
  omegaZ: number,
  dt: number,
): Quat {
  if (dt <= 0) {
    return quat;
  }
  const omegaMag = Math.hypot(omegaX, omegaY, omegaZ);
  const angle = omegaMag * dt;
  if (angle <= 1e-12) {
    return quat;
  }

  const halfAngle = angle * 0.5;
  const sinHalfOverMag = Math.sin(halfAngle) / omegaMag;
  const delta: Quat = {
    w: Math.cos(halfAngle),
    x: omegaX * sinHalfOverMag,
    y: omegaY * sinHalfOverMag,
    z: omegaZ * sinHalfOverMag,
  };
  return normalizeQuat(multiplyQuat(delta, quat));
}

export function rotateVectorByQuat(
  q: Quat,
  vx: number,
  vy: number,
  vz: number,
): { readonly x: number; readonly y: number; readonly z: number } {
  // v' = v + 2 * q_vec x (q_vec x v + q.w * v)
  const tx = 2 * (q.y * vz - q.z * vy);
  const ty = 2 * (q.z * vx - q.x * vz);
  const tz = 2 * (q.x * vy - q.y * vx);

  return {
    x: vx + q.w * tx + (q.y * tz - q.z * ty),
    y: vy + q.w * ty + (q.z * tx - q.x * tz),
    z: vz + q.w * tz + (q.x * ty - q.y * tx),
  };
}
