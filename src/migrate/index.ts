import { sleevePosition } from './sleeves';
import { rewriteCloths, rewriteSettings } from './storage';
import { coarserTrousers } from './trousers';

/**
 * 打开网页时统一把用户浏览器里的旧数据（设置、布形存档）转成当前格式，之后其余代码只认当前格式。
 * 只为旧数据存在的代码都放在这个目录，外面只调用 migrateStoredData。
 * 以后存储的内容变了格式，在这里加一个转换；转换过的数据再跑一遍不变。
 *
 * 在读取任何本地数据之前调用，不必等它完成：设置在返回前已同步转好；布形的写事务最先创建，
 * IndexedDB 会让之后的读取排在它后面。入口若用顶层 await 等待，打包会把摄像头识别库并进首页的静态依赖。
 */
export async function migrateStoredData(): Promise<void> {
  const results = await Promise.allSettled([
    rewriteSettings(({ garment }) => sleevePosition(garment)),
    rewriteCloths((record) => [sleevePosition(record.options, record.options.kind === 'shirt'), coarserTrousers(record)].includes(true)),
  ]);
  // 浏览器禁用站点存储或记录损坏时，仍允许打开工具
  for (const r of results) if (r.status === 'rejected') console.warn('无法迁移 HandRef 本地数据', r.reason);
}
