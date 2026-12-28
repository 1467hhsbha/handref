import { Box3, MathUtils, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ClothSimulation } from '../../src/garment/ClothSimulation';
import { BOTTOM_KINDS, type TrousersSpec } from '../../src/garment/garments';
import { GARMENT_POSES } from '../../src/garment/poses';
import { BOARD, STOOL } from '../../src/torso/stool';
import { SIDES, limbName, torsoJoint } from '../../src/torso/skeleton';
import { gpu } from '../gpu';
import { selfCrossings } from '../selfIntersection';
import { specOf, meshOf } from './fixtures';
import { openings, piercedLegs, creaseTurn } from './measure';
import { playPreset } from './playback';

// 站姿下，裤脚不应被脚背顶翻，裤管外沿从大腿到脚踝应平顺收窄，不能贴着膝盖凹进去。
function checkStandingTrousers(cloth: ClothSimulation) {
  const { mesh, positions } = cloth;
  expect(creaseTurn(cloth, 0.22, 0.72, 0.95), '裤线锯齿').toBeLessThan(MathUtils.degToRad(4));
  const hems = openings(mesh.index).filter(([v]) => !mesh.pinned[v]);
  expect(hems).toHaveLength(2);
  for (const hem of hems) {
    const heights = hem.map((v) => positions[3 * v + 1]);
    expect(Math.max(...heights) - Math.min(...heights), '裤脚高差').toBeLessThan(mesh.cell);

    const side = Math.sign(mesh.positions[3 * hem[0]]);
    const outside = (height: number) => {
      let width = 0;
      for (let o = 0; o < positions.length; o += 3) {
        if (Math.abs(positions[o + 1] - height) < mesh.cell) width = Math.max(width, side * positions[o]);
      }
      return width;
    };
    const thigh = 0.75, ankle = 0.12;
    const top = outside(thigh), bottom = outside(ankle);
    for (const t of [0.25, 0.5, 0.75]) {
      const offset = outside(MathUtils.lerp(thigh, ankle, t)) - MathUtils.lerp(top, bottom, t);
      expect(Math.abs(offset), '裤管外沿偏移').toBeLessThan(mesh.cell);
    }
  }
}

// 以大腿轴为基准，在侧视图比较髋下和大腿后侧的裤面。大腿向膝盖收细，
// 若大腿根的碰撞体留在骨盆下，裤面会在离开髋部后反而鼓出数厘米。
function checkSquatTrousers({ mesh, positions, pose }: ClothSimulation) {
  const point = new Vector3();
  for (const side of SIDES) {
    const hip = pose.p[torsoJoint(limbName('hip', side))];
    const knee = torsoJoint(limbName('knee', side));
    const axis = pose.p[knee].clone().sub(hip).setX(0);
    const length = axis.length();
    axis.normalize();
    const down = new Vector3(0, -axis.z, axis.y);
    let root = -Infinity, thigh = -Infinity;
    for (let i = 0; i < positions.length; i += 3) {
      if (mesh.positions[i + 1] <= mesh.figure.rest[knee].y || positions[i] * hip.x <= 0) continue;
      point.fromArray(positions, i).sub(hip);
      const along = point.dot(axis), depth = point.dot(down);
      if (Math.abs(along) < mesh.cell) root = Math.max(root, depth);
      if (along > mesh.cell && along < length / 2) thigh = Math.max(thigh, depth);
    }
    expect(root, side).toBeGreaterThan(0);
    expect(thigh, side).toBeGreaterThan(0);
    expect(thigh - root, side).toBeLessThan(mesh.cell);
  }
}

// 以版型的前腰到门襟下端为取样区，坐下后仍跟踪同一批布点。允许几道局部褶子，避免整片一起鼓起。
function frontFolds({ mesh, positions, body }: ClothSimulation, { waist }: TrousersSpec) {
  const front = new Uint8Array(mesh.pinned.length);
  const raised = new Set<number>();
  let total = 0, halfWidth = 0;
  for (let i = 0; i < mesh.pinned.length; i++) {
    const o = i * 3;
    if (mesh.pinned[i] || mesh.positions[o + 2] < 0.07 || mesh.positions[o + 1] < waist.top - waist.width - 0.175) continue;
    front[i] = 1;
    halfWidth = Math.max(halfWidth, Math.abs(mesh.positions[o]));
    total++;
    if (body.distance(positions[o], positions[o + 1], positions[o + 2]) > 0.02) raised.add(i);
  }
  // 即使贴着大腿，前片也可能翻折成横边。从上方量朝下的三角形投影，除以前片宽度得到平均折回深度。
  let underside = 0;
  // 按布面上的边找连续隆起，避免把上下错开的局部褶误算成一条。
  const parent = Uint32Array.from(mesh.pinned, (_, i) => i);
  const root = (i: number) => {
    while (i !== parent[i]) i = parent[i] = parent[parent[i]];
    return i;
  };
  for (let t = 0; t < mesh.index.length; t += 3) {
    const i = mesh.index[t], j = mesh.index[t + 1], k = mesh.index[t + 2];
    if (front[i] && front[j] && front[k]) {
      const a = 3 * i, b = 3 * j, c = 3 * k;
      const dx = positions[b] - positions[a], dz = positions[b + 2] - positions[a + 2];
      underside += Math.max(0, dx * (positions[c + 2] - positions[a + 2]) - dz * (positions[c] - positions[a])) / 2;
    }
    for (let edge = 0; edge < 3; edge++) {
      const a = mesh.index[t + edge], b = mesh.index[t + (edge + 1) % 3];
      if (raised.has(a) && raised.has(b)) parent[root(b)] = root(a);
    }
  }
  const spans = new Map<number, [number, number]>();
  let widest = 0;
  for (const i of raised) {
    const x = mesh.positions[3 * i], group = root(i);
    const [lo, hi] = spans.get(group) ?? [x, x];
    spans.set(group, [Math.min(x, lo), Math.max(x, hi)]);
    widest = Math.max(widest, x - lo, hi - x);
  }
  return { share: raised.size / total, widest, depth: underside / (2 * halfWidth) };
}

describe('下装的布料模拟', () => {
  it.each(BOTTOM_KINDS)('换遍各个姿势：腿不戳穿布，布不掉到地面、凳面以下，停稳后不再计算（%s）', async (kind) => {
    const mesh = meshOf(kind);
    const cloth = new ClothSimulation(gpu, mesh, specOf(kind).fabric);
    const restart = await cloth.prepareStanding(new Vector3(0, -9.8, 0));
    for (const id of GARMENT_POSES.pleated) {
      const { asleepAt } = await playPreset(cloth, restart, id, 30);
      expect(piercedLegs(cloth, mesh.index), id).toBe(0);
      expect(asleepAt, id).toBeGreaterThan(0);
      const { positions: x, pose: { stool, board } } = cloth;
      let sunk = 0;
      const pressed = new Box3(), point = new Vector3();
      for (let o = 0; o < x.length; o += 3) {
        const onStool = board
          ? Math.abs(x[o]) < BOARD.width / 2 - BOARD.round && Math.abs(x[o + 2] - BOARD.z) < BOARD.depth / 2 - BOARD.round
          : Math.hypot(x[o], x[o + 2] - STOOL.z) < STOOL.radius - STOOL.round;
        if (onStool && mesh.positions[o + 2] < 0 && Math.abs(x[o + 1] - stool) < 0.02) pressed.expandByPoint(point.fromArray(x, o));
        sunk = Math.max(sunk, (onStool && x[o + 1] > (board ? stool - BOARD.height : stool / 2) ? stool : 0) - x[o + 1]);
      }
      expect(sunk, id).toBeLessThan(0.002);
      if (id === 'sit' && mesh.skirt) {
        // 裙后片应横跨凳面中心，不能只有一角擦到凳沿，或整片垂到凳后。
        expect(pressed.min.x).toBeLessThan(-0.04);
        expect(pressed.max.x).toBeGreaterThan(0.04);
        expect(pressed.min.z).toBeLessThan(BOARD.z - 0.03);
        expect(pressed.max.z).toBeGreaterThan(BOARD.z + 0.03);
      }
      if (kind === 'trousers' && id === 'upright') checkStandingTrousers(cloth);
      // 膝窝夹入的布层随动作采样率变化，和下面 20 帧的切换测试分别检查。
      if (kind === 'trousers' && id === 'squat') {
        expect(selfCrossings(x, mesh.index), id).toHaveLength(0);
        // 小腹折进去的地方布面相贴，细分后的显示面会互相擦过几十微米；超过 0.1 毫米才看得见
        expect(selfCrossings(cloth.surface.positions, cloth.surface.index).filter(({ depth }) => depth > 0.0001), '蹲姿裤面').toHaveLength(0);
        checkSquatTrousers(cloth);
      }
      if (kind === 'trousers' && (id === 'sit' || id === 'kneesTogether')) {
        const folds = frontFolds(cloth, specOf(kind) as TrousersSpec);
        expect(folds.share, id).toBeLessThan(0.2);
        expect(folds.depth, id).toBeLessThan(mesh.cell);
        // 允许一条大腿上的局部折边，不允许连成横跨两腿的隆起。
        expect(folds.widest, id).toBeLessThan(0.2);
      }
    }
  });
});
