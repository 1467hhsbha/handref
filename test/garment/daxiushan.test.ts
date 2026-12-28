import { MathUtils, Triangle, Vector3, Vector4 } from 'three';
import { describe, expect, it } from 'vitest';
import { ClothSimulation } from '../../src/garment/ClothSimulation';
import { SHARPNESS_RANGE, garmentSpec } from '../../src/garment/garments';
import { WIND_SPEED } from '../../src/garment/Wind';
import { BodyShape } from '../../src/torso/bodyShape';
import { GARMENT_POSES } from '../../src/garment/poses';
import { torsoAnglesById } from '../../src/torso/presets';
import { gpu } from '../gpu';
import { selfCrossings } from '../selfIntersection';
import { framesOf, formSkin, meshOf } from './fixtures';
import { openings, inside } from './measure';
import { simulate, standUp } from './playback';

describe('大袖衫', () => {
  const spec = garmentSpec('daxiushan', 'regular', 'female');
  const mesh = meshOf('daxiushan');

  it('净尺寸与平铺照量得的一致：前短后长；两只袖口全敞，其余自由边连成一圈', () => {
    const { cut, index, panel } = mesh;
    const size = (p: number, axis: 0 | 1) => {
      const at = Array.from(index).flatMap((_, t) => (panel[Math.floor(t / 3)] === p ? [cut.uv[2 * cut.index[t] + axis]] : []));
      return at.reduce((max, v) => Math.max(max, v), -Infinity) - at.reduce((min, v) => Math.min(min, v), Infinity);
    };
    // 裁片依次为左身、左接袖、右身、右接袖、领襟
    for (const [body, sleeve] of [[0, 1], [2, 3]]) {
      expect(size(body, 1)).toBeCloseTo(1.15 + 1.57, 3);
      expect(size(body, 0) + size(sleeve, 0)).toBeCloseTo(2.02 / 2, 3);
    }
    expect(size(4, 1)).toBeCloseTo(0.089, 3);
    const loops = openings(index);
    expect(loops).toHaveLength(3);
    const cuffs = loops.filter((loop) => loop.every((v) => Math.abs(mesh.positions[3 * v]) > 0.8));
    expect(cuffs).toHaveLength(2);
    for (const cuff of cuffs) {
      const down = Array.from(cut.vertex.keys()).filter((c) => cuff.includes(cut.vertex[c])).map((c) => cut.uv[2 * c + 1]);
      expect(Math.max(...down) - Math.min(...down)).toBeCloseTo(2 * spec.sleeve.opening, 2);
    }
  });

  it('各个姿势里，全身人台的皮肤露出碰撞体不超过布的间距，不会顶穿衣服', async () => {
    const { figure } = mesh, { points, skin } = await formSkin(figure);
    const body = new BodyShape(figure), at = new Float32Array(3);
    for (const id of GARMENT_POSES.daxiushan) {
      const pose = framesOf(torsoAnglesById(id), figure);
      skin.setPose(pose);
      body.setPose(pose);
      let out = -Infinity;
      for (let i = 0; i < points.count; i++) {
        skin.apply(i, points.getX(i), points.getY(i), points.getZ(i), false, at, 0);
        out = Math.max(out, body.distance(at[0], at[1], at[2]));
      }
      expect(out, id).toBeLessThan(spec.fabric.thickness);
    }
  });

  /** 显示的手臂比圆台细这么多（米，bench/formFile.ts 的 INSET）：圆台陷进布面不超过它，画面上就看不到手臂顶出来 */
  const ARM_INSET = 0.003;
  /** 手臂的圆台陷进布面多深（米）。只查布点会漏掉从三角形中间钻出来的手臂 */
  function armPierced({ body, positions: x }: ClothSimulation): number {
    const limbs = body.sweptLimbs(), a = new Vector4(), b = new Vector4(), center = new Vector3(), nearest = new Vector3(), triangle = new Triangle();
    let deepest = 0;
    for (let i = 0; i < limbs.length; i += 16) {
      a.fromArray(limbs, i + 8);
      b.fromArray(limbs, i + 12);
      for (let k = 0; k <= 8; k++) {
        const { x: cx, y: cy, z: cz, w: radius } = new Vector4().lerpVectors(a, b, k / 8);
        center.set(cx, cy, cz);
        for (let t = 0; t < mesh.index.length; t += 3) {
          triangle.a.fromArray(x, 3 * mesh.index[t]);
          triangle.b.fromArray(x, 3 * mesh.index[t + 1]);
          triangle.c.fromArray(x, 3 * mesh.index[t + 2]);
          deepest = Math.max(deepest, radius - triangle.closestPointToPoint(center, nearest).distanceTo(center));
        }
      }
    }
    return deepest;
  }

  it('站立时前襟从胸前直落到下摆，不往前撑；左右两襟对称', async () => {
    const cloth = new ClothSimulation(gpu, mesh, spec.fabric);
    try {
      (await standUp(cloth, spec.fabric))();
      const standing = mesh.stand;
      await simulate(cloth, standing, [[standing, 5, 160]], 30);
      const { cut, index, panel } = mesh, x = cloth.positions;
      /** 左（0）、右（2）身片的前襟上，离肩线 depth 深处的一点 */
      const edge = (p: number, depth: number) => {
        const corners = Array.from(index.keys()).filter((c) => panel[Math.floor(c / 3)] === p);
        const at = (c: number, axis: 0 | 1) => cut.uv[2 * cut.index[c] + axis];
        const center = p === 0 ? Math.min(...corners.map((c) => at(c, 0))) : Math.max(...corners.map((c) => at(c, 0)));
        const shoulder = Math.min(...corners.map((c) => at(c, 1))) + spec.length.front;
        const off = (c: number) => Math.hypot(Math.abs(at(c, 0) - center) - MathUtils.lerp(spec.neck.width, spec.neck.hem, depth / spec.length.front), shoulder - at(c, 1) - depth);
        return new Vector3().fromArray(x, 3 * index[corners.reduce((best, c) => (off(c) < off(best) ? c : best))]);
      };
      const [left, right] = [0, 2].map((p) => ({ chest: edge(p, 0.35), hem: edge(p, spec.length.front) }));
      // 直片搭在斜肩上，越过胸前后本来就往前斜 4°~7°（5.7~9.7cm），大腿前侧托着它；布减软四成、格子加密到 1.4cm 都一样
      for (const { chest, hem } of [left, right]) expect(Math.abs(hem.z - chest.z)).toBeLessThan(0.105);
      // 两襟没有系在一起，各自由摩擦停住：下摆角前后可差近 4cm，合倾角差 3°
      expect(Math.abs(left.hem.x + right.hem.x)).toBeLessThan(0.03);
      expect(Math.abs(left.hem.z - right.hem.z)).toBeLessThan(0.04);
    } finally {
      cloth.dispose();
    }
  });

  it.each([
    ...GARMENT_POSES.daxiushan.map((id) => [id, spec.fabric.sharpness] as const),
    ['sideSitHands', SHARPNESS_RANGE.min] as const,
    ['sideSitHands', SHARPNESS_RANGE.max] as const,
  ])('从站立换到各个姿势，停稳后手臂不从袖子里顶出来，布不穿进人台、不穿过自己（%s，折痕锐度 %s）', async (id, sharpness) => {
    const fabric = sharpness === spec.fabric.sharpness ? spec.fabric : { ...spec.fabric, sharpness };
    const cloth = new ClothSimulation(gpu, mesh, fabric);
    try {
      const restart = await standUp(cloth, fabric);
      restart();
      // 手臂放得慢，举手要走 5 秒多才到位，之后再给布 5 秒停稳
      const { asleepAt } = await simulate(cloth, mesh.stand, [[torsoAnglesById(id), 5, 360]], 30);
      expect(asleepAt).toBeGreaterThan(0);
      expect(inside(cloth)).toBe(0);
      expect(armPierced(cloth)).toBeLessThan(ARM_INSET);
      expect(selfCrossings(cloth.positions, mesh.index)).toHaveLength(0);
    } finally {
      cloth.dispose();
    }
  });

  it('强风突然转向，手臂也不从绷开的袖子里钻出来；风停后垂下、静止', async () => {
    const cloth = new ClothSimulation(gpu, mesh, spec.fabric);
    const standing = mesh.stand;
    const blow = (azimuth: number, frames: number) => simulate(cloth, standing, [[standing, 5, frames]], 30, { speed: WIND_SPEED.max, azimuth });
    try {
      const restart = await standUp(cloth, spec.fabric);
      restart();
      await blow(90, 36);
      await blow(0, 36);
      const { asleepAt } = await simulate(cloth, standing, [[standing, 5, 240]], 30);
      expect(asleepAt).toBeGreaterThan(0);
      expect(inside(cloth)).toBe(0);
      expect(armPierced(cloth)).toBeLessThan(ARM_INSET);
      expect(selfCrossings(cloth.positions, mesh.index)).toHaveLength(0);
    } finally {
      cloth.dispose();
    }
  });
});
