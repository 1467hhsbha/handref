import { describe, expect, it } from 'vitest';
import { POSE_PRESETS } from '../src/hand/presets';
import { LOCALES, MESSAGES, type Messages } from '../src/i18n';
import { LIGHT_PRESETS } from '../src/state';
import { GARMENT_POSES } from '../src/garment/poses';

// 手型、人台姿势、光照预设按 id 取名，类型检查不到：每种语言都要有全部 id 的名字，且没有多余的（id 改名后留下的旧条目）
describe('界面文案', () => {
  const tables = {
    poses: [POSE_PRESETS.map((p) => p.id), (m: Messages) => m.pose.presets],
    torsoPoses: [[...new Set(Object.values(GARMENT_POSES).flat())], (m: Messages) => m.garment.presets],
    lights: [LIGHT_PRESETS.map((p) => p.id), (m: Messages) => m.light.presets],
  } as const;
  for (const locale of LOCALES) {
    for (const [table, [ids, names]] of Object.entries(tables)) {
      it(`${locale} ${table}`, () => expect(Object.keys(names(MESSAGES[locale])).sort()).toEqual([...ids].sort()));
    }
  }
});
