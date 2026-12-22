// 測試專用的幾何計算，刻意不使用 Rapier 和 Three.js，才能獨立驗證它們的結果。
import spec from '../src/die-spec.json';
import type { Quat, Vec3 } from '../src/layout';

export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const normalize = (a: Vec3) => scale(a, 1 / Math.hypot(...a));

export function rotate([x, y, z, w]: Quat, v: Vec3): Vec3 {
  const q: Vec3 = [x, y, z];
  const t = scale(cross(q, v), 2);
  return add(add(v, scale(t, w)), cross(q, t));
}

const conjugate = ([x, y, z, w]: Quat): Quat => [-x, -y, -z, w];

/** 兩個角度相差幾度（弧度）。 */
export function angleBetween(a: Quat, b: Quat) {
  const [x, y, z, w] = b;
  const u: Vec3 = [a[0], a[1], a[2]];
  const v: Vec3 = [-x, -y, -z];
  const vector = add(add(scale(u, w), scale(v, a[3])), cross(u, v));
  // 用 atan2 而不是 acos，角度很小時才準
  return 2 * Math.atan2(Math.hypot(...vector), Math.abs(a[3] * w - dot(u, v)));
}

type Placed = { center: Vec3; quaternion: Quat };

const CORE = spec.edge / 2 - spec.cornerRadius;
const SIGNS = [-1, 1];
const CORNERS = SIGNS.flatMap((x) => SIGNS.flatMap((y) => SIGNS.map((z): Vec3 => [x, y, z])));
const EDGES = CORNERS.flatMap((a, i) =>
  CORNERS.slice(i + 1).flatMap((b, j) =>
    a.filter((v, k) => v !== b[k]).length === 1 ? [[i, i + 1 + j]] : [],
  ),
);

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

function segmentDistance(p1: Vec3, q1: Vec3, p2: Vec3, q2: Vec3) {
  const d1 = sub(q1, p1);
  const d2 = sub(q2, p2);
  const r = sub(p1, p2);
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const b = dot(d1, d2);
  const c = dot(d1, r);
  const f = dot(d2, r);
  const denominator = a * e - b * b;
  let s = denominator > 1e-12 ? clamp((b * f - c * e) / denominator, 0, 1) : 0;
  const t = clamp((b * s + f) / e, 0, 1);
  s = clamp((b * t - c) / a, 0, 1);
  return Math.hypot(...sub(add(p1, scale(d1, s)), add(p2, scale(d2, t))));
}

/**
 * 兩顆骰子重疊多深；沒有重疊時是 0。
 * 圓角方塊等於「小一號的方塊往外加一層圓角半徑」，所以小方塊的距離
 * 比兩倍半徑少多少，就是重疊多深。
 */
export function overlap(a: Placed, b: Placed) {
  if (Math.hypot(...sub(a.center, b.center)) > 1.7) return 0;
  const corners = (d: Placed) =>
    CORNERS.map((c) => add(d.center, rotate(d.quaternion, scale(c, CORE))));
  const ca = corners(a);
  const cb = corners(b);
  // 沿著某一面的方向，兩個小方塊已經隔開兩倍半徑，就一定沒有重疊，不用細算
  for (const { quaternion } of [a, b]) {
    for (const axis of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]) {
      const n = rotate(quaternion, axis);
      const [pa, pb] = [ca, cb].map((points) => points.map((p) => dot(p, n)));
      const gap = Math.max(Math.min(...pb) - Math.max(...pa), Math.min(...pa) - Math.max(...pb));
      if (gap >= 2 * spec.cornerRadius) return 0;
    }
  }
  let distance = Infinity;
  for (const [points, box] of [[ca, b], [cb, a]] as const) {
    for (const p of points) {
      const local = rotate(conjugate(box.quaternion), sub(p, box.center));
      distance = Math.min(distance, Math.hypot(...local.map((x) => Math.max(0, Math.abs(x) - CORE))));
    }
  }
  for (const [i, j] of EDGES) {
    for (const [k, l] of EDGES) {
      distance = Math.min(distance, segmentDistance(ca[i], ca[j], cb[k], cb[l]));
    }
  }
  return Math.max(0, 2 * spec.cornerRadius - distance);
}

export function maxOverlap(dice: Placed[]) {
  let worst = 0;
  dice.forEach((a, i) => dice.slice(i + 1).forEach((b) => (worst = Math.max(worst, overlap(a, b)))));
  return worst;
}

export function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
