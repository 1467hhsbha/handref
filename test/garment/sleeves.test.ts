import { MathUtils, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { BICEP_AT, TORSO_AXIS_Z } from '../../src/garment/charts';
import { ClothSimulation } from '../../src/garment/ClothSimulation';
import { SLEEVE_LENGTH, STIFFNESS_RANGE, garmentSpec, sizedGarment, tunedFabric, type TopSpec } from '../../src/garment/garments';
import { PATTERN_ANGLES, buildGarment, type GarmentMesh } from '../../src/garment/pattern';
import { buildDressForm } from '../../src/torso/dressForm';
import { UPPER_FIGURES } from '../../src/torso/figures';
import { torsoAnglesById } from '../../src/torso/presets';
import { SIDES, TORSO_CHILD, TORSO_JOINTS, limbName, torsoJoint, type TorsoFrames } from '../../src/torso/skeleton';
import { INFLUENCES } from '../../src/torso/skinning';
import { gpu } from '../gpu';
import { selfCrossings } from '../selfIntersection';
import { shirts, framesOf, specOf, meshOf } from './fixtures';
import { openings, inside, coverageAlong } from './measure';
import { simulate } from './playback';

/** 前臂朝前的表面上，向正前方看不到衣服挡着的点数（袖口以外的手不算） */
function uncoveredForearm(cloth: ClothSimulation, frames: TorsoFrames): number {
  const covered = coverageAlong(cloth.surface, new Vector3(0, 0, 1));
  const point = new Vector3(), normal = new Vector3();
  let open = 0;
  for (const { joint, geometry } of buildDressForm(frames.figure)) {
    if (!TORSO_JOINTS[joint].startsWith('elbow')) continue;
    const p = geometry.getAttribute('position'), n = geometry.getAttribute('normal');
    for (let i = 0; i < p.count; i++) {
      point.fromBufferAttribute(p, i);
      // 前臂：离肘不到 20cm（再往外是手）
      if (point.length() > 0.2) continue;
      if (normal.fromBufferAttribute(n, i).applyQuaternion(frames.q[joint]).z < 0.3) continue;
      if (!covered(point.applyQuaternion(frames.q[joint]).add(frames.p[joint]))) open++;
    }
  }
  return open;
}

describe('上衣的布料模拟', () => {
  it.each(shirts)('袖子短到小臂中段以上去掉袖头，最短时没有袖片（%s %s）', (figure, fit) => {
    const spec = garmentSpec('shirt', fit, figure);
    const cut = (sleeve: number) => buildGarment(sizedGarment(spec, null, sleeve));
    const full = cut(SLEEVE_LENGTH.max);
    const pieces = (mesh: GarmentMesh) => new Set(mesh.panel).size;
    expect(cut(1.5).cuff.some(Boolean)).toBe(true);
    const cropped = cut(1.45);
    expect(cropped.cuff.some(Boolean)).toBe(false);
    expect(pieces(cropped)).toBe(pieces(full) - 2);
    expect(pieces(cut(SLEEVE_LENGTH.min + SLEEVE_LENGTH.step))).toBe(pieces(full) - 2);
    expect(pieces(cut(SLEEVE_LENGTH.min))).toBe(pieces(full) - 4);
  });

  it.each(shirts)('无袖的袖窿是两个自由开口，垂臂和举手时不穿进人台（%s %s）', async (figure, fit) => {
    const spec = sizedGarment(garmentSpec('shirt', fit, figure), null, SLEEVE_LENGTH.min);
    const mesh = buildGarment(spec);
    expect(openings(mesh.index).filter((loop) => loop.every((v) => !mesh.pinned[v]))).toHaveLength(2);
    const cloth = new ClothSimulation(gpu, mesh, spec.fabric);
    try {
      const restart = await cloth.prepareStanding(new Vector3(0, -9.8, 0));
      for (const id of ['stand', 'raise']) {
        restart();
        await simulate(cloth, mesh.stand, [[torsoAnglesById(id), 7, 150]], 30);
        expect(inside(cloth), id).toBe(0);
        expect(selfCrossings(cloth.positions, cloth.mesh.index), id).toEqual([]);
      }
    } finally {
      cloth.dispose();
    }
  });

  it('女款标准无袖衬衫调挺后举手，侧缝仍垂在身侧，不被抬起的手臂顶开', async () => {
    const spec = sizedGarment(garmentSpec('shirt', 'regular', 'female'), null, SLEEVE_LENGTH.min) as TopSpec;
    const mesh = buildGarment(spec);
    const fabric = tunedFabric(spec, { stiffness: STIFFNESS_RANGE.max, sharpness: spec.fabric.sharpness });
    const cloth = new ClothSimulation(gpu, mesh, fabric, 1);
    try {
      await cloth.prepareStanding(new Vector3(0, -9.8, 0));
      await simulate(cloth, mesh.stand, [[torsoAnglesById('raise'), 7, 300]]);
      // 抬起的右臂一侧，从腰到袖窿底的侧缝。
      const waist = mesh.figure.rest[torsoJoint('chest')].y;
      const seam = [...mesh.pinned.keys()].filter((v) => {
        const [x, y, z] = mesh.positions.subarray(v * 3);
        return x < 0 && Math.abs(z - TORSO_AXIS_Z) < 1e-6 && y >= waist && y <= spec.armhole.depth;
      });
      expect(seam.length).toBeGreaterThan(1);
      const gaps = seam.map((v) => cloth.body.distance(...(cloth.positions.subarray(3 * v, 3 * v + 3) as unknown as [number, number, number])));
      expect(Math.max(...gaps)).toBeLessThan(0.05);
      expect(inside(cloth)).toBe(0);
    } finally {
      cloth.dispose();
    }
  });

  it.each(shirts)('短袖有两个自由开口，垂臂和举手时都留在上臂且不穿进人台（%s %s）', async (figure, fit) => {
    const spec = sizedGarment(garmentSpec('shirt', fit, figure), null, 0.75);
    const mesh = buildGarment(spec);
    const rims = openings(mesh.index).filter((loop) => loop.every((v) => !mesh.pinned[v]));
    expect(rims).toHaveLength(2);
    expect(mesh.cuff.some(Boolean)).toBe(false);
    const cloth = new ClothSimulation(gpu, mesh, spec.fabric);
    try {
      const restart = await cloth.prepareStanding(new Vector3(0, -9.8, 0));
      for (const id of ['stand', 'raise']) {
        restart();
        await simulate(cloth, mesh.stand, [[torsoAnglesById(id), 7, 150]], 30);
        expect(inside(cloth), id).toBe(0);
        const { p } = cloth.pose;
        for (const side of SIDES) {
          const shoulder = p[torsoJoint(limbName('shoulder', side))];
          const elbow = p[torsoJoint(limbName('elbow', side))];
          const axis = elbow.clone().sub(shoulder);
          // 用版型时的左右位置识别袖口，动作中手臂可能跨过中线。
          const loop = rims.find(([v]) => mesh.positions[3 * v] * mesh.figure.rest[torsoJoint(limbName('shoulder', side))].x > 0)!;
          const center = loop.reduce((c, v) => c.add(new Vector3().fromArray(cloth.positions, 3 * v)), new Vector3()).divideScalar(loop.length);
          const reach = center.sub(shoulder).dot(axis) / axis.lengthSq();
          expect(reach, id).toBeGreaterThan(0);
          expect(reach, id).toBeLessThan(1);
        }
      }
    } finally {
      cloth.dispose();
    }
  });

  it('男款及肘袖举手后，外侧袖布向下垂出原袖围，袖管仍包住上臂', async () => {
    const spec = garmentSpec('shirt', 'regular', 'male');
    const mesh = buildGarment(sizedGarment(spec, null, 1.05));
    const cloth = new ClothSimulation(gpu, mesh, spec.fabric);
    const gravity = new Vector3(0, -9.8, 0);
    try {
      await cloth.prepareStanding(gravity);
      await simulate(cloth, mesh.stand, [[torsoAnglesById('raise'), 7, 270]]);
      // 在量袖肥的横截面上，布应落向重力投影一侧，而非缩回手臂或从另一边滑脱。
      const { p } = cloth.pose;
      const shoulder = p[torsoJoint('shoulder-right')];
      const axis = p[torsoJoint('elbow-right')].clone().sub(shoulder).normalize();
      const center = shoulder.clone().addScaledVector(axis, BICEP_AT);
      const down = gravity.clone().projectOnPlane(axis).normalize();
      const outside = center.clone().addScaledVector(down, spec.sleeve!.bicep);
      expect(coverageAlong(cloth.surface, down)(outside)).toBe(true);
      expect(coverageAlong(cloth.surface, down.clone().negate())(center)).toBe(true);
      expect(inside(cloth)).toBe(0);
      expect(selfCrossings(cloth.positions, cloth.mesh.index)).toHaveLength(0);
    } finally {
      cloth.dispose();
    }
  });

  it('女款宽松衬衫举手时，腰到袖窿之间的侧缝不会被手臂牵出尖角', async () => {
    const spec = garmentSpec('shirt', 'loose', 'female');
    const mesh = buildGarment(spec);
    const cloth = new ClothSimulation(gpu, mesh, spec.fabric);
    await simulate(cloth, PATTERN_ANGLES, [[torsoAnglesById('raise'), 5, 300]], 30);

    // 打版时右侧缝在躯干坐标图的正侧面。按原高度排序，在抬臂后的三维布面上量相邻两段的转角。
    const waist = mesh.figure.rest[torsoJoint('chest')].y;
    const seam = [...mesh.pinned.keys()]
      .filter((v) => {
        const [x, y, z] = mesh.positions.subarray(v * 3);
        return x < 0 && Math.abs(z - TORSO_AXIS_Z) < 1e-6 && y >= waist && y <= spec.armhole.depth;
      })
      .sort((a, b) => mesh.positions[a * 3 + 1] - mesh.positions[b * 3 + 1])
      .map((v) => new Vector3().fromArray(cloth.positions, v * 3));
    const segments = seam.slice(1).map((p, i) => p.clone().sub(seam[i]));
    expect(segments.length).toBeGreaterThan(1);
    for (let i = 1; i < segments.length; i++) expect(segments[i].angleTo(segments[i - 1])).toBeLessThan(MathUtils.degToRad(25));
    expect(inside(cloth)).toBe(0);
    expect(selfCrossings(cloth.positions, cloth.mesh.index)).toHaveLength(0);
    cloth.dispose();
  });

  async function sleeveFolds(spec: TopSpec, gravity: Vector3, fabric = spec.fabric, unbuttoned = 0) {
    const mesh = buildGarment(spec);
    const { cut, index, panel, cuff, joints } = mesh;
    const cloth = new ClothSimulation(gpu, mesh, fabric, unbuttoned);
    try {
      await cloth.prepareStanding(gravity);
      cloth.head(framesOf(mesh.stand, mesh.figure));
      let steps = 0;
      while (steps < 300 && await cloth.step(gravity, 1 / 60)) steps++;
      expect(steps).toBeLessThan(300);
      const { p } = cloth.pose;
      return SIDES.map((side) => {
        const elbow = torsoJoint(limbName('elbow', side));
        const axis = p[elbow].clone().sub(p[TORSO_CHILD[elbow]]).normalize();
        // 用从袖头上沿指向袖片内部的边定位袖片，按纸样的直纹距离取样。
        const i = index.findIndex((v, k) => {
          const next = index[k % 3 === 2 ? k - 2 : k + 1];
          return cuff[v] === 1 && !cuff[next] && joints[INFLUENCES * v] === elbow;
        });
        expect(i).toBeGreaterThanOrEqual(0);
        const sleeve = panel[Math.floor(i / 3)];
        const vertices = [...new Set(cut.index.filter((_, k) => panel[Math.floor(k / 3)] === sleeve))];
        const seam = cut.uv[2 * cut.index[i] + 1];
        const height = (v: number) => new Vector3().fromArray(cloth.positions, cut.vertex[v] * 3).dot(axis);
        const shortening = (distance: number) => {
          const samples = vertices.filter((v) => Math.abs(seam - cut.uv[2 * v + 1] - distance) < spec.cell / 2);
          return samples.reduce((sum, v) => sum + (seam - cut.uv[2 * v + 1] - height(v)), 0) / samples.length;
        };
        // 平裁长度减去沿臂投影，量出每段布有多少长度消耗在弯曲上，消除袖头整体滑动的影响。
        const edge = shortening(0), middle = shortening(0.08);
        // 袖头可能倾斜，袖片越过整圈缝线的最低点才算搭下来。
        const rim = vertices.filter((v) => cuff[cut.vertex[v]]);
        const overhang = Math.min(...rim.map(height)) - Math.min(...vertices.map(height));
        return { lower: middle - edge, upper: shortening(0.16) - middle, toElbow: shortening(0.24) - middle, overhang };
      });
    } finally {
      cloth.dispose();
    }
  }

  it.each(UPPER_FIGURES)('标准衬衫垂臂时，重力让多余的袖长集中在袖头上方（%s）', async (figure) => {
    const spec = garmentSpec('shirt', 'regular', figure);
    const free = await sleeveFolds(spec, new Vector3());
    const hanging = await sleeveFolds(spec, new Vector3(0, -9.8, 0));
    hanging.forEach(({ lower, upper }, i) => {
      expect(lower, SIDES[i]).toBeGreaterThan(upper);
      expect(lower - free[i].lower, SIDES[i]).toBeGreaterThan(spec.cell / 2);
    });
  });

  it.each(UPPER_FIGURES)('软料标准衬衫的袖子调短后，袖头上方堆的布比长袖少（%s）', async (figure) => {
    const spec = garmentSpec('shirt', 'regular', figure);
    const fabric = tunedFabric(spec, { stiffness: STIFFNESS_RANGE.min, sharpness: spec.fabric.sharpness });
    const gravity = new Vector3(0, -9.8, 0);
    const long = await sleeveFolds(spec, gravity, fabric);
    const shorter = await sleeveFolds(sizedGarment(spec, null, 1.85) as TopSpec, gravity, fabric);
    shorter.forEach(({ lower }, i) => expect(lower, SIDES[i]).toBeLessThan(long[i].lower));
  });

  it('女款标准衬衫解开领扣、调软后，前臂的堆褶仍集中在靠袖头的三分之一', async () => {
    const spec = garmentSpec('shirt', 'regular', 'female');
    const fabric = tunedFabric(spec, { stiffness: 2 ** -1.1, sharpness: 0.8 });
    const hanging = await sleeveFolds(spec, new Vector3(0, -9.8, 0), fabric, 1);
    // 取袖片下端 24 cm，比较靠袖头的 8 cm 和往上 16 cm，避免整条袖子都堆出密集横褶。
    hanging.forEach(({ lower, toElbow, overhang }, i) => {
      expect(lower, SIDES[i]).toBeGreaterThan(toElbow);
      expect(overhang, SIDES[i]).toBeGreaterThan(fabric.thickness);
    });
  });

  it('女款标准衬衫解开领扣、刚度两倍时，袖布在前臂分段堆叠，没有全翻到袖头上', async () => {
    const spec = garmentSpec('shirt', 'regular', 'female');
    const fabric = tunedFabric(spec, { stiffness: 2, sharpness: 0.8 });
    const hanging = await sleeveFolds(spec, new Vector3(0, -9.8, 0), fabric, 1);
    // 只量袖头附近的缩短会把整圈布翻折当成正常堆褶。往肘部再取一段，检查该段也有起伏。
    hanging.forEach(({ lower, upper, overhang }, i) => {
      expect(lower, SIDES[i]).toBeGreaterThan(upper);
      expect(overhang, SIDES[i]).toBeLessThan(spec.cell);
    });
    // 褶子落在哪里带偶然性，刚度差一点，一只袖子就能差几毫米，所以看两只的平均
    expect(hanging.reduce((sum, { upper }) => sum + upper, 0) / hanging.length).toBeGreaterThan(spec.cell / 2);
  });

  it('举起手时袖头顺着小臂滑下来，放下后回到手腕，换姿势时始终套在小臂上', async () => {
    // 修身款的袖头最贴手腕，最容易歪
    const spec = garmentSpec('shirt', 'slim', 'female');
    const mesh = buildGarment(spec);
    const cloth = new ClothSimulation(gpu, mesh, spec.fabric);
    const elbow = torsoJoint('elbow-right'), wrist = TORSO_CHILD[elbow];
    const cuff = [...mesh.cuff.keys()].filter((v) => mesh.cuff[v] && mesh.joints[v * INFLUENCES] === elbow);
    let from = PATTERN_ANGLES;
    /** 换到一个姿势，停稳后袖头中心沿小臂离手腕多远（米，向肘为正） */
    const settle = async (id: string) => {
      const { p } = (await simulate(cloth, from, [[torsoAnglesById(id), 5, 80]], 30)).frames;
      from = torsoAnglesById(id);
      const axis = p[elbow].clone().sub(p[wrist]).normalize();
      const center = cuff.reduce((sum, v) => sum.add(new Vector3().fromArray(cloth.positions, v * 3)), new Vector3()).divideScalar(cuff.length).sub(p[wrist]);
      const along = center.dot(axis);
      // 小臂在圈里时，圈的中心离小臂的轴线不超过圈与手腕的半径之差；脱出来后圈挂在手臂旁边
      expect(center.addScaledVector(axis, -along).length(), id).toBeLessThan(0.02);
      return along;
    };
    const down = await settle('stand');
    expect(await settle('raise')).toBeGreaterThan(down + 0.05);
    for (const id of ['reach', 'raise', 'akimbo', 'raise', 'twist', 'reach']) await settle(id);
    expect(Math.abs((await settle('stand')) - down)).toBeLessThan(0.01);
  });

  it('低帧率下人台一帧跳好几厘米，袖子也不会滑到手臂后面（连续碰撞）', async () => {
    const mesh = meshOf('shirt');
    const cloth = new ClothSimulation(gpu, mesh, specOf('shirt').fabric);
    const { frames } = await simulate(cloth, PATTERN_ANGLES, [[torsoAnglesById('stand'), 5, 60]], 15);
    expect(uncoveredForearm(cloth, frames)).toBe(0);
    expect(inside(cloth)).toBe(0);
  });
});
