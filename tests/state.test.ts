import { describe, expect, it } from 'vitest';
import type { Handedness } from '../src/faces';
import type { Quat, Vec3 } from '../src/layout';
import { describeDice, formatJson, type DiceJson, type View } from '../src/state';
import { add, cross, dot, normalize, random, rotate, scale, sub } from './geometry';

const view: View = { width: 1180, height: 900, position: [4, 3, 5], target: [0, 0, 0], fov: 40 };
const die = (id: number, center: Vec3, quaternion: Quat, handedness: Handedness = 'right') =>
  ({ id, handedness, center, quaternion });
const values = (json: DiceJson, i = 0) => json.dice[i].visibleFaces.map((f) => f.value);

/** 只用 JSON 裡的鏡頭資料，把空間中的點換算成像素。 */
function project({ camera, image }: DiceJson, p: Vec3): [number, number] {
  const forward = normalize(sub(camera.target, camera.position));
  const right = normalize(cross(forward, camera.up));
  const up = cross(right, forward);
  const v = sub(p, camera.position);
  const s = image.height / 2 / Math.tan((camera.fovVerticalDeg * Math.PI) / 360) / dot(v, forward);
  return [image.width / 2 + dot(v, right) * s, image.height / 2 - dot(v, up) * s];
}

function randomQuat(rng: () => number): Quat {
  const q = [rng() - 0.5, rng() - 0.5, rng() - 0.5, rng() - 0.5];
  return q.map((x) => x / Math.hypot(...q)) as Quat;
}

describe('看得見的面', () => {
  it('零旋轉時是 1、2、3', () => {
    expect(values(describeDice([die(1, [0, 0, 0], [0, 0, 0, 1])], view))).toEqual([1, 2, 3]);
  });

  it('繞 Y 軸轉 90 度後是 1、2、4', () => {
    const half = Math.SQRT1_2;
    expect(values(describeDice([die(1, [0, 0, 0], [0, half, 0, half])], view))).toEqual([1, 2, 4]);
  });

  it.each([['right', '左'], ['left', '右']] as const)('%s：1 朝上時，2 在 3 的%s邊', (handedness, side) => {
    const json = describeDice([die(1, [0, 0, 0], [0, 0, 0, 1], handedness)], view);
    expect(values(json)).toEqual([1, 2, 3]);
    const [, two, three] = json.dice[0].visibleFaces.map(({ corners }) => corners.reduce((sum, [x]) => sum + x, 0));
    expect(two < three ? '左' : '右').toBe(side);
  });
});

describe('畫面座標', () => {
  it.each(['right', 'left'] as const)('%s：跟只用 JSON 的角度和鏡頭重新計算的結果一致', (handedness) => {
    const rng = random(7);
    for (let n = 0; n < 200; n++) {
      const pan: Vec3 = [rng() - 0.5, rng() - 0.5, rng() - 0.5];
      const json = describeDice([die(1, [1.2, 0, -1.2], randomQuat(rng), handedness)], {
        ...view,
        position: add(view.position, pan),
        target: pan,
      });
      const [d] = json.dice;
      expect(d.visibleFaces.length).toBeGreaterThan(0);
      for (const face of d.visibleFaces) {
        const axisName = Object.entries(json.model.facesAtZeroRotation[d.handedness]).find(([, v]) => v === face.value)![0];
        const axis = 'XYZ'.indexOf(axisName[1]);
        const sign = axisName[0] === '+' ? 1 : -1;
        const expected = [[-1, -1], [-1, 1], [1, 1], [1, -1]].map(([a, b]) => {
          const local: Vec3 = [0, 0, 0];
          local[axis] = sign;
          local[(axis + 1) % 3] = a;
          local[(axis + 2) % 3] = b;
          return project(json, add(d.center, rotate(d.rotation.quaternion, scale(local, d.size / 2))));
        });
        for (const [x, y] of face.corners) {
          expect(Math.min(...expected.map((e) => Math.hypot(e[0] - x, e[1] - y)))).toBeLessThan(0.2);
        }
        // y 向下的畫面座標中，面積為正就是順時針
        const area = face.corners.reduce((sum, [x, y], i) => {
          const [nx, ny] = face.corners[(i + 1) % 4];
          return sum + x * ny - nx * y;
        }, 0);
        expect(area).toBeGreaterThan(0);
        expect(face.pips).toHaveLength(face.value);
        expect(face.pipColor).toBe(face.value === 1 || face.value === 4 ? '#D0021B' : '#1A1A1A');
      }
    }
  });

  it('1 點在面的中心：對角線的交點', () => {
    const face = describeDice([die(1, [0, 0, 0], [0, 0, 0, 1])], view).dice[0].visibleFaces[0];
    const [a, b, c, d] = face.corners;
    const t = ((b[0] - a[0]) * (d[1] - b[1]) - (b[1] - a[1]) * (d[0] - b[0]))
      / ((c[0] - a[0]) * (d[1] - b[1]) - (c[1] - a[1]) * (d[0] - b[0]));
    expect(face.pips[0][0]).toBeCloseTo(a[0] + t * (c[0] - a[0]), 0);
    expect(face.pips[0][1]).toBeCloseTo(a[1] + t * (c[1] - a[1]), 0);
  });
});

describe('其他欄位', () => {
  it('eulerDeg 依 X、Y、Z 順序還原後等於 quaternion', () => {
    const rng = random(3);
    for (let n = 0; n < 50; n++) {
      const { eulerDeg, quaternion } = describeDice([die(1, [0, 0, 0], randomQuat(rng))], view).dice[0].rotation;
      const [x, y, z] = eulerDeg.map((deg) => (deg * Math.PI) / 360);
      const single: Quat[] = [
        [Math.sin(x), 0, 0, Math.cos(x)],
        [0, Math.sin(y), 0, Math.cos(y)],
        [0, 0, Math.sin(z), Math.cos(z)],
      ];
      for (const v of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]) {
        const viaEuler = rotate(single[0], rotate(single[1], rotate(single[2], v)));
        rotate(quaternion, v).forEach((c, i) => expect(c).toBeCloseTo(viaEuler[i], 3));
      }
    }
  });

  it('標明每一顆是左旋還是右旋', () => {
    const q: Quat = [0, 0, 0, 1];
    const json = describeDice([die(1, [0, 0, 0], q, 'right'), die(2, [1.2, 0, 0], q, 'left')], view);
    expect(json.dice.map((d) => d.handedness)).toEqual(['right', 'left']);
    expect(json.model.facesAtZeroRotation).toEqual({
      right: { '+Y': 1, '+Z': 2, '+X': 3, '-X': 4, '-Z': 5, '-Y': 6 },
      left: { '+Y': 1, '+X': 2, '+Z': 3, '-Z': 4, '-X': 5, '-Y': 6 },
    });
  });

  it('drawOrder 由遠到近', () => {
    const q: Quat = [0, 0, 0, 1];
    const json = describeDice([die(1, [0, 0, 0], q), die(2, [1.2, 0, 1.2], q), die(3, [-1.2, 0, -1.2], q)], view);
    expect(json.drawOrder).toEqual([3, 1, 2]);
  });

  it('輸出的文字可以還原，座標寫在同一行', () => {
    const json = describeDice([die(1, [0, 0, 0], [0.1, 0.2, 0.3, 0.927])], view);
    const text = formatJson(json);
    expect(JSON.parse(text)).toEqual(json);
    expect(text).toContain('"position": [4, 3, 5]');
    expect(text).toMatch(/"corners": \[\[[^\n]+\]\]/);
  });

  it('conventions 說明每一種需要解釋的欄位', () => {
    const { conventions } = describeDice([], view);
    expect(conventions.screen).toContain('CSS pixels');
    expect(conventions.size).toContain('edge length');
    expect(conventions.handedness).toContain('counterclockwise');
    expect(conventions.pips).toContain('size * pipDiameterPerEdge');
  });

  it('沒有骰子時是空陣列', () => {
    const json = describeDice([], view);
    expect(json.dice).toEqual([]);
    expect(json.drawOrder).toEqual([]);
    expect(JSON.parse(formatJson(json))).toEqual(json);
  });
});
