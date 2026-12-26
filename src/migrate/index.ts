import { GARMENT_KINDS, defaultTuning, type FabricTuning, type GarmentKind } from '../garment/garments';
import type { ClothRecord } from '../garment/clothArchive';
import { CALM, type WindState } from '../garment/Wind';
import { torsoAnglesById } from '../torso/presets';
import { rewriteCloths, rewriteSettings } from './rewrite';
import { coarserTrousers } from './trousers';

/**
 * 打开网页时统一把用户浏览器里的旧数据（设置、布形存档）转成当前格式，之后其余代码只认当前格式。
 * 以后存储的内容变了格式，在这里转换；转换过的数据再跑一遍不变。
 */

/** 袖长原来只有两档，换成手臂上的位置：短袖到上臂的四分之三。大衣、羽绒服不可调，一律最长 */
const OLD_SLEEVES: Record<string, number> = { short: 0.75, long: 2 };

/** 返回是否有改动 */
function sleevePosition(target: { sleeve: number }, adjustable = true): boolean {
  if (typeof target.sleeve === 'number') return false;
  target.sleeve = OLD_SLEEVES[adjustable ? target.sleeve : 'long'];
  return true;
}

/** 设置里存着每一件衣服的面料参数：新增的衣服用默认值补上。返回是否有改动 */
function newGarments({ tuning }: { tuning: Partial<Record<GarmentKind, FabricTuning>> }): boolean {
  const missing = GARMENT_KINDS.filter((kind) => !tuning[kind]);
  for (const kind of missing) tuning[kind] = defaultTuning(kind);
  return missing.length > 0;
}

/** 布形存档同时记着预设和它的角度：预设调整后换成现在的角度，手臂才不会插进身体。返回是否有改动 */
function presetAngles(record: ClothRecord): boolean {
  if (!record.presetId) return false;
  const angles = torsoAnglesById(record.presetId);
  if (angles.every((a, i) => a === record.angles[i])) return false;
  record.angles = [...angles];
  return true;
}

/** 原来只有下装吹风，风存在 garment 上；现在上下装各存各的，上衣从无风开始。返回是否有改动 */
function windPerHalf(garment: { wind?: WindState; upper: { wind: WindState }; lower: { wind: WindState } }): boolean {
  if (!garment.wind) return false;
  garment.lower.wind = garment.wind;
  garment.upper.wind = { ...CALM };
  delete garment.wind;
  return true;
}

/**
 * 在读取任何本地数据之前调用，不必等它完成：设置在返回前已同步转好；布形的写事务最先创建，
 * IndexedDB 会让之后的读取排在它后面。入口若用顶层 await 等待，打包会把摄像头识别库并进首页的静态依赖。
 */
export async function migrateStoredData(): Promise<void> {
  const results = await Promise.allSettled([
    rewriteSettings(({ garment }) => [sleevePosition(garment), newGarments(garment), windPerHalf(garment)].includes(true)),
    rewriteCloths((record) => [sleevePosition(record.options, record.options.kind === 'shirt'), presetAngles(record), coarserTrousers(record)].includes(true)),
  ]);
  // 浏览器禁用站点存储或记录损坏时，仍允许打开工具
  for (const r of results) if (r.status === 'rejected') console.warn('无法迁移 HandRef 本地数据', r.reason);
}
