import './style.css';
import { MAX_DICE, type Vec3 } from './layout';
import { DiceWorld } from './physics';
import { DiceScene } from './scene';
import { describeDice, formatJson } from './state';

const JSON_INTERVAL = 100;
const ZOOM_STEP = 1.2;
const LEFT = 0;
const MIDDLE = 1;
const RIGHT = 2;
/** PointerEvent.buttons 裡，每個按鍵對應的位元 */
const BUTTON_BIT = { [LEFT]: 1, [MIDDLE]: 4, [RIGHT]: 2 } as Record<number, number>;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('view');
const addButtons = { right: $<HTMLButtonElement>('add-right'), left: $<HTMLButtonElement>('add-left') };
const removeButton = $<HTMLButtonElement>('remove');
const copyButton = $<HTMLButtonElement>('copy');
const output = $('json');

const [world, scene] = await Promise.all([DiceWorld.create(), DiceScene.create(canvas)]);
let selected: number | undefined;

// ---- 滑鼠 ----

let drag: { button: number; x: number; y: number } | undefined;
/** 目前按住的軸，0、1、2 是 X、Y、Z；同時按住多個時，以最後按下的為準。 */
let axisKeys: number[] = [];
/** 按住 Ctrl 移動骰子時，這一段移動的起點。 */
let move: { x: number; y: number; center: Vec3; axis: number | undefined } | undefined;

canvas.addEventListener('pointerdown', (event) => {
  if (!(event.button in BUTTON_BIT)) return;
  canvas.setPointerCapture(event.pointerId);
  canvas.dataset.dragging = '';
  drag = { button: event.button, x: event.clientX, y: event.clientY };
  if (event.button === LEFT) {
    selected = scene.pick(event.clientX, event.clientY);
    if (selected !== undefined) world.grab(selected);
    world.lockAxis(axisKeys.at(-1));
  }
});

canvas.addEventListener('pointermove', (event) => {
  if (!drag) return;
  if (!(event.buttons & BUTTON_BIT[drag.button])) return endDrag();
  if (drag.button === LEFT && selected !== undefined && event.ctrlKey) moveDie(selected, drag, event);
  else if (move) stopMoving();
  const dx = event.clientX - drag.x;
  const dy = event.clientY - drag.y;
  drag.x = event.clientX;
  drag.y = event.clientY;
  if (drag.button === LEFT && !move) world.drag(scene.dragRotation(dx, dy, axisKeys.at(-1)));
  if (drag.button === RIGHT) scene.pan(dx, dy);
  if (drag.button === MIDDLE) scene.zoom(Math.exp(-dy * 0.006));
});

function moveDie(id: number, from: { x: number; y: number }, to: PointerEvent) {
  const axis = axisKeys.at(-1);
  if (!move || move.axis !== axis) {
    move = { x: from.x, y: from.y, center: world.dice().find((d) => d.id === id)!.center, axis };
    world.setMoving(true);
  }
  const position = scene.dragPosition(move, { x: to.clientX, y: to.clientY }, move.center, axis);
  if (position) world.moveTo(position);
}

function stopMoving() {
  move = undefined;
  world.setMoving(false);
}

function endDrag() {
  drag = undefined;
  move = undefined;
  delete canvas.dataset.dragging;
  world.release();
}

// 放開、取消、視窗失去焦點都會觸發，不管滑鼠停在哪裡
canvas.addEventListener('lostpointercapture', endDrag);

// 平移時可能在 JSON 視窗上放開，也不跳出右鍵選單；直接在 JSON 視窗上按右鍵則照常
let panning = false;
addEventListener('pointerdown', (event) => {
  panning = event.target === canvas && event.button === RIGHT;
}, { capture: true });
addEventListener('contextmenu', (event) => {
  if (panning || event.target === canvas) event.preventDefault();
});

// 避免按中鍵時出現瀏覽器的自動捲動
canvas.addEventListener('mousedown', (event) => event.preventDefault());
canvas.addEventListener('wheel', (event) => {
  event.preventDefault();
  scene.zoom(Math.exp(-event.deltaY * 0.001));
}, { passive: false });

// ---- 按住 X、Y、Z 時，只繞那一軸轉，或只沿那一軸移動 ----

// 用 code 而不是 key：中文輸入法開啟時，key 不會是 x、y、z
addEventListener('keydown', (event) => setAxisKey(event.code, true));
addEventListener('keyup', (event) => setAxisKey(event.code, false));
// 切到別的視窗時收不到放開按鍵的事件
addEventListener('blur', () => {
  axisKeys = [];
  world.lockAxis(undefined);
});

function setAxisKey(code: string, down: boolean) {
  const axis = ['KeyX', 'KeyY', 'KeyZ'].indexOf(code);
  if (axis < 0 || down === axisKeys.includes(axis)) return;
  axisKeys = axisKeys.filter((a) => a !== axis);
  if (down) axisKeys.push(axis);
  world.lockAxis(axisKeys.at(-1));
}

// ---- 按鈕 ----

function updateButtons() {
  const count = world.dice().length;
  for (const button of Object.values(addButtons)) {
    button.disabled = count === MAX_DICE;
    button.title = button.disabled ? `最多 ${MAX_DICE} 顆` : '';
  }
  removeButton.disabled = count === 0;
}

for (const handedness of ['right', 'left'] as const) {
  addButtons[handedness].addEventListener('click', () => {
    world.add(handedness);
    updateButtons();
  });
}

removeButton.addEventListener('click', () => {
  const id = selected ?? Math.max(...world.dice().map((d) => d.id));
  world.remove(id);
  selected = undefined;
  updateButtons();
});

$('zoom-in').addEventListener('click', () => scene.zoom(ZOOM_STEP));
$('zoom-out').addEventListener('click', () => scene.zoom(1 / ZOOM_STEP));

let copyTimer = 0;
/** 複製失敗後，保留選取的文字，讓使用者按 Ctrl+C */
let keepSelection = false;
copyButton.addEventListener('click', async () => {
  keepSelection = false;
  updateJson();
  try {
    await navigator.clipboard.writeText(output.textContent!);
    copyButton.textContent = '已複製';
  } catch {
    keepSelection = true;
    getSelection()!.selectAllChildren(output);
    copyButton.textContent = '複製失敗，請按 Ctrl+C';
  }
  clearTimeout(copyTimer);
  copyTimer = window.setTimeout(() => {
    copyButton.textContent = '複製 JSON';
    keepSelection = false;
  }, keepSelection ? 6000 : 2500);
});

// ---- 畫面更新 ----

function updateJson() {
  const text = formatJson(describeDice(world.dice(), scene.view()));
  // 內容沒變就不更新，才不會清掉使用者選取的文字
  if (text !== output.textContent) output.textContent = text;
}

function resize() {
  const panel = document.querySelector('.panel')!.getBoundingClientRect();
  const bottom = document.querySelector('.bottom')!.getBoundingClientRect();
  scene.resize(innerWidth, innerHeight, Math.round(panel.left), bottom);
}

addEventListener('resize', resize);
resize();
world.add();
updateButtons();

let previousTime = performance.now();
let jsonTime = -Infinity;

function frame(time: number) {
  world.step(Math.max(0, time - previousTime) / 1000);
  previousTime = time;
  scene.sync(world.dice(), selected);
  scene.render();
  if (time - jsonTime >= JSON_INTERVAL && !keepSelection) {
    jsonTime = time;
    updateJson();
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
