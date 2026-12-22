import { describe, expect, it } from 'vitest';
import { slotPosition, type Vec3 } from '../src/layout';
import { DiceWorld } from '../src/physics';
import { angleBetween, maxOverlap, overlap, random, rotate } from './geometry';
import { FRAME, MAX_OVERLAP, randomAxis, spin, worldWith } from './helpers';

describe('測試用的重疊計算', () => {
  const upright = [0, 0, 0, 1] as [number, number, number, number];
  it('正放時，重疊深度等於邊長減去中心距離', () => {
    expect(overlap({ center: [0, 0, 0], quaternion: upright }, { center: [1.2, 0, 0], quaternion: upright })).toBe(0);
    expect(overlap({ center: [0, 0, 0], quaternion: upright }, { center: [0.97, 0, 0], quaternion: upright })).toBeCloseTo(0.03);
  });
});

describe('新增與刪除', () => {
  it('最多 9 顆，每顆在自己的位置', async () => {
    const world = await DiceWorld.create();
    const results = Array.from({ length: 12 }, () => world.add());
    expect(results.filter(Boolean)).toHaveLength(9);
    expect(world.dice().length).toBe(9);
    world.dice().forEach((die, i) => {
      slotPosition(i).forEach((x, axis) => expect(die.center[axis]).toBeCloseTo(x, 5));
    });
  });

  it('左旋和右旋可以混放，刪除其中一顆不影響其他顆', async () => {
    const world = await DiceWorld.create();
    for (const handedness of ['right', 'left', 'left', 'right'] as const) world.add(handedness);
    world.remove(2);
    expect(world.dice().map((d) => [d.id, d.handedness])).toEqual([[1, 'right'], [3, 'left'], [4, 'right']]);
  });

  it('刪除後，新的骰子補進空出來的位置，編號不重複', async () => {
    const world = await worldWith(3);
    const second = world.dice()[1];
    world.remove(second.id);
    expect(world.dice().length).toBe(2);
    world.add();
    const added = world.dice().at(-1)!;
    expect(added.center).toEqual(second.center);
    expect(added.id).toBe(4);
  });

  it('拖曳中刪除同一顆不會出錯', async () => {
    const world = await worldWith(2);
    const [first] = world.dice();
    spin(world, first.id, [0, 1, 0], 5, 0.2);
    world.remove(first.id);
    world.drag([0, 1, 0]);
    world.step(FRAME);
    world.release();
    world.step(FRAME);
    expect(world.dice().length).toBe(1);
  });

  it('隔壁轉到任何角度，新骰子都能立刻放入，不重疊', async () => {
    const rng = random(9);
    for (let n = 0; n < 40; n++) {
      const world = await worldWith(1);
      spin(world, 1, randomAxis(rng), 6, 0.2 + rng());
      expect(world.add()).toBe(true);
      expect(world.dice()).toHaveLength(2);
      expect(maxOverlap(world.dice())).toBe(0);
    }
  });
});

describe('轉動', () => {
  it('拖曳多少就轉多少', async () => {
    const world = await worldWith(1);
    const before = world.dice()[0].quaternion;
    spin(world, 1, [0, 1, 0], 3, 0.5);
    for (let i = 0; i < 30; i++) world.step(FRAME);
    expect(angleBetween(before, world.dice()[0].quaternion)).toBeCloseTo(3 * 31 * FRAME, 1);
  });

  it('放開後依慣性繼續轉，10 秒內完全停止', async () => {
    const world = await worldWith(1);
    spin(world, 1, [1, 2, 0], 8, 0.5);
    world.release();
    const released = world.dice()[0].quaternion;
    for (let i = 0; i < 12; i++) world.step(FRAME);
    expect(angleBetween(released, world.dice()[0].quaternion)).toBeGreaterThan(0.5);
    for (let i = 0; i < 600; i++) world.step(FRAME);
    const stopped = world.dice()[0].quaternion;
    world.step(FRAME);
    expect(world.dice()[0].quaternion).toEqual(stopped);
  });

  it('9 顆互相碰撞後，10 秒內全部停止', async () => {
    const world = await worldWith(9);
    const rng = random(17);
    for (let id = 1; id <= 9; id++) spin(world, id, randomAxis(rng), 12, 0.4);
    world.release();
    for (let i = 0; i < 600; i++) world.step(FRAME);
    const stopped = world.dice();
    for (let i = 0; i < 30; i++) world.step(FRAME);
    expect(world.dice()).toEqual(stopped);
  });

  it('按住不動再放開，骰子留在原來的角度', async () => {
    const world = await worldWith(1);
    spin(world, 1, [0, 1, 0], 8, 0.3);
    for (let i = 0; i < 30; i++) world.step(FRAME);
    const held = world.dice()[0].quaternion;
    world.release();
    for (let i = 0; i < 30; i++) world.step(FRAME);
    expect(angleBetween(held, world.dice()[0].quaternion)).toBeLessThan(0.01);
  });

  it('隔壁都轉歪時，按住的骰子仍能轉到想要的角度', async () => {
    const rng = random(5);
    for (let n = 0; n < 12; n++) {
      const world = await worldWith(9);
      for (let id = 1; id <= 9; id++) spin(world, id, randomAxis(rng), 5, 0.5);
      let turned = 0;
      let previous = world.dice()[0].quaternion;
      spin(world, 1, randomAxis(rng), 5, 2, () => {
        const now = world.dice()[0].quaternion;
        turned += angleBetween(previous, now);
        previous = now;
      });
      expect(turned / (5 * 2)).toBeGreaterThan(0.8);
    }
  });

  it('兩顆都轉歪後再轉，隔壁會被推著轉，中心都不動', async () => {
    const world = await worldWith(2);
    const centers = world.dice().map((d) => d.center);
    spin(world, 2, [0, 1, 1], 5, 0.16);
    world.release();
    for (let i = 0; i < 300; i++) world.step(FRAME);
    const before = world.dice()[1].quaternion;
    spin(world, 1, [0, 1, 1], 5, 2);
    expect(angleBetween(before, world.dice()[1].quaternion)).toBeGreaterThan(0.3);
    expect(world.dice().map((d) => d.center)).toEqual(centers);
  });

  it.each([0, 1, 2])('鎖定第 %i 軸時，碰到隔壁也只繞那一軸轉，解除後恢復', async (axis) => {
    const rng = random(axis + 20);
    const only: Vec3 = [0, 0, 0];
    only[axis] = 1;
    for (let n = 0; n < 6; n++) {
      const world = await worldWith(9);
      for (let id = 1; id <= 9; id++) spin(world, id, randomAxis(rng), 5, 0.5);
      world.grab(1);
      world.lockAxis(axis);
      const before = world.dice()[0].quaternion;
      let neighbours = world.dice().slice(1);
      let pushed = 0;
      for (let t = 0; t < 60; t++) {
        world.drag(only.map((x) => x * 5 * FRAME) as Vec3);
        world.step(FRAME);
        const now = world.dice().slice(1);
        now.forEach((d, i) => (pushed += angleBetween(d.quaternion, neighbours[i].quaternion)));
        neighbours = now;
      }
      const after = world.dice()[0].quaternion;
      expect(pushed).toBeGreaterThan(0.1); // 真的有碰到隔壁
      expect(angleBetween(before, after)).toBeGreaterThan(0.2);
      // 繞某一軸轉，那一軸上的方向不變
      rotate(after, rotate([-before[0], -before[1], -before[2], before[3]], only))
        .forEach((x, i) => expect(x).toBeCloseTo(only[i], 3));

      world.lockAxis(undefined);
      const locked = world.dice()[0].quaternion;
      spin(world, 1, [only[1], only[2], only[0]], 5, 0.3);
      expect(angleBetween(locked, world.dice()[0].quaternion)).toBeGreaterThan(0.2);
    }
  });

  it('分頁停了一小時再回來，骰子最多只前進 0.1 秒', async () => {
    const world = await worldWith(9);
    spin(world, 1, [1, 1, 0], 8, 0.5);
    world.release();
    const before = world.dice();
    world.step(3600);
    const after = world.dice();
    after.forEach((d, i) => expect(angleBetween(before[i].quaternion, d.quaternion)).toBeLessThan(2));
    expect(maxOverlap(after)).toBeLessThanOrEqual(MAX_OVERLAP);
  });
});

describe('移動', () => {
  /** 按住 id 移動到 target，等它停下來。 */
  function moveTo(world: DiceWorld, id: number, target: Vec3, axis?: number, seconds = 1, check = () => {}) {
    world.grab(id);
    world.lockAxis(axis);
    world.setMoving(true);
    world.moveTo(target);
    for (let t = 0; t < seconds; t += FRAME) {
      world.step(FRAME);
      check();
    }
  }
  const find = (world: DiceWorld, id: number) => world.dice().find((d) => d.id === id)!;

  it('移到指定位置，角度不變，其他骰子不動', async () => {
    const world = await worldWith(3);
    spin(world, 1, [1, 2, 3], 5, 0.4);
    for (let i = 0; i < 30; i++) world.step(FRAME);
    const before = world.dice();
    moveTo(world, 1, [0.5, 0, 3]);
    world.release();
    find(world, 1).center.forEach((x, i) => expect(x).toBeCloseTo([0.5, 0, 3][i], 3));
    expect(angleBetween(before[0].quaternion, find(world, 1).quaternion)).toBeLessThan(1e-3);
    expect(world.dice().slice(1).map((d) => d.center)).toEqual(before.slice(1).map((d) => d.center));
  });

  it('指定軸時只沿那一軸移動；沒有指定時高度不變', async () => {
    for (const [axis, expected] of [[0, [2, 0, 0]], [1, [0, 2, 0]], [2, [0, 0, 2]], [undefined, [2, 0, 2]]] as const) {
      const world = await worldWith(1);
      moveTo(world, 1, [2, 2, 2], axis);
      find(world, 1).center.forEach((x, i) => expect(x).toBeCloseTo(expected[i], 3));
    }
  });

  it('碰到其他骰子就停在旁邊，不重疊也不把對方推離原位', async () => {
    const world = await worldWith(2);
    const other = find(world, 2).center;
    let worst = 0;
    // 目標就是 2 號的中心
    moveTo(world, 1, other, undefined, 2, () => (worst = Math.max(worst, maxOverlap(world.dice()))));
    expect(worst).toBeLessThanOrEqual(MAX_OVERLAP);
    expect(find(world, 2).center).toEqual(other);
    const gap = Math.hypot(...find(world, 1).center.map((x, i) => x - other[i]));
    expect(gap).toBeGreaterThan(0.98);
    expect(gap).toBeLessThan(1.05); // 真的貼到旁邊，不是遠遠停住
  });

  it('從隔壁旁邊擦過時會順著滑過去，不會黏住', async () => {
    const rng = random(8);
    for (let n = 0; n < 25; n++) {
      const world = await worldWith(2);
      for (const id of [2, 1]) spin(world, id, randomAxis(rng), 5, rng());
      const x = find(world, 2).center[0] - 0.9;
      moveTo(world, 1, [x, 0, 3]);
      moveTo(world, 1, [x, 0, -3], undefined, 2);
      expect(find(world, 1).center[2]).toBeCloseTo(-3, 1);
    }
  });

  it('放開後位置固定，被隔壁撞到也不移動，並可以再轉動', async () => {
    const world = await worldWith(2);
    moveTo(world, 1, [0.1, 0, 0.3]);
    world.release();
    const { center, quaternion } = find(world, 1);
    spin(world, 2, [0, 1, 1], 6, 2);
    expect(find(world, 1).center).toEqual(center);
    world.release();
    moveTo(world, 2, [3, 0, 0]);
    spin(world, 1, [0, 1, 0], 5, 0.5);
    expect(find(world, 1).center).toEqual(center);
    expect(angleBetween(quaternion, find(world, 1).quaternion)).toBeGreaterThan(1);
  });

  it('骰子被移到任何地方，都還能新增到 9 顆，不重疊', async () => {
    const rng = random(31);
    for (let n = 0; n < 15; n++) {
      const world = await DiceWorld.create();
      for (let id = 1; id <= 9; id++) {
        expect(world.add()).toBe(true);
        expect(maxOverlap(world.dice())).toBeLessThanOrEqual(MAX_OVERLAP);
        // 刻意移到格子之間，讓一顆擋住好幾格
        moveTo(world, id, [(rng() - 0.5) * 4, 0, (rng() - 0.5) * 4], undefined, 0.5);
        world.release();
      }
      expect(world.add()).toBe(false);
    }
  });
});
