import {
  BackSide, BufferGeometry, CanvasTexture, Color, ConeGeometry, CylinderGeometry, DirectionalLight,
  Float32BufferAttribute, Group, LineBasicMaterial, LineSegments, MathUtils, Mesh, MeshBasicMaterial,
  OrthographicCamera, PerspectiveCamera, Plane, PMREMGenerator, Raycaster, Scene, Sprite, SpriteMaterial,
  SRGBColorSpace, Vector2, Vector3, WebGLRenderer, type Object3D, type Vector2Like,
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import diceModel from './assets/dice.glb?inline';
import spec from './die-spec.json';
import { MOVE_LIMIT, type Vec3 } from './layout';
import type { DieState } from './physics';
import { BACKGROUND, type View } from './state';

const FOV = 40;
const DISTANCE = { min: 3.5, max: 20 };
/** 骰子中心到鏡頭的最短距離，骰子才不會跑到鏡頭後面。 */
const CLEARANCE = 1.5;
/** 畫面中心最多離原點多遠，避免平移到找不到骰子。 */
const MAX_PAN = 4;
/** 背景格線：每格 1 個單位（骰子邊長），到半徑處淡出。高度在沒有移動過的骰子下方，轉到任何角度都碰不到。 */
const GRID = { color: '#d5dae0', radius: 12, height: -0.81 };
/** 左下角座標軸：方塊邊長和離視窗邊緣的距離（像素） */
const AXES = { size: 104, margin: 14 };
/** 選取框線的粗細（像素） */
const OUTLINE = 2;

export class DiceScene {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(FOV, 1, 0.1, 100);
  private readonly axes = new Scene().add(
    axis('X', '#c07a7a'), axis('Y', '#74a386'), axis('Z', '#7a97c2'),
  );
  private readonly axesCamera = new OrthographicCamera(-1.45, 1.45, 1.45, -1.45, 0.1, 10);
  private readonly target = new Vector3();
  private readonly dice = new Map<number, Object3D>();
  private readonly resolution = { value: new Vector2(1, 1) };
  private readonly outline = new Mesh(
    new RoundedBoxGeometry(spec.edge, spec.edge, spec.edge, 8, spec.cornerRadius),
    outlineMaterial(this.resolution),
  );
  private size = { width: 1, height: 1, viewWidth: 1 };
  private axesBottom = AXES.margin;

  static async create(canvas: HTMLCanvasElement) {
    const { scene } = await new GLTFLoader().loadAsync(diceModel);
    return new DiceScene(canvas, scene);
  }

  private constructor(canvas: HTMLCanvasElement, private readonly model: Object3D) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true });
    this.scene.background = new Color(BACKGROUND);
    this.scene.environment = new PMREMGenerator(this.renderer).fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.42;
    const light = new DirectionalLight('#ffffff', 1.5);
    light.position.set(-1, 6, 3);
    this.scene.add(light, grid());
    this.camera.position.set(4.8, 3.6, 6);
    this.camera.lookAt(this.target);
  }

  /** viewWidth 是 JSON 視窗左邊那塊的寬度，鏡頭以那一塊為準。 */
  resize(width: number, height: number, viewWidth: number, bottom: DOMRect) {
    this.size = { width, height, viewWidth };
    this.resolution.value.set(width, height);
    // 視窗太窄、下方的功能列和說明會蓋到座標軸時，把座標軸移到它們上方
    const covered = bottom.left < AXES.margin + AXES.size;
    this.axesBottom = covered ? height - bottom.top : AXES.margin;
    this.renderer.setPixelRatio(devicePixelRatio);
    this.renderer.setSize(width, height, false);
    this.camera.setViewOffset(viewWidth, height, 0, 0, width, height);
  }

  view(): View {
    return {
      width: this.size.viewWidth,
      height: this.size.height,
      position: this.camera.position.toArray(),
      target: this.target.toArray(),
      fov: FOV,
    };
  }

  sync(states: DieState[], selected: number | undefined) {
    for (const [id, object] of this.dice) {
      if (!states.some((s) => s.id === id)) {
        object.removeFromParent();
        this.dice.delete(id);
      }
    }
    this.outline.removeFromParent();
    for (const { id, handedness, center, quaternion } of states) {
      let object = this.dice.get(id);
      if (!object) {
        const model = this.model.clone();
        if (handedness === 'left') {
          // 左右翻轉後再轉 90 度，等於 faces.ts 的 X 和 Z 對調
          model.scale.x = -1;
          model.rotation.y = Math.PI / 2;
        }
        object = new Group().add(model);
        this.dice.set(id, object);
        this.scene.add(object);
      }
      object.position.set(...center);
      object.quaternion.set(...quaternion);
      if (id === selected) object.add(this.outline);
    }
    // 新骰子離鏡頭太近時，把鏡頭往後移
    this.zoom(1);
  }

  render() {
    this.renderer.setViewport(0, 0, this.size.width, this.size.height);
    this.renderer.render(this.scene, this.camera);

    // 座標軸疊在左下角，方向跟主鏡頭一致
    this.axesCamera.quaternion.copy(this.camera.quaternion);
    this.axesCamera.position.set(0, 0, 5).applyQuaternion(this.camera.quaternion);
    this.renderer.setViewport(AXES.margin, this.axesBottom, AXES.size, AXES.size);
    this.renderer.autoClear = false;
    this.renderer.clearDepth();
    this.renderer.render(this.axes, this.axesCamera);
    this.renderer.autoClear = true;
  }

  private rayAt(x: number, y: number) {
    const point = new Vector2((x / this.size.width) * 2 - 1, 1 - (y / this.size.height) * 2);
    const ray = new Raycaster();
    ray.setFromCamera(point, this.camera);
    return ray;
  }

  /** 畫面上這個位置是哪一顆骰子。 */
  pick(x: number, y: number): number | undefined {
    const ray = this.rayAt(x, y);
    let nearest = Infinity;
    let found: number | undefined;
    for (const [id, object] of this.dice) {
      const hit = ray.intersectObject(object)[0];
      if (hit && hit.distance < nearest) {
        nearest = hit.distance;
        found = id;
      }
    }
    return found;
  }

  /** 滑鼠移動 dx、dy 像素時，骰子表面跟著滑鼠走所需的轉動。axis 是 0、1、2 時，只繞 X、Y、Z 軸轉。 */
  dragRotation(dx: number, dy: number, axis: number | undefined): Vec3 {
    const { right, up, back } = this.screenAxes();
    const radians = this.unitsPerPixel() / (spec.edge * 0.6);
    const rotation = right.multiplyScalar(dy * radians).addScaledVector(up, dx * radians);
    if (axis === undefined) return rotation.toArray();
    const only = new Vector3().setComponent(axis, 1);
    // 軸越朝向鏡頭，同樣的角度在畫面上移動越少，所以要多轉一些才跟得上滑鼠
    return only.multiplyScalar(rotation.dot(only) / (1 - back.getComponent(axis) ** 2)).toArray();
  }

  /**
   * 滑鼠從 from 拖到 to 時，原本在 center 的骰子該移到哪裡。
   * 沒有指定 axis 時在水平面上移動；axis 是 0、1、2 時，只沿 X、Y、Z 軸移動。
   */
  dragPosition(from: Vector2Like, to: Vector2Like, center: Vec3, axis: number | undefined): Vec3 | undefined {
    const { back } = this.screenAxes();
    const only = axis === undefined ? undefined : new Vector3().setComponent(axis, 1);
    // 把滑鼠位置投影到一個平面上：水平面，或包含那一軸、最正對鏡頭的平面
    const normal = only
      ? back.clone().addScaledVector(only, -back.dot(only)).normalize()
      : new Vector3(0, 1, 0);
    const start = new Vector3(...center);
    const plane = new Plane().setFromNormalAndCoplanarPoint(normal, start);
    const [a, b] = [from, to].map(({ x, y }) => this.rayAt(x, y).ray.intersectPlane(plane, new Vector3()));
    if (!a || !b) return undefined; // 滑鼠在地平線以上

    const offset = b.sub(a);
    if (only) offset.multiply(only);
    const position = start.add(offset).clampScalar(-MOVE_LIMIT, MOVE_LIMIT);
    // 太靠近鏡頭時，沿著可移動的方向退回來
    const away = only ? only.multiplyScalar(back.dot(only)) : new Vector3(back.x, 0, back.z);
    const excess = position.dot(back) - (this.camera.position.distanceTo(this.target) - CLEARANCE);
    if (excess > 0) position.addScaledVector(away, -excess / away.dot(back));
    return position.toArray();
  }

  pan(dx: number, dy: number) {
    const { right, up } = this.screenAxes();
    const scale = this.unitsPerPixel();
    const offset = this.camera.position.clone().sub(this.target);
    this.target.addScaledVector(right, -dx * scale).addScaledVector(up, dy * scale).clampLength(0, MAX_PAN);
    this.camera.position.copy(this.target).add(offset);
  }

  /** factor 大於 1 是放大。 */
  zoom(factor: number) {
    const { back } = this.screenAxes();
    const nearest = Math.max(...[...this.dice.values()].map((d) => d.position.dot(back)));
    const min = Math.max(DISTANCE.min, nearest + CLEARANCE);
    const offset = this.camera.position.clone().sub(this.target);
    offset.setLength(MathUtils.clamp(offset.length() / factor, min, DISTANCE.max));
    this.camera.position.copy(this.target).add(offset);
  }

  /** 畫面的右、上，和朝向使用者的方向。 */
  private screenAxes() {
    const right = new Vector3();
    const up = new Vector3();
    const back = new Vector3();
    this.camera.updateMatrixWorld();
    this.camera.matrixWorld.extractBasis(right, up, back);
    return { right, up, back };
  }

  private unitsPerPixel() {
    const distance = this.camera.position.distanceTo(this.target);
    return (2 * distance * Math.tan(MathUtils.degToRad(FOV / 2))) / this.size.height;
  }
}

/** 只畫背面，並在畫面上往外推固定的像素數，露出來的部分就是粗細不變的框線。 */
function outlineMaterial(resolution: { value: Vector2 }) {
  const material = new MeshBasicMaterial({ color: '#ff9f1c', side: BackSide });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.resolution = resolution;
    shader.vertexShader = `uniform vec2 resolution;\n${shader.vertexShader}`.replace(
      '#include <project_vertex>',
      `#include <project_vertex>
      vec2 outward = (normalMatrix * normal).xy;
      outward /= max(length(outward), 1e-4);
      gl_Position.xy += outward * ${OUTLINE.toFixed(1)} * 2.0 / resolution * gl_Position.w;`,
    );
  };
  return material;
}

function grid() {
  const near = new Color(GRID.color);
  const far = new Color(BACKGROUND);
  const positions: number[] = [];
  const colors: number[] = [];
  const addPoint = (x: number, z: number) => {
    const fade = Math.min(1, Math.hypot(x, z) / GRID.radius);
    positions.push(x, GRID.height, z);
    colors.push(...near.clone().lerp(far, fade).toArray());
  };
  // 每條線切成一格一段，顏色才能由近到遠漸淡
  for (let line = -GRID.radius; line <= GRID.radius; line++) {
    for (let start = -GRID.radius; start < GRID.radius; start++) {
      addPoint(line, start);
      addPoint(line, start + 1);
      addPoint(start, line);
      addPoint(start + 1, line);
    }
  }
  const geometry = new BufferGeometry()
    .setAttribute('position', new Float32BufferAttribute(positions, 3))
    .setAttribute('color', new Float32BufferAttribute(colors, 3));
  return new LineSegments(geometry, new LineBasicMaterial({ vertexColors: true }));
}

function axis(name: 'X' | 'Y' | 'Z', color: string) {
  const material = new MeshBasicMaterial({ color });
  const line = new Mesh(new CylinderGeometry(0.018, 0.018, 0.9), material);
  line.position.y = 0.45;
  const tip = new Mesh(new ConeGeometry(0.06, 0.18, 16), material);
  tip.position.y = 0.95;
  const label = new Sprite(new SpriteMaterial({ map: letter(name, color) }));
  label.position.y = 1.24;
  label.scale.setScalar(0.42);

  const group = new Group().add(line, tip, label);
  if (name === 'X') group.rotation.z = -Math.PI / 2;
  if (name === 'Z') group.rotation.x = Math.PI / 2;
  return group;
}

function letter(text: string, color: string) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const context = canvas.getContext('2d')!;
  context.font = '600 100px "Segoe UI", sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillStyle = color;
  context.fillText(text, 64, 68);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}
