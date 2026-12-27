import { MathUtils } from 'three';
import type { HandSide } from '../hand/skeleton';
import { TORSO_DOFS, createTorsoPose, torsoPoseFromAngles, restTorsoAngles, type TorsoAngles, type TorsoDofKey } from './joints';
import { FIGURES } from './figures';
import type { Seat } from './stool';
import { PELVIS, createFrames, torsoForwardKinematics, SIDES, limbName, torsoJoint, type CentralJoint, type LimbJoint } from './skeleton';

/** 一个关节各自由度的取值（度），未写的为 0 */
type JointValues = Partial<Record<TorsoDofKey, number>>;

/** 姿势的写法：躯干按关节名；手臂、腿按侧，both 为两侧对称的取值（单侧另写的自由度覆盖它） */
export interface TorsoSpec {
  central?: Partial<Record<CentralJoint, JointValues>>;
  both?: Partial<Record<LimbJoint, JointValues>>;
  right?: Partial<Record<LimbJoint, JointValues>>;
  left?: Partial<Record<LimbJoint, JointValues>>;
}

/** 一个预设姿势。seat 为坐着时身下的东西：圆凳，或侧坐的长方形坐板（stool.ts）；站、蹲、跪不写 */
interface TorsoPreset {
  spec: TorsoSpec;
  seat?: 'stool' | 'board';
}

/** 站着时的双腿：略微内旋，脚尖朝外约 4°，脚底仍平踩地面。再往里转就成了内八 */
const STANDING_LEGS: TorsoSpec['both'] = { hip: { rotation: 2 } };
const standing = (spec: TorsoSpec): TorsoPreset => ({ spec: { ...spec, both: { ...STANDING_LEGS, ...spec.both } } });

// 标有片段与帧号的姿势取自 CMU 动作捕捉库（http://mocap.cs.cmu.edu，可自由使用）中真人的姿势：按大腿、小腿、脚与骨盆的朝向，
// 连同脚踩实地面、两腿不相碰，一起求出这里的角度

/** 侧坐：从 113_15 第 434 帧收拢双膝，膝盖偏右，小腿一起斜向左后方，双脚并拢着地 */
const SIDE_SIT = {
  central: { pelvis: { flexion: -10 }, chest: { flexion: 10 } },
  right: { hip: { forward: 72.6, sideways: 9, rotation: -19.5 }, knee: { flexion: 96 }, ankle: { dorsiflexion: 11, rotation: 8.5 } },
  left: { hip: { forward: 76, sideways: -11.25, rotation: 18.5 }, knee: { flexion: 97 }, ankle: { dorsiflexion: 10, rotation: 5 } },
} satisfies TorsoSpec;

// 双手放在大腿上：手掌贴着腿面，之间只隔着衣服，由人台上手掌与大腿的表面求出角度
const SEIZA_ARMS = {
  shoulder: { forward: 19.7, sideways: 9.4, rotation: 79.9 }, elbow: { flexion: 30.1, pronation: 19.8 }, wrist: { flexion: -32.8, lateral: -6.1 },
} satisfies TorsoSpec['both'];
/** 侧坐时两膝偏向右边，两只手各自跟着自己那边的腿 */
const SIDE_SIT_ARMS = {
  right: { shoulder: { forward: 4.2, sideways: 17.7, rotation: 40.3 }, elbow: { flexion: 65.7, pronation: 57.4 }, wrist: { flexion: -26.6, lateral: 9.9 } },
  left: { shoulder: { forward: 27.8, sideways: 13.4, rotation: 79.5 }, elbow: { flexion: 49.6, pronation: 22.2 }, wrist: { flexion: -40.1, lateral: 6.1 } },
} satisfies TorsoSpec;

/** 正坐：双膝向前，小腿平放，脚跟收在坐骨下，骨盆立起 */
const SEIZA_LEGS = {
  hip: { forward: 60.6, sideways: 1, rotation: 3 },
  knee: { flexion: 150 },
  ankle: { dorsiflexion: -60 },
} satisfies TorsoSpec['both'];

/**
 * 全部预设姿势，按 id 取；界面上的名称在 i18n.ts。哪件衣服能摆哪几个，见 garment/poses.ts。
 * 角度相对静止姿态：直立、两脚平踩、双臂下垂、掌心朝向大腿
 */
const PRESETS = {
  // ── 站着，褶皱集中在肘、腋下、肩和腰
  stand: standing({ both: { shoulder: { sideways: 8 }, elbow: { flexion: 12, pronation: 15 } } }),
  // 穿和服站着：双手在帯的下沿前面交叠，左手在外。肘向外撑开，太贴身会把袖子夹在胯边揉皱
  standClasped: standing({
    right: { shoulder: { forward: 20.6, sideways: 20.6, rotation: 70.2 }, elbow: { flexion: 62.7, pronation: -15.2 }, wrist: { flexion: 24.8, lateral: -9 } },
    left: { shoulder: { forward: 26, sideways: 20.6, rotation: 70.5 }, elbow: { flexion: 58.4, pronation: -20.3 }, wrist: { flexion: 19.2, lateral: -10.7 } },
  }),
  // 叉腰：肘部向外撑开，上臂内旋使前臂在身体两侧的平面内弯向腰部，手腕后翘并压向小指一侧，手掌贴着腰、指尖朝前
  akimbo: standing({ central: { chest: { flexion: -3 } }, both: { shoulder: { sideways: 47, forward: -8, rotation: 80 }, elbow: { flexion: 88, pronation: 10 }, wrist: { flexion: -72, lateral: 38 } } }),
  // 端着东西：上臂贴近身体，前臂水平向前
  hold: standing({ both: { shoulder: { forward: 12, sideways: 10, rotation: 10 }, elbow: { flexion: 95, pronation: 60 } } }),
  // 作揖：上身微俯，双臂环圆，双手在胸前平推。四指并拢、掌心朝里交叠，女子右手在外（docs/assets.md）
  bow: standing({
    central: { chest: { flexion: 20 } },
    right: { shoulder: { forward: 75.2, sideways: 32.8, rotation: 55 }, elbow: { flexion: 73.8, pronation: -57.2 }, wrist: { flexion: 34.1, lateral: -20 } },
    left: { shoulder: { forward: 69.6, sideways: 36.4, rotation: 58.8 }, elbow: { flexion: 81.8, pronation: -54.9 }, wrist: { flexion: 31.9, lateral: -20 } },
  }),
  // 双臂前伸
  reach: standing({ central: { chest: { flexion: 8 } }, both: { shoulder: { forward: 80, sideways: 8 }, elbow: { flexion: 15, pronation: 50 } } }),
  // 右手举过头顶，身体随之向左侧弯
  raise: standing({
    central: { chest: { lateral: -8 } },
    right: { shoulder: { sideways: 150, forward: 20, rotation: -10 }, elbow: { flexion: 25, pronation: 20 } },
    // 身体向左弯，左臂比站立时多让开一些
    left: { shoulder: { sideways: 13 }, elbow: { flexion: 12, pronation: 15 } },
  }),
  // 转身：胸廓向左扭转，右臂向前、左臂向后摆
  twist: standing({
    central: { chest: { twist: 35, flexion: 6 } },
    right: { shoulder: { forward: 45, sideways: 12, rotation: 20 }, elbow: { flexion: 70, pronation: 40 } },
    left: { shoulder: { forward: -25, sideways: 15 }, elbow: { flexion: 25, pronation: 15 } },
  }),

  // ── 有手臂的人台坐着，双手放在大腿上
  seizaHands: { spec: { both: { ...SEIZA_LEGS, ...SEIZA_ARMS } } },
  sideSitHands: {
    spec: { ...SIDE_SIT, right: { ...SIDE_SIT.right, ...SIDE_SIT_ARMS.right }, left: { ...SIDE_SIT.left, ...SIDE_SIT_ARMS.left } },
    seat: 'board',
  },

  // ── 只有下半身，褶皱集中在胯、膝窝、裤脚，坐下时裙子铺在腿上、垂过凳边
  upright: standing({}),
  sit: { spec: SIDE_SIT, seat: 'board' },
  // 并腿坐：沿用 113_15 的骨盆后倾，双膝内收，右脚比左脚后撤约 5 cm。
  // 女款静姿的脚踝已靠拢，屈膝后相应减少内收，留出两只脚的宽度
  kneesTogether: {
    spec: {
      central: { pelvis: { flexion: -12 } },
      both: { hip: { forward: 72, sideways: 1.5 } },
      right: { hip: { rotation: 1 }, knee: { flexion: 95 }, ankle: { dorsiflexion: 10 } },
      left: { hip: { forward: 72.8, rotation: -1 }, knee: { flexion: 88 }, ankle: { dorsiflexion: 3 } },
    },
    seat: 'stool',
  },
  // 深蹲时骨盆略后倾给前腰留出空间，腰椎前屈使躯干朝膝盖前倾
  squat: {
    spec: {
      central: { pelvis: { flexion: -26 }, chest: { flexion: 48 } },
      // 屈髋扣除骨盆转角后与屈膝、踝背屈平衡，脚掌单独内收
      both: { hip: { forward: 84, sideways: 3, rotation: -3 }, knee: { flexion: 140 }, ankle: { dorsiflexion: 30, rotation: 7 } },
    },
  },
  // 鸭子坐：髋内旋，脚踝落在臀外侧，脚背向下
  wSit: {
    spec: {
      central: { pelvis: { flexion: -7 } },
      both: { hip: { forward: 66.6, sideways: 7, rotation: 55 }, knee: { flexion: 150 }, ankle: { dorsiflexion: -49.5 } },
    },
  },
  seiza: { spec: { both: SEIZA_LEGS } },
} satisfies Record<string, TorsoPreset>;

export type PresetId = keyof typeof PRESETS;
const PRESET: Readonly<Record<string, TorsoPreset>> = PRESETS;

const deg = MathUtils.degToRad;

/** 姿势写法 → 关节角度 */
export function torsoAnglesFromSpec(spec: TorsoSpec): TorsoAngles {
  const angles = restTorsoAngles();
  const write = (jointName: string, values: JointValues = {}) => {
    const joint = torsoJoint(jointName);
    for (const [key, value] of Object.entries(values)) {
      const dof = TORSO_DOFS.find((d) => d.joint === joint && d.key === key);
      if (!dof) throw new Error(`关节 ${jointName} 没有自由度 ${key}`);
      angles[dof.index] = deg(value);
    }
  };
  for (const [joint, values] of Object.entries(spec.central ?? {})) write(joint, values);
  for (const side of SIDES as HandSide[]) {
    for (const source of [spec.both, spec[side]]) {
      for (const [joint, values] of Object.entries(source ?? {})) write(limbName(joint as LimbJoint, side), values);
    }
  }
  return angles;
}

/** 从原始坐姿求一次支撑高度，拖腿、换衣或恢复微调时均沿用同一座位。全身人台的腿就是下半身人台的腿，坐高相同 */
const seats = new Map<string, Seat & { readonly id: string }>();
for (const [id, { seat }] of Object.entries(PRESET)) {
  if (!seat) continue;
  const pose = torsoPoseFromAngles(torsoAnglesById(id), createTorsoPose());
  const { p, stool, board } = torsoForwardKinematics(pose, createFrames(FIGURES.lower), seat === 'board' ? 'board' : true);
  seats.set(id, { id, pelvisY: p[PELVIS].y, stool, board });
}

export const presetSeat = (id: string) => seats.get(id) ?? null;

export function torsoAnglesById(id: string): TorsoAngles {
  const preset = PRESET[id];
  if (!preset) throw new Error(`未知姿势: ${id}`);
  return torsoAnglesFromSpec(preset.spec);
}
