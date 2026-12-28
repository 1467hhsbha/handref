import { type BufferGeometry, MathUtils, Triangle, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ClothSimulation } from '../../src/garment/ClothSimulation';
import { PATTERN_ANGLES, type GarmentMesh } from '../../src/garment/pattern';
import { BodyShape } from '../../src/torso/bodyShape';
import { PosedForm } from '../../src/torso/dressForm';
import { FIGURES, figureFor } from '../../src/torso/figures';
import { jointDofs, TORSO_DOFS, TORSO_LOWER, TORSO_UPPER, type TorsoAngles, type TorsoDofKey } from '../../src/torso/joints';
import { GARMENT_POSES } from '../../src/garment/poses';
import { presetSeat, torsoAnglesById, torsoAnglesFromSpec } from '../../src/torso/presets';
import { dofArc, draggedPoint, handleAxes, ringThrough, slideAlong } from '../../src/torso/arcs';
import { follow } from '../../src/torso/orbit';
import { HANDLES, reach } from '../../src/torso/reach';
import { approach } from '../../src/torso/approach';
import { nearestClearance } from '../../src/torso/limbRoom';
import { SIDES, TORSO_JOINTS, TORSO_PARENT, limbName, torsoJoint, type TorsoFrames } from '../../src/torso/skeleton';
import { loadTestForm } from '../assets';
import { gpu } from '../gpu';
import { selfCrossings } from '../selfIntersection';
import { BODY, OUTFIT_POSES, framesOf, specOf, meshOf } from './fixtures';
import { inside, measureEdges } from './measure';
import { simulate } from './playback';

/** 拉得最长的一条边是裁片上的几倍 */
function longestStretch(x: Float32Array, mesh: GarmentMesh): number {
  let max = 0;
  measureEdges(x, mesh, (_, __, length, rest) => { max = Math.max(max, length / rest); });
  return max;
}

describe('拖动关节点摆姿势', () => {
  it.each([['left', 'upright', FIGURES.lower], ['right', 'upright', FIGURES.lower], ['left', 'standClasped', FIGURES.full], ['right', 'standClasped', FIGURES.full]] as const)('从侧面看并着的腿，往前上方拖膝盖：贴着另一条腿滑过去抬起来，不会卡住（%s，%s）', (side, id, figure) => {
    const handle = HANDLES.lower.find(({ end }) => end === torsoJoint(limbName('knee', side)))!, start = torsoAnglesById(id);
    const { p } = framesOf(start, figure), at = p[handle.end].clone(), pivot = p[TORSO_PARENT[handle.end]].clone();
    const forward = TORSO_DOFS.find((d) => d.joint === handle.joint && d.key === 'forward')!.index;
    const raised = Array.from({ length: 20 }, (_, i) => (i + 1) / 20).reduce<TorsoAngles>(
      (angles, t) => reach(figure, handle, start, angles, follow(at, pivot, new Vector3(5, 0.9, 0), at.clone().add(new Vector3(0, 0.1 * t, 0.22 * t)))),
      start,
    );
    expect(MathUtils.radToDeg(raised[forward] - start[forward])).toBeGreaterThan(25);
    expect(Math.min(...nearestClearance(framesOf(raised, figure)))).toBeGreaterThanOrEqual(0);
  });

  it.each(['seizaHands', 'sideSitHands'])('手搭在腿上时，抬腿、弯腰都不被手挡住，手臂够得着时手留在腿上的原处（%s）', (id) => {
    const figure = FIGURES.full, start = torsoAnglesById(id);
    const [hip, wrist] = (['hip', 'wrist'] as const).map((joint) => torsoJoint(limbName(joint, 'right')));
    const handOnThigh = (angles: TorsoAngles) => {
      const { p, q } = framesOf(angles, figure);
      return p[wrist].clone().sub(p[hip]).applyQuaternion(q[hip].clone().invert());
    };
    for (const [joint, by] of [['hip-right', 5], ['hip-right', -10], ['chest', 20], ['chest', -20]] as const) {
      const dof = TORSO_DOFS.find((d) => d.joint === torsoJoint(joint) && (d.key === 'forward' || d.key === 'flexion'))!.index;
      const to = start.map((a, i) => (i === dof ? a + MathUtils.degToRad(by) : a));
      const posed = approach(figure, start, to);
      expect(posed[dof], `${joint} ${by}`).toBe(to[dof]);
      expect(handOnThigh(posed).distanceTo(handOnThigh(start)), `${joint} ${by}`).toBeLessThan(0.03);
      expect(Math.min(...nearestClearance(framesOf(posed, figure))), `${joint} ${by}`).toBeGreaterThanOrEqual(0);
    }
  });

  const handleAt = (joint: 'shoulder' | 'elbow') => HANDLES.upper.find((h) => h.joint === torsoJoint(limbName(joint, 'right')))!;
  const place = (angles: TorsoAngles, joint: number) => framesOf(angles).p[joint].clone();

  /** 右臂的一个自由度改成 degrees 度 */
  const turned = (angles: TorsoAngles, key: TorsoDofKey, degrees: number) => {
    const { index } = TORSO_DOFS.find((d) => d.key === key && handleAt('elbow').dofs.includes(d.index))!;
    return angles.map((a, i) => (i === index ? MathUtils.degToRad(degrees) : a));
  };

  it('手腕跟着指针走：够得着的地方误差在毫米以内，拖回原处回到原来的姿势，上臂只沿长轴转动', () => {
    const wrist = handleAt('elbow');
    const start = torsoAnglesById('stand');
    let angles = start;
    // 前臂弯起来、往外转，再原路回来
    for (let i = 0; i <= 20; i++) {
      const t = 1 - Math.abs(i - 10) / 10;
      const expected = turned(turned(start, 'flexion', 12 + 80 * t), 'rotation', -40 * t);
      const target = place(expected, wrist.end);
      angles = reach(BODY, wrist, start, angles, target);
      expect(place(angles, wrist.end).distanceTo(target), `第 ${i} 步`).toBeLessThan(0.002);
      // 肘关节偏离上臂长轴，旋转时会画弧。用同一人台正向运动学得到的肘位置作对照。
      const elbow = TORSO_PARENT[wrist.end];
      expect(place(angles, elbow).distanceTo(place(expected, elbow))).toBeLessThan(0.002);
    }
  });

  it.each([-40, 0, 40])('直接把垂着的手肘、手腕往上拖：从身前抬起来，一步步连续，不会翻到身后（镜头在 %s° 处）', (azimuth) => {
    const start = torsoAnglesById('stand');
    const a = MathUtils.degToRad(azimuth);
    const eye = new Vector3(Math.sin(a), 0.4, Math.cos(a)).multiplyScalar(3);
    for (const handle of [handleAt('shoulder'), handleAt('elbow')]) {
      const at = place(start, handle.end), pivot = place(start, TORSO_PARENT[handle.end]);
      let angles = start, last = at;
      for (let i = 1; i <= 40; i++) {
        angles = reach(BODY, handle, start, angles, follow(at, pivot, eye, at.clone().add(new Vector3(0, 0.01 * i, 0)), true));
        const now = place(angles, handle.end);
        expect(now.distanceTo(last), `第 ${i} 步`).toBeLessThan(0.09);
        last = now;
      }
      expect(last.y).toBeGreaterThan(at.y + 0.3);
      expect(last.z).toBeGreaterThan(pivot.z);
    }
  });

  const EYE = new Vector3(0, 1.3, 3);

  async function legSurfaceCheck() {
    const legs = await loadTestForm('legs'), posed = new PosedForm(legs, FIGURES.lower);
    const body = new BodyShape(FIGURES.lower);
    const { position } = legs.attributes, index = legs.index!.array;
    return (frames: TorsoFrames) => {
      posed.update(body, frames);
      const xyz = posed.geometry.attributes.position.array;
      const crossings = selfCrossings(xyz, index);
      // 按绑定网格分左右腿，排除臀部和同一条腿自身屈曲的接触。
      expect(crossings.filter(({ edge: [i], triangle }) =>
        position.getY(i) < 0.75 && position.getX(i) * position.getX(index[3 * triangle]) < 0)).toHaveLength(0);
      return { position, index, xyz };
    };
  }

  function footGap({ position, index, xyz }: {
    position: BufferGeometry['attributes']['position'];
    index: ArrayLike<number>;
    xyz: ArrayLike<number>;
  }) {
    // 直接量显示网格上的脚面距离，不能用碰撞检测自身的估算值验收。
    const feet = [[], []] as Vector3[][];
    for (let i = 0; i < position.count; i++) {
      if (position.getY(i) < 0.12) feet[Number(position.getX(i) > 0)].push(new Vector3().fromArray(xyz, 3 * i));
    }
    const tri = new Triangle(), closest = new Vector3();
    let gap = Infinity;
    for (let i = 0; i < index.length; i += 3) {
      const a = index[i];
      if (position.getY(a) >= 0.12) continue;
      tri.a.fromArray(xyz, 3 * a);
      tri.b.fromArray(xyz, 3 * index[i + 1]);
      tri.c.fromArray(xyz, 3 * index[i + 2]);
      for (const point of feet[Number(position.getX(a) < 0)]) {
        gap = Math.min(gap, tri.closestPointToPoint(point, closest).distanceTo(point));
      }
    }
    return gap;
  }

  it('侧坐时双膝和双脚偏向相反两侧，两脚并齐着地且不互穿', async () => {
    const frames = framesOf(torsoAnglesById('sit'), FIGURES.lower, presetSeat('sit')!);
    const pair = (joint: 'knee' | 'ankle' | 'toe') => SIDES.map(side => frames.p[torsoJoint(limbName(joint, side))]);
    const centerX = (joint: 'knee' | 'ankle') => pair(joint).reduce((sum, p) => sum + p.x, 0) / 2;
    const [right, left] = pair('toe');
    expect(centerX('ankle') * centerX('knee')).toBeLessThan(0);
    expect(Math.abs(left.z - right.z)).toBeLessThan(0.005);
    const checkLegs = await legSurfaceCheck();
    const mesh = checkLegs(frames);
    expect(footGap(mesh)).toBeLessThan(0.005);
    const bottom = [Infinity, Infinity];
    for (let i = 0; i < mesh.position.count; i++) {
      const side = Number(mesh.position.getX(i) > 0);
      bottom[side] = Math.min(bottom[side], mesh.xyz[3 * i + 1]);
    }
    for (const y of bottom) expect(Math.abs(y)).toBeLessThan(0.001);
  });

  // 拖动回归从原先的分脚姿势开始。并脚预设没有内收行程，单独向前伸左脚也会先碰右脚。
  const feetApart = () => torsoAnglesFromSpec({
    central: { pelvis: { flexion: -10 }, chest: { flexion: 10 } },
    right: { hip: { forward: 74, sideways: 6, rotation: -13 }, knee: { flexion: 98 }, ankle: { dorsiflexion: 12 } },
    left: { hip: { forward: 76, sideways: -6, rotation: 16 }, knee: { flexion: 97 }, ankle: { dorsiflexion: 10 } },
  });

  it.each(SIDES)('侧坐直接拖脚踝或拖侧摆弧，双脚能贴近且不互穿（%s）', async (side) => {
    const figure = FIGURES.lower, seat = presetSeat('sit')!, start = feetApart();
    const ankle = HANDLES.lower.find((h) => h.end === torsoJoint(limbName('ankle', side)))!;
    const swing = handleAxes(ankle).find((d) => d.key === 'rotation')!.index;
    const initial = framesOf(start, figure, seat), at = initial.p[ankle.end];
    const pointer = at.clone();
    pointer.x += side === 'left' ? -0.1 : 0.1;
    const drag = reach(figure, ankle, start, start, follow(at, initial.p[ankle.joint], EYE, pointer), seat);
    const arc = [...start];
    arc[swing] -= MathUtils.degToRad(25);
    const checkLegs = await legSurfaceCheck();
    for (const target of [drag, arc]) {
      const result = approach(figure, start, target);
      // 横拖时不应从视线背面翻到前面，意外踢起小腿。
      const bend = handleAxes(ankle).find((d) => d.key === 'flexion')!.index;
      expect(Math.abs(result[bend] - start[bend])).toBeLessThan(MathUtils.degToRad(8));
      expect(footGap(checkLegs(framesOf(result, figure, seat)))).toBeLessThan(0.005);
    }
  });

  it.each(SIDES)('侧坐两踝先靠近时，拖膝盖或侧抬弧都能继续并腿，双腿不穿插（%s）', async (side) => {
    const figure = FIGURES.lower, seat = presetSeat('sit')!;
    const hip = torsoJoint(limbName('hip', side));
    const handle = HANDLES.lower.find((h) => h.joint === hip)!;
    const lateral = jointDofs(hip).find((d) => d.key === 'sideways')!.index;
    const twist = jointDofs(hip).find((d) => d.key === 'rotation')!.index;
    const other = torsoJoint(limbName('knee', side === 'left' ? 'right' : 'left'));
    // 两膝分开，脚踝已靠近。侧坐本身不对称，两侧的起始角不同。
    const start = feetApart();
    start[lateral] = MathUtils.degToRad(side === 'left' ? 0 : 12);
    start[twist] = MathUtils.degToRad(side === 'left' ? 5 : -23);
    const initial = framesOf(start, figure, seat);
    const at = initial.p[handle.end];
    expect(at.distanceTo(initial.p[other])).toBeGreaterThan(0.16);
    const target = at.clone().lerp(initial.p[other], 0.45);
    const drag = reach(figure, handle, start, start, follow(at, initial.p[hip], EYE, target), seat);
    let arc = start;
    for (let step = 1; step <= 12; step++) {
      const angles = [...arc];
      angles[lateral] = start[lateral] - MathUtils.degToRad(step);
      arc = approach(figure, arc, angles);
    }
    const checkLegs = await legSurfaceCheck();
    for (const result of [approach(figure, start, drag), arc]) {
      const frames = framesOf(result, figure, seat);
      expect(frames.p[handle.end].distanceTo(frames.p[other])).toBeLessThan(0.125);
      expect(frames.p[other]).toEqual(initial.p[other]);
      expect(Math.min(...nearestClearance(frames))).toBeGreaterThan(-1e-4);
      checkLegs(frames);
    }
  });

  it('侧坐脚踝能沿屈膝弧伸过 92°，也能单独向外侧摆', () => {
    const figure = FIGURES.lower, start = feetApart();
    const ankle = HANDLES.lower.find((h) => h.end === torsoJoint('ankle-left'))!;
    const axes = handleAxes(ankle);
    const flex = axes.find((d) => d.key === 'flexion')!.index;
    const swing = axes.find((d) => d.key === 'rotation')!.index;
    const target = [...start];
    target[flex] = MathUtils.degToRad(67);
    expect(approach(figure, start, target)).toEqual(target);
    expect(approach(figure, target, start)).toEqual(start);

    const point = draggedPoint(figure, ankle, start, swing, EYE);
    const arc = dofArc(figure, point, start, swing);
    const at = framesOf(start, figure).p[ankle.end];
    expect(Math.min(...arc.map((p) => p.distanceTo(at)))).toBeLessThan(0.015);
    const outward = [...start];
    outward[swing] += MathUtils.degToRad(15);
    const reached = approach(figure, start, outward);
    expect(reached).toEqual(outward);
    expect(framesOf(reached, figure).p[ankle.end].x - at.x).toBeGreaterThan(0.08);
  });

  it('站立时向下拖脚尖，脚底贴地不能抵消踝关节的转动', () => {
    const figure = FIGURES.lower, start = torsoAnglesById('upright');
    const toe = HANDLES.lower.find((h) => h.end === torsoJoint('toe-left'))!;
    const [dof] = toe.dofs;
    const expected = [...start];
    expected[dof] = MathUtils.degToRad(-30);
    const initial = framesOf(start, figure), turned = framesOf(expected, figure);
    const target = turned.p[toe.end].clone().sub(turned.p[toe.joint]).add(initial.p[toe.joint]);
    expect(target.y).toBeLessThan(0);
    const result = reach(figure, toe, start, start, target);
    expect(Math.abs(result[dof] - expected[dof])).toBeLessThan(MathUtils.degToRad(1));
    expect(result.filter((_, i) => i !== dof)).toEqual(start.filter((_, i) => i !== dof));
  });

  it.each([...GARMENT_POSES.shirt.map((id) => [id, 'upper'] as const), ...GARMENT_POSES.pleated.map((id) => [id, 'lower'] as const), ...OUTFIT_POSES.map((id) => [id, 'full'] as const)])('画面上各控制点的拖动弧线符合关节活动范围，摆动的从圆点经过、彼此走向不同，扭转的是正对镜头的圆环（%s）', (id, category) => {
    const start = torsoAnglesById(id), figure = figureFor(category, 'female');
    for (const handle of HANDLES[category]) {
      const at = framesOf(start, figure).p[handle.end].clone();
      const swings: Vector3[] = [];
      for (const { index, twist } of jointDofs(handle.joint)) {
        const point = draggedPoint(figure, handle, start, index, EYE);
        const arc = dofArc(figure, point, start, index);
        const length = arc.reduce((sum, p, k) => sum + (k ? p.distanceTo(arc[k - 1]) : 0), 0);
        const value = MathUtils.inverseLerp(TORSO_LOWER[index], TORSO_UPPER[index], start[index]) * (arc.length - 1);
        const now = arc[Math.round(value)];
        if (twist) {
          const { center, line } = ringThrough(figure, point, start);
          // 扭转轨迹由等角度的弦组成，脚踝等小角度关节也应完整覆盖滑杆范围。
          const radius = Math.hypot(point.offset.x, point.offset.z);
          const segments = arc.length - 1;
          const step = (TORSO_UPPER[index] - TORSO_LOWER[index]) / segments;
          expect(radius).toBeGreaterThan(0);
          expect(length).toBeCloseTo(segments * 2 * radius * Math.sin(step / 2), 6);
          const far = (p: Vector3) => p.distanceTo(EYE);
          expect(far(now)).toBeLessThan(Math.min(...line.map(far)) + 0.01);
          for (const p of arc) expect(p.distanceTo(center)).toBeCloseTo(now.distanceTo(center), 6);
        } else {
          expect(length).toBeGreaterThan(0.2);
          expect(now.distanceTo(at)).toBeLessThan(0.03);
          if (figure.grounded) {
            const pivot = framesOf(start, figure).p[handle.joint];
            for (const p of arc) expect(p.distanceTo(pivot)).toBeCloseTo(at.distanceTo(pivot), 6);
          }
          const k = MathUtils.clamp(Math.round(value), 1, arc.length - 2);
          swings.push(arc[k + 1].clone().sub(arc[k - 1]));
        }
      }
      if (swings.length < 2) continue;
      const angle = MathUtils.radToDeg(swings[0].angleTo(swings[1]));
      expect(Math.min(angle, 180 - angle), TORSO_JOINTS[handle.end]).toBeGreaterThan(40);
    }
  });

  it.each([0, 6, 20])('横着拖圆环：一路扭过去，指针上下飘也不会跳到骨头背面（俯视 %s°）', (tilt) => {
    const a = MathUtils.degToRad(tilt);
    // 前臂旋前的圆环，半径 60 像素，从 −80° 到 90°；现在在 0°，正对镜头
    const line = Array.from({ length: 171 }, (_, k) => MathUtils.degToRad(k - 80)).map((r) => ({ x: 60 * Math.sin(r), y: 60 * Math.cos(r) * Math.sin(a) }));
    let t = 80;
    for (let x = 0; x <= 56; x += 2) {
      t = slideAlong(line, t, { x, y: line[80].y + (x % 4 ? 8 : -8) }, 2);
      expect(Math.abs(t - 80 - MathUtils.radToDeg(Math.asin(x / 60))), `${x} 像素`).toBeLessThan(20);
    }
    for (let x = 56; x >= 0; x -= 2) t = slideAlong(line, t, { x, y: line[80].y }, 2);
    expect(t).toBeCloseTo(80, 0);
  });

  /** 站立时右肘「前抬」的弧在画面上的样子（平行投影，往右、往下为正），与手肘在其中的位置 */
  const raiseOnScreen = (azimuth: number) => {
    const elbow = handleAt('shoulder');
    const a = MathUtils.degToRad(azimuth);
    const { index } = TORSO_DOFS.find((d) => d.key === 'forward' && elbow.dofs.includes(d.index))!;
    const line = dofArc(BODY, { joint: elbow.end, offset: new Vector3() }, torsoAnglesById('stand'), index).map((p) => ({ x: (p.x * Math.cos(a) - p.z * Math.sin(a)) * 600, y: -p.y * 600 }));
    return { line, from: MathUtils.inverseLerp(TORSO_LOWER[index], TORSO_UPPER[index], 0) * (line.length - 1) };
  };

  it.each([0, 40, 90, 140])('指针顺着弧走，手肘一步不差地跟着，从垂着到举过头顶（镜头在 %s° 处）', (azimuth) => {
    const { line, from } = raiseOnScreen(azimuth);
    let t = from;
    for (let k = Math.ceil(from); k < line.length; k++) {
      t = slideAlong(line, t, line[k], 12);
      expect(t).toBeCloseTo(k, 3);
    }
  });

  it('弧侧对着镜头、前后两半重叠时，往上拖走的是向前的一边', () => {
    const { line, from } = raiseOnScreen(0);
    const start = line[Math.round(from)];
    let t = from;
    for (let y = 0; y <= 360; y += 6) {
      const next = slideAlong(line, t, { x: start.x, y: start.y - y }, 12);
      expect(next, `${y} 像素`).toBeGreaterThanOrEqual(t - 0.5);
      t = next;
    }
    expect(t).toBeGreaterThan(line.length * 0.9);
  });

  it('够不着时前臂指向指针，各关节不超出活动范围，没拖到的部位不动', () => {
    const wrist = handleAt('elbow');
    const start = torsoAnglesById('hold');
    const elbow = place(start, TORSO_PARENT[wrist.end]);
    const target = elbow.clone().add(new Vector3(-0.2, 0.3, 2));
    const angles = reach(BODY, wrist, start, start, target);
    expect(place(angles, wrist.end).sub(elbow).angleTo(target.clone().sub(elbow))).toBeLessThan(0.06);
    angles.forEach((a, i) => {
      expect(a).toBeGreaterThanOrEqual(TORSO_LOWER[i] - 1e-9);
      expect(a).toBeLessThanOrEqual(TORSO_UPPER[i] + 1e-9);
      if (!wrist.dofs.includes(i)) expect(a).toBe(start[i]);
    });
  });

  it('手臂碰到身体就停在外面，不会穿进躯干、另一条手臂；陷在里面的拿得出来', () => {
    const wrist = handleAt('elbow');
    const nearest = (angles: TorsoAngles) => Math.min(...nearestClearance(framesOf(angles)));
    // 从前面往背后、从身侧往另一侧直着拖过去，分步与一下子跳到都一样
    for (const steps of [1, 25]) {
      for (const [id, by] of [['hold', new Vector3(0.1, 0, -0.8)], ['stand', new Vector3(0.6, 0.1, 0)]] as const) {
        const start = torsoAnglesById(id);
        const home = place(start, wrist.end);
        let angles = start;
        for (let i = 1; i <= steps; i++) angles = reach(BODY, wrist, start, angles, home.clone().addScaledVector(by, i / steps));
        expect(nearest(angles), id).toBeGreaterThan(-1e-4);
      }
    }
    // 上臂内旋到底、肘弯着：前臂穿在肚子里
    const sunk = turned(turned(torsoAnglesById('stand'), 'rotation', 80), 'flexion', 60);
    expect(nearest(sunk)).toBeLessThan(-BODY.sleeveRoom);
    const target = place(turned(sunk, 'rotation', -10), wrist.end);
    expect(place(reach(BODY, wrist, sunk, sunk, target), wrist.end).distanceTo(target)).toBeLessThan(0.005);
  });

  it('手从身侧一下子拖到身体另一侧、再绕到背后，布料不炸开', async () => {
    const wrist = handleAt('elbow');
    const mesh = meshOf('shirt');
    const cloth = new ClothSimulation(gpu, mesh, specOf('shirt').fabric);
    await simulate(cloth, PATTERN_ANGLES, [[torsoAnglesById('stand'), 5, 60]], 20);
    let angles = torsoAnglesById('stand');
    for (const target of [new Vector3(0.15, 1.05, 0), new Vector3(0.1, 1.3, 0.3), new Vector3(-0.1, 1.05, -0.4), new Vector3(0.2, 1.1, 0.1)]) {
      const from = angles;
      angles = reach(BODY, wrist, from, from, target);
      await simulate(cloth, from, [[angles, 30, 60]], 20);
      expect(longestStretch(cloth.positions, mesh), target.toArray().join()).toBeLessThan(2.5);
      expect(inside(cloth)).toBe(0);
    }
  });

  it('手臂完全伸直时也能拖弯', () => {
    const wrist = handleAt('elbow');
    const start = turned(torsoAnglesById('stand'), 'flexion', 0);
    const target = place(turned(start, 'flexion', 70), wrist.end);
    expect(place(reach(BODY, wrist, start, start, target), wrist.end).distanceTo(target)).toBeLessThan(0.005);
  });
});
