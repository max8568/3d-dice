import { describe, expect, it } from 'vitest';
import { angleBetween, maxOverlap, normalize, random, scale } from './geometry';
import { FRAME, MAX_OVERLAP, randomAxis, worldWith } from './helpers';

describe('9 顆連續快速轉動', () => {
  // 每組亂數種子各模擬 15 秒，合計 60 秒
  it.concurrent.each([11, 22, 33, 44])('種子 %i：不重疊，中心不動', async (seed) => {
    const rng = random(seed);
    const world = await worldWith(9);
    const centers = world.dice().map((d) => d.center);
    let worst = 0;
    let turned = 0;
    let previous = world.dice();
    for (let t = 0; t < 15; ) {
      const seconds = 0.2 + rng() * 0.8;
      const axis = randomAxis(rng);
      world.grab(1 + Math.floor(rng() * 9));
      for (let s = 0; s < seconds; s += FRAME) {
        world.drag(scale(normalize(axis), rng() * 40 * FRAME));
        for (let k = 0; k < 4; k++) {
          world.step(FRAME / 4);
          const dice = world.dice();
          worst = Math.max(worst, maxOverlap(dice));
          turned += dice.reduce((sum, d, i) => sum + angleBetween(previous[i].quaternion, d.quaternion), 0);
          previous = dice;
        }
      }
      world.release();
      t += seconds;
    }
    console.log(`種子 ${seed}：最大重疊 ${worst.toFixed(5)}，總轉動 ${turned.toFixed(0)} 弧度`);
    expect(worst).toBeLessThanOrEqual(MAX_OVERLAP);
    expect(turned).toBeGreaterThan(50); // 骰子真的有在轉，不是互相鎖死
    expect(world.dice().map((d) => d.center)).toEqual(centers);
  }, 60_000);
});

describe('9 顆交替移動和轉動', () => {
  it.each([51, 52, 53])('種子 %i：不重疊，只有按住的那顆會移動', async (seed) => {
    const rng = random(seed);
    const world = await worldWith(9);
    let worst = 0;
    let distance = 0;
    for (let n = 0; n < 40; n++) {
      const id = 1 + Math.floor(rng() * 9);
      const others = () => world.dice().filter((d) => d.id !== id).map((d) => d.center);
      const before = others();
      const start = world.dice()[id - 1].center;
      const moving = rng() < 0.6;
      const axis = [undefined, 0, 1, 2][Math.floor(rng() * 4)];
      const turn = randomAxis(rng);
      world.grab(id);
      world.lockAxis(axis);
      world.setMoving(moving);
      if (moving) world.moveTo([(rng() - 0.5) * 5, (rng() - 0.5) * 2, (rng() - 0.5) * 5]);
      for (let t = 0; t < 0.4; t += FRAME) {
        if (!moving) world.drag(scale(normalize(turn), 20 * FRAME));
        for (let k = 0; k < 4; k++) {
          world.step(FRAME / 4);
          worst = Math.max(worst, maxOverlap(world.dice()));
        }
      }
      world.release();
      expect(others()).toEqual(before);
      distance += Math.hypot(...world.dice()[id - 1].center.map((x, i) => x - start[i]));
    }
    expect(worst).toBeLessThanOrEqual(MAX_OVERLAP);
    expect(distance).toBeGreaterThan(3); // 真的有移動；9 顆擠在一起，多數移動會被擋住
  }, 60_000);
});
