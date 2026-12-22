// 用本機的 Chrome 斷網開啟 dist/index.html，實際操作滑鼠和按鈕。
// 執行：npm run build && npm run e2e
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const URL = pathToFileURL('dist/index.html').href;
const OUTPUT = 'tests/e2e-output';
mkdirSync(OUTPUT, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome' });
const distance = ({ camera: { position: p, target: t } }) => Math.hypot(...p.map((x, i) => x - t[i]));
const byId = (json, id) => json.dice.find((d) => d.id === id);

/** 開一個獨立的頁面，附上這份測試用得到的操作。 */
async function open(viewport = { width: 1440, height: 860 }) {
  const context = await browser.newContext({ viewport, permissions: ['clipboard-read', 'clipboard-write'] });
  await context.setOffline(true);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()));
  page.on('request', (r) => /^(file|data|blob):/.test(r.url()) || problems.push(`連網：${r.url()}`));
  await page.goto(URL);
  await page.waitForFunction(() => document.querySelector('#json').textContent);

  const json = async () => JSON.parse(await page.textContent('#json'));
  return {
    page,
    problems,
    json,
    /** 等骰子停下來：至少 0.5 秒、而且畫面更新過 10 格，JSON 都沒有變。 */
    async settle() {
      const text = await page.evaluate(() => new Promise((resolve) => {
        const output = document.querySelector('#json');
        let last = '';
        let since = 0;
        let frames = 0;
        requestAnimationFrame(function check(time) {
          if (output.textContent !== last) {
            last = output.textContent;
            since = time;
            frames = 0;
          }
          if (++frames > 10 && time - since > 500) resolve(last);
          else requestAnimationFrame(check);
        });
      }));
      return JSON.parse(text);
    },
    /** 骰子在畫面上的中心。 */
    async centerOf(id) {
      const faces = byId(await json(), id).visibleFaces.flatMap((f) => f.corners);
      return [0, 1].map((i) => faces.reduce((sum, p) => sum + p[i], 0) / faces.length);
    },
    async drag(button, [x, y], [dx, dy], hold = 0) {
      await page.mouse.move(x, y);
      await page.mouse.down({ button });
      for (let i = 1; i <= 10; i++) await page.mouse.move(x + (dx * i) / 10, y + (dy * i) / 10);
      await page.waitForTimeout(hold);
      await page.mouse.up({ button });
    },
  };
}

const axisColours = (area) => ({
  red: [area, 'r - Math.max(g, b) > 30'],
  green: [area, 'g - Math.max(r, b) > 20'],
  blue: [area, 'b - Math.max(r, g) > 30'],
});

/** 截圖後，計算每個範圍裡有多少像素符合條件。queries：{ 名稱: [[x, y, 寬, 高], 用 r、g、b 寫的條件] } */
async function countPixels(page, queries) {
  const png = (await page.screenshot()).toString('base64');
  return page.evaluate(async ({ png, queries }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0);
    return Object.fromEntries(Object.entries(queries).map(([name, [area, condition]]) => {
      const matches = new Function('r', 'g', 'b', `return ${condition}`);
      const { data } = context.getImageData(...area);
      let n = 0;
      for (let i = 0; i < data.length; i += 4) if (matches(data[i], data[i + 1], data[i + 2])) n++;
      return [name, n];
    }));
  }, { png, queries });
}

/** 從 before 轉到 after 的轉軸（單位向量）和角度（弧度）。 */
function turnBetween(before, after) {
  const [ax, ay, az, aw] = byId(after, 1).rotation.quaternion;
  const [bx, by, bz, bw] = byId(before, 1).rotation.quaternion.map((v, i) => (i < 3 ? -v : v));
  const v = [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
  ];
  const length = Math.hypot(...v);
  return { axis: v.map((x) => x / length), angle: 2 * Math.atan2(length, Math.abs(aw * bw - ax * bx - ay * by - az * bz)) };
}

/** 只靠 JSON 文字畫出 SVG，模擬 AI 的做法。 */
function redraw(json, extra = '') {
  const pipRadius = json.model.pipDiameterPerEdge / 2;
  const points = (list) => list.map((p) => p.join(',')).join(' ');
  const shapes = json.drawOrder.flatMap((id) =>
    byId(json, id).visibleFaces.map((face) => {
      const [a, b, , d] = face.corners;
      // 點是面上的圓，跟著面一起變形成橢圓
      const matrix = [b[0] - a[0], b[1] - a[1], d[0] - a[0], d[1] - a[1]].join(' ');
      const pips = face.pips.map(([x, y]) =>
        `<circle r="${pipRadius}" fill="${face.pipColor}" transform="matrix(${matrix} ${x} ${y})"/>`);
      return `<polygon points="${points(face.corners)}" fill="${json.model.bodyColor}" stroke="#8894a6"/>${pips.join('')}`;
    }),
  );
  const { width, height, background } = json.image;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`
    + `<rect width="100%" height="100%" fill="${background}"/>${extra}${shapes.join('')}</svg>`;
}

/** 在截圖中找出每個點的實際位置，回傳和 JSON 座標的距離（像素）。 */
async function pipErrors(page, screenshot, svg, json) {
  return page.evaluate(async ({ png, svg, json }) => {
    const pixels = async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = json.image.width;
      canvas.height = json.image.height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, canvas.width, canvas.height).data;
    };
    const [real, drawn] = await Promise.all([
      pixels(`data:image/png;base64,${png}`),
      pixels(`data:image/svg+xml,${encodeURIComponent(svg)}`),
    ]);
    const isPip = (data, i, red) => (red
      ? data[i] - Math.max(data[i + 1], data[i + 2]) > 50 // 反光處會變淺，但仍偏紅
      : Math.max(data[i], data[i + 1], data[i + 2]) < 115);
    // 從中心往外找相連的同色像素，才不會算到旁邊其他骰子的點
    const centroid = (data, [cx, cy], r, red) => {
      const { width, height } = json.image;
      const queue = [[Math.round(cx), Math.round(cy)]];
      const seen = new Set();
      let n = 0, sx = 0, sy = 0;
      while (queue.length) {
        const [x, y] = queue.pop();
        const i = y * width + x;
        if (x < 0 || y < 0 || x >= width || y >= height || seen.has(i)) continue;
        seen.add(i);
        if (Math.hypot(x - cx, y - cy) > r || !isPip(data, i * 4, red)) continue;
        n++; sx += x; sy += y;
        queue.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
      }
      return n > 12 ? { n, x: sx / n, y: sy / n } : undefined;
    };
    // 點到四邊形的距離；在裡面是 0
    const distanceTo = ([x, y], corners) => {
      let inside = true;
      let nearest = Infinity;
      corners.forEach(([ax, ay], i) => {
        const [bx, by] = corners[(i + 1) % 4];
        const [dx, dy] = [bx - ax, by - ay];
        if (dx * (y - ay) - dy * (x - ax) < 0) inside = false;
        const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
        nearest = Math.min(nearest, Math.hypot(x - ax - t * dx, y - ay - t * dy));
      });
      return inside ? 0 : nearest;
    };

    const errors = [];
    for (const die of json.dice) {
      const inFront = json.drawOrder.slice(json.drawOrder.indexOf(die.id) + 1)
        .flatMap((id) => json.dice.find((d) => d.id === id).visibleFaces);
      for (const face of die.visibleFaces) {
        const [a, b, c, d] = face.corners;
        const edge = Math.max(Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(d[0] - a[0], d[1] - a[1]));
        const area = Math.abs((c[0] - a[0]) * (d[1] - b[1]) - (c[1] - a[1]) * (d[0] - b[0])) / 2;
        if (area < edge * edge * 0.3) continue; // 太斜的面，點擠成一條線，量不準
        const red = face.pipColor === '#D0021B';
        for (const pip of face.pips) {
          const r = edge * 0.125;
          // 被前面的骰子蓋到一部分的點，量不到真正的中心
          if (inFront.some((f) => distanceTo(pip, f.corners) < r)) continue;
          const expected = centroid(drawn, pip, r, red);
          const actual = centroid(real, pip, r, red);
          errors.push({ die: die.id, value: face.value, at: pip,
            error: expected && actual ? Math.hypot(actual.x - expected.x, actual.y - expected.y) : Infinity });
        }
      }
    }
    return errors;
  }, { png: screenshot.toString('base64'), svg, json });
}

/** 只有一顆骰子時，檢查截圖裡的輪廓和 JSON 的 corners 是否一致。 */
async function checkOutline(page, screenshot, json) {
  const [die] = json.dice;
  const result = await page.evaluate(async ({ png, die, background }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0);
    const faces = die.visibleFaces.map((f) => f.corners);
    const corners = faces.flat();
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    const [left, top] = [Math.floor(Math.min(...xs)) - 20, Math.floor(Math.min(...ys)) - 20];
    const [w, h] = [Math.ceil(Math.max(...xs)) + 20 - left, Math.ceil(Math.max(...ys)) + 20 - top];
    const { data } = context.getImageData(left, top, w, h);
    // 往外放寬 1.5 像素，容許邊緣的反鋸齒
    const inside = (x, y) => faces.some((f) => f.every(([ax, ay], i) => {
      const [bx, by] = f[(i + 1) % 4];
      return ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / Math.hypot(bx - ax, by - ay) > -1.5;
    }));
    let outside = 0;
    const gaps = corners.map(() => Infinity);
    for (let i = 0; i < w * h; i++) {
      // 背景和格線都偏藍，而且介於兩種顏色之間；骰子是不偏色的灰和白
      const [r, g, b] = data.subarray(i * 4, i * 4 + 3);
      if (b - r >= 4 && r >= background[0] - 40 && r <= background[0] + 3 && g > r && b > g) continue;
      const x = left + (i % w) + 0.5;
      const y = top + Math.floor(i / w) + 0.5;
      if (!inside(x, y)) outside++;
      corners.forEach(([cx, cy], k) => (gaps[k] = Math.min(gaps[k], Math.hypot(x - cx, y - cy))));
    }
    const edge = Math.max(...faces.flatMap((f) => f.map(([x, y], i) => Math.hypot(x - f[(i + 1) % 4][0], y - f[(i + 1) % 4][1]))));
    return { outside, gap: Math.max(...gaps) / edge };
  }, { png: screenshot.toString('base64'), die, background: [0xe6, 0xe8, 0xeb] });
  assert.equal(result.outside, 0, `骰子有 ${result.outside} 個像素超出 JSON 的四個角`);
  // 圓角讓實際的角往內縮，最多是邊長的 0.08 × (√3 − 1) ≈ 0.06 倍
  assert.ok(result.gap < 0.075, `骰子的角離 JSON 的位置 ${result.gap.toFixed(3)} 倍邊長`);
}

/** 比對截圖與 SVG，並存成圖檔供人工檢查。 */
async function compare({ page, settle, json: readJson }, name) {
  const json = await settle();
  const { width, height } = json.image;
  // 功能列和說明可能蓋住骰子，比對時先隱藏
  await page.addStyleTag({ content: '.bottom { visibility: hidden }' });
  const screenshot = await page.screenshot({ clip: { x: 0, y: 0, width, height } });
  assert.deepEqual(await readJson(), json, '截圖時骰子還在動');
  if (json.dice.length === 1) await checkOutline(page, screenshot, json);
  const svg = redraw(json);
  const errors = await pipErrors(page, screenshot, svg, json);
  writeFileSync(`${OUTPUT}/${name}-網頁.png`, screenshot);
  writeFileSync(`${OUTPUT}/${name}-只用JSON重畫.svg`, svg);
  const worst = Math.max(...errors.map((e) => e.error));
  assert.ok(errors.length >= 3, `可比對的點太少：${errors.length}`);
  assert.ok(worst < 1.5, `點的位置差 ${worst.toFixed(1)} 像素：${JSON.stringify(errors.filter((e) => e.error >= 1.5))}`);
  return `比對 ${errors.length} 個點，最大誤差 ${worst.toFixed(2)} 像素`;
}

const cases = {
  async '左鍵只轉骰子，鏡頭和中心不動'(app) {
    const before = await app.settle();
    await app.drag('left', await app.centerOf(1), [120, 50]);
    const after = await app.settle();
    assert.notDeepEqual(byId(after, 1).rotation, byId(before, 1).rotation);
    assert.deepEqual(byId(after, 1).center, [0, 0, 0]);
    assert.deepEqual(after.camera, before.camera);
  },

  async '骰子表面跟著滑鼠走'(app) {
    const middle = async () => {
      const { pips } = byId(await app.settle(), 1).visibleFaces.find((f) => f.value === 2);
      return [0, 1].map((i) => (pips[0][i] + pips[1][i]) / 2);
    };
    for (const [dx, dy] of [[30, 0], [0, 30]]) {
      const [x, y] = await middle();
      await app.drag('left', await app.centerOf(1), [dx, dy], 300);
      const [nx, ny] = await middle();
      const moved = dx ? nx - x : ny - y;
      assert.ok(moved > 10 && moved < 60, `滑鼠移動 ${dx}, ${dy}，表面移動 ${nx - x}, ${ny - y}`);
    }
  },

  async '按住 X、Y、Z 拖曳，只繞那一軸轉'(app) {
    const { page } = app;
    // 先轉歪，確認用的是左下角的軸，不是骰子自己的軸
    await app.drag('left', await app.centerOf(1), [50, 35], 200);
    for (const [index, key] of ['x', 'y', 'z'].entries()) {
      for (const move of [[60, 40], [40, -70]]) {
        const before = await app.settle();
        await page.keyboard.down(key);
        await app.drag('left', await app.centerOf(1), move); // 馬上放開，連慣性也要繞同一軸
        const after = await app.settle();
        await page.keyboard.up(key);
        const { axis, angle } = turnBetween(before, after);
        assert.ok(angle > 0.1, `${key}：只轉了 ${angle}`);
        assert.ok(Math.abs(axis[index]) > 0.9999, `${key}：轉軸是 ${axis}`);
      }
    }
  },

  async '拖曳到一半按下或放開 X，立刻生效；中文輸入法也能用'(app) {
    const { page } = app;
    const [x, y] = await app.centerOf(1);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 40, y + 20, { steps: 5 });
    const free = await app.settle();
    // 中文輸入法開啟時，瀏覽器給的 key 是 Process，只有 code 是 KeyX
    const press = (type) => page.evaluate((type) =>
      document.body.dispatchEvent(new KeyboardEvent(type, { key: 'Process', code: 'KeyX', bubbles: true })), type);
    await press('keydown');
    await page.mouse.move(x + 40, y + 80, { steps: 5 });
    const locked = await app.settle();
    await press('keyup');
    await page.mouse.move(x + 110, y + 80, { steps: 5 });
    const unlocked = await app.settle();
    await page.mouse.up();
    assert.ok(Math.abs(turnBetween(free, locked).axis[0]) > 0.9999);
    assert.ok(Math.abs(turnBetween(locked, unlocked).axis[0]) < 0.9);
  },

  async '按住 Ctrl 拖曳，骰子跟著滑鼠移動，角度和鏡頭不變'(app) {
    const { page } = app;
    await app.drag('left', await app.centerOf(1), [40, 30], 200);
    const before = await app.settle();
    const screen = (json) => {
      const c = byId(json, 1).center.map((v, i) => v - json.camera.position[i]);
      const t = json.camera.target.map((v, i) => v - json.camera.position[i]);
      const f = t.map((v) => v / Math.hypot(...t));
      const r = [-f[2], 0, f[0]].map((v) => v / Math.hypot(f[0], f[2]));
      const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
      const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
      const s = json.image.height / 2 / Math.tan((json.camera.fovVerticalDeg * Math.PI) / 360) / dot(c, f);
      return [json.image.width / 2 + dot(c, r) * s, json.image.height / 2 - dot(c, u) * s];
    };
    const start = screen(before);
    await page.keyboard.down('Control');
    await app.drag('left', start, [170, -90], 200);
    await page.keyboard.up('Control');
    const after = await app.settle();
    const [x, y] = screen(after);
    assert.ok(Math.hypot(x - start[0] - 170, y - start[1] + 90) < 3, `滑鼠移動 170, -90，骰子移動 ${x - start[0]}, ${y - start[1]}`);
    assert.equal(byId(after, 1).center[1], 0);
    assert.ok(turnBetween(before, after).angle < 0.001);
    assert.deepEqual(after.camera, before.camera);
  },

  async '按住 Ctrl 加 X、Y、Z，只沿那一軸移動'(app) {
    const { page } = app;
    for (const [index, key] of ['x', 'y', 'z'].entries()) {
      const before = await app.settle();
      await page.keyboard.down('Control');
      await page.keyboard.down(key);
      await app.drag('left', await app.centerOf(1), [70, -60], 200);
      await page.keyboard.up(key);
      await page.keyboard.up('Control');
      const after = await app.settle();
      byId(after, 1).center.forEach((v, i) => {
        const moved = Math.abs(v - byId(before, 1).center[i]);
        assert.ok(i === index ? moved > 0.1 : moved === 0, `${key}：第 ${i} 軸移動 ${moved}`);
      });
    }
  },

  async '拖曳到一半按下或放開 Ctrl，在移動和轉動之間切換'(app) {
    const { page } = app;
    const [x, y] = await app.centerOf(1);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 40, y, { steps: 5 });
    const turned = await app.settle();
    assert.deepEqual(byId(turned, 1).center, [0, 0, 0]);
    await page.keyboard.down('Control');
    await page.mouse.move(x + 100, y, { steps: 5 });
    const moved = await app.settle();
    assert.ok(byId(moved, 1).center[0] > 0.1);
    assert.ok(turnBetween(turned, moved).angle < 0.001);
    await page.keyboard.up('Control');
    await page.mouse.move(x + 140, y, { steps: 5 });
    const again = await app.settle();
    await page.mouse.up();
    assert.deepEqual(byId(again, 1).center, byId(moved, 1).center);
    assert.ok(turnBetween(moved, again).angle > 0.1);
  },

  async '往鏡頭方向移到底再放大，骰子仍在鏡頭前面'(app) {
    const { page } = app;
    for (const [key, move] of [[undefined, [0, 500]], ['y', [0, -500]], ['z', [-900, 500]]]) {
      await page.keyboard.down('Control');
      if (key) await page.keyboard.down(key);
      await page.mouse.move(...(await app.centerOf(1)));
      await page.mouse.down();
      const [x, y] = await app.centerOf(1);
      await page.mouse.move(x + move[0], y + move[1], { steps: 10 });
      await app.settle();
      await page.mouse.up();
      if (key) await page.keyboard.up(key);
      await page.keyboard.up('Control');
    }
    for (let i = 0; i < 10; i++) await page.click('#zoom-in');
    const json = await app.settle();
    const { position, target } = json.camera;
    const depth = byId(json, 1).center.reduce((sum, v, i) =>
      sum + (v - position[i]) * (target[i] - position[i]), 0) / distance(json);
    assert.ok(depth > 1.4, `骰子離鏡頭 ${depth}`);
    assert.ok(byId(json, 1).visibleFaces.length > 0);
  },

  async '只用 JSON 重畫：移動過的三顆'(app) {
    const { page } = app;
    await page.click('#add-right');
    await page.click('#add-right');
    await app.drag('left', await app.centerOf(1), [40, 50], 200);
    await page.keyboard.down('Control');
    await app.drag('left', await app.centerOf(3), [130, 150], 300);
    await app.drag('left', await app.centerOf(2), [-60, -130], 300);
    await page.keyboard.down('y');
    await app.drag('left', await app.centerOf(1), [0, -90], 300);
    await page.keyboard.up('y');
    await page.keyboard.up('Control');
    await page.mouse.click(60, 60);
    return compare(app, '移動過的三顆');
  },

  async '畫面下方用一行列出每個按鍵的說明，不擋住其他東西'(app) {
    const { page } = app;
    const expected = [
      '左鍵 轉動', '左鍵+X/Y/Z 單軸轉動', '左鍵+Ctrl 移動',
      '左鍵+Ctrl+X/Y/Z 單軸移動', '右鍵 平移畫面', '滾輪或中鍵 縮放',
    ];
    for (const [width, height] of [[1920, 1000], [1440, 860], [1100, 700], [960, 700], [930, 700]]) {
      await page.setViewportSize({ width, height });
      await app.settle();
      const { items, rows, overflow, hints, others } = await page.evaluate(() => {
        const box = (e) => { const { left, top, right, bottom } = e.getBoundingClientRect(); return { left, top, right, bottom }; };
        const list = document.querySelector('.hints');
        return {
          items: [...(list?.children ?? [])].map((e) => e.innerText.replace(/\s+/g, ' ').trim()),
          rows: new Set([...(list?.children ?? [])].map((e) => Math.round(box(e).top))).size,
          overflow: list && list.scrollWidth > list.clientWidth,
          hints: list && box(list),
          others: ['.toolbar', '.panel'].map((s) => box(document.querySelector(s))),
        };
      });
      assert.deepEqual(items, expected);
      assert.equal(rows, 1, `${width}：說明排成 ${rows} 行`);
      assert.equal(overflow, false, `${width}：說明超出外框`);
      assert.ok(hints.left >= 0 && hints.bottom <= height && hints.top > height / 2, `${width}：${JSON.stringify(hints)}`);
      for (const o of others) {
        assert.ok(hints.right <= o.left || hints.left >= o.right || hints.bottom <= o.top || hints.top >= o.bottom,
          `${width}：說明和其他區塊重疊`);
      }
    }
    // 9 顆都放上去時，預設畫面不會被功能列蓋到
    await page.setViewportSize({ width: 1440, height: 860 });
    for (let i = 0; i < 8; i++) await page.click('#add-right');
    const lowest = Math.max(...(await app.settle()).dice.flatMap((d) => d.visibleFaces.flatMap((f) => f.corners.map((c) => c[1]))));
    const { y: toolbarTop } = await page.locator('.toolbar').boundingBox();
    assert.ok(lowest <= toolbarTop + 8, `骰子底部 ${lowest}，功能列上緣 ${toolbarTop}`);
    // 從說明上開始拖曳，一樣可以操作畫面
    const before = await app.settle();
    const { x, y, width, height } = await page.locator('.hints').boundingBox();
    await app.drag('right', [x + width / 2, y + height / 2], [40, 0]);
    assert.notDeepEqual((await app.settle()).camera, before.camera);
  },

  async '點選骰子出現外框，點空白處消失'(app) {
    const { page } = app;
    const orange = async () =>
      (await countPixels(page, { n: [[0, 0, 1000, 760], 'r > 240 && Math.abs(g - 159) < 12 && b < 60'] })).n;
    assert.equal(await orange(), 0);
    await page.mouse.click(...(await app.centerOf(1)));
    await app.settle();
    assert.ok((await orange()) > 300);
    await page.mouse.click(60, 60);
    await app.settle();
    assert.equal(await orange(), 0);
  },

  async '背景有淡淡的格線，跟著鏡頭移動，JSON 不受影響'(app) {
    const { page } = app;
    const before = await app.settle();
    await page.click('#remove');
    const { image } = await app.settle();
    const area = [0, 0, image.width - 80, image.height - 220];
    const look = () => countPixels(page, {
      lines: [area, 'r < 0xe6 - 3'],
      strong: [area, 'r < 0xe6 - 20'],
      // 橫切畫面中間的一行，用來判斷格線有沒有移動
      ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`x${i}`, [[i * 20, 430, 20, 1], 'r < 0xe6 - 3']])),
    });
    const still = await look();
    assert.ok(still.lines > 2000, `格線只有 ${still.lines} 個像素`);
    assert.equal(still.strong, 0, '格線太明顯');
    await app.drag('right', [500, 300], [37, 23]);
    await app.settle();
    assert.notDeepEqual(await look(), still);
    assert.equal(before.image.background, '#E6E8EB');
  },

  async '直接點開根目錄的 index.html，自動跳到成品'(app) {
    const page = await app.page.context().newPage();
    await page.goto(pathToFileURL('index.html').href);
    await page.waitForURL(URL, { timeout: 5000 });
    await page.waitForFunction(() => document.querySelector('#json').textContent);
    // 成品本身不能帶有跳轉，否則單獨複製到別處會打不開
    assert.ok(!readFileSync('dist/index.html', 'utf8').includes('location.replace'));
  },

  async '選取框線固定 2 px，不隨縮放和視窗大小改變'(app) {
    const { page } = app;
    // 在骰子中心的高度橫切一條線，量左右兩側橘色的寬度；半透明的邊緣像素依比例計算
    const thickness = async () => {
      const { image } = await app.settle();
      const png = (await page.screenshot()).toString('base64');
      return page.evaluate(async ({ png, width, y }) => {
        const picture = new Image();
        picture.src = `data:image/png;base64,${png}`;
        await picture.decode();
        const canvas = document.createElement('canvas');
        canvas.width = picture.width;
        canvas.height = picture.height;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        context.drawImage(picture, 0, 0);
        const { data } = context.getImageData(0, y, width, 1);
        const sides = [0, 0];
        for (let x = 0; x < width; x++) {
          // 橘色 #ff9f1c 的紅比藍多 227；背景和骰子的紅和藍幾乎相同
          sides[x < width / 2 ? 0 : 1] += Math.max(0, data[x * 4] - data[x * 4 + 2] - 6) / 221;
        }
        return sides;
      }, { png, width: image.width, y: Math.round(image.height / 2) });
    };
    await page.mouse.click(...(await app.centerOf(1)));
    const check = async (label) => {
      for (const side of await thickness()) assert.ok(Math.abs(side - 2) < 0.6, `${label}：${side.toFixed(2)} px`);
    };
    await check('預設大小');
    for (let i = 0; i < 8; i++) await page.click('#zoom-in');
    await check('放大到最大');
    for (let i = 0; i < 12; i++) await page.click('#zoom-out');
    await check('縮到最小');
    await page.setViewportSize({ width: 1100, height: 600 });
    await check('較小的視窗');
  },

  async '平移後在 JSON 視窗上放開，不跳出右鍵選單'(app) {
    const { page } = app;
    await page.evaluate(() => {
      window.menus = [];
      addEventListener('contextmenu', (e) => setTimeout(() => window.menus.push(e.defaultPrevented)));
    });
    const menus = () => page.evaluate(() => new Promise((r) => setTimeout(() => r(window.menus.splice(0)), 100)));
    await app.drag('right', [600, 400], [600, 0]);
    assert.deepEqual(await menus(), [true]);
    await app.drag('right', [300, 300], [20, 0]);
    assert.deepEqual(await menus(), [true]);
    // 直接在 JSON 視窗上按右鍵，仍可使用瀏覽器選單
    await page.mouse.click(1200, 400, { button: 'right' });
    assert.deepEqual(await menus(), [false]);
  },

  async '視窗變窄時，座標軸和按鈕都不被遮住'(app) {
    const { page } = app;
    await page.click('#remove');
    await app.settle();
    const { height } = page.viewportSize();
    const full = await countPixels(page, axisColours([0, height - 130, 130, 130]));
    for (const width of [880, 768, 683, 500]) {
      await page.setViewportSize({ width, height });
      await app.settle();
      const now = await countPixels(page, axisColours([0, height - 330, 130, 330]));
      for (const colour of Object.keys(full)) {
        assert.ok(now[colour] > full[colour] * 0.9, `寬 ${width}：${colour} ${full[colour]} → ${now[colour]}`);
      }
      const hidden = await page.evaluate(() => [...document.querySelectorAll('button')].filter((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return [[4, height / 2], [width - 4, height / 2]].some(([dx, dy]) => document.elementFromPoint(x + dx, y + dy) !== button);
      }).map((button) => button.id));
      assert.deepEqual(hidden, [], `寬 ${width}：按不到的按鈕`);
    }
  },

  async '左鍵拖曳空白處沒有作用'(app) {
    const before = await app.settle();
    await app.drag('left', [120, 120], [200, 200]);
    assert.deepEqual(await app.settle(), before);
  },

  async '右鍵平移鏡頭，方向不變，骰子不轉'(app) {
    const before = await app.settle();
    const [x, y] = await app.centerOf(1);
    await app.drag('right', [x, y], [150, -80]);
    const after = await app.settle();
    const moved = after.camera.target.map((v, i) => v - before.camera.target[i]);
    assert.ok(Math.hypot(...moved) > 0.5);
    after.camera.position.forEach((v, i) => assert.ok(Math.abs(v - before.camera.position[i] - moved[i]) < 0.003));
    assert.deepEqual(byId(after, 1).rotation, byId(before, 1).rotation);
    // 骰子跟著滑鼠走
    const [nx, ny] = await app.centerOf(1);
    assert.ok(Math.abs(nx - x - 150) < 15 && Math.abs(ny - y + 80) < 15, `移到 ${nx - x}, ${ny - y}`);
  },

  async '滾輪、中鍵、縮放按鈕'(app) {
    const { page } = app;
    let last = distance(await app.settle());
    const expectChange = async (label, sign) => {
      const now = distance(await app.settle());
      assert.ok(Math.sign(now - last) === sign, `${label}：${last} → ${now}`);
      last = now;
    };
    await page.mouse.move(400, 300);
    await page.mouse.wheel(0, -200);
    await expectChange('滾輪往前是放大', -1);
    await page.mouse.wheel(0, 300);
    await expectChange('滾輪往後是縮小', 1);
    await app.drag('middle', [400, 400], [0, -60]);
    await expectChange('中鍵往上是放大', -1);
    await app.drag('middle', [400, 300], [0, 60]);
    await expectChange('中鍵往下是縮小', 1);
    await page.click('#zoom-in');
    await expectChange('+ 是放大', -1);
    await page.click('#zoom-out');
    await expectChange('− 是縮小', 1);
  },

  async '新增左旋和新增右旋，各自加入那一種骰子'(app) {
    const { page } = app;
    assert.deepEqual((await app.settle()).dice.map((d) => d.handedness), ['right']);
    await page.click('#add-left');
    await page.click('#add-right');
    const json = await app.settle();
    assert.deepEqual(json.dice.map((d) => d.handedness), ['right', 'left', 'right']);
    // 1 朝上時，右旋的 2 在 3 的左邊，左旋的 2 在 3 的右邊
    for (const die of json.dice) {
      const x = (value) => die.visibleFaces.find((f) => f.value === value).corners.reduce((sum, c) => sum + c[0], 0);
      assert.equal(x(2) < x(3), die.handedness === 'right');
    }
  },

  async '左旋骰子一樣可以點選、轉動、刪除'(app) {
    const { page } = app;
    await page.click('#add-left');
    const before = await app.settle();
    await app.drag('left', await app.centerOf(2), [40, 30], 200);
    const after = await app.settle();
    assert.notDeepEqual(byId(after, 2).rotation, byId(before, 2).rotation);
    assert.deepEqual(byId(after, 1), byId(before, 1));
    await page.click('#remove');
    assert.deepEqual((await app.settle()).dice.map((d) => d.id), [1]);
  },

  async '只用 JSON 重畫：一顆左旋，轉到每一面都朝上過'(app) {
    const { page } = app;
    await page.click('#add-left');
    await app.settle();
    await page.mouse.click(...(await app.centerOf(1)));
    await page.click('#remove');
    const seen = new Set();
    const notes = [];
    for (const [i, move] of [[25, 20], [150, 60], [140, -50], [30, 190], [60, 170]].entries()) {
      await app.drag('left', await app.centerOf(2), move, 200);
      await page.mouse.click(60, 60);
      (await app.settle()).dice[0].visibleFaces.forEach((f) => seen.add(f.value));
      notes.push(await compare(app, `一顆左旋-${i + 1}`));
    }
    assert.equal(seen.size, 6, `只看到 ${[...seen]}`);
    return notes.at(-1);
  },

  async '只用 JSON 重畫：左旋和右旋混放'(app) {
    const { page } = app;
    for (const id of ['#add-left', '#add-right', '#add-left']) await page.click(id);
    for (const [id, move] of [[1, [40, 50]], [2, [-70, 40]], [3, [60, -50]], [4, [50, 70]]]) {
      await app.settle();
      await app.drag('left', await app.centerOf(id), move, 200);
    }
    await page.mouse.click(60, 60);
    return compare(app, '左旋和右旋混放');
  },

  async '新增到 9 顆為止，刪到 0 顆為止'(app) {
    const { page } = app;
    for (let i = 0; i < 12; i++) await page.click('#add-right', { force: true });
    assert.equal((await app.settle()).dice.length, 9);
    assert.ok(await page.isDisabled('#add-right'));
    assert.ok(await page.isDisabled('#add-left'));
    await page.click('#remove');
    assert.deepEqual((await app.settle()).dice.map((d) => d.id), [1, 2, 3, 4, 5, 6, 7, 8]);
    for (let i = 0; i < 8; i++) await page.click('#remove');
    assert.deepEqual((await app.settle()).dice, []);
    assert.ok(await page.isDisabled('#remove'));
    await page.click('#add-right');
    assert.equal((await app.settle()).dice.length, 1);
  },

  async 'XYZ 軸只出現在左下角'(app) {
    const { page } = app;
    await page.click('#remove');
    const { image } = await app.settle();
    const { height } = page.viewportSize();
    const found = await countPixels(page, {
      ...axisColours([0, height - 130, 130, 130]),
      // 沒有骰子時，其餘畫面只有灰色的背景和格線，沒有彩色
      elsewhere: [[0, 0, image.width - 80, height - 220], 'Math.max(r, g, b) - Math.min(r, g, b) > 20'],
    });
    assert.ok(Math.min(found.red, found.green, found.blue) > 20, `左下角缺少座標軸：${JSON.stringify(found)}`);
    assert.equal(found.elsewhere, 0, `左下角以外還有 ${found.elsewhere} 個彩色像素`);
  },

  async '刪除點選的那一顆'(app) {
    const { page } = app;
    await page.click('#add-right');
    await page.click('#add-right');
    await app.settle();
    await page.mouse.click(...(await app.centerOf(2)));
    await page.click('#remove');
    assert.deepEqual((await app.settle()).dice.map((d) => d.id), [1, 3]);
  },

  async '在 JSON 視窗上或視窗外放開，骰子不會黏著滑鼠'(app) {
    const { page } = app;
    for (const release of [[1200, 400], [-50, 300]]) {
      await page.mouse.move(...(await app.centerOf(1)));
      await page.mouse.down();
      await page.mouse.move(...release, { steps: 5 });
      await page.mouse.up();
      const stopped = await app.settle();
      await page.mouse.move(...(await app.centerOf(1)));
      await page.mouse.move(300, 500, { steps: 5 });
      assert.deepEqual(await app.settle(), stopped);
    }
  },

  async '只用 JSON 重畫：一顆'(app) {
    await app.drag('left', await app.centerOf(1), [-30, 25], 200);
    await app.page.mouse.click(60, 60);
    return compare(app, '一顆');
  },

  async '只用 JSON 重畫：五顆，含平移與縮放'(app) {
    const { page } = app;
    for (let i = 0; i < 4; i++) await page.click('#add-right');
    await page.click('#zoom-in');
    await app.drag('right', [100, 100], [-40, -30]);
    for (const [id, move] of [[1, [60, 80]], [2, [-90, 30]], [3, [80, -40]], [4, [50, 50]], [5, [-60, -70]]]) {
      await app.settle();
      await app.drag('left', await app.centerOf(id), move, 200);
    }
    await page.mouse.click(60, 60);
    return compare(app, '五顆');
  },

  async '只用 JSON 重畫：改變視窗大小之後'(app) {
    await app.drag('left', await app.centerOf(1), [-60, 70], 200);
    await app.page.setViewportSize({ width: 1000, height: 640 });
    await app.page.mouse.click(40, 40);
    return compare(app, '改變視窗大小');
  },

  async '複製的內容等於視窗裡的 JSON'(app) {
    const { page } = app;
    await page.click('#copy');
    await page.waitForFunction(() => document.querySelector('#copy').textContent === '已複製');
    const copied = (await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n');
    assert.equal(copied, await page.textContent('#json'));
  },

  async '瀏覽器拒絕複製時，顯示失敗並選取全文'(app) {
    const { page } = app;
    await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error('denied')); });
    await page.click('#copy');
    await page.waitForFunction(() => document.querySelector('#copy').textContent.includes('複製失敗'));
    assert.deepEqual(JSON.parse(await page.evaluate(() => getSelection().toString())), await app.json());
    // 骰子還在轉時，選取的文字也要保留到使用者按下 Ctrl+C
    await page.waitForFunction(() => document.querySelector('#copy').textContent === '複製 JSON');
    await app.drag('left', await app.centerOf(1), [200, 0]);
    await page.click('#copy');
    await page.waitForTimeout(500);
    assert.ok((await page.evaluate(() => getSelection().toString())).length > 500, '選取的文字被清掉');
  },
};

const results = await Promise.all(
  Object.entries(cases).map(async ([name, run]) => {
    try {
      const app = await open();
      const note = await run(app);
      assert.deepEqual(app.problems, [], '主控台錯誤或連網');
      await app.page.context().close();
      return { ok: true, line: `✓ ${name}${note ? `（${note}）` : ''}` };
    } catch (error) {
      return { ok: false, line: `✗ ${name}\n    ${error.message.replaceAll('\n', '\n    ')}` };
    }
  }),
);
await browser.close();
for (const { line } of results) console.log(line);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} 項通過，${failed} 項失敗`);
process.exitCode = failed ? 1 : 0;
