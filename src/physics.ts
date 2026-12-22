import RAPIER from '@dimforge/rapier3d-compat';
import { Vector3 } from 'three';
import spec from './die-spec.json';
import type { Handedness } from './faces';
import { MAX_DICE, SLOT_COUNT, slotPosition, type Quat, type Vec3 } from './layout';

const STEP = 1 / 240;
/** 一次最多補算 0.1 秒，分頁停很久再回來時骰子才不會跳動。 */
const MAX_CATCH_UP = 0.1;
/** 每秒最多轉幾弧度。太快的話，一步之內就會插進隔壁。 */
const MAX_SPEED = 14;
/** 移動時每秒最多幾個單位 */
const MAX_MOVE_SPEED = 12;
/** 骰子落後滑鼠的時間（秒）。 */
const FOLLOW_TIME = 0.03;
/** 放開後的減速：每秒按比例減少，加上固定減少，才會完全停住。 */
const DRAG_RATE = 1.1;
const FRICTION = 0.4;
/** 重疊超過這個深度就退回上一步。 */
const OVERLAP_LIMIT = 0.006;
/** 移動中的骰子和隔壁最多重疊多深 */
const TOUCH = 0.002;

const CORE = spec.edge / 2 - spec.cornerRadius;
/** 兩顆的中心距離超過這個值（角對角），就不可能碰到 */
const REACH = 2 * (CORE * Math.sqrt(3) + spec.cornerRadius);
const UPRIGHT = { x: 0, y: 0, z: 0, w: 1 };
const STILL = { x: 0, y: 0, z: 0 };

export interface DieState {
  id: number;
  handedness: Handedness;
  center: Vec3;
  quaternion: Quat;
}

interface Die {
  id: number;
  handedness: Handedness;
  body: RAPIER.RigidBody;
}

/** 物理引擎只能載入一次；RAPIER.init() 在載入完成前再呼叫，會載入第二份。 */
let engine: Promise<void> | undefined;

export class DiceWorld {
  private readonly world = new RAPIER.World({ x: 0, y: 0, z: 0 });
  private readonly shape = new RAPIER.RoundCuboid(CORE, CORE, CORE, spec.cornerRadius);
  private items: Die[] = [];
  private nextId = 1;
  private time = 0;
  private held: Die | undefined;
  private readonly pending = new Vector3();
  private axis: number | undefined;
  /** 移動中的目標位置；沒有在移動時是 undefined */
  private target: Vector3 | undefined;

  static async create() {
    engine ??= RAPIER.init();
    await engine;
    return new DiceWorld();
  }

  private constructor() {
    this.world.timestep = STEP;
    this.world.integrationParameters.numSolverIterations = 8;
  }

  dice(): DieState[] {
    return this.items.map(({ id, handedness, body }) => {
      const center = body.translation();
      const { x, y, z, w } = body.rotation();
      return { id, handedness, center: [center.x, center.y, center.z], quaternion: [x, y, z, w] };
    });
  }

  add(handedness: Handedness = 'right'): boolean {
    if (this.items.length >= MAX_DICE) return false;
    let slot = 0;
    while (slot < SLOT_COUNT && !this.isFree(slotPosition(slot))) slot++;
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(...slotPosition(slot))
        .lockTranslations()
        .setCanSleep(false),
    );
    this.world.createCollider(
      RAPIER.ColliderDesc.roundCuboid(CORE, CORE, CORE, spec.cornerRadius)
        .setFriction(0.2)
        .setRestitution(0.2),
      body,
    );
    this.items.push({ id: this.nextId++, handedness, body });
    return true;
  }

  /** 這個位置放得下一顆擺正的骰子 */
  private isFree([x, y, z]: Vec3) {
    return !this.items.some(({ body }) =>
      this.shape.intersectsShape(body.translation(), body.rotation(), this.shape, { x, y, z }, UPRIGHT),
    );
  }

  remove(id: number) {
    const die = this.items.find((d) => d.id === id);
    if (!die) return;
    if (this.held === die) this.release();
    this.world.removeRigidBody(die.body);
    this.items = this.items.filter((d) => d !== die);
  }

  grab(id: number) {
    this.release();
    this.held = this.items.find((d) => d.id === id);
    this.pending.set(0, 0, 0);
  }

  /** 讓按住的骰子再多轉這麼多；向量方向是轉軸，長度是弧度。 */
  drag(rotation: Vec3) {
    if (this.held) this.pending.add(new Vector3(...rotation));
  }

  /** 讓按住的骰子只能繞一個軸轉，或沿一個軸移動（0、1、2 是 X、Y、Z）；undefined 是不限制。 */
  lockAxis(axis: number | undefined) {
    this.axis = axis;
    this.applyLocks();
  }

  /** 按住的骰子改成移動（true）或轉動（false）。只有移動中的骰子，中心才會離開原位。 */
  setMoving(moving: boolean) {
    if (!this.held) return;
    this.target = moving ? new Vector3().copy(this.held.body.translation()) : undefined;
    this.held.body.setLinvel(STILL, true);
    this.held.body.setAngvel(STILL, true);
    this.pending.set(0, 0, 0);
    this.applyLocks();
  }

  /** 移動中的骰子要去的位置。碰到其他骰子會停在旁邊。 */
  moveTo(position: Vec3) {
    this.target?.set(...position);
  }

  release() {
    if (this.target) this.setMoving(false);
    this.lockAxis(undefined);
    this.held = undefined;
  }

  /** 可以移動的方向是 1，其他是 0。沒有指定軸時，在水平面上移動。 */
  private moveDirections() {
    return this.axis === undefined ? new Vector3(1, 0, 1) : new Vector3().setComponent(this.axis, 1);
  }

  /** 由物理引擎鎖住不該動的方向，碰撞時才不會偏掉。 */
  private applyLocks() {
    if (!this.held) return;
    const { body } = this.held;
    const [x, y, z] = [0, 1, 2].map((i) => this.axis === undefined || this.axis === i);
    if (this.target) {
      body.setEnabledRotations(false, false, false, true);
      const free = this.moveDirections();
      body.setEnabledTranslations(!!free.x, !!free.y, !!free.z, true);
      this.target.copy(body.translation());
    } else {
      body.setEnabledRotations(x, y, z, true);
      body.setEnabledTranslations(false, false, false, true);
      this.pending.multiply(new Vector3(+x, +y, +z));
    }
  }

  step(seconds: number) {
    this.time = Math.min(this.time + seconds, MAX_CATCH_UP);
    while (this.time >= STEP) {
      this.time -= STEP;
      this.substep();
    }
  }

  private substep() {
    for (const die of this.items) {
      if (die !== this.held) this.slowDown(die.body);
    }
    if (this.held && this.target) {
      const velocity = this.target.clone().sub(this.held.body.translation() as Vector3)
        .multiply(this.moveDirections()).divideScalar(FOLLOW_TIME).clampLength(0, MAX_MOVE_SPEED);
      if (velocity.length() < 1e-3) velocity.set(0, 0, 0);
      this.held.body.setLinvel(velocity, true);
    } else if (this.held) {
      const velocity = this.pending.clone().divideScalar(FOLLOW_TIME).clampLength(0, MAX_SPEED);
      if (velocity.length() < 1e-3) velocity.set(0, 0, 0);
      this.held.body.setAngvel(velocity, true);
      this.pending.addScaledVector(velocity, -STEP);
    }

    const isStill = ({ body }: Die) => [body.angvel(), body.linvel()].every((v) => !v.x && !v.y && !v.z);
    if (this.items.every(isStill)) return;
    const before = this.items.map(({ body }) => ({ rotation: body.rotation(), center: body.translation() }));
    this.world.step();
    if (this.held && this.target) this.slideOut(this.held);
    this.undoOverlaps(before);
  }

  private slowDown(body: RAPIER.RigidBody) {
    const velocity = new Vector3().copy(body.angvel());
    const speed = velocity.length();
    const next = Math.min(MAX_SPEED, Math.max(0, speed * (1 - DRAG_RATE * STEP) - FRICTION * STEP));
    body.setAngvel(speed ? velocity.multiplyScalar(next / speed) : velocity, true);
  }

  /** 移動中的骰子壓進隔壁時，沿著接觸面的方向推出來，這樣才能順著隔壁滑過去，不會黏住。 */
  private slideOut({ body }: Die) {
    const directions = this.moveDirections();
    for (let n = 0; n < 4; n++) {
      let deepest: { depth: number; push: Vector3 } | undefined;
      for (const other of this.items) {
        if (other.body === body) continue;
        const contact = this.contact(body, other.body);
        if (!contact || -contact.distance <= TOUCH) continue;
        if (deepest && -contact.distance <= deepest.depth) continue;
        deepest = { depth: -contact.distance, push: new Vector3().copy(contact.normal2) };
      }
      if (!deepest) return;
      const { depth, push } = deepest;
      const direction = push.clone().multiply(directions);
      const along = direction.dot(push);
      if (along < 0.05) return; // 接觸面幾乎平行於可移動的方向，推不開
      body.setTranslation(direction.multiplyScalar((depth - TOUCH / 2) / along).add(body.translation() as Vector3), true);
    }
  }

  /** 物理引擎容許些微重疊。超過上限時，把那幾顆退回上一步的角度和位置。 */
  private undoOverlaps(before: { rotation: RAPIER.Rotation; center: RAPIER.Vector }[]) {
    const undone = new Set<number>();
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 0; i < this.items.length; i++) {
        for (let j = i + 1; j < this.items.length; j++) {
          if (undone.has(i) && undone.has(j)) continue;
          if (this.overlap(this.items[i].body, this.items[j].body) <= OVERLAP_LIMIT) continue;
          for (const k of [i, j]) {
            undone.add(k);
            this.items[k].body.setRotation(before[k].rotation, true);
            this.items[k].body.setTranslation(before[k].center, true);
          }
          changed = true;
        }
      }
    }
  }

  private overlap(a: RAPIER.RigidBody, b: RAPIER.RigidBody) {
    return -(this.contact(a, b)?.distance ?? 0);
  }

  private contact(a: RAPIER.RigidBody, b: RAPIER.RigidBody) {
    if (new Vector3().copy(a.translation()).distanceTo(b.translation() as Vector3) > REACH) return null;
    return this.shape.contactShape(a.translation(), a.rotation(), this.shape, b.translation(), b.rotation(), 0);
  }
}
