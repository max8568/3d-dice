import { expect, it, vi } from 'vitest';
import { DiceWorld } from '../src/physics';

// 重複載入時，先建立的物件會指到另一份記憶體，回收時出現 memory access out of bounds
it('同時建立多個 DiceWorld，物理引擎只載入一次', async () => {
  const instantiate = vi.spyOn(WebAssembly, 'instantiate');
  await Promise.all([1, 2, 3, 4].map(() => DiceWorld.create()));
  expect(instantiate).toHaveBeenCalledTimes(1);
});
