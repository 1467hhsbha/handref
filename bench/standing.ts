import { mkdirSync, writeFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { ClothSimulation } from '../src/garment/ClothSimulation';
import { garmentSpec } from '../src/garment/garments';
import { buildGarment } from '../src/garment/pattern';
import { BAKED_KINDS, type BakedKind } from '../src/garment/standing';
import { gpu } from '../test/gpu';

/** 按默认面料从裁片穿到站好，返回求解顶点的坐标 */
export async function simulateStanding(kind: BakedKind): Promise<Float32Array> {
  const spec = garmentSpec(kind, 'regular', 'female');
  const cloth = new ClothSimulation(gpu, buildGarment(spec), spec.fabric);
  try {
    await cloth.prepareStanding(new Vector3(0, -9.8, 0));
    return cloth.standing.positions;
  } finally {
    cloth.dispose();
  }
}

/** 写出 src/garment/standing/ 下的文件 */
export async function bakeStanding(): Promise<void> {
  const folder = new URL('../src/garment/standing/', import.meta.url);
  mkdirSync(folder, { recursive: true });
  for (const kind of BAKED_KINDS) writeFileSync(new URL(`${kind}.bin`, folder), new Uint8Array((await simulateStanding(kind)).buffer));
}
