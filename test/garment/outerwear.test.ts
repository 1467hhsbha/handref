import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ClothSimulation } from '../../src/garment/ClothSimulation';
import { STIFFNESS_RANGE, tunedFabric } from '../../src/garment/garments';
import { PATTERN_ANGLES, buildGarment } from '../../src/garment/pattern';
import { GARMENT_POSES } from '../../src/garment/poses';
import { torsoAnglesById } from '../../src/torso/presets';
import { gpu } from '../gpu';
import { selfCrossings } from '../selfIntersection';
import { specOf, topSpec, meshOf } from './fixtures';
import { frontFold } from './measure';
import { simulate } from './playback';

describe('上衣的布料模拟', () => {
  it('大衣站立时皮带上下都有褶，面料越软褶越深', async () => {
    const heights = [1.15, 0.9];
    const spec = specOf('coat');
    const folds = async (stiffness: number) => {
      const cloth = new ClothSimulation(gpu, meshOf('coat'), tunedFabric(spec, { stiffness, sharpness: spec.fabric.sharpness }));
      await simulate(cloth, PATTERN_ANGLES, [[torsoAnglesById('stand'), 5, 240]]);
      return heights.map((y) => frontFold(cloth.positions, y));
    };
    const usual = await folds(1), stiffest = await folds(STIFFNESS_RANGE.max);
    heights.forEach((y, i) => {
      expect(usual[i], `高 ${y}`).toBeGreaterThan(0.006);
      expect(stiffest[i], `高 ${y}`).toBeLessThan(usual[i]);
    });
  });

  it('皮带勒住衣身，换了姿势也不松开、不陷进布里', async () => {
    const mesh = meshOf('coat');
    const cloth = new ClothSimulation(gpu, mesh, specOf('coat').fabric);
    const { mesh: { spec, place }, positions: belt } = cloth.belt!;
    // 带身绕腰一圈（不含带尾）外面的一层，上沿与下沿各一排点，一一对应
    const edge = (side: number) => {
      const row = new Map<number, number>();
      for (let v = 0; v < place.length / 4; v++) {
        const [at, along, across, up] = place.subarray(v * 4);
        if (at < 1 && along === 0 && up > 0.003 && side * across > 0.4 * spec.width && side * across < 0.5 * spec.width) row.set(at, v);
      }
      return [...row.values()].sort((a, b) => place[a * 4] - place[b * 4]);
    };
    const top = edge(1), bottom = edge(-1);
    const a = new Vector3(), b = new Vector3(), up = new Vector3(), along = new Vector3(), out = new Vector3(), from = new Vector3();
    let pose = PATTERN_ANGLES;
    for (const id of ['stand', 'raise', 'twist', 'stand']) {
      await simulate(cloth, pose, [[torsoAnglesById(id), 5, 120]], 30);
      pose = torsoAnglesById(id);
      const line = top.map((v, k) => new Vector3().fromArray(belt, v * 3).add(b.fromArray(belt, bottom[k] * 3)).divideScalar(2));
      const girth = line.reduce((sum, p, k) => sum + p.distanceTo(line[(k + 1) % line.length]), 0);
      expect(girth / spec.girth, id).toBeGreaterThan(1);
      expect(girth / spec.girth, id).toBeLessThan(1.3);
      // 带身宽度以内的布都在它里面
      const { positions: x } = cloth.surface;
      let covered = 0;
      top.forEach((v, k) => {
        up.subVectors(a.fromArray(belt, v * 3), b.fromArray(belt, bottom[k] * 3)).normalize();
        along.subVectors(line[(k + 1) % line.length], line[k]).normalize();
        out.crossVectors(along, up).normalize();
        for (let o = 0; o < x.length; o += 3) {
          from.fromArray(x, o).sub(line[k]);
          const outside = from.dot(out);
          if (Math.abs(from.dot(along)) < 0.004 && Math.abs(from.dot(up)) < 0.35 * spec.width && outside > 0.001 && outside < 0.01) covered++;
        }
      });
      expect(covered, id).toBe(0);
    }
  });

  it('大衣的前片交叠：右压左，上层的边从领口到下摆是连着的一条，皮带压着的地方是平的', () => {
    const spec = topSpec('coat');
    const cloth = new ClothSimulation(gpu, buildGarment(spec), spec.fabric);
    const { positions, raised } = cloth.lap!;
    const rim = raised.subarray(cloth.surface.cut.vertex.length);
    const heights: number[] = [];
    for (let v = 0; v < rim.length; v++) {
      const [x, y] = positions.subarray(v * 3);
      heights.push(y);
      expect(Math.sign(x)).toBe(1);
      if (Math.abs(y - spec.belt!.height) < spec.belt!.width / 2) expect(rim[v]).toBe(0);
    }
    expect(Math.max(...rim)).toBe(1);
    heights.sort((a, b) => a - b);
    expect(heights[0]).toBeCloseTo(spec.hem, 2);
    expect(Math.max(...heights.map((y, k) => y - (heights[k - 1] ?? y)))).toBeLessThan(spec.cell);
    cloth.dispose();
  });

  it('羽绒服鼓起来之后，布面也不穿过自己', async () => {
    for (const id of GARMENT_POSES.shirt) {
      const cloth = new ClothSimulation(gpu, meshOf('down'), specOf('down').fabric);
      await simulate(cloth, PATTERN_ANGLES, [[torsoAnglesById(id), 5, 180]]);
      expect(selfCrossings(cloth.surface.positions, cloth.surface.index).length, id).toBe(0);
    }
  });
});
