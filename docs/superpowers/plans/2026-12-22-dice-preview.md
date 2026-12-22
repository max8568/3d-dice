# 3D 骰子預覽工具 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans（在同一個 session 內逐項執行）。用 `- [ ]` 追蹤。

**Goal:** 一個點兩下就能開的 HTML 檔，可以轉動、新增、刪除骰子，並即時輸出 AI 能照著重畫的 JSON。

**Architecture:** `die-spec.json` 是骰子尺寸、點數位置、顏色的唯一來源，Blender 腳本和網頁都讀它。物理（Rapier）、JSON 產生、畫面（Three.js）各自獨立，`main.ts` 負責串接。Vite 把所有內容打包進單一 HTML。

**Tech Stack:** Vite 8、TypeScript、Three.js 0.188、@dimforge/rapier3d-compat 0.21、vite-plugin-singlefile、Vitest、Playwright（使用本機 Chrome）、Blender 5.3.1

**Spec:** `docs/superpowers/specs/2026-12-22-dice-preview-design.md`

## Global Constraints

- 背景 `#E6E8EB`；骰子 `#FFFFFF`；1 和 4 的點 `#D0021B`，其餘 `#1A1A1A`
- 邊長 1、圓角 0.08、點直徑 0.2；中心間距 1.38；最多 9 顆
- 零旋轉時：+Y=1、-Y=6、+Z=2、-Z=5、+X=3、-X=4；右手座標，Y 朝上
- 成品 `dist/index.html` 為單一檔案，斷網以 `file://` 開啟時功能正常
- 不做 spec「不做」清單裡的功能；資料夾不是 git repo，不 commit

## Review Focus

1. 拖曳時滑鼠移到面板上或視窗外才放開：骰子要正常放開，不會繼續跟著滑鼠（Task 5）
2. 連按新增超過 9 次：停在 9 顆，按鈕停用（Task 2、5）
3. 改變視窗大小後：JSON 座標仍對得上畫面（Task 5）
4. 分頁切到背景很久再回來：骰子不會瞬間跳動或重疊（Task 2）
5. 瀏覽器拒絕寫入剪貼簿：按鈕要顯示複製失敗（Task 5）

---

### Task 1: 骰子規格與 Blender 模型

**Files:** Create `src/die-spec.json`、`blender/make_dice.py`、`src/assets/dice.glb`（產出）、`tests/model.test.ts`、專案設定檔

**Interfaces — Produces:**
- `die-spec.json`: `{ edge, cornerRadius, pipDiameter, pipDepth, bodyColor, faces: [{ value, axis, normal, u, v, pipColor, pips: [a,b][] }] }`。`normal/u/v` 為 Y 朝上的單位向量且 `u × v = normal`；點的位置是 `normal*0.5 + u*a + v*b`
- `dice.glb`: 單一物件，材質名 `body`、`pip-red`、`pip-black`

- [x] 測試：`faces` 對面相加為 7；1→2→3 的法向量行列式為 +1（逆時針）；每面 `pips.length === value`；`u × v = normal`
- [x] 測試：解析 GLB，外框為 ±0.5（誤差 0.001）；三種材質都在；`pip-red` 只出現在 +Y、-X 面，`pip-black` 只出現在其餘四面
- [x] 寫 `make_dice.py`：方塊加 bevel，用球面做 boolean 挖出點，匯出 GLB。執行 `blender --background --factory-startup --python blender/make_dice.py`
- [x] `npx vitest run tests/model.test.ts` 全過

### Task 2: 物理

**Files:** Create `src/layout.ts`、`src/physics.ts`、`tests/physics.test.ts`、`tests/stress.test.ts`、`tests/geometry.ts`、`tests/helpers.ts`

**Interfaces — Produces:**
- `layout.ts`: `SPACING = 1.38`、`MAX_DICE = 9`、`slotPosition(slot: number): Vec3`、`type Vec3`、`type Quat`（x, y, z, w）
- `physics.ts`: `class DiceWorld { static create(): Promise<DiceWorld>; dice(): DieState[]; add(): boolean; remove(id: number): void; grab(id: number): void; drag(rotation: Vec3): void; release(): void; step(seconds: number): void }`
- `DieState = { id: number; center: Vec3; quaternion: Quat }`

- [x] 測試：連續 `add()` 12 次，回傳 9 次 `true`、3 次 `false`，共 9 顆
- [x] 測試：放開後角度繼續增加，10 秒內完全停止
- [x] 測試：兩顆相鄰，轉動 1 號後 2 號的角度會改變，中心不變
- [x] 測試：9 顆、固定亂數種子、模擬 60 秒快速拖曳；每一步用測試自己寫的幾何距離計算重疊，最大值 ≤ 0.01；中心座標完全相等
- [x] 測試：1 號轉到任意角度時 `add()` 立刻放入，重疊為 0
- [x] 測試：9 顆都轉歪時，按住的骰子至少轉到拖曳量的 80%
- [x] 測試：`step(3600)` 不會丟出錯誤、不重疊，且旋轉量不超過 0.1 秒份
- [x] 測試：拖曳中 `remove()` 同一顆，之後 `drag`、`step`、`release` 都不丟出錯誤
- [x] 實作：鎖住平移的 `roundCuboid`、固定步長 1/240 秒、轉速上限；重疊超過上限時退回上一步
- [x] `npx vitest run tests/physics.test.ts` 全過

### Task 3: JSON

**Files:** Create `src/state.ts`、`tests/state.test.ts`

**Interfaces — Produces:**
- `type View = { width: number; height: number; position: Vec3; target: Vec3; fov: number }`
- `describeDice(dice: DieState[], view: View): DiceJson`，欄位照 spec 的 JSON 範例；`formatJson(json: DiceJson): string`，數字陣列寫在同一行

- [x] 測試：鏡頭 (4,3,5)、零旋轉時看得見的面是 1、2、3；繞 Y 轉 90° 後是 1、2、4 或依規格推得的面
- [x] 測試：只用 JSON 的 `camera`、`center`、`size`、`quaternion`，以測試自己寫的投影公式算出的角，和 `corners` 相差 ≤ 0.2 像素
- [x] 測試：`eulerDeg` 依 XYZ 還原後和 `quaternion` 相同；`corners` 在畫面上為順時針；`drawOrder` 由遠到近
- [x] 測試：`JSON.parse(formatJson(x))` 等於 `x`；0 顆骰子時 `dice` 和 `drawOrder` 為空陣列
- [x] `npx vitest run tests/state.test.ts` 全過

### Task 4: 畫面與操作

**Files:** Create `index.html`、`src/style.css`、`src/scene.ts`、`src/main.ts`

**Interfaces — Consumes:** Task 1 到 3 全部。**Produces（給 e2e 用的元素）:** `#view`（canvas）、`#add`、`#remove`、`#zoom-in`、`#zoom-out`、`#copy`、`#json`

- [x] `scene.ts`：載入 GLB、畫 XYZ 軸與標籤、選取外框、平移、縮放、點選判斷。JSON 視窗左邊那塊是取景範圍，用 `setViewOffset` 讓它和 JSON 的 `image` 一致
- [x] `main.ts`：左鍵轉動與選取、右鍵平移、滾輪與中鍵縮放、按鈕、每 0.1 秒更新 JSON、複製
- [x] `style.css`：霧面玻璃功能列與 JSON 視窗
- [x] `npm run typecheck`、`npm run build` 成功，`dist/` 只有一個 HTML 檔

### Task 5: Chrome 實測

**Files:** Create `scripts/e2e.mjs`、`README.md`

各組測試互不相依，用不同的瀏覽器 context 同時執行，全部斷網並以 `file://` 開啟 `dist/index.html`。

- [x] 操作：左鍵只改骰子角度、不改鏡頭；右鍵只改鏡頭位置且方向不變；滾輪、中鍵、兩個縮放按鈕都會改變鏡頭距離；新增、刪除、選取後刪除
- [x] 重畫：只用 `#json` 的文字產生 SVG，和截圖比對角與點的位置；存下並排圖供人工檢查
- [x] Review Focus 1、2、3、5
- [x] 沒有 console 錯誤、沒有任何網路請求
- [x] README：怎麼開、怎麼操作、怎麼重新產生模型
