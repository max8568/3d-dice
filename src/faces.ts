import spec from './die-spec.json';

/** right 是右旋：1、2、3 繞著共同的角，從外側看是逆時針。left 是左旋：順時針。 */
export type Handedness = 'right' | 'left';

type Face = (typeof spec.faces)[number];

/** X 和 Z 對調的鏡像。u 要反向，u × v 才會仍然等於 normal，所以點的第一個座標也跟著變號。 */
function mirror(face: Face): Face {
  const swap = ([x, y, z]: number[]) => [z, y, x];
  return {
    ...face,
    axis: face.axis.replace(/[XZ]/, (name) => (name === 'X' ? 'Z' : 'X')),
    normal: swap(face.normal),
    u: swap(face.u).map((x) => -x),
    v: swap(face.v),
    pips: face.pips.map(([a, b]) => [-a, b]),
  };
}

/** 右旋照 die-spec.json，左旋是它的鏡像。 */
export const FACES: Record<Handedness, Face[]> = { right: spec.faces, left: spec.faces.map(mirror) };
