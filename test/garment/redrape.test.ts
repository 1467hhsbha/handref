import { Box3, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ClothSimulation } from '../../src/garment/ClothSimulation';
import { DEFAULT_PLEATED_LENGTH, PLEATED_LENGTH, resizePleats, type PleatedSpec } from '../../src/garment/garments';
import { buildGarment, patternFrames } from '../../src/garment/pattern';
import { BodyShape } from '../../src/torso/bodyShape';
import { GARMENT_POSES } from '../../src/garment/poses';
import { torsoAnglesById } from '../../src/torso/presets';
import { BOARD, STOOL } from '../../src/torso/stool';
import { gpu } from '../gpu';
import { selfCrossings } from '../selfIntersection';
import { framesOf, specOf, meshOf } from './fixtures';
import { openings, piercedLegs } from './measure';
import { simulate, playPreset } from './playback';

/** 圆角坐板是长方体内核向外扩一个圆角半径。检查面内和边上，不能只测解算顶点。 */
function boardGap(x: Float32Array, index: Uint32Array, top: number) {
  const { width, height, depth, round, z } = BOARD;
  const core = new Box3().setFromCenterAndSize(new Vector3(0, top - height / 2, z),
    new Vector3(width, height, depth).addScalar(-2 * round));
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), p = new Vector3();
  let minimum = Infinity;
  const sample = (v: Vector3) => { minimum = Math.min(minimum, core.distanceToPoint(v) - round); };
  for (let i = 0; i < index.length; i += 3) {
    a.fromArray(x, index[i] * 3);
    b.fromArray(x, index[i + 1] * 3);
    c.fromArray(x, index[i + 2] * 3);
    sample(a); sample(b); sample(c);
    sample(p.lerpVectors(a, b, 0.5));
    sample(p.lerpVectors(b, c, 0.5));
    sample(p.lerpVectors(c, a, 0.5));
    sample(p.copy(a).add(b).add(c).multiplyScalar(1 / 3));
  }
  return minimum;
}

describe('下装的布料模拟', () => {
  it.each([
    ['upright', PLEATED_LENGTH.min], ['upright', DEFAULT_PLEATED_LENGTH], ['upright', PLEATED_LENGTH.max],
    ['squat', DEFAULT_PLEATED_LENGTH], ['seiza', DEFAULT_PLEATED_LENGTH], ['wSit', DEFAULT_PLEATED_LENGTH],
  ] as const)('百褶裙重铺不预拉裙摆，无风无重力时不向内弹（%s %i cm）', async (pose, cm) => {
    const spec = resizePleats(specOf('pleated') as PleatedSpec, cm);
    const mesh = buildGarment(spec);
    const cloth = new ClothSimulation(gpu, mesh, spec.fabric);
    const target = framesOf(torsoAnglesById(pose), mesh.figure);
    const hem = openings(mesh.index).find(([v]) => !mesh.pinned[v])!;
    const x = cloth.positions;
    const radius = () => hem.reduce((sum, v) => sum + Math.hypot(x[3 * v], x[3 * v + 2]), 0) / hem.length;
    try {
      await cloth.prepareStanding(new Vector3(0, -9.8, 0));
      await cloth.drape(target);
      // 顺着每道折回去的褶底量一圈，和裁片布幅比较。只量投影宽度会把展开的褶误认为布被拉长。
      const a = new Vector3(), b = new Vector3();
      const length = hem.reduce((sum, v, i) => {
        const next = hem[(i + 1) % hem.length];
        return sum + a.fromArray(x, 3 * v).distanceTo(b.fromArray(x, 3 * next));
      }, 0);
      expect(Math.abs(length - spec.pleats * spec.pitch)).toBeLessThan(spec.pitch);
      const start = radius();
      cloth.head(target);
      const unloaded = new Vector3();
      for (let i = 0; i < 30; i++) {
        await cloth.step(unloaded, 1 / 60);
        expect(start - radius(), `第 ${i + 1} 帧`).toBeLessThan(mesh.cell);
      }
    } finally {
      cloth.dispose();
    }
  });

  it.each(['pleated', 'skirt'] as const)('蹲下后原地重铺，掀起再落下仍保留膝前布量（%s）', async (kind) => {
    const mesh = meshOf(kind);
    const cloth = new ClothSimulation(gpu, mesh, specOf(kind).fabric);
    const gravity = new Vector3(0, -9.8, 0);
    const squat = torsoAnglesById('squat');
    const hem = openings(mesh.index).find(([v]) => !mesh.pinned[v])!;
    // 在纸样上选前中区域，跟踪同一组顶点，不按重铺后的远近重新选点。
    const front = hem.filter((v) => mesh.positions[3 * v + 2] > Math.abs(mesh.positions[3 * v]));
    const mean = (vertices: number[], axis: number) =>
      vertices.reduce((sum, v) => sum + cloth.positions[3 * v + axis], 0) / vertices.length;
    try {
      const restart = await cloth.prepareStanding(gravity);
      await playPreset(cloth, restart, 'squat', 30);
      const reach = mean(front, 2);
      const height = mean(hem, 1);
      await cloth.redrape(gravity);
      expect(mean(hem, 1) - height).toBeGreaterThan(mesh.cell);
      expect(mean(front, 2)).toBeGreaterThan(reach - mesh.cell);
      expect(piercedLegs(cloth, mesh.index)).toBe(0);
      await simulate(cloth, squat, [[squat, 5, 120]], 30);
      expect(mean(hem, 1)).toBeLessThan(height + mesh.cell);
      expect(mean(front, 2)).toBeGreaterThan(reach - mesh.cell);
      expect(piercedLegs(cloth, mesh.index)).toBe(0);
    } finally {
      cloth.dispose();
    }
  });

  it('最长百褶裙能从坐板外侧垂下，不堆在腰头或穿过膝盖', async () => {
    const spec = resizePleats(specOf('pleated') as PleatedSpec, PLEATED_LENGTH.max);
    const mesh = buildGarment(spec);
    const angles = torsoAnglesById('sit');
    const target = framesOf(angles, mesh.figure, 'board');
    // 裙摆比坐板高差长得多，允许在板外垂下，但展开时不能穿过坐板。
    const x = mesh.positions.slice();
    mesh.skirt!.place(patternFrames(mesh.figure), new BodyShape(mesh.figure).setPose(target), x, mesh.pinned, mesh.cell);
    for (let o = 0; o < x.length; o += 3) {
      if (Math.abs(x[o]) <= BOARD.width / 2 && Math.abs(x[o + 2] - BOARD.z) <= BOARD.depth / 2)
        expect(x[o + 1]).toBeGreaterThanOrEqual(target.stool);
    }
    const cloth = new ClothSimulation(gpu, mesh, spec.fabric);
    try {
      await cloth.prepareStanding(new Vector3(0, -9.8, 0));
      await cloth.drape(target);
      await simulate(cloth, angles, [[angles, 7, 90]], 30);
      const hem = openings(mesh.index).find(([v]) => !mesh.pinned[v])!;
      const height = hem.reduce((sum, v) => sum + cloth.positions[3 * v + 1], 0) / hem.length;
      expect(height).toBeLessThan(target.stool);
      expect(boardGap(cloth.surface.positions, cloth.surface.index, target.stool)).toBeGreaterThan(0);
      expect(piercedLegs(cloth, mesh.index)).toBe(0);
      expect(selfCrossings(cloth.positions, mesh.index)).toHaveLength(0);
    } finally {
      cloth.dispose();
    }
  });

  it.each(['pleated', 'skirt'] as const)('侧坐原地重铺，掀起自由裙摆并保留臀下受压的布（%s）', async (kind) => {
    const mesh = meshOf(kind);
    const cloth = new ClothSimulation(gpu, mesh, specOf(kind).fabric);
    const gravity = new Vector3(0, -9.8, 0);
    const angles = torsoAnglesById('sit');
    const target = framesOf(angles, mesh.figure, 'board');
    const hem = openings(mesh.index).find(([v]) => !mesh.pinned[v])!;
    const x = cloth.positions;
    const height = () => hem.reduce((sum, v) => sum + x[3 * v + 1], 0) / hem.length;
    try {
      const restart = await cloth.prepareStanding(gravity);
      await playPreset(cloth, restart, 'sit', 30);
      // 跟踪同一批布点，允许局部滑动，不能把压在身下的整片布换到坐板外。
      const pressed = (o: number) => Math.abs(x[o]) < STOOL.radius &&
        Math.abs(x[o + 2] - BOARD.z) < BOARD.depth / 2 - BOARD.round &&
        Math.abs(x[o + 1] - target.stool) < STOOL.round;
      const rear: number[] = [];
      for (let o = 0; o < x.length; o += 3) if (pressed(o)) rear.push(o);
      expect(rear.length).toBeGreaterThan(0);

      for (let attempt = 0; attempt < 2; attempt++) {
        const before = height();
        await cloth.redrape(gravity);
        cloth.head(target);
        await cloth.step(gravity, 1 / 30);
        expect(cloth.pose.board).toBe(true);
        expect(cloth.body.travelTo(target)).toBeLessThan(1e-6);
        const lifted = height();
        expect(lifted - before).toBeGreaterThan(mesh.cell);
        expect(rear.some(pressed)).toBe(true);
        expect(boardGap(cloth.surface.positions, cloth.surface.index, target.stool)).toBeGreaterThan(0);
        // 默认百褶裙不及地，后摆不能在提起时绕进板底。及地长裙可在凳下地面滑动。
        if (kind === 'pleated') {
          let lowest = Infinity;
          for (let o = 0; o < x.length; o += 3) {
            if (Math.abs(x[o]) < BOARD.width / 2 - BOARD.round && Math.abs(x[o + 2] - BOARD.z) < BOARD.depth / 2 - BOARD.round)
              lowest = Math.min(lowest, x[o + 1]);
          }
          expect(lowest).toBeGreaterThanOrEqual(target.stool);
        }
        await simulate(cloth, angles, [[angles, 7, 90]], 30);
        expect(lifted - height()).toBeGreaterThan(mesh.cell);
        expect(rear.some(pressed)).toBe(true);
        expect(boardGap(cloth.surface.positions, cloth.surface.index, target.stool)).toBeGreaterThan(0);
        expect(piercedLegs(cloth, mesh.index)).toBe(0);
        expect(selfCrossings(x, mesh.index)).toHaveLength(0);
      }
    } finally {
      cloth.dispose();
    }
  });

  it.each(['squat', 'seiza'])('百褶裙慢慢蹲坐，裙摆的褶角被压皱时也不互相穿过（%s）', async (id) => {
    const mesh = meshOf('pleated');
    const cloth = new ClothSimulation(gpu, mesh, specOf('pleated').fabric);
    try {
      (await cloth.prepareStanding(new Vector3(0, -9.8, 0)))();
      await simulate(cloth, mesh.stand, [[torsoAnglesById(id), 5, 100]]);
      expect(selfCrossings(cloth.positions, mesh.index)).toHaveLength(0);
    } finally {
      cloth.dispose();
    }
  });

  it.each(['pleated', 'skirt'] as const)('重铺在当前姿势张开裙身，不带入旧动作和风的速度（%s）', async (kind) => {
    const mesh = meshOf(kind);
    const cloth = new ClothSimulation(gpu, mesh, specOf(kind).fabric);
    const gravity = new Vector3(0, -9.8, 0);
    const at = (id: string) => framesOf(torsoAnglesById(id), mesh.figure);
    try {
      const stand = await cloth.prepareStanding(gravity);
      const first = async () => {
        const target = at('squat');
        await cloth.drape(target);
        cloth.head(target);
        await cloth.step(gravity, 1 / 30);
        return cloth.positions.slice();
      };
      const initial = await first();
      for (const id of GARMENT_POSES.pleated) {
        const target = at(id);
        await cloth.drape(target);
        expect(cloth.body.travelTo(target), id).toBeLessThan(1e-6);
        expect(cloth.pose.stool, id).toBe(target.stool);
        expect(piercedLegs(cloth, mesh.index), id).toBe(0);
        expect(selfCrossings(cloth.positions, mesh.index).length, id).toBe(0);
        cloth.head(target);
        await cloth.step(gravity, 1 / 30, { speed: 4, azimuth: 90 });
      }
      cloth.head(at('sit'));
      const again = await first();
      expect(again.reduce((d, x, i) => Math.max(d, Math.abs(x - initial[i])), 0)).toBeLessThan(1e-4);
      // 裙摆张开后受重力落下，不能停在起始的锥面上。
      const squat = torsoAnglesById('squat');
      await simulate(cloth, squat, [[squat, 5, 60]], 30);
      const drop = again.reduce((sum, x, i) => i % 3 === 1 ? sum + x - cloth.positions[i] : sum, 0);
      expect(drop / mesh.pinned.length).toBeGreaterThan(mesh.cell);
      expect(piercedLegs(cloth, mesh.index)).toBe(0);
      expect(selfCrossings(cloth.positions, mesh.index)).toHaveLength(0);
      stand();
      expect(cloth.body.travelTo(at('upright'))).toBeLessThan(1e-6);
    } finally {
      cloth.dispose();
    }
  });
});
