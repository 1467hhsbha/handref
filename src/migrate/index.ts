import { GARMENT_KINDS, KINDS, defaultTuning, defaultWind, stiffnessFixed, type FabricTuning, type GarmentKind } from '../garment/garments';
import type { ClothRecord } from '../garment/clothArchive';
import { CALM, type WindState } from '../garment/Wind';
import { HALVES, type Half } from '../torso/figures';
import type { Settings } from '../settings';
import { hasPose, standingPose } from '../garment/poses';
import { torsoAnglesById } from '../torso/presets';
import { recutBottom } from './bottoms';
import { rewriteCloths, rewriteSettings } from './rewrite';
import { wristAngles } from './wrists';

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

/** 设置里存着每一件衣服的面料参数和风：新增的衣服用默认值补上。返回是否有改动 */
function newGarments({ tuning, wind }: { tuning: Partial<Record<GarmentKind, FabricTuning>>; wind: Partial<Record<GarmentKind, WindState>> }): boolean {
  const missing = GARMENT_KINDS.filter((kind) => !tuning[kind] || !wind[kind]);
  for (const kind of missing) {
    tuning[kind] ??= defaultTuning(kind);
    wind[kind] ??= defaultWind(kind);
  }
  return missing.length > 0;
}

/** 软硬不可调的衣服，把以前调过的倍数换回 1。返回是否有改动 */
function fixedStiffness(kind: GarmentKind, tuning: FabricTuning): boolean {
  if (!stiffnessFixed(kind) || tuning.stiffness === 1) return false;
  tuning.stiffness = 1;
  return true;
}

/** 布形存档里的姿势同样换（见 ownPoses），角度随后由 presetAngles 更新。返回是否有改动 */
function ownRecordPose(record: ClothRecord): boolean {
  const { presetId, options: { kind } } = record;
  if (!presetId || hasPose(kind, presetId)) return false;
  record.presetId = standingPose(kind);
  return true;
}

/** 布形存档同时记着预设和它的角度：预设调整后换成现在的角度，手臂才不会插进身体。返回是否有改动 */
function presetAngles(record: ClothRecord): boolean {
  if (!record.presetId) return false;
  const angles = torsoAnglesById(record.presetId);
  if (angles.every((a, i) => a === record.angles[i])) return false;
  record.angles = [...angles];
  return true;
}

/** 各件衣服能摆的姿势原来按上下身分，现在各有各的：摆不了的换成它的站姿。返回是否有改动 */
function ownPoses(worn: Settings['garment'][Half]): boolean {
  if (typeof worn.pose !== 'string' || hasPose(worn.kind, worn.pose)) return false;
  worn.pose = standingPose(worn.kind);
  return true;
}

/** 设置里存的是预设名，或微调过的角度。返回是否有改动 */
const savedPose = ({ pose }: Settings['garment'][Half]): boolean => typeof pose !== 'string' && wristAngles(pose);

type OldWind = { wind?: WindState | Partial<Record<GarmentKind, WindState>> } & Record<Half, { kind: string; wind?: WindState }>;

/**
 * 风现在每件衣服各存一份。最早只有下装吹风，存在 garment.wind 上；后来上下装各存一份，存在 upper、lower 里。
 * 各件衣服沿用所在半身的风；大袖衫没有随旧格式发布过，用自己的默认。返回是否有改动
 */
function windPerGarment(garment: OldWind): boolean {
  const { wind, upper, lower } = garment;
  if (wind && !('speed' in wind)) return false;
  const old: Record<Half, WindState> = { upper: upper.wind ?? CALM, lower: (lower.wind ?? wind) as WindState };
  garment.wind = Object.fromEntries(HALVES.flatMap((half) => KINDS[half].filter((kind) => kind !== 'daxiushan').map((kind) => [kind, { ...old[half] }])));
  delete upper.wind;
  delete lower.wind;
  return true;
}

/**
 * 在读取任何本地数据之前调用，不必等它完成：设置在返回前已同步转好；布形的写事务最先创建，
 * IndexedDB 会让之后的读取排在它后面。入口若用顶层 await 等待，打包会把摄像头识别库并进首页的静态依赖。
 */
export async function migrateStoredData(): Promise<void> {
  const results = await Promise.allSettled([
    rewriteSettings(({ garment }) => [...HALVES.map((half) => savedPose(garment[half])), ...HALVES.map((half) => ownPoses(garment[half])), sleevePosition(garment), windPerGarment(garment), newGarments(garment), ...GARMENT_KINDS.map((kind) => fixedStiffness(kind, garment.tuning[kind]))].includes(true)),
    rewriteCloths((record) => [wristAngles(record.angles), sleevePosition(record.options, record.options.kind === 'shirt'), fixedStiffness(record.options.kind, record.options.tuning), ownRecordPose(record), presetAngles(record), recutBottom(record)].includes(true)),
  ]);
  // 浏览器禁用站点存储或记录损坏时，仍允许打开工具
  for (const r of results) if (r.status === 'rejected') console.warn('无法迁移 HandRef 本地数据', r.reason);
}
