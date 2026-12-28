import { describe, expect, it } from 'vitest';
import { ClothSimulation } from '../../src/garment/ClothSimulation';
import { SHARPNESS_RANGE, SHIRT_FITS, STIFFNESS_RANGE, TOP_KINDS, garmentSpec, tunedFabric } from '../../src/garment/garments';
import { PATTERN_ANGLES, buildGarment } from '../../src/garment/pattern';
import { FIGURES, UPPER_FIGURES } from '../../src/torso/figures';
import { torsoAnglesById } from '../../src/torso/presets';
import { gpu } from '../gpu';
import { selfCrossings } from '../selfIntersection';
import { specOf, meshOf } from './fixtures';
import { inside } from './measure';
import { simulate } from './playback';

describe('上衣的布料模拟', () => {
  const tops = UPPER_FIGURES.flatMap((figure) => TOP_KINDS.map((kind) => [figure, kind] as const));
  it.each(tops)('穿上后随人台放下手臂落到身上，不穿进人台，几秒内静止下来不再计算（%s %s）', async (figure, kind) => {
    const spec = garmentSpec(kind, 'regular', figure);
    const mesh = buildGarment(spec);
    expect(mesh.figure).toBe(FIGURES.upper[figure]);
    const cloth = new ClothSimulation(gpu, mesh, spec.fabric);
    try {
      const { asleepAt } = await simulate(cloth, PATTERN_ANGLES, [[torsoAnglesById('stand'), 5, 360]]);
      expect(inside(cloth)).toBe(0);
      expect(asleepAt).toBeGreaterThan(0);
    } finally {
      cloth.dispose();
    }
  });

  it.each(TOP_KINDS.filter((kind) => kind !== 'coat'))('快速动作（叉腰，衣服夹在手与腰之间）也不穿进人台，姿势不变后停止计算（%s）', async (kind) => {
    const cloth = new ClothSimulation(gpu, meshOf(kind), specOf(kind).fabric);
    const { asleepAt } = await simulate(cloth, PATTERN_ANGLES, [
      [torsoAnglesById('stand'), 5, 240],
      [torsoAnglesById('akimbo'), 18, 420],
    ]);
    expect(inside(cloth)).toBe(0);
    expect(asleepAt).toBeGreaterThan(0);
  });

  it.each([...TOP_KINDS.map((kind) => [kind, 'regular'] as const), ['shirt', 'loose'] as const])('连续切换姿势，停稳后布面都不穿过自己（%s %s）', async (kind, fit) => {
    const spec = garmentSpec(kind, fit, 'female');
    const mesh = buildGarment(spec);
    const cloth = new ClothSimulation(gpu, mesh, spec.fabric);
    let from = PATTERN_ANGLES;
    // 包括肘弯得最深的叉腰、布叠得最多的举手，以及从一个姿势直接到另一个（衣服不先理顺）：端物到叉腰时袖头扫过腰侧，衣身夹在中间
    for (const id of ['stand', 'akimbo', 'hold', 'reach', 'raise', 'twist', 'hold', 'akimbo', 'raise', 'stand']) {
      const to = torsoAnglesById(id);
      // 20 帧：模拟跟不上画面时的情形，人台每步要走的路更长
      await simulate(cloth, from, [[to, 5, 60]], 20);
      expect(selfCrossings(cloth.positions, cloth.mesh.index).length, id).toBe(0);
      from = to;
    }
  });

  it.each([
    ['最软最圆润', STIFFNESS_RANGE.min, SHARPNESS_RANGE.min],
    ['最挺最锐利', STIFFNESS_RANGE.max, SHARPNESS_RANGE.max],
  ] as const)('面板上的软硬、折痕锐度调到两端也稳定：叉腰时不穿进人台、能静止下来（衬衫%s）', async (_, stiffness, sharpness) => {
    const cloth = new ClothSimulation(gpu, meshOf('shirt'), tunedFabric(specOf('shirt'), { stiffness, sharpness }));
    const { asleepAt } = await simulate(cloth, PATTERN_ANGLES, [
      [torsoAnglesById('stand'), 5, 240],
      [torsoAnglesById('akimbo'), 18, 420],
    ]);
    expect(inside(cloth)).toBe(0);
    expect(asleepAt).toBeGreaterThan(0);
  });

  it.each(SHIRT_FITS.filter((fit) => fit !== 'regular'))('衬衫换了版型，快速叉腰同样不穿进人台（%s）', async (fit) => {
    const spec = garmentSpec('shirt', fit, 'female');
    const cloth = new ClothSimulation(gpu, buildGarment(spec), spec.fabric);
    await simulate(cloth, PATTERN_ANGLES, [
      [torsoAnglesById('stand'), 5, 240],
      [torsoAnglesById('akimbo'), 18, 420],
    ]);
    expect(inside(cloth)).toBe(0);
  });
});
