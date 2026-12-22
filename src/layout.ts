export type Vec3 = [number, number, number];
/** x, y, z, w */
export type Quat = [number, number, number, number];

/**
 * 相鄰骰子的中心距離。骰子的角最多伸出 0.807，正面離中心 0.5：
 * 大於 1.307，擺正的骰子才不會擋住隔壁，每顆都能轉到任何角度；
 * 小於 1.614，兩顆都轉歪時角才碰得到。
 */
export const SPACING = 1.38;

export const MAX_DICE = 9;

/** 新骰子的位置，依序找第一個放得下的。先是 3×3 的格子，第一顆在原點。 */
const SLOTS = [
  [0, 0], [1, 0], [-1, 0],
  [0, 1], [1, 1], [-1, 1],
  [0, -1], [1, -1], [-1, -1],
];

// 骰子被移到格子之間時，一顆最多擋住 4 格。再往外加兩圈共 49 格，8 顆擋不滿
for (const ring of [2, 3]) {
  for (let x = -ring; x <= ring; x++) {
    for (let z = -ring; z <= ring; z++) {
      if (Math.max(Math.abs(x), Math.abs(z)) === ring) SLOTS.push([x, z]);
    }
  }
}

export const SLOT_COUNT = SLOTS.length;

/** 骰子中心在每一軸上最多離原點多遠 */
export const MOVE_LIMIT = 3 * SPACING;

export function slotPosition(slot: number): Vec3 {
  const [x, z] = SLOTS[slot];
  return [x * SPACING, 0, z * SPACING];
}
