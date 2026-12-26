import { Box3, MathUtils, Vector3 } from 'three';
import type { Cut } from '../math/clip';
import { angleBetween } from '../math/rotation';
import { roundCone, smoothUnion } from '../math/sdf';
import type { HandSide } from '../hand/skeleton';
import { HIP_CUT, perFigure, type Cone, type Ellipsoid, type Figure, type Primitive } from './figures';
import { JOINT_SIDE, LEG_JOINTS, SIDES, TORSO_JOINT_COUNT, limbName, baseName, copyFrames, createFrames, torsoJoint, type LimbJoint, type TorsoFrames } from './skeleton';
import { MAX_PARTS, PART, common, firstPart, meets, without, type PartSet } from './partSet';

/**
 * 人台的形体：由体型的数据（figures.ts）得到距离场。人台网格、衣服的版型（在人台外加放松量）、布料模拟的碰撞都由这一个距离场得到。
 *
 * 形体由若干基本形平滑合并而成：躯干是几个椭球（骨盆、腰、胸廓、胸部），肩、颈、手臂是圆锥台。
 * 每个基本形刚性跟随一根骨骼，写在静止姿态的人体空间中（figures.ts）；任意姿态下的距离场 =
 * 各基本形按所在骨骼的位姿变换后平滑合并——关节处的过渡随姿态自然变化，不需要蒙皮。
 * 人台的平切只切所属的基本形（颈、大腿根、肋骨），举过头顶的手臂、垂到胯下的手不受影响。
 *
 * 肘弯得深时，上臂与前臂在肘窝里互相重叠。布料碰撞用的形体在那里沿两者的中分面让出一条缝（见 Crevice），
 * 相当于皮肉被夹在中间的衣服压扁；没有它，夹进去的布没有地方可待，怎么推都会互相穿过。膝窝同理。
 * 前臂贴着躯干、另一条手臂时（叉腰），两条腿贴着时，在两者正中间让出同样宽的一条缝（见 Press）。
 */

/** 一根骨骼上的形体（静止姿态的人体空间）：平切之前的距离场、包围盒与平切 */
interface JointShape {
  distance(x: number, y: number, z: number): number;
  bounds: Box3;
  cut: Cut | null;
}

/**
 * 一根骨骼上各基本形平滑合并的形体；骨骼上没有基本形时为 null。一根骨骼至多有一个切面，同一骨骼上的其他基本形都在它的里侧。
 * 各骨骼的形体刚性跟随骨骼，它们的并集总在整个人台（各骨骼之间也平滑合并）的里面或表面上：平滑合并只会让形体向外长
 */
export function jointShape({ primitives }: Figure, joint: number): JointShape | null {
  const parts = primitives.filter((p) => p.joint === joint);
  if (parts.length === 0) return null;
  const bounds = new Box3();
  for (const p of parts) bounds.union(new Box3().setFromCenterAndSize(p.center, new Vector3().setScalar(2 * p.radius)));
  return {
    distance(x, y, z) {
      let d = Infinity;
      for (const p of parts) {
        const pd = shapeDistance(p.shape, x, y, z);
        d = d === Infinity ? pd : smoothUnion(d, pd, p.blend);
      }
      return d;
    },
    bounds,
    cut: parts.find((p) => p.cut)?.cut ?? null,
  };
}

/** 手臂（上臂、前臂的圆锥台；三角肌属于肩）、腿与脚：上衣的版型只在躯干外加放松量，袖子另按成衣尺寸给出 */
const isLimb = ({ joint, shape }: Primitive) => {
  const name = baseName(joint);
  return name === 'elbow' || (LEG_JOINTS as readonly string[]).includes(name) || (name === 'shoulder' && shape.kind === 'cone');
};

/** 一种体型的各部位 */
export interface BodyParts {
  all: PartSet;
  /** 躯干与肩（不含手臂、腿） */
  trunk: PartSet;
  /** 躯干去掉三角肌：不随手臂转动的部分 */
  core: PartSet;
  /** 各侧摆姿势的肢体（limbJoints）：上臂、前臂，或腿 */
  limb: Record<HandSide, PartSet>;
  /** 各侧整条手臂，连同三角肌：袖子裹着的部分。没有手臂的人台为空 */
  arm: Record<HandSide, PartSet>;
  presses: readonly Press[];
}

/** 肢体从根到末端的三个关节：弯曲处是中间一个 */
type Chain = [root: number, bend: number, end: number];
const chain = (names: readonly [LimbJoint, LimbJoint, LimbJoint], side: HandSide) => names.map((name) => torsoJoint(limbName(name, side))) as Chain;
const armJoints = (side: HandSide) => chain(['shoulder', 'elbow', 'wrist'], side);
const legJoints = (side: HandSide) => chain(['hip', 'knee', 'ankle'], side);
/** 这个人台摆姿势的肢体：有手臂的摆手臂，否则摆腿 */
export const limbJoints = ({ arms }: Figure, side: HandSide): Chain => (arms ? armJoints(side) : legJoints(side));

const partsOf = ({ primitives }: Figure, match: (p: Primitive) => boolean): PartSet => primitives.reduce((set, p, i) => (match(p) ? set + PART[i] : set), 0);

export const bodyParts = perFigure((figure): BodyParts => {
  if (figure.primitives.length > MAX_PARTS) throw new Error('人台的基本形太多');
  const trunk = partsOf(figure, (p) => !isLimb(p));
  const arm = (side: HandSide) => {
    const [shoulder, elbow] = armJoints(side);
    return figure.arms ? partsOf(figure, (p) => p.joint === shoulder || p.joint === elbow) : 0;
  };
  const leg = (side: HandSide) => partsOf(figure, (p) => (legJoints(side) as number[]).includes(p.joint));
  const presses: Press[] = figure.arms
    ? SIDES.map((side) => {
        const [shoulder, elbow] = armJoints(side);
        return { one: partsOf(figure, (p) => p.joint === elbow), other: partsOf(figure, (p) => p.joint !== elbow && p.joint !== shoulder), joined: 0 };
      })
    : [];
  if (figure.grounded) presses.push({ one: leg('right'), other: leg('left'), joined: trunk });
  const limb = (side: HandSide) => partsOf(figure, (p) => isLimb(p) && limbJoints(figure, side).includes(p.joint));
  return {
    limb: { left: limb('left'), right: limb('right') },
    arm: { left: arm('left'), right: arm('right') },
    all: partsOf(figure, () => true),
    trunk,
    core: partsOf(figure, (p) => JOINT_SIDE[p.joint] === null),
    presses,
  };
});

/**
 * 肘窝、膝窝里的缝：上臂、前臂（大腿、小腿）夹角的中分面两侧各让出 width，从关节向开口处张开。
 * 随弯曲逐渐出现：伸直或稍弯时两段不重叠，没有缝
 */
interface Crevice {
  /** 膝窝；否则为肘窝 */
  leg: boolean;
  root: number;
  bend: number;
  end: number;
  /** 关节两侧的碰撞体。腿完全折起时，脚跟和骨盆也属于同一对接触面。 */
  proximal: PartSet;
  distal: PartSet;
  /** 从屈曲的关节到末端的长度（米） */
  length: number;
  /** 当前姿态下：关节的位置、中分面的法线、沿中分面指向开口的方向、单侧宽度（米） */
  at: Vector3;
  across: Vector3;
  into: Vector3;
  width: number;
}

/**
 * 可能互相贴上的两部分：前臂与躯干、另一条手臂（同侧的上臂由 Crevice 处理），两条腿。
 * joined：两部分都长在它上面（骨盆），缝到那里为止
 */
interface Press {
  one: PartSet;
  other: PartSet;
  joined: PartSet;
}

/** 两侧的上臂与前臂（人台没有手，前臂在手腕处以半球收尾）。没有手臂的人台为空 */
const createLimbs = (figure: Figure): { joint: number; shape: Cone }[] => {
  if (!figure.arms) return [];
  const arms = SIDES.flatMap((side) => armJoints(side).slice(0, 2));
  return figure.primitives.flatMap(({ joint, shape }) => (shape.kind === 'cone' && arms.includes(joint) ? [{ joint, shape }] : []));
};

/** 缝开始出现、完全张开时关节弯曲的角度（弧度） */
const CREVICE_START = MathUtils.degToRad(50);
const CREVICE_FULL = MathUtils.degToRad(90);
const KNEE_FOLD_START = MathUtils.degToRad(110);
const KNEE_FOLD_FULL = MathUtils.degToRad(140);

const createCrevices = (figure: Figure): Crevice[] => {
  const crevice = ([root, bend, end]: Chain, leg: boolean): Crevice => {
    const pelvis = leg ? bodyParts(figure).trunk : 0;
    const proximal = pelvis + partsOf(figure, (p) => p.joint === root && p.shape.kind === 'cone');
    const distal = partsOf(figure, (p) => (p.joint === bend && p.shape.kind === 'cone') || (leg && p.joint === end));
    const length = figure.rest[bend].distanceTo(figure.rest[end]);
    return { leg, root, bend, end, proximal, distal, length, at: new Vector3(), across: new Vector3(), into: new Vector3(), width: 0 };
  };
  return SIDES.flatMap((side) => [
    ...(figure.arms ? [crevice(armJoints(side), false)] : []),
    ...(figure.grounded ? [crevice(legJoints(side), true)] : []),
  ]);
};

/** 各基本形（连同它的平切）的距离（静止姿态的人体空间中的点） */
function primitiveDistance(p: Primitive, x: number, y: number, z: number): number {
  const d = shapeDistance(p.shape, x, y, z);
  // 上半身人台的胯只在显示时平切。真人那里连着大腿，碰撞用的形体留着圆头，否则长过胯的衣摆荡进切口下面，会被硬边钩住
  if (!p.cut || p.cut === HIP_CUT) return d;
  const { point, normal } = p.cut;
  return Math.max(d, (x - point.x) * normal.x + (y - point.y) * normal.y + (z - point.z) * normal.z);
}

function shapeDistance(s: Ellipsoid | Cone, x: number, y: number, z: number): number {
  if (s.kind === 'cone') return roundCone(x, y, z, s.a, s.b, s.r1, s.r2);
  // 椭球的距离近似（Inigo Quilez）：在表面附近准确，远处偏小，作为距离场的下界是安全的
  const px = (x - s.c.x) / s.r.x, py = (y - s.c.y) / s.r.y, pz = (z - s.c.z) / s.r.z;
  const qx = px / s.r.x, qy = py / s.r.y, qz = pz / s.r.z;
  // Math.hypot 比直接开方慢一个数量级，这里每帧要算几十万次
  const k0 = Math.sqrt(px * px + py * py + pz * pz);
  const k1 = Math.sqrt(qx * qx + qy * qy + qz * qz);
  const distance = k1 > 0 ? (k0 * (k0 - 1)) / k1 : -Math.min(s.r.x, s.r.y, s.r.z);
  if (distance <= 0) return distance;
  // 扁椭球（如前掌）的远场近似会严重低估距离。包围盒也是距离下界，
  // 取两者中更紧的一个，避免脚踝经过另一只脚上方时被提前挡住。
  const dx = Math.max(0, Math.abs(x - s.c.x) - s.r.x);
  const dy = Math.max(0, Math.abs(y - s.c.y) - s.r.y);
  const dz = Math.max(0, Math.abs(z - s.c.z) - s.r.z);
  return Math.max(distance, Math.sqrt(dx * dx + dy * dy + dz * dz));
}

/**
 * 某一姿态下的人台距离场。setPose 之后，distance 给出人体空间中任一点到人台表面的有符号距离（内部为负）。
 * 每根骨骼存一个把当前姿态的点变换回静止姿态的刚体变换，各基本形在静止姿态中求值。
 */
export class BodyShape {
  /** 每根骨骼 12 个数：3×3 旋转（行优先）与平移，rest = M·p + t */
  private readonly toRest = new Float64Array(TORSO_JOINT_COUNT * 12);
  /** 上一次 setPose 时的 toRest：carry 用它找出一点在上一姿态时贴在骨骼的哪里 */
  private readonly lastToRest = new Float64Array(TORSO_JOINT_COUNT * 12);
  /** 当前的骨骼位姿；setPose 之前为 null */
  private posed: TorsoFrames | null = null;
  /** 各基本形包围球的球心在当前姿态下的位置（每个 3 个数）：nearby 先用它粗筛，免去逐个基本形变换、求距离 */
  private readonly centers: Float64Array;
  /** 各基本形上的点在这一次 setPose 中移动距离的上界（米）；第一次为无穷大 */
  private readonly motion: Float64Array;
  private readonly crevices: Crevice[];
  private readonly limbs: ReturnType<typeof createLimbs>;
  /** 小腿和脚。深屈膝时与臀腿分开求表面，避免平滑合并封住两者之间的空隙。 */
  private readonly shins: PartSet;
  /** 各部位，供 distance 等只算其中一部分 */
  readonly parts: BodyParts;

  /** figure：体型；crevice：肘窝、膝窝里，前臂贴着躯干、两腿相贴处的缝的单侧宽度（米），由要夹在里面的布料决定；0 为没有缝。
   *  underfoot：膝、小腿、脚背贴地时离地留出的高度（米），压在下面的布都要放得下 */
  constructor(
    private readonly figure: Figure,
    readonly crevice = 0,
    private readonly underfoot = 2 * crevice,
  ) {
    this.parts = bodyParts(figure);
    this.crevices = createCrevices(figure);
    this.limbs = createLimbs(figure);
    this.shins = partsOf(figure, (p) => baseName(p.joint) === 'knee' || baseName(p.joint) === 'ankle');
    this.centers = new Float64Array(figure.primitives.length * 3);
    this.motion = new Float64Array(figure.primitives.length).fill(Infinity);
  }

  setPose(frames: TorsoFrames): this {
    const { figure: { primitives, rest: joints }, posed } = this;
    if (posed) primitives.forEach((p, i) => (this.motion[i] = this.travel(p, posed, frames)));
    this.posed = copyFrames(frames, posed ?? createFrames(this.figure));
    this.lastToRest.set(this.toRest);
    for (let j = 0; j < TORSO_JOINT_COUNT; j++) {
      // 骨骼的位姿：p_world = R (p_rest - rest_j) + P_j，逆变换 p_rest = Rᵀ (p_world - P_j) + rest_j
      const { x, y, z, w } = frames.q[j];
      const m = [
        1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y),
        2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x),
        2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y),
      ];
      const P = frames.p[j], rest = joints[j];
      const o = j * 12;
      for (let r = 0; r < 3; r++) {
        this.toRest[o + r * 3] = m[r * 3];
        this.toRest[o + r * 3 + 1] = m[r * 3 + 1];
        this.toRest[o + r * 3 + 2] = m[r * 3 + 2];
        this.toRest[o + 9 + r] = rest.getComponent(r) - (m[r * 3] * P.x + m[r * 3 + 1] * P.y + m[r * 3 + 2] * P.z);
      }
    }
    primitives.forEach((p, i) => center.copy(p.center).sub(joints[p.joint]).applyQuaternion(frames.q[p.joint]).add(frames.p[p.joint]).toArray(this.centers, i * 3));
    if (this.crevice > 0) for (const c of this.crevices) this.openCrevice(c, frames);
    // 第一次 setPose：没有上一姿态，当作没有移动
    if (!posed) this.lastToRest.set(this.toRest);
    return this;
  }

  /** 当前的骨骼位姿 */
  get pose(): TorsoFrames {
    if (!this.posed) throw new Error('BodyShape 还没有设置姿态');
    return this.posed;
  }

  /** 从当前姿态换到 frames，人台上的点移动距离的上界（米） */
  travelTo(frames: TorsoFrames): number {
    const from = this.pose;
    if (!this.figure.grounded) return this.figure.primitives.reduce((max, p) => Math.max(max, this.travel(p, from, frames)), 0);
    return this.figure.primitives.reduce((max, part) => {
      // 以基本形的包围球心计算平移，旋转只需计球半径。腿折起时关节与脚尖会朝相反方向走。
      const { joint, radius } = part;
      const offset = rest.subVectors(part.center, this.figure.rest[joint]);
      center.copy(offset).applyQuaternion(from.q[joint]).add(from.p[joint]);
      offset.applyQuaternion(frames.q[joint]).add(frames.p[joint]);
      return Math.max(max, center.distanceTo(offset) + radius * angleBetween(from.q[joint], frames.q[joint]));
    }, 0);
  }

  private openCrevice(c: Crevice, frames: TorsoFrames): void {
    const at = c.at.copy(frames.p[c.bend]);
    upper.subVectors(frames.p[c.root], at).normalize();
    fore.subVectors(frames.p[c.end], at).normalize();
    const flexion = Math.PI - upper.angleTo(fore);
    // 小腿贴向大腿时，膝窝里的裤管折回，夹层由两层增加到四层。
    const fold = c.leg ? MathUtils.smoothstep(flexion, KNEE_FOLD_START, KNEE_FOLD_FULL) : 0;
    c.width = this.crevice * MathUtils.smoothstep(flexion, CREVICE_START, CREVICE_FULL) * (1 + fold);
    c.across.subVectors(upper, fore).normalize();
    c.into.addVectors(upper, fore).normalize();
  }

  /** 深屈膝时，让臀部和大腿的显示网格为夹住的布留出与碰撞体相同的空间。 */
  compressThighs(rest: ArrayLike<number>, posed: Float32Array): void {
    for (const c of this.crevices) {
      if (!c.leg || c.width <= this.crevice) continue;
      const knee = this.figure.rest[c.bend];
      const fold = c.width / this.crevice - 1;
      const reach = 4 * c.width;
      for (let i = 0; i < posed.length; i += 3) {
        if (rest[i] * knee.x < 0 || rest[i + 1] <= knee.y) continue;
        const x = posed[i], y = posed[i + 1], z = posed[i + 2];
        const offset = relative.set(x, y, z).sub(c.at);
        const into = offset.dot(c.into);
        const blend = ankleBlend(c, into);
        if (!blend) continue;
        const mask = this.nearby(x, y, z, reach);
        if (!meets(mask, c.distal) || !meets(mask, c.proximal)) continue;
        const thigh = this.union(without(mask, this.shins)), shin = this.union(common(mask, this.shins));
        const plane = c.width - offset.dot(c.across);
        const depth = MathUtils.lerp(plane, compressedDistance(thigh, shin, c.width), blend);
        if (depth <= 0) continue;
        // 只在小腿和脚跟靠近时压缩，接触区边缘随间距平滑恢复。
        const shift = depth * fold * MathUtils.smoothstep(blend, 0, 0.5) * (1 - MathUtils.smoothstep(shin, reach / 2, reach));
        posed[i] += c.across.x * shift;
        posed[i + 1] += c.across.y * shift;
        posed[i + 2] += c.across.z * shift;
      }
    }
  }

  /**
   * 一点随人台移动到哪里：把它固定在附近离它最近的基本形所在的骨骼上，从上一次 setPose 的姿态带到这一次的姿态。
   * 布料碰撞用它得到这一帧开始时布料相对人台的位置（换到本帧姿态的坐标中）：手臂一帧内移动得比它的粗细还多时，
   * 只看本帧姿态会把一帧前还在手臂外面的布当成已经在里面，从最近的（另一侧的）表面推出去
   */
  carry(x: number, y: number, z: number, reach: number, out: Vector3): Vector3 | null {
    const mask = this.nearby(x, y, z, reach);
    if (!mask) return null;
    let joint = -1, closest = Infinity;
    for (let left = mask, i; left; left -= PART[i]) {
      i = firstPart(left);
      if (parts[i] < closest) {
        joint = this.figure.primitives[i].joint;
        closest = parts[i];
      }
    }
    // 上一姿态下这点在骨骼静止坐标中的位置，再按本姿态放回
    transform(this.lastToRest, joint, x, y, z, rest);
    return restore(this.toRest, joint, rest, out);
  }

  /**
   * 手臂的圆台在这一次 setPose 前后的位置与半径，每个 16 个数：前两端、后两端，各为球心与半径。没有手臂的人台为空。
   * 弯起的手臂收进肘窝里那条缝的宽度：布夹在缝里，按原来的粗细推会和缝相争
   */
  sweptLimbs(): Float32Array<ArrayBuffer> {
    const out = new Float32Array(this.limbs.length * 16);
    this.limbs.forEach(({ joint, shape: { a, b, r1, r2 } }, i) => {
      const slot = this.crevices.find(({ root, bend }) => joint === root || joint === bend)!.width;
      [this.stationary ? this.toRest : this.lastToRest, this.toRest].forEach((pose, k) => {
        const o = i * 16 + k * 8;
        restore(pose, joint, a, center).toArray(out, o);
        out[o + 3] = r1 - slot;
        restore(pose, joint, b, center).toArray(out, o + 4);
        out[o + 7] = r2 - slot;
      });
    });
    return out;
  }

  /**
   * 离一点 reach 以内的基本形：碰撞时每帧先筛一次，子步中只计算这几个。
   * 距离超过 reach + blend 的基本形对 reach 以内的距离没有影响
   */
  private nearby(x: number, y: number, z: number, reach: number): PartSet {
    const { primitives } = this.figure;
    let mask: PartSet = 0;
    const c = this.centers;
    for (let i = 0; i < primitives.length; i++) {
      const p = primitives[i];
      // 粗筛：离包围球超过 reach + blend 的基本形，到它的距离只会更远
      const dx = x - c[i * 3], dy = y - c[i * 3 + 1], dz = z - c[i * 3 + 2];
      const far = p.radius + reach + p.blend;
      if (dx * dx + dy * dy + dz * dz > far * far) continue;
      this.restPoint(p.joint, x, y, z, rest);
      const d = primitiveDistance(p, rest.x, rest.y, rest.z);
      if (d <= reach + p.blend) {
        mask += PART[i];
        parts[i] = d;
      }
    }
    return mask;
  }

  /** 人台已经停下时，布点在前后两帧使用相同的坐标，不必重新找骨骼。 */
  get stationary(): boolean {
    return this.motion.every((travel) => travel === 0);
  }

  /** 集合中各基本形这一次 setPose 移动距离的最大值 */
  moved(mask: PartSet): number {
    let max = 0;
    for (let i; mask; mask -= PART[i]) {
      i = firstPart(mask);
      max = Math.max(max, this.motion[i]);
    }
    return max;
  }

  /** 筛选和求距离共用同一批基本形距离，避免在碰撞检测和显示细分时重复计算。 */
  sample(x: number, y: number, z: number, reach: number, out: BodySample): void {
    out.mask = this.nearby(x, y, z, reach);
    out.distance = this.combine(x, y, z, out.mask);
  }

  /** 有符号距离。梯度的各次采样沿用原来的集合，保持参与平滑合并的基本形一致。 */
  distance(x: number, y: number, z: number, mask = this.parts.all): number {
    const { primitives } = this.figure;
    for (let left = mask, i; left; left -= PART[i]) {
      i = firstPart(left);
      const p = primitives[i];
      this.restPoint(p.joint, x, y, z, rest);
      parts[i] = primitiveDistance(p, rest.x, rest.y, rest.z);
    }
    return this.combine(x, y, z, mask);
  }

  private union(mask: PartSet): number {
    if (!mask) return Infinity;
    let i = firstPart(mask), d = parts[i];
    for (let left = mask - PART[i]; left; left -= PART[i]) {
      i = firstPart(left);
      d = smoothUnion(d, parts[i], this.figure.primitives[i].blend);
    }
    return d;
  }

  private combine(x: number, y: number, z: number, mask: PartSet): number {
    let d = this.union(mask);
    if (this.crevice === 0) return d;
    // 膝、脚背贴地时，两面之间仍要容得下布。只裁去碰撞体伸向地面的余量，不抬高整个人台。
    if (this.figure.grounded) d = Math.max(d, this.underfoot - y);
    for (const { one, other, joined } of this.parts.presses) {
      if (!meets(mask, one) || !meets(mask, other)) continue;
      // 离两者一样远的面是正中间，两侧各让出 crevice
      const apart = Math.abs(nearest(common(mask, one)) - nearest(common(mask, other))) / 2;
      d = Math.max(d, Math.min(this.crevice - apart, nearest(common(mask, joined))));
    }
    for (const c of this.crevices) {
      if (!c.width || !meets(mask, c.proximal) || !meets(mask, c.distal)) continue;
      const dx = x - c.at.x, dy = y - c.at.y, dz = z - c.at.z;
      const into = dx * c.into.x + dy * c.into.y + dz * c.into.z;
      if (into <= 0) continue;
      const across = Math.abs(dx * c.across.x + dy * c.across.y + dz * c.across.z);
      const slot = Math.max(d, Math.min(c.width, into) - across);
      const blend = c.leg && ankleBlend(c, into);
      if (blend) {
        // 膝窝到脚跟只留一条连续的缝。靠近脚跟时沿两侧实际表面等距分开，
        // 否则独立的脚跟缝会与膝窝中分面交叉，留下夹住裤片的死角。
        const thigh = this.union(without(mask, this.shins)), shin = this.union(common(mask, this.shins));
        const gap = compressedDistance(Math.min(thigh, shin), Math.max(thigh, shin), c.width);
        d = MathUtils.lerp(slot, Math.max(d, gap), blend);
      } else d = slot;
    }
    return d;
  }

  /** 距离场的梯度方向（单位向量，指向外侧） */
  normal(x: number, y: number, z: number, mask: PartSet, out: Vector3): Vector3 {
    this.gradient(x, y, z, mask, out);
    return out.normalize();
  }

  /**
   * 距离场的梯度（四面体差分，写入 out），返回该点的距离（四个采样的平均）。
   * 椭球的距离是近似的、平滑合并处距离也被压缩，梯度的长度不总是 1，沿它投影到表面要除以长度的平方
   */
  gradient(x: number, y: number, z: number, mask: PartSet, out: Vector3): number {
    const h = 5e-4;
    const a = this.distance(x + h, y - h, z - h, mask);
    const b = this.distance(x - h, y - h, z + h, mask);
    const c = this.distance(x - h, y + h, z - h, mask);
    const d = this.distance(x + h, y + h, z + h, mask);
    const k = 1 / (4 * h);
    out.set((a - b - c + d) * k, (-a - b + c + d) * k, (-a + b - c + d) * k);
    return (a + b + c + d) / 4;
  }

  /**
   * 一点的蒙皮权重 [关节, 权重]：各骨骼上离这点最近的基本形距离做软最小（与平滑合并同一尺度），
   * 关节处的表面随两侧骨骼平滑过渡。mask 与 distance 一致，只让指定部位参与绑定。
   */
  skin(x: number, y: number, z: number, mask = this.parts.all): [number, number][] {
    const nearest = new Map<number, number>();
    for (const [i, p] of this.figure.primitives.entries()) {
      if (!meets(mask, PART[i])) continue;
      this.restPoint(p.joint, x, y, z, rest);
      const d = primitiveDistance(p, rest.x, rest.y, rest.z);
      nearest.set(p.joint, Math.min(nearest.get(p.joint) ?? Infinity, d));
    }
    const min = Math.min(...nearest.values());
    const weights = [...nearest].map(([joint, d]) => [joint, Math.exp(-(((d - min) / SKIN_FALLOFF) ** 2))] as [number, number]);
    const kept = weights.sort((a, b) => b[1] - a[1]).slice(0, 4).filter(([, w]) => w > 1e-3);
    const sum = kept.reduce((s, [, w]) => s + w, 0);
    return kept.map(([joint, w]) => [joint, w / sum]);
  }

  /** 姿态从 from 到 to，一个基本形上的点移动距离的上界：关节的平移 + 骨骼转过的角度 × 点到关节的最远距离 */
  private travel({ joint, center, radius }: Primitive, from: TorsoFrames, to: TorsoFrames): number {
    return to.p[joint].distanceTo(from.p[joint]) + angleBetween(from.q[joint], to.q[joint]) * (center.distanceTo(this.figure.rest[joint]) + radius);
  }

  private restPoint(joint: number, x: number, y: number, z: number, out: Vector3): Vector3 {
    return transform(this.toRest, joint, x, y, z, out);
  }
}

/** 从小腿中段开始离开膝关节的中分面，到脚踝前完全由贴合的表面决定。 */
function ankleBlend(c: Crevice, into: number): number {
  return MathUtils.smoothstep(into / c.length, 0.5, 0.85);
}

/** 两个表面的等距面两侧各留 width。只向内压缩，原本有空隙的地方不向外扩张。 */
function compressedDistance(side: number, opposite: number, width: number): number {
  return Math.max(side, width + (side - opposite) / 2);
}

/** transform 的逆：骨骼静止坐标中的点放回人体空间，p = Mᵀ (rest − t) */
function restore(m: Float64Array, joint: number, { x, y, z }: Vector3, out: Vector3): Vector3 {
  const o = joint * 12;
  const rx = x - m[o + 9], ry = y - m[o + 10], rz = z - m[o + 11];
  return out.set(
    m[o] * rx + m[o + 3] * ry + m[o + 6] * rz,
    m[o + 1] * rx + m[o + 4] * ry + m[o + 7] * rz,
    m[o + 2] * rx + m[o + 5] * ry + m[o + 8] * rz,
  );
}

/** 骨骼的刚体变换（12 个数一组：3×3 旋转行优先与平移）作用于一点 */
function transform(m: Float64Array, joint: number, x: number, y: number, z: number, out: Vector3): Vector3 {
  const o = joint * 12;
  return out.set(
    m[o] * x + m[o + 1] * y + m[o + 2] * z + m[o + 9],
    m[o + 3] * x + m[o + 4] * y + m[o + 5] * z + m[o + 10],
    m[o + 6] * x + m[o + 7] * y + m[o + 8] * z + m[o + 11],
  );
}


/** 蒙皮权重的过渡尺度（米）：与基本形的平滑合并尺度相当 */
const SKIN_FALLOFF = 0.03;

/** distance 中各基本形的距离（每帧要算几十万次，复用同一个数组） */
const parts = new Float64Array(MAX_PARTS);
interface BodySample { mask: PartSet; distance: number }

/** 集合中各基本形的距离（parts）的最小值 */
function nearest(mask: PartSet): number {
  let min = Infinity;
  for (let i; mask; mask -= PART[i]) {
    i = firstPart(mask);
    min = Math.min(min, parts[i]);
  }
  return min;
}

const rest = new Vector3();
const relative = new Vector3();
const center = new Vector3();
const upper = new Vector3();
const fore = new Vector3();
