import { describe, expect, it } from 'vitest';
import spec from '../src/die-spec.json';
import type { Quat, Vec3 } from '../src/layout';
import { describeDice, type View } from '../src/state';
import { add, cross, normalize, random, rotate, scale, sub } from './geometry';
import { FRAME, randomAxis, spin, worldWith } from './helpers';

const view: View = { width: 1024, height: 860, position: [4.4, 3.3, 5.5], target: [0, 0, 0], fov: 40 };
const PIXELS = 6;

const CORE = spec.edge / 2 - spec.cornerRadius;

/** 從鏡頭看出去的射線，多遠會碰到這顆圓角骰子；沒碰到是 Infinity。 */
function hitDistance(origin: Vec3, direction: Vec3, center: Vec3, [x, y, z, w]: Quat) {
  const o = rotate([-x, -y, -z, w], sub(origin, center));
  const d = rotate([-x, -y, -z, w], direction);
  // 每次前進「到骰子表面的最短距離」，不會穿過表面
  for (let t = Math.hypot(...o) - 0.9; t < Math.hypot(...o) + 0.9; ) {
    const gap = Math.hypot(...o.map((v, i) => Math.max(0, Math.abs(v + d[i] * t) - CORE))) - spec.cornerRadius;
    if (gap < 1e-3) return t;
    t += gap;
  }
  return Infinity;
}

describe('drawOrder', () => {
  it.each([77, 78])('骰子移到彼此旁邊時，後畫的在前面（種子 %i）', async (seed) => {
    const rng = random(seed);
    const forward = normalize(sub(view.target, view.position));
    const right = normalize(cross(forward, [0, 1, 0]));
    const up = cross(right, forward);
    const k = Math.tan((view.fov * Math.PI) / 360) / (view.height / 2);
    const wrong: number[] = [];
    let compared = 0;

    for (let n = 0; n < 45; n++) {
      const count = 2 + Math.floor(rng() * 5);
      const world = await worldWith(count);
      for (let id = 1; id <= count; id++) {
        spin(world, id, randomAxis(rng), 6, rng() * 0.4);
        if (rng() < 0.3) world.lockAxis(1);
        world.setMoving(true);
        world.moveTo([(rng() - 0.5) * 2.4, (rng() - 0.5) * 2, (rng() - 0.5) * 2.4]);
        for (let t = 0; t < 25; t++) world.step(FRAME);
        world.release();
      }
      const dice = world.dice();
      const { drawOrder, dice: described } = describeDice(dice, view);
      expect([...drawOrder].sort()).toEqual(dice.map((d) => d.id).sort());

      const boxes = described.map((d) => {
        const corners = d.visibleFaces.flatMap((f) => f.corners);
        const [xs, ys] = [0, 1].map((i) => corners.map((c) => c[i]));
        return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      });

      let area = 0;
      for (let y = 0; y < view.height; y += PIXELS) {
        for (let x = 0; x < view.width; x += PIXELS) {
          const nearby = dice.filter((_, i) => {
            const [left, rightEdge, top, bottom] = boxes[i];
            return x > left && x < rightEdge && y > top && y < bottom;
          });
          if (nearby.length < 2) continue;
          const direction = normalize(add(forward, add(
            scale(right, (x - view.width / 2) * k), scale(up, (view.height / 2 - y) * k))));
          const hits = new Map<number, number>();
          for (const d of nearby) {
            const distance = hitDistance(view.position, direction, d.center, d.quaternion);
            if (distance < Infinity) hits.set(d.id, distance);
          }
          if (hits.size < 2) continue;
          compared++;
          const drawnLast = drawOrder.filter((id) => hits.has(id)).at(-1)!;
          if (hits.get(drawnLast)! - Math.min(...hits.values()) > 0.02) area += PIXELS ** 2;
        }
      }
      if (area) wrong.push(area);
    }
    expect(compared).toBeGreaterThan(3000);
    // 角碰角時，角尖可能差一小塊，不超過約 14×14 像素
    expect(Math.max(0, ...wrong)).toBeLessThanOrEqual(200);
  }, 60_000);
});
