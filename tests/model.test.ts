import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import spec from '../src/die-spec.json';

const face = (value: number) => spec.faces.find((f) => f.value === value)!;
const cross = (a: number[], b: number[]) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

describe('骰子規格', () => {
  it('對面相加為 7', () => {
    for (const f of spec.faces) {
      const opposite = spec.faces.find((g) => dot(f.normal, g.normal) === -1)!;
      expect(f.value + opposite.value).toBe(7);
    }
  });

  it('1、2、3 從外側看是逆時針', () => {
    expect(dot(face(1).normal, cross(face(2).normal, face(3).normal))).toBe(1);
  });

  it('每面的點數和方向正確，1 和 4 是紅點', () => {
    for (const f of spec.faces) {
      expect(f.pips).toHaveLength(f.value);
      expect(dot(cross(f.u, f.v), f.normal)).toBe(1);
      expect(f.pipColor).toBe(f.value === 1 || f.value === 4 ? '#D0021B' : '#1A1A1A');
    }
  });
});

/** 讀出 GLB 裡每種材質的頂點。 */
function readGlb(path: string): Map<string, number[][]> {
  const file = readFileSync(path);
  const jsonLength = file.readUInt32LE(12);
  const gltf = JSON.parse(file.toString('utf8', 20, 20 + jsonLength));
  const bin = 20 + jsonLength + 8;
  const byMaterial = new Map<string, number[][]>();
  expect(gltf.meshes).toHaveLength(1);
  for (const primitive of gltf.meshes[0].primitives) {
    const accessor = gltf.accessors[primitive.attributes.POSITION];
    const view = gltf.bufferViews[accessor.bufferView];
    const start = bin + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    const points = Array.from({ length: accessor.count }, (_, i) =>
      [0, 4, 8].map((o) => file.readFloatLE(start + i * (view.byteStride ?? 12) + o)),
    );
    byMaterial.set(gltf.materials[primitive.material].name, points);
  }
  return byMaterial;
}

describe('dice.glb', () => {
  const load = () => readGlb('src/assets/dice.glb');

  it('外框是邊長 1、中心在原點的方塊', () => {
    const points = [...load().values()].flat();
    for (const i of [0, 1, 2]) {
      expect(Math.max(...points.map((p) => p[i]))).toBeCloseTo(0.5, 3);
      expect(Math.min(...points.map((p) => p[i]))).toBeCloseTo(-0.5, 3);
    }
  });

  it('每個點都有凹洞，顏色和位置跟規格一致', () => {
    const glb = load();
    expect([...glb.keys()].sort()).toEqual(['body', 'pip-black', 'pip-red']);
    const depth = 0.5 - spec.pipDepth;
    let expected = 0;
    for (const f of spec.faces) {
      const points = glb.get(f.pipColor === '#D0021B' ? 'pip-red' : 'pip-black')!;
      for (const [a, b] of f.pips) {
        const bottom = [0, 1, 2].map((i) => f.normal[i] * depth + f.u[i] * a + f.v[i] * b);
        const near = points.filter((p) => Math.hypot(...p.map((x, i) => x - bottom[i])) < 0.12);
        expect(near.length, `${f.value} 點 (${a}, ${b})`).toBeGreaterThan(50);
        expect(Math.min(...near.map((p) => dot(p, f.normal)))).toBeCloseTo(depth, 2);
        // 凹洞邊緣的半徑
        const rim = Math.max(...near.map((p) => {
          const offset = p.map((x, i) => x - bottom[i]);
          return Math.sqrt(dot(offset, offset) - dot(offset, f.normal) ** 2);
        }));
        expect(rim * 2).toBeCloseTo(spec.pipDiameter, 2);
        expected += near.length;
      }
    }
    // 沒有多出來的點
    expect(glb.get('pip-red')!.length + glb.get('pip-black')!.length).toBe(expected);
  });
});
