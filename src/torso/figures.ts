import { Vector3 } from 'three';
import type { Cut } from '../math/clip';
import body from './body.json';
import legs from './legs.json';
import { CENTRAL_JOINTS, JOINT_SIDE, SIDES, TORSO_JOINTS, TORSO_PARENT, limbName, baseName, mirrorX, torsoJoint, type LegJoint, type LimbJoint, type TorsoJointName } from './skeleton';

/**
 * 人台的关节静止位置与形体。姿势、拖动、人台网格、衣服的版型、布料碰撞都由它得到。
 *
 * 坐标为人体空间（米，见 skeleton.ts）。
 * 形体由若干基本形（椭球、圆锥台）平滑合并而成，每个基本形刚性跟随一根骨骼。只写右侧，左侧沿 X 镜像。
 * 上半身人台（穿上衣）的基本形写在这里，在大腿根处平切，颈部顶端平切（没有头）；
 * 下半身人台（穿裤子、裙子）有腿和脚，在肋骨下平切，形体与腿部关节按真实人体的网格得到（legs.json）；
 * 全身人台（穿套装：从肩垂到脚踝的长衣）与它取自同一个人体，腿就是它的腿，躯干和手臂在 body.json 中。
 */
export const UPPER_FIGURES = ['male', 'female'] as const;
/** 上衣可以选的体型 */
export type UpperFigure = (typeof UPPER_FIGURES)[number];
/** 服装的分类，各穿在一种人台上：上装、下装穿在上、下半身，套装穿在全身 */
export const CATEGORIES = ['upper', 'lower', 'full'] as const;
export type Category = (typeof CATEGORIES)[number];

/** 离线生成的人台网格 */
export type FormName = 'legs' | 'body';

export interface Figure {
  /** 有没有手臂 */
  arms: boolean;
  /** 小臂中轴离身体至少多远才放得下袖子（米）：手臂的粗细加上这个人台穿的最厚的袖子 */
  sleeveRoom: number;
  /** 显示用的蒙皮网格（public/models/ 下的文件名，由 bench/ 离线生成）；null 时由基本形得到（buildDressForm） */
  mesh: FormName | null;
  /** 有完整的腿，踩在地上（y = 0）或坐在凳子上：骨盆的高度由姿势得到（stool.ts）。没有腿的人台骨盆固定不动 */
  grounded: boolean;
  /** 显示网格上可能着地的点。每行是静姿坐标，后接关节下标和权重对。 */
  support: readonly number[][];
  /** 放在场景原点的点（人体空间）：取景、旋转都围绕它。上半身为胸口，下半身为膝上，全身为腰臀 */
  center: Vector3;
  /** 各关节的静止位置 */
  rest: readonly Vector3[];
  /** 各关节相对父关节的静止偏移（根为自身位置） */
  offsets: readonly Vector3[];
  /** 形体：按顺序平滑合并，第一个的 blend 为 0；个数上限见 partSet.ts */
  primitives: readonly Primitive[];
}

/** 椭球：中心 c、三轴半径 r（静止姿态的人体空间） */
export interface Ellipsoid {
  kind: 'ellipsoid';
  c: Vector3;
  r: Vector3;
}

/** 圆锥台：两端点 a、b，半径 r1、r2 */
export interface Cone {
  kind: 'cone';
  a: Vector3;
  b: Vector3;
  r1: number;
  r2: number;
}

export interface Primitive {
  joint: number;
  shape: Ellipsoid | Cone;
  /** 这个基本形自身的平切（人台的上下边缘，静止姿态的人体空间）；没有为 null */
  cut: Cut | null;
  /** 与此前各基本形平滑合并的过渡尺度（米） */
  blend: number;
  /** 包围球（静止姿态的人体空间）：远离它的点不必计算这个基本形 */
  center: Vector3;
  radius: number;
}

/** 基本形的写法：所在关节（不带左右）、形状、过渡尺度、平切 */
type Part = [TorsoJointName, Ellipsoid | Cone, number, (Cut | undefined)?];

/** 上半身人台：手写的基本形 */
interface UpperSpec {
  /** 右侧（及中线）关节的静止位置。chest 在腰椎处，即胸廓的转动中心 */
  joints: Record<Exclude<TorsoJointName, LegJoint>, [number, number, number]>;
  /** 中线上的、右侧的基本形 */
  central: Part[];
  right: Part[];
}

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
const ellipsoid = (c: Vector3, r: Vector3): Ellipsoid => ({ kind: 'ellipsoid', c, r });
const cone = (a: Vector3, b: Vector3, r1: number, r2: number): Cone => ({ kind: 'cone', a, b, r1, r2 });

/** 上半身人台的下沿（大腿根）、颈部顶端与下半身人台的上沿（肋骨下）的平切 */
export const HIP_CUT: Cut = { point: v(0, 0.74, 0), normal: v(0, -1, 0) };
const NECK_CUT: Cut = { point: v(0, 1.56, -0.01), normal: v(0, 1, 0.15).normalize() };
/** 全身人台颈部顶端的平切：真人的下巴就在上面不远，切得比上半身人台低 */
export const BODY_NECK_CUT: Cut = { point: v(0, 1.515, -0.01), normal: NECK_CUT.normal };

export const RIB_CUT: Cut = { point: v(0, 1.19, 0), normal: v(0, 1, 0) };

/**
 * 各基本形的大小、位置按 MakeHuman 的青年平均体型拟合（来源见 docs/assets.md），八成的表面与它相差不到 5 毫米。
 * 女款与下半身人台取自同一种体型；MakeHuman 的上臂偏短，手臂的长度按身高的比例取
 */
const MALE: UpperSpec = {
  joints: {
    pelvis: [0, 0.97, 0],
    chest: [0, 1.1, 0],
    neck: [0, 1.501, -0.027],
    shoulder: [-0.189, 1.395, -0.02],
    elbow: [-0.199, 1.1, -0.03],
    wrist: [-0.199, 0.845, -0.01],
  },
  central: [
    // 骨盆，往上收进腰里，与胸廓带动的腰粗细相同：弯腰、转身时两段之间不会断开
    ['pelvis', ellipsoid(v(0, 0.939, -0.02), v(0.148, 0.09, 0.113)), 0],
    ['pelvis', ellipsoid(v(0, 1.016, -0.008), v(0.147, 0.098, 0.104)), 0.05],
    // 胸廓带动的腰、肋骨、胸部
    ['chest', ellipsoid(v(0, 1.118, 0.006), v(0.139, 0.124, 0.093)), 0.05],
    ['chest', ellipsoid(v(0, 1.246, -0.006), v(0.153, 0.156, 0.109)), 0.06],
    ['chest', ellipsoid(v(0, 1.367, -0.027), v(0.176, 0.09, 0.085)), 0.05],
    ['neck', cone(v(0, 1.48, -0.017), v(0, 1.579, -0.019), 0.061, 0.064), 0.035, NECK_CUT],
  ],
  right: [
    // 大腿根：人台在其下方平切
    ['pelvis', cone(v(-0.086, 0.892, -0.025), v(-0.104, 0.708, -0.012), 0.089, 0.085), 0.04, HIP_CUT],
    // 胸大肌
    ['chest', ellipsoid(v(-0.082, 1.287, 0.016), v(0.079, 0.084, 0.088)), 0.035],
    // 锁骨下到肩前、背阔肌与肩胛：把胸廓接到肩上，腋窝前后是饱满的
    ['chest', ellipsoid(v(-0.121, 1.364, -0.01), v(0.082, 0.063, 0.067)), 0.04],
    ['chest', ellipsoid(v(-0.093, 1.33, -0.059), v(0.063, 0.14, 0.059)), 0.04],
    // 斜方肌到肩峰：从颈侧一路斜下来，颈根处凹成一道弧
    ['chest', cone(v(-0.038, 1.45, -0.053), v(-0.153, 1.407, -0.033), 0.033, 0.043), 0.05],
    // 三角肌、上臂：肩头不高出肩线，最宽处在肩峰下面
    ['shoulder', ellipsoid(v(-0.184, 1.368, -0.02), v(0.048, 0.077, 0.057)), 0.04],
    ['shoulder', cone(v(-0.185, 1.369, -0.024), v(-0.195, 1.113, -0.026), 0.052, 0.042), 0.03],
    // 前臂：肘下最粗，向手腕收细
    ['elbow', cone(v(-0.197, 1.08, -0.027), v(-0.199, 0.853, -0.011), 0.042, 0.024), 0.025],
  ],
};

/** 女性：肩窄、腰细而臀宽，有胸部，颈与四肢更细；前臂自然地略向外撇（提携角） */
const FEMALE: UpperSpec = {
  joints: {
    pelvis: [0, 0.97, 0],
    chest: [0, 1.1, 0],
    neck: [0, 1.487, -0.064],
    shoulder: [-0.17, 1.396, -0.04],
    elbow: [-0.181, 1.109, -0.05],
    wrist: [-0.193, 0.87, -0.03],
  },
  central: [
    ['pelvis', ellipsoid(v(0, 0.921, -0.059), v(0.153, 0.1, 0.094)), 0],
    ['pelvis', ellipsoid(v(0, 0.998, -0.017), v(0.155, 0.15, 0.095)), 0.05],
    ['chest', ellipsoid(v(0, 1.12, 0.01), v(0.104, 0.115, 0.073)), 0.05],
    ['chest', ellipsoid(v(0, 1.244, -0.006), v(0.134, 0.161, 0.094)), 0.06],
    ['chest', ellipsoid(v(0, 1.369, -0.058), v(0.155, 0.09, 0.07)), 0.05],
    ['neck', cone(v(0, 1.441, -0.053), v(0, 1.581, -0.034), 0.05, 0.051), 0.035, NECK_CUT],
  ],
  right: [
    ['pelvis', cone(v(-0.095, 0.892, -0.022), v(-0.104, 0.708, -0.028), 0.086, 0.085), 0.04, HIP_CUT],
    // 胸部
    ['chest', ellipsoid(v(-0.087, 1.286, 0.042), v(0.049, 0.05, 0.058)), 0.035],
    ['chest', ellipsoid(v(-0.077, 1.343, -0.022), v(0.081, 0.065, 0.067)), 0.04],
    ['chest', ellipsoid(v(-0.075, 1.329, -0.058), v(0.061, 0.14, 0.054)), 0.04],
    ['chest', cone(v(-0.038, 1.445, -0.071), v(-0.133, 1.405, -0.057), 0.033, 0.043), 0.05],
    ['shoulder', ellipsoid(v(-0.177, 1.378, -0.046), v(0.039, 0.066, 0.043)), 0.04],
    ['shoulder', cone(v(-0.172, 1.367, -0.041), v(-0.177, 1.118, -0.05), 0.043, 0.037), 0.03],
    ['elbow', cone(v(-0.182, 1.089, -0.048), v(-0.194, 0.874, -0.032), 0.037, 0.021), 0.025],
  ],
};

const CENTERS = { upper: v(0, 1.17, 0), lower: v(0, 0.56, 0), full: v(0, 0.8, 0) };

function mirrorShape(shape: Ellipsoid | Cone): Ellipsoid | Cone {
  const m = (p: Vector3) => mirrorX(p.clone());
  return shape.kind === 'ellipsoid' ? ellipsoid(m(shape.c), shape.r.clone()) : cone(m(shape.a), m(shape.b), shape.r1, shape.r2);
}

function primitive(joint: number, shape: Ellipsoid | Cone, blend: number, cut: Cut | undefined): Primitive {
  const bounds =
    shape.kind === 'ellipsoid'
      ? { center: shape.c, radius: Math.max(shape.r.x, shape.r.y, shape.r.z) }
      : { center: shape.a.clone().add(shape.b).multiplyScalar(0.5), radius: shape.a.distanceTo(shape.b) / 2 + Math.max(shape.r1, shape.r2) };
  return { joint, shape, blend, cut: cut ?? null, ...bounds };
}

const isCentral = (name: string) => (CENTRAL_JOINTS as readonly string[]).includes(name);

/** 拟合网格的基本形，写在 legs.json 与 body.json 中 */
export interface FittedShape {
  joint: TorsoJointName;
  /** 在中线上；否则为右侧的 */
  central: boolean;
  blend: number;
  /** 在人台的上沿平切 */
  cut: boolean;
  kind: (Ellipsoid | Cone)['kind'];
  /** 椭球：中心、三轴半径；圆锥台：两端点、两端半径 */
  numbers: number[];
}

/** 由真实人体的网格生成的人台（bench/legs.ts、bench/body.ts）：右侧及中线各关节的静止位置，与拟合网格的基本形 */
export interface FittedForm<J extends TorsoJointName> {
  joints: Record<J, number[]>;
  shapes: FittedShape[];
}
export type LegData = FittedForm<LegJoint>;
export type BodyData = FittedForm<Exclude<TorsoJointName, LegJoint | 'pelvis'>>;

function fittedParts(shapes: FittedShape[], top: Cut): Pick<UpperSpec, 'central' | 'right'> {
  const parts = (central: boolean) =>
    shapes
      .filter((shape) => shape.central === central)
      .map(({ joint, kind, numbers: n, blend, cut }): Part => {
        const [a, b] = [v(n[0], n[1], n[2]), v(n[3], n[4], n[5])];
        return [joint, kind === 'cone' ? cone(a, b, n[6], n[7]) : ellipsoid(a, b), blend, cut ? top : undefined];
      });
  return { central: parts(true), right: parts(false) };
}

/** 下半身人台的腰部弯曲中心。腰头以下随骨盆，上缘随胸廓。 */
export const LOWER_SPINE = v(0, 1.055, 0.055);

export function lowerFigure({ joints, shapes }: LegData, support: number[][] = []): Figure {
  return build({ ...FEMALE.joints, ...joints, chest: LOWER_SPINE.toArray() }, fittedParts(shapes, RIB_CUT), { arms: false, sleeveRoom: 0, mesh: 'legs', center: CENTERS.lower, support });
}

/** 上半身人台要穿大衣、羽绒服；全身人台穿单层的绸和棉布，手腕半径 25 mm，再留出浴衣的帯和两层袖子的间距 */
const SLEEVE_ROOM = { upper: 0.055, full: 0.045 } as const;

/** 下半身人台到肋骨为止的部分，接上躯干与手臂 */
export function fullFigure(legs: LegData, { joints, shapes }: BodyData, support: number[][] = []): Figure {
  const parts = fittedParts([...legs.shapes.filter(({ cut }) => !cut), ...shapes], BODY_NECK_CUT);
  return build({ pelvis: FEMALE.joints.pelvis, ...joints, ...legs.joints }, parts, { arms: true, sleeveRoom: SLEEVE_ROOM.full, mesh: 'body', center: CENTERS.full, support });
}

function build(joints: Record<TorsoJointName, number[]>, { central, right }: Pick<UpperSpec, 'central' | 'right'>, { support = [], ...traits }: Pick<Figure, 'arms' | 'sleeveRoom' | 'center' | 'mesh'> & Partial<Pick<Figure, 'support'>>): Figure {
  const rest = TORSO_JOINTS.map((_, i) => {
    const p = new Vector3().fromArray(joints[baseName(i)]);
    return JOINT_SIDE[i] === 'left' ? mirrorX(p) : p;
  });
  return {
    ...traits,
    grounded: support.length > 0,
    support,
    rest,
    offsets: rest.map((p, i) => (TORSO_PARENT[i] < 0 ? p.clone() : p.clone().sub(rest[TORSO_PARENT[i]]))),
    primitives: [
      ...central.map(([name, shape, blend, cut]) => primitive(torsoJoint(name), shape, blend, cut)),
      ...right.flatMap(([name, shape, blend, cut]) =>
        SIDES.map((side) => {
          const joint = torsoJoint(isCentral(name) ? name : limbName(name as LimbJoint, side));
          // 平切面过中线、法线在中线平面内，左右共用
          return primitive(joint, side === 'left' ? mirrorShape(shape) : shape, blend, cut);
        }),
      ),
    ],
  };
}

const LEGS = legs as LegData & { support: number[][] };
const upperFigure = (spec: UpperSpec) => build({ ...spec.joints, ...LEGS.joints }, spec, { arms: true, sleeveRoom: SLEEVE_ROOM.upper, mesh: null, center: CENTERS.upper });
export const FIGURES = {
  /** 穿上装的 */
  upper: { male: upperFigure(MALE), female: upperFigure(FEMALE) } satisfies Record<UpperFigure, Figure>,
  lower: lowerFigure(LEGS, LEGS.support),
  /** 穿套装的 */
  full: fullFigure(LEGS, body as BodyData, LEGS.support),
};

/** upper：上装选的体型，另外两类只有一种人台 */
export function figureFor(category: Category, upper: UpperFigure): Figure {
  return category === 'upper' ? FIGURES.upper[upper] : FIGURES[category];
}

/** 按人台缓存，第一次用到时才算。 */
export function perFigure<T>(make: (figure: Figure) => T): (figure: Figure) => T {
  const made = new Map<Figure, T>();
  return (figure) => {
    let value = made.get(figure);
    if (value === undefined) made.set(figure, (value = make(figure)));
    return value;
  };
}
