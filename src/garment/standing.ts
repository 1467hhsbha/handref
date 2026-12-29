import type { DressOptions } from './clothProtocol';
import type { Standing } from './ClothSolver';
import { defaultTuning, type GarmentKind } from './garments';

/**
 * 预先算好的站姿布形：长袖长摆的衣服从平举双臂放到站好要模拟一百多帧，每次打开都现算要等好几秒。
 * 文件是求解顶点的坐标（Float32，与版型网格同序），由 npm run bake-standing 用同一套模拟生成；
 * 改了这几件的版型、面料或求解器要重新生成，test/standing.test.ts 会比对。
 */
const FILES = {
  daxiushan: new URL('./standing/daxiushan.bin', import.meta.url),
  yukata: new URL('./standing/yukata.bin', import.meta.url),
} satisfies Partial<Record<GarmentKind, URL>>;

export type BakedKind = keyof typeof FILES;
export const BAKED_KINDS = Object.keys(FILES) as BakedKind[];

const isBaked = (kind: GarmentKind): kind is BakedKind => kind in FILES;

/** 默认面料、默认精度站好的布形。调过的布形或网格不同，没有预先算好的，文件没取到时也一样：都由模拟从头穿上 */
export async function bakedStanding({ kind, tuning, detail }: Pick<DressOptions, 'kind' | 'tuning' | 'detail'>): Promise<Standing | undefined> {
  const { stiffness, sharpness } = defaultTuning(kind);
  if (!isBaked(kind) || detail !== 1 || tuning.stiffness !== stiffness || tuning.sharpness !== sharpness) return;
  const response = await fetch(FILES[kind]).catch(() => undefined);
  if (!response?.ok) return;
  // 这几件都没有扣子，不经过拨开门襟的那几步
  return { positions: new Float32Array(await response.arrayBuffer()), releaseStep: 0 };
}
