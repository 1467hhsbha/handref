import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { simulateStanding } from '../bench/standing';
import { BAKED_KINDS } from '../src/garment/standing';

it.each(BAKED_KINDS)('%s 预先算好的站姿与现在的版型、面料、求解器一致，过期时运行 npm run bake-standing', async (kind) => {
  const file = readFileSync(`src/garment/standing/${kind}.bin`);
  const baked = new Float32Array(file.buffer.slice(file.byteOffset, file.byteOffset + file.length));
  const current = await simulateStanding(kind);
  expect(baked.length).toBe(current.length);
  expect(baked.reduce((max, v, i) => Math.max(max, Math.abs(v - current[i])), 0)).toBeLessThan(1e-3);
});
