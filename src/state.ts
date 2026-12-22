import { Euler, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import spec from './die-spec.json';
import { FACES, type Handedness } from './faces';
import type { Quat, Vec3 } from './layout';
import type { DieState } from './physics';

export const BACKGROUND = '#E6E8EB';

/** 取景範圍（像素）和鏡頭。 */
export interface View {
  width: number;
  height: number;
  position: Vec3;
  target: Vec3;
  /** 垂直視角（度） */
  fov: number;
}

type Point = [number, number];

const round = (x: number, digits: number) => Math.round(x * 10 ** digits) / 10 ** digits + 0;
const round3 = (v: Vec3) => v.map((x) => round(x, 3)) as Vec3;

export type DiceJson = ReturnType<typeof describeDice>;

const CORE = spec.edge / 2 - spec.cornerRadius;
/** 骰子中心到圓角頂點的距離 */
const RADIUS = CORE * Math.sqrt(3) + spec.cornerRadius;

/**
 * a 是否在 b 前面。兩顆骰子之間一定有一個平面能把它們分開，
 * 跟鏡頭在同一側的那顆，才可能擋住另一顆。
 */
function isInFront(a: DieState, b: DieState, camera: Vector3) {
  const [ca, cb] = [a, b].map((d) => new Vector3(...d.center));
  // 從鏡頭看出去，兩顆的外接圓沒有重疊，就不會互相擋住
  const [viewA, viewB] = [ca, cb].map((c) => c.clone().sub(camera));
  if (viewA.angleTo(viewB) > Math.asin(RADIUS / viewA.length()) + Math.asin(RADIUS / viewB.length())) return false;
  const [sidesA, sidesB] = [a, b].map((d) =>
    [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)]
      .map((v) => v.applyQuaternion(new Quaternion(...d.quaternion))),
  );
  // 平面的方向只可能是其中一顆的面，或兩顆各一條邊的外積；取隔得最開的那個
  const candidates = [
    ...sidesA, ...sidesB,
    ...sidesA.flatMap((u) => sidesB.map((v) => u.clone().cross(v))).filter((n) => n.length() > 1e-3),
  ];
  const reach = (sides: Vector3[], n: Vector3) =>
    CORE * sides.reduce((sum, side) => sum + Math.abs(side.dot(n)), 0) + spec.cornerRadius;
  let widest = -Infinity;
  let result = false;
  for (const n of candidates) {
    n.normalize();
    if (ca.dot(n) < cb.dot(n)) n.negate(); // 讓 a 在正的那一側
    const edgeA = ca.dot(n) - reach(sidesA, n);
    const edgeB = cb.dot(n) + reach(sidesB, n);
    if (edgeA - edgeB > widest) {
      widest = edgeA - edgeB;
      result = camera.dot(n) > (edgeA + edgeB) / 2;
    }
  }
  return result;
}

function farToNear(dice: DieState[], camera: Vector3) {
  const distance = (die: DieState) => camera.distanceTo(new Vector3(...die.center));
  const rest = [...dice].sort((a, b) => distance(b) - distance(a));
  const sorted: DieState[] = [];
  while (rest.length) {
    // 後面已經沒有別顆的，就可以先畫；互相擋成一圈時取最遠的
    const next = rest.findIndex((a) => rest.every((b) => a === b || !isInFront(a, b, camera)));
    sorted.push(...rest.splice(Math.max(0, next), 1));
  }
  return sorted;
}

const valueByAxis = (handedness: Handedness) =>
  Object.fromEntries(FACES[handedness].map((f) => [f.axis, f.value]));

export function describeDice(dice: DieState[], view: View) {
  const camera = new PerspectiveCamera(view.fov, view.width / view.height);
  camera.position.set(...view.position);
  camera.lookAt(...view.target);
  camera.updateMatrixWorld();

  const toScreen = (p: Vector3): Point => {
    const { x, y } = p.clone().project(camera);
    return [round(((x + 1) / 2) * view.width, 1), round(((1 - y) / 2) * view.height, 1)];
  };

  return {
    dice: dice.map((die) => {
      const center = new Vector3(...die.center);
      const rotation = new Quaternion(...die.quaternion);
      const euler = new Euler().setFromQuaternion(rotation, 'XYZ');
      const half = spec.edge / 2;

      const visibleFaces = FACES[die.handedness].flatMap((face) => {
        const [normal, u, v] = [face.normal, face.u, face.v].map((a) =>
          new Vector3(...(a as Vec3)).applyQuaternion(rotation),
        );
        const middle = center.clone().addScaledVector(normal, half);
        if (camera.position.clone().sub(middle).dot(normal) <= 0) return [];
        const at = ([a, b]: number[]) =>
          toScreen(middle.clone().addScaledVector(u, a).addScaledVector(v, b));
        return {
          value: face.value,
          pipColor: face.pipColor,
          corners: [[-half, half], [half, half], [half, -half], [-half, -half]].map(at),
          pips: face.pips.map(at),
        };
      });

      return {
        id: die.id,
        handedness: die.handedness,
        size: spec.edge,
        center: round3(die.center),
        rotation: {
          eulerDeg: [euler.x, euler.y, euler.z].map((r) => round((r * 180) / Math.PI, 2)) as Vec3,
          quaternion: die.quaternion.map((x) => round(x, 5)) as Quat,
        },
        visibleFaces,
      };
    }),
    drawOrder: farToNear(dice, camera.position).map((d) => d.id),
    conventions: {
      axes: 'right-handed, Y up',
      handedness: 'order of faces 1, 2, 3 around their shared corner, seen from outside: right = counterclockwise, left = clockwise',
      quaternion: 'x, y, z, w',
      euler: 'degrees, intrinsic XYZ',
      size: 'edge length, in the same unit as center and camera',
      screen: 'CSS pixels, origin at top-left of image',
      corners: 'screen positions of cube corners before rounding, clockwise seen from outside',
      pips: 'screen positions of pip centers; each pip is a circle lying in the face, diameter = size * pipDiameterPerEdge',
      drawOrder: 'die ids, far to near',
    },
    image: { width: view.width, height: view.height, background: BACKGROUND },
    camera: {
      position: round3(view.position),
      target: round3(view.target),
      up: [0, 1, 0] as Vec3,
      fovVerticalDeg: view.fov,
    },
    model: {
      bodyColor: spec.bodyColor,
      cornerRadiusPerEdge: spec.cornerRadius / spec.edge,
      pipDiameterPerEdge: spec.pipDiameter / spec.edge,
      facesAtZeroRotation: { right: valueByAxis('right'), left: valueByAxis('left') },
    },
  };
}

/** 縮排的 JSON，但數字陣列寫在同一行，比較好讀。 */
export function formatJson(json: DiceJson) {
  return JSON.stringify(json, null, 2)
    .replace(/\[[\s\d.,e+-]*\]/g, (array) => array.replace(/\s+/g, '').replaceAll(',', ', '))
    .replace(/\[\s+(\[[^{}"]*\])\s+\]/g, (_, points) => `[${points.replace(/\s+/g, ' ')}]`);
}
