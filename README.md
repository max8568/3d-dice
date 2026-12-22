# 3D 骰子預覽

在瀏覽器裡轉動骰子，再把 JSON 複製給 AI，AI 就能依座標畫出同樣大小、同樣角度的骰子。

## 使用

線上版：https://max8568.github.io/3d-dice/

也可以下載後點兩下 `dist/index.html`，不用連網。根目錄的 `index.html` 是開發用的原始檔，直接點開會自動跳到 `dist/index.html`。

| 操作 | 結果 |
|---|---|
| 左鍵拖曳骰子 | 轉動並選取那一顆 |
| 左鍵拖曳時按住 X、Y 或 Z | 只繞那一軸轉，軸的方向以左下角圖示為準 |
| 左鍵拖曳時按住 Ctrl | 在水平面上移動骰子，角度不變；碰到其他骰子會停住 |
| 左鍵拖曳時按住 Ctrl 和 X、Y 或 Z | 只沿那一軸移動，Y 是調整高度 |
| 右鍵拖曳 | 平移鏡頭 |
| 滾輪，或按住中鍵上下拖曳 | 縮放 |
| 新增右旋 | 加一顆右旋骰子：1 朝上時，2 在左、3 在右。兩種合計最多 9 顆 |
| 新增左旋 | 加一顆左旋骰子：1 朝上時，2 在右、3 在左 |
| 刪除骰子 | 刪除選取的那顆，沒有選取時刪除最後新增的 |
| 複製 JSON | 複製右側視窗的內容 |

## 給 AI 的說明

把下面這段和 JSON 一起貼給 AI：

> 這份 JSON 描述畫面上的骰子。照 `drawOrder` 的順序畫（由遠到近），每顆骰子畫出 `visibleFaces` 的每一面：`corners` 是四個角、`pips` 是點的中心，都是像素座標。點是面上的圓，直徑是邊長的 `pipDiameterPerEdge` 倍，要跟著面一起變形。

`scripts/e2e.mjs` 的 `redraw()` 是照這個方法把 JSON 畫成 SVG 的範例。

## 修改

```
npm install
npm run dev        # 開發
npm test           # 骰子模型、物理、JSON
npm run typecheck
npm run build      # 產生 dist/index.html
npm run e2e        # 用本機 Chrome 實際操作，要先 build
```

點的位置、大小、深度和圓角在 `src/die-spec.json`，寫的是右旋骰子；左旋由程式左右翻轉產生，不用另外改。改完要用 Blender 重新產生模型，再 build：

```
blender --background --factory-startup --python blender/make_dice.py
```

邊長和顏色不能只改這個檔案：邊長還要改 `src/layout.ts` 的間距，顏色還要改 `blender/make_dice.py` 的材質。

推到 `main` 之後，GitHub Actions 會自動更新線上版。
