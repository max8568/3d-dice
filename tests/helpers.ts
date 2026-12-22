import type { Vec3 } from '../src/layout';
import { DiceWorld } from '../src/physics';
import { normalize, scale } from './geometry';

export const FRAME = 1 / 60;
export const MAX_OVERLAP = 0.01;

export async function worldWith(count: number) {
  const world = await DiceWorld.create();
  for (let i = 0; i < count; i++) world.add();
  return world;
}

export const randomAxis = (rng: () => number): Vec3 => [rng() - 0.5, rng() - 0.5, rng() - 0.5];

/** 以每秒 speed 弧度拖曳 seconds 秒，每一格都呼叫 check。結束時仍按住。 */
export function spin(world: DiceWorld, id: number, axis: Vec3, speed: number, seconds: number, check = () => {}) {
  world.grab(id);
  for (let t = 0; t < seconds; t += FRAME) {
    world.drag(scale(normalize(axis), speed * FRAME));
    world.step(FRAME);
    check();
  }
}
