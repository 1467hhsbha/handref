import { MathUtils, Ray, Triangle, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ClothSurface } from '../../src/garment/ClothSurface';
import { ClothSimulation } from '../../src/garment/ClothSimulation';
import { STIFFNESS_RANGE, garmentSpec, tunedFabric } from '../../src/garment/garments';
import { PATTERN_ANGLES, buildGarment } from '../../src/garment/pattern';
import { UPPER_FIGURES } from '../../src/torso/figures';
import { torsoAnglesById, torsoAnglesFromSpec } from '../../src/torso/presets';
import { torsoJoint } from '../../src/torso/skeleton';
import { INFLUENCES } from '../../src/torso/skinning';
import { BUTTON_RADIUS, BUTTON_THICKNESS, COMPRESSED_GAP, PLACKET_GAP, SHANK_LENGTH, SLOT_HALF, SLOT_RADIUS, SHANK_RADIUS, type Fastener } from '../../src/garment/placket';
import { gpu } from '../gpu';
import { selfCrossings } from '../selfIntersection';
import { specOf, meshOf } from './fixtures';
import { perforatedIndex, inside, measureEdges, frontFold } from './measure';
import { simulate } from './playback';

// 从正面取横截面的第一层交点，避免把被遮住的里襟与层间厚度计入胸前凹深。
function frontDepth({ positions, index }: ClothSurface) {
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), hit = new Vector3();
  const ray = new Ray(new Vector3(), new Vector3(0, 0, -1));
  return (x: number, y: number) => {
    ray.origin.set(x, y, 1);
    let z = -Infinity;
    for (let k = 0; k < index.length; k += 3) {
      a.fromArray(positions, index[k] * 3);
      b.fromArray(positions, index[k + 1] * 3);
      c.fromArray(positions, index[k + 2] * 3);
      if (ray.intersectTriangle(a, b, c, false, hit)) z = Math.max(z, hit.z);
    }
    expect(z).toBeGreaterThan(0);
    return z;
  };
}

function visibleFold({ surface }: ClothSimulation, y: number): number {
  const depth = frontDepth(surface);
  const section = new Float32Array(39 * 3);
  for (let i = 0; i < 39; i++) {
    const x = (i - 19) * 0.004;
    section.set([x, y, depth(x, y)], 3 * i);
  }
  return frontFold(section, y);
}

/** 相同纸样上量前片折弯量。用相邻面法线的差，排除门襟本身、贴边和缝合处。 */
function chestBending({ mesh, positions }: ClothSimulation): number {
  const { cut, index } = mesh;
  const adjacent = new Map<number, Vector3>();
  const point = (i: number) => new Vector3().fromArray(positions, index[i] * 3);
  let sum = 0;
  for (let t = 0; t < index.length; t += 3) {
    const rest = new Vector3().fromArray(mesh.positions, index[t] * 3);
    if (rest.y < 1.15 || rest.y > 1.36 || rest.z < 0.05 || Math.abs(rest.x) < 0.035 || Math.abs(rest.x) > 0.17) continue;
    const normal = Triangle.getNormal(point(t), point(t + 1), point(t + 2), new Vector3());
    for (let i = 0; i < 3; i++) {
      const a = cut.index[t + i], b = cut.index[t + (i + 1) % 3];
      const key = Math.min(a, b) * cut.vertex.length + Math.max(a, b);
      const other = adjacent.get(key);
      if (other) sum += normal.distanceToSquared(other);
      else adjacent.set(key, normal);
    }
  }
  return sum;
}

// 门襟随身体弯曲，在扣眼局部坐标中检查扣脚是否仍在槽内，并量出纵向滑移。
function buttonTravel(point: (v: number) => Vector3, { center, button, minus, plus, below, above }: Fastener): number {
  const along = point(above).sub(point(below)).normalize();
  const normal = point(plus).sub(point(minus)).cross(along).normalize();
  const offset = point(center).sub(point(button));
  const gap = offset.dot(normal);
  expect(gap).toBeGreaterThan(COMPRESSED_GAP);
  expect(gap).toBeLessThan(PLACKET_GAP);
  const slide = offset.dot(along);
  offset.addScaledVector(normal, -gap).addScaledVector(along, -MathUtils.clamp(slide, -SLOT_HALF, SLOT_HALF));
  expect(offset.length() + SHANK_RADIUS).toBeLessThan(SLOT_RADIUS + 0.0005);
  return Math.abs(slide);
}

describe('上衣的布料模拟', () => {
  it('女款宽松衬衫扣上领扣后，两侧领尖都能自然落下', async () => {
    const spec = garmentSpec('shirt', 'loose', 'female');
    const mesh = buildGarment(spec);
    const cloth = new ClothSimulation(gpu, mesh, tunedFabric(spec, { stiffness: 2 ** -0.8, sharpness: 0.8 }));
    try {
      const { grid, rows } = cloth.collar!;
      const drop = (i: number) => cloth.positions[3 * grid[i] + 1] - cloth.positions[3 * grid[i + rows - 1] + 1];
      const initial = drop(0);
      await simulate(cloth, PATTERN_ANGLES, [[torsoAnglesById('stand'), 5, 210]], 30);
      const left = drop(0), right = drop(grid.length - rows);
      expect(Math.min(left, right)).toBeGreaterThan(initial / 2);
      expect(Math.abs(left - right)).toBeLessThan(mesh.cell / 2);
      expect(selfCrossings(cloth.positions, cloth.mesh.index)).toHaveLength(0);
    } finally {
      cloth.dispose();
    }
  });

  it('解开领扣并单侧抬臂，领尖相对缝线独立转动，领面不穿进人台或衣身', async () => {
    const spec = garmentSpec('shirt', 'loose', 'female');
    const mesh = buildGarment(spec);
    const cloth = new ClothSimulation(gpu, mesh, tunedFabric(spec, { stiffness: STIFFNESS_RANGE.min, sharpness: 0.8 }), 1);
    try {
      const { grid, rows, positions } = cloth.collar!;
      const point = (v: number) => new Vector3().fromArray(cloth.positions, 3 * v);
      const tips = () => [0, grid.length - rows].map((i) => point(grid[i + rows - 1]).sub(point(grid[i])));
      const rest = tips();
      expect(selfCrossings(cloth.positions, cloth.mesh.index)).toHaveLength(0);
      await simulate(cloth, PATTERN_ANGLES, [[torsoAnglesById('raise'), 5, 210]], 30);
      expect(selfCrossings(cloth.positions, cloth.mesh.index)).toHaveLength(0);
      const [left, right] = tips();
      // 比较领尖到各自缝合点的向量，排除整个领座平移；两边相对竖直方向的偏转应有差别。
      expect(left.angleTo(rest[0])).toBeGreaterThan(0.1);
      expect(right.angleTo(rest[1])).toBeGreaterThan(0.1);
      expect(Math.abs(left.y - right.y)).toBeGreaterThan(0.001);
      let clearance = Infinity;
      for (let i = 0; i < positions.length; i += 3) {
        clearance = Math.min(clearance, cloth.body.distance(positions[i], positions[i + 1], positions[i + 2]));
      }
      expect(clearance).toBeGreaterThan(0);
    } finally {
      cloth.dispose();
    }
  });

  it.each(UPPER_FIGURES)('宽松衬衫解开前四颗，静止后领口和胸前两道布边分开，余下的扣子仍扣住（%s）', async (figure) => {
    const spec = garmentSpec('shirt', 'loose', figure);
    const mesh = buildGarment(spec);
    const fabric = tunedFabric(spec, { stiffness: 2 ** -0.8, sharpness: 0.8 });
    const cloth = new ClothSimulation(gpu, mesh, fabric, 0b0001111);
    try {
      const { asleepAt } = await simulate(cloth, PATTERN_ANGLES, [[torsoAnglesById('stand'), 5, 230]], 30);
      expect(asleepAt).toBeGreaterThan(0);
      expect(inside(cloth)).toBe(0);
      expect(selfCrossings(cloth.positions, cloth.mesh.index)).toHaveLength(0);
      // 直接量两侧自由边，扣眼和扣子错开时，两层布仍有可能交叠。
      const x = (v: number) => cloth.surface.positions[3 * v];
      const sign = figure === 'male' ? -1 : 1;
      const gaps = mesh.fasteners.map(({ eyeEdge, buttonEdge }) => sign * (x(buttonEdge) - x(eyeEdge)));
      // 领口和胸口都应当打开，开口宽度取决于领座和胸部撑起的布形。
      expect(Math.min(gaps[0], gaps[1])).toBeGreaterThan(SLOT_RADIUS);
      const point = (v: number) => new Vector3().fromArray(cloth.positions, v * 3);
      for (const fastener of mesh.fasteners.slice(4)) buttonTravel(point, fastener);
    } finally {
      cloth.dispose();
    }
  });

  it.each(UPPER_FIGURES)('修身衬衫解开领口叉腰时，扣子不会把扣眼从门襟里拽出去，也不埋进布里（%s）', async (figure) => {
    const spec = garmentSpec('shirt', 'slim', figure);
    const mesh = buildGarment(spec);
    const cloth = new ClothSimulation(gpu, mesh, spec.fabric, 0b0000001);
    try {
      await cloth.prepareStanding(new Vector3(0, -9.8, 0));
      await simulate(cloth, torsoAnglesById('stand'), [[torsoAnglesById('akimbo'), 5, 230]], 30);
      const distance = (at: Float32Array, a: number, b: number) =>
        new Vector3().fromArray(at, 3 * a).distanceTo(new Vector3().fromArray(at, 3 * b));
      // 扣眼两侧的半幅门襟都接近裁片的宽度：一侧拉长、另一侧压短，就是扣眼被拽向了止口。
      for (const { center, minus, plus } of mesh.fasteners.slice(1)) {
        for (const side of [minus, plus]) {
          const ratio = distance(cloth.positions, center, side) / distance(mesh.positions, center, side);
          expect(ratio).toBeGreaterThan(0.85);
          expect(ratio).toBeLessThan(1.35);
        }
      }
      // 扣面搁在布上：扣子周围一圈的布面不能高过扣面，否则扣子就埋进布里。
      const { positions: fine, cut } = cloth.surface;
      const exits = new Float32Array(cut.vertex.length * 3), axes = new Float32Array(exits.length);
      cloth.holes!.placeButtons(exits, axes);
      const offset = new Vector3();
      for (const c of mesh.buttons.slice(1)) {
        const exit = new Vector3().fromArray(exits, 3 * c), axis = new Vector3().fromArray(axes, 3 * c);
        for (let i = 0; i < fine.length; i += 3) {
          offset.fromArray(fine, i).sub(exit);
          const height = offset.dot(axis);
          if (Math.abs(height) < 0.01 && offset.projectOnPlane(axis).length() < 1.5 * BUTTON_RADIUS) expect(height).toBeLessThan(BUTTON_THICKNESS);
        }
      }
      expect(selfCrossings(cloth.positions, cloth.mesh.index)).toHaveLength(0);
    } finally {
      cloth.dispose();
    }
  });

  it('逐颗解扣时只释放选中的扣点，扣面留在里襟，同一纸样重新扣合后恢复连接', async () => {
    const spec = garmentSpec('shirt', 'regular', 'female');
    const mesh = meshOf('shirt');
    for (const unbuttoned of [0b0000100, 0b0010101, (1 << spec.buttons) - 1, 0]) {
      const cloth = new ClothSimulation(gpu, mesh, spec.fabric, unbuttoned);
      try {
        await simulate(cloth, PATTERN_ANGLES, [[torsoAnglesById('stand'), 5, 210]], 30);
        expect(selfCrossings(cloth.positions, cloth.mesh.index)).toHaveLength(0);
        const { surface, holes } = cloth;
        if (unbuttoned === (1 << spec.buttons) - 1) {
          // 全部解开时从领口到下摆都应分离。
          for (const { eyeEdge, buttonEdge } of mesh.fasteners) {
            expect(surface.positions[3 * buttonEdge]).toBeGreaterThan(surface.positions[3 * eyeEdge]);
          }
        }
        const exits = new Float32Array(surface.cut.vertex.length * 3), axes = new Float32Array(exits.length);
        holes!.placeButtons(exits, axes);
        const point = (v: number) => new Vector3().fromArray(surface.positions, 3 * v);
        mesh.fasteners.forEach(({ button, center }, i) => {
          const exit = new Vector3().fromArray(exits, 3 * mesh.buttons[i]);
          if (unbuttoned & (1 << i)) {
            const normal = new Vector3().fromArray(surface.normals, 3 * button);
            expect(exit.distanceTo(point(button).addScaledVector(normal, SHANK_LENGTH))).toBeLessThan(1e-6);
            expect(point(button).distanceTo(point(center))).toBeGreaterThan(PLACKET_GAP);
          } else {
            const normal = new Vector3().fromArray(surface.normals, 3 * center);
            // 扣面朝外，没有离开扣眼
            expect(new Vector3().fromArray(axes, 3 * mesh.buttons[i]).dot(normal)).toBeGreaterThan(0.9);
            expect(exit.distanceTo(point(center))).toBeLessThan(SLOT_HALF + SLOT_RADIUS);
            expect(point(center).sub(point(button)).dot(normal)).toBeLessThan(PLACKET_GAP);
          }
        });
      } finally {
        cloth.dispose();
      }
    }
  });

  it('软料衬衫在扣点局部收紧，扣眼和门襟不相穿', async () => {
    const spec = garmentSpec('shirt', 'loose', 'female');
    const mesh = buildGarment(spec);
    const cloth = new ClothSimulation(gpu, mesh, tunedFabric(spec, { stiffness: STIFFNESS_RANGE.min, sharpness: spec.fabric.sharpness }));
    try {
      await simulate(cloth, PATTERN_ANGLES, [[torsoAnglesById('stand'), 5, 230]], 30);
      expect(inside(cloth)).toBe(0);
      const { surface } = cloth, holes = cloth.holes!;
      const positions = new Float32Array(surface.positions.length + holes.positions.length);
      positions.set(surface.positions);
      positions.set(holes.positions, surface.positions.length);
      expect(selfCrossings(positions, perforatedIndex(surface, holes))).toHaveLength(0);
      const point = (v: number) => new Vector3().fromArray(positions, v * 3);
      // 对照扣眼上下两排布料。沿局部法线量扣下的收紧量，排除整片衣身的倾斜。
      const indents = mesh.fasteners.map(({ center, button, minus, plus, below, above }) => {
        const normal = point(plus).sub(point(minus)).cross(point(above).sub(point(below))).normalize();
        const gap = point(center).sub(point(button)).dot(normal);
        expect(gap).toBeGreaterThan(COMPRESSED_GAP);
        expect(gap).toBeLessThan(PLACKET_GAP);
        return point(above).lerp(point(below), 0.5).sub(point(center)).dot(normal);
      });
      expect(indents.filter((depth) => depth > 0.0005).length).toBeGreaterThan(mesh.fasteners.length / 2);
    } finally {
      cloth.dispose();
    }
  });

  it('女款标准衬衫站立时腰侧顺直，胸前扣位两侧横向受拉且有浅褶', async () => {
    const spec = garmentSpec('shirt', 'regular', 'female');
    const mesh = meshOf('shirt');
    const cloth = new ClothSimulation(gpu, mesh, spec.fabric);
    try {
      await simulate(cloth, PATTERN_ANGLES, [[torsoAnglesById('stand'), 5, 230]], 30);
      // 只量衣身的正投影，去掉垂在腰两侧的袖子。
      const chest = torsoJoint('chest'), pelvis = torsoJoint('pelvis');
      const width = (y: number) => {
        const xs: number[] = [];
        for (let v = 0; v < mesh.pinned.length; v++) {
          const joint = mesh.joints[INFLUENCES * v];
          if (joint !== chest && joint !== pelvis) continue;
          if (Math.abs(cloth.positions[3 * v + 1] - y) < spec.cell) xs.push(cloth.positions[3 * v]);
        }
        expect(xs.length).toBeGreaterThan(1);
        return Math.max(...xs) - Math.min(...xs);
      };
      const waist = mesh.figure.rest[chest].y;
      const waistWidth = width(waist);
      expect(waistWidth).toBeGreaterThan(0.8 * width(0.93));
      // 与腰线上下各 7 cm 的连线相比，左右两侧合计不能向外鼓出 1 cm。
      expect(waistWidth - (width(waist + 0.07) + width(waist - 0.07)) / 2).toBeLessThan(0.01);
      const bust = cloth.positions[3 * mesh.fasteners[2].center + 1];
      // 单看胸前凹深无法区分拉伸和堆布。量第三颗扣两侧前片横向边的净伸长，排除门襟本身。
      const x = cloth.positions;
      const extension = [0, 0];
      measureEdges(x, mesh, (a, b, length, rest) => {
        const mid = (x[a] + x[b]) / 2;
        if (Math.abs(mid) <= spec.closing.width / 2 || Math.abs(mid) > 0.09 || x[a + 2] <= 0 || x[b + 2] <= 0) return;
        if (Math.abs((x[a + 1] + x[b + 1]) / 2 - bust) > 0.035 || Math.abs(x[a] - x[b]) < 0.9 * length) return;
        extension[mid < 0 ? 0 : 1] += length - rest;
      });
      expect(Math.min(...extension)).toBeGreaterThan(0);
      const fold = visibleFold(cloth, bust);
      expect(fold).toBeGreaterThan(0.004);
      expect(fold).toBeLessThan(0.018);
    } finally {
      cloth.dispose();
    }
  });

  it('女款标准衬衫双臂微张时，胸侧两边都能看到短褶，不靠门襟凹陷充数', async () => {
    const cloth = new ClothSimulation(gpu, meshOf('shirt'), specOf('shirt').fabric);
    try {
      await cloth.prepareStanding(new Vector3(0, -9.8, 0));
      const pose = torsoAnglesFromSpec({ both: { shoulder: { sideways: 26 }, elbow: { flexion: 6 } } });
      await simulate(cloth, torsoAnglesById('stand'), [[pose, 5, 230]], 30);
      const depth = frontDepth(cloth.surface);
      // 在两侧胸点与袖窿之间取垂直截线。看 4 cm 弦上的局部凹深，排除胸廓的大弧度。
      for (const x of [-0.14, 0.14]) {
        const z = Array.from({ length: 25 }, (_, i) => depth(x, 1.23 + 0.005 * i));
        const fold = Math.max(...z.slice(4, -4).map((v, i) => (z[i] + z[i + 8]) / 2 - v));
        expect(fold).toBeGreaterThan(0.003);
        expect(fold).toBeLessThan(0.018);
      }
      expect(inside(cloth)).toBe(0);
      expect(selfCrossings(cloth.positions, cloth.mesh.index)).toHaveLength(0);
    } finally {
      cloth.dispose();
    }
  });

  it('同一件女款宽松衬衫越挺前片折弯越少，扣点约束和门襟凹深保持合理', async () => {
    const spec = garmentSpec('shirt', 'loose', 'female');
    const mesh = buildGarment(spec);
    const sewn = new Set(mesh.fasteners.map(({ button }) => button));
    expect(sewn.size).toBe(spec.buttons);
    const eyes = [...mesh.buttons].map((c) => mesh.cut.vertex[c]);
    expect(eyes).toEqual(mesh.fasteners.map((f) => f.center));
    expect(new Set([...sewn, ...eyes]).size).toBe(2 * spec.buttons);
    const measure = async (stiffness: number) => {
      const cloth = new ClothSimulation(gpu, mesh, tunedFabric(spec, { stiffness, sharpness: spec.fabric.sharpness }));
      try {
        await simulate(cloth, PATTERN_ANGLES, [[torsoAnglesById('stand'), 5, 230]], 30);
        expect(inside(cloth)).toBe(0);
        const point = (v: number) => new Vector3().fromArray(cloth.positions, v * 3);
        expect(selfCrossings(cloth.positions, cloth.mesh.index)).toHaveLength(0);
        const travel = mesh.fasteners.map((fastener) => buttonTravel(point, fastener));
        expect(Math.max(...travel)).toBeGreaterThan(0.001);
        // 门襟凹深也包含两侧胸点之间的间隙。单独限制这段凹深，用前片内部的折弯量比较软硬。
        for (const y of [1.16, 1.2, 1.23, 1.27, 1.31]) expect(visibleFold(cloth, y)).toBeLessThan(0.018);
        return chestBending(cloth);
      } finally {
        cloth.dispose();
      }
    };
    const soft = await measure(STIFFNESS_RANGE.min);
    const normal = await measure(1);
    const crisp = await measure(STIFFNESS_RANGE.max);
    expect(normal).toBeLessThan(soft);
    expect(crisp).toBeLessThan(normal);
  });
});
