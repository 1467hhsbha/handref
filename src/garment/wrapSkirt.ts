import { MathUtils } from 'three';
import type { BodyShape } from '../torso/bodyShape';
import { stitch, type FlatPiece, type XY } from './flatCut';
import type { WrapSpec } from './garments';
import type { Sewn } from './panelMesh';
import { SkirtDrape, type Ring } from './skirtDrape';

/** 裹在一起的两层布中面之间的距离（米）；上沿缝在腰头里压得薄，往下 STACK_DEPTH 以内松开 */
const LAYER = 0.01;
const LAYER_AT_WAIST = 0.008;
const STACK_DEPTH = 0.05;
/** 上沿离腰头下沿这么远（米），两层布都不碰到腰头 */
const WAIST_GAP = 0.0015;
/** 外层从背后绕到前面时，在这一段（占一圈的比例）里抬到里层外面。里层的前端在裾上就绕到这一段之后 */
const LIFT = [0.02, 0.1] as const;
/** 里层布离人台至少这么远（米） */
const EASE = 0.006;
const CLEAR_STEPS = 6;
/** 腰臀之间的脇缝弧线分几段 */
const CURVE_STEPS = 12;

const smooth = (t: number) => MathUtils.smoothstep(t, 0, 1);
/** 从背缝往前裹到前端，占一圈的多少 */
const turnOf = ({ back, front, gore, girth }: WrapSpec) => (back + front + gore) / girth;
/** 外层前端在腰头上的角度：左片越过前中线，盖到人的右侧 */
export const wrapOpening = (spec: WrapSpec) => Math.PI - 2 * Math.PI * turnOf(spec);

/**
 * 裹裙：左右两幅各由後身頃、前身頃、衽拼成，背缝相连，各自从后中向前裹过前中线，左片压在右片外面。
 * 两幅的裁片关于背缝对称，只有腰线斜裁的量不同。裁片坐标 u 向人的左侧为正，v 向上，腰线在脇缝处为 0。
 */
export function addWrap(spec: WrapSpec, ring: Ring, sewn: Sewn, body: BodyShape): SkirtDrape {
  const { back, front, gore, length, shaping, rise, girth, cell } = spec;
  const half = back + front + gore, turn = turnOf(spec);
  /** 前端提起 lift 后，前身头和衽斜着往前转：离腰越远，前端多往前走这么多，一圈也就收得越小（裾すぼまり） */
  const forwardBy = (lift: number, down: number) => lift / (front + gore) * down;
  const profile = (down: number, lift: number) => ({
    out: WAIST_GAP + (girth * half / (half + forwardBy(lift, down)) - ring.length) / (2 * Math.PI) * smooth(down / shaping.depth),
    drop: WAIST_GAP + down,
  });
  const skirt = new SkirtDrape(ring, length, { hip: profile(shaping.depth, rise.outer), hem: profile(length, rise.outer), stack: LAYER });
  /** 脇缝在 down 处每边收进多少 */
  const taken = (down: number) => shaping.take * (1 - smooth(down / shaping.depth));

  const pieces: FlatPiece[] = [];
  /** 各片上的一点绕腰走到哪里、垂下多少、离里层多远 */
  const spots: ((u: number, v: number) => Parameters<SkirtDrape['locate']>)[] = [];
  for (const [side, sign, lift] of [['L', 1, rise.outer], ['R', -1, rise.inner]] as const) {
    /** 腰线从脇缝斜向前端裁低的量 */
    const lowered = (x: number) => lift * Math.max(0, (x - back) / (front + gore));
    const downOf = (u: number, v: number) => Math.max(-v - lowered(sign * u), 0);
    const spot = (u: number, v: number): Parameters<SkirtDrape['locate']> => {
      const x = sign * u, down = downOf(u, v), t = taken(down);
      // 脇缝收掉的布不占位置，剩下的均匀分到这一圈里，腰上比腰头长的量就是抽进去的细褶
      const forward = (x <= back ? x : x - 2 * t + forwardBy(lift, down) * (x - back) / (front + gore)) / (half - 2 * t) * turn;
      const layer = LAYER_AT_WAIST + (LAYER - LAYER_AT_WAIST) * smooth(down / STACK_DEPTH);
      const outside = side === 'L' ? layer * smooth((forward - LIFT[0]) / (LIFT[1] - LIFT[0])) : 0;
      return [side === 'L' ? 1 - forward : forward, profile(down, lift), outside];
    };
    const at = (x: number, v: number): XY => [sign * x, v];
    const straight = (x: number): XY[] => [at(x, -lowered(x)), at(x, -length)];
    const sideSeam = (toward: 1 | -1): XY[] => [
      ...Array.from({ length: CURVE_STEPS }, (_, k) => {
        const down = (shaping.depth * k) / CURVE_STEPS;
        return at(back + toward * taken(down), -down - lowered(back + toward * taken(down)));
      }),
      at(back, -shaping.depth),
      at(back, -length),
    ];
    /** 两条自上而下的边之间的一片 */
    const piece = (name: string, near: { line: XY[]; seam: string }, far: { line: XY[]; seam?: string }) => {
      const [west, east] = sign > 0 ? [near, far] : [far, near];
      pieces.push({
        name: `${name}-${side}`,
        place: (u, v) => {
          const [share, { out, drop }, lift] = spot(u, v);
          // 臀比锥面突出的地方，沿母线往外让到贴身，免得布从身体里弹出来时在背缝上挤出皱
          let clear = out;
          if (drop > WAIST_GAP) for (let k = 0; k < CLEAR_STEPS; k++) {
            const { x, y, z } = skirt.locate(share, { out: clear, drop }, 0);
            clear += Math.max(EASE - body.distance(x, y, z), 0);
          }
          return skirt.locate(share, { out: clear, drop }, lift);
        },
        pinned: (u, v) => downOf(u, v) < 1e-6,
        sides: [
          west,
          { line: [west.line.at(-1)!, east.line.at(-1)!] },
          { line: [...east.line].reverse(), seam: east.seam, reverse: true },
          { line: [east.line[0], west.line[0]] },
        ],
      });
      spots.push(spot);
    };
    piece('back', { line: straight(0), seam: 'center-back' }, { line: sideSeam(-1), seam: `side-${side}` });
    piece('front', { line: sideSeam(1), seam: `side-${side}` }, { line: straight(back + front), seam: `gore-${side}` });
    piece('gore', { line: straight(back + front), seam: `gore-${side}` }, { line: straight(half) });
  }

  const cloth = stitch(pieces, cell);
  const base = sewn.points.length;
  for (const p of cloth.points) sewn.points.push(p);
  cloth.panels.forEach((panel, i) => {
    panel.vertices = panel.vertices.map((v) => base + v);
    panel.vertices.forEach((v, k) => skirt.point(v, ...spots[i](panel.uv[2 * k], panel.uv[2 * k + 1])));
    sewn.panels.push(panel);
  });
  for (const v of cloth.pinned) sewn.pinned.add(base + v);
  return skirt;
}
