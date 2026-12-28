import { Box3, MathUtils, Mesh, PerspectiveCamera, Raycaster, Vector3 } from 'three';
import { garmentPoints } from '../../src/app/garmentFraming';
import { TORSO_VIEWS } from '../../src/app/views';
import { scenePoint } from '../../src/garment/DressedForm';
import { fitPoints } from '../../src/render/CameraRig';
import { describe, expect, it } from 'vitest';
import { garmentSpec, type BottomSpec, type TrousersSpec } from '../../src/garment/garments';
import { BodyShape } from '../../src/torso/bodyShape';
import { poseArrays, readPose } from '../../src/garment/clothProtocol';
import { PosedForm, buildDressForm } from '../../src/torso/dressForm';
import { FIGURES, RIB_CUT, UPPER_FIGURES, type Figure } from '../../src/torso/figures';
import { approachPose, createTorsoPose, jointDofs, TORSO_DOFS, TORSO_LOWER, TORSO_UPPER, restTorsoAngles, torsoPoseFromAngles } from '../../src/torso/joints';
import { GARMENT_POSES, standingAngles } from '../../src/garment/poses';
import { presetSeat, torsoAnglesById } from '../../src/torso/presets';
import { MAX_PARTS, PART, common, firstPart, meets, union, without } from '../../src/torso/partSet';
import { nearestClearance } from '../../src/torso/limbRoom';
import { FLOOR, STOOL, standInFront, visibleStoolHeight } from '../../src/torso/stool';
import { PELVIS, SIDES, TORSO_JOINTS, TORSO_PARENT, limbName, createFrames, interpolateFrames, torsoForwardKinematics, torsoJoint, type TorsoFrames } from '../../src/torso/skeleton';
import { loadTestForm } from '../assets';
import { BODY, OUTFIT_POSES, framesOf, formSkin, specOf, meshOf } from './fixtures';

const forms = [...Object.values(FIGURES.upper), FIGURES.lower, FIGURES.full];

/** 穿在这个人台上的衣服能摆的全部姿势 */
const posesOn = (figure: Figure): readonly string[] =>
  figure === FIGURES.lower ? GARMENT_POSES.pleated : figure === FIGURES.full ? OUTFIT_POSES : GARMENT_POSES.shirt;

/** 站姿有髋内旋。比较皮肤与碰撞体前，两者都要从绑定姿态转到站姿。 */
async function standingLegs() {
  const figure = FIGURES.lower;
  const frames = framesOf(standingAngles('trousers'), figure);
  const { points, skin } = await formSkin(figure);
  skin.setPose(frames);
  const positions = points.clone();
  const out = new Float32Array(3);
  for (let i = 0; i < points.count; i++) {
    skin.apply(i, points.getX(i), points.getY(i), points.getZ(i), false, out, 0);
    positions.setXYZ(i, out[0], out[1], out[2]);
  }
  return { positions, body: new BodyShape(figure).setPose(frames) };
}

describe('衣褶自动取景', () => {
  it('手机和桌面上，上下装站姿占满可用高度的至少四分之三，所有预设的人台网格都在工具栏上方', async () => {
    const vertex = new Float32Array(3);
    for (const [figure, spec] of [
      ...UPPER_FIGURES.map((id) => [FIGURES.upper[id], garmentSpec('shirt', 'regular', id)] as const),
      [FIGURES.full, specOf('daxiushan')] as const, [FIGURES.full, specOf('yukata')] as const, [FIGURES.lower, specOf('pleated')] as const,
    ]) {
      const { points, skin } = await formSkin(figure);
      for (const id of GARMENT_POSES[spec.kind]) {
        const pose = framesOf(torsoAnglesById(id), figure);
        const bounds = garmentPoints(pose, spec);
        // 用实际显示网格独立检查取景，避免只测用于估算范围的碰撞体。
        const mesh: Vector3[] = [];
        skin.setPose(pose);
        for (let i = 0; i < points.count; i++) {
          skin.apply(i, points.getX(i), points.getY(i), points.getZ(i), false, vertex, 0);
          mesh.push(new Vector3().fromArray(vertex));
        }
        for (const point of mesh) scenePoint(figure, point, point);
        for (const [width, height, toolbar] of [[375, 326, 46], [948, 664, 54], [300, 405, 54]]) {
          const camera = new PerspectiveCamera(35, width / height, 0.01, 20);
          for (const view of TORSO_VIEWS) {
            const label = [id, width, view.id].join(' ');
            const { center, distance } = fitPoints(camera, view.direction, view.up, bounds, toolbar / height);
            camera.position.copy(center).addScaledVector(view.direction, distance);
            camera.lookAt(center);
            camera.updateMatrixWorld();
            const screen = new Box3();
            const projected = new Vector3();
            for (const point of mesh) screen.expandByPoint(projected.copy(point).project(camera));
            expect(Math.max(-screen.min.x, screen.max.x, screen.max.y), label).toBeLessThan(1);
            expect(screen.min.y, label).toBeGreaterThan(-1 + 2 * toolbar / height);
            if (id === GARMENT_POSES[spec.kind][0] && view.id === 'torso-34') {
              expect((screen.max.y - screen.min.y) / (2 * (1 - toolbar / height)), label).toBeGreaterThan(0.75);
            }
          }
        }
      }
    }
  });
});

describe('人台的关节', () => {
  it('预设姿势都在各关节的活动范围内', () => {
    for (const id of forms.flatMap(posesOn)) {
      torsoAnglesById(id).forEach((a, i) => {
        const label = `${id} ${TORSO_JOINTS[TORSO_DOFS[i].joint]} ${TORSO_DOFS[i].key}`;
        expect(a, label).toBeGreaterThanOrEqual(TORSO_LOWER[i] - 1e-9);
        expect(a, label).toBeLessThanOrEqual(TORSO_UPPER[i] + 1e-9);
      });
    }
  });

  it('姿态传给 Worker 再读回（单精度），人台算作没有动：否则布料停不下来，也走不到路线上的下一个姿态', () => {
    for (const figure of forms) {
      for (const id of posesOn(figure)) {
        const frames = framesOf(torsoAnglesById(id), figure);
        expect(new BodyShape(figure).setPose(frames).travelTo(readPose(poseArrays(frames), createFrames(figure))), id).toBeLessThan(5e-6);
      }
    }
  });

  it.each([30, 60, 120])('换姿势几秒内完全停住，人台不再每帧重算（每秒 %i 帧）', (fps) => {
    const figure = FIGURES.upper.female, frames = createFrames(figure), body = new BodyShape(figure);
    const led = torsoPoseFromAngles(standingAngles('shirt'), createTorsoPose()), pose = led.map((q) => q.clone());
    for (const id of GARMENT_POSES.shirt) {
      const target = torsoPoseFromAngles(torsoAnglesById(id), createTorsoPose());
      for (let k = 0; k < 2.5 * fps; k++) approachPose(led, pose, target, 1 - Math.exp(-7 / fps));
      for (let k = 0; k < 2; k++) body.setPose(torsoForwardKinematics(pose, frames));
      expect(body.stationary, id).toBe(true);
    }
  });

  it('各人台的预设姿势里手臂与身体之间、两腿之间都放得下衣服', () => {
    for (const figure of forms) {
      for (const id of posesOn(figure)) expect(Math.min(...nearestClearance(framesOf(torsoAnglesById(id), figure))), id).toBeGreaterThan(0);
    }
  });

  it('有手臂的人台，肩、胸、背看得见的表面贴着布料碰撞的形体，不陷在里面，也不顶出去', async () => {
    const ray = new Raycaster(), from = new Vector3(), down = new Vector3(0, -1, 0);
    for (const figure of forms.filter(({ arms }) => arms)) {
      const form = new PosedForm(figure.mesh ? await loadTestForm(figure.mesh) : buildDressForm(figure), figure);
      const shown = new Mesh(form.geometry), body = new BodyShape(figure), { x, y } = figure.rest[torsoJoint('shoulder-left')];
      for (const id of posesOn(figure)) {
        const frames = framesOf(torsoAnglesById(id), figure);
        form.update(body, frames);
        const depths: number[] = [];
        const look = (direction: Vector3) => {
          ray.set(from, direction);
          const [hit] = ray.intersectObject(shown);
          if (hit) depths.push(-body.distance(hit.point.x, hit.point.y, hit.point.z));
        };
        // 从颈侧到三角肌外侧，由上往下、由前往后、由后往前看
        for (let u = 0.09; u <= x + 0.05; u += 0.012) {
          for (let w = -0.04; w <= 0.04; w += 0.02) {
            look((from.set(u, 2.5, frames.p[torsoJoint('shoulder-left')].z + w), down));
            for (const z of [1, -1]) look((from.set(u, y - 0.08 + w, 2 * z), new Vector3(0, 0, -z)));
          }
        }
        depths.sort((a, b) => a - b);
        const label = `${figure.mesh ?? 'upper'} ${id}`;
        expect(depths[depths.length >> 1], label).toBeLessThan(0.004);
        expect(depths[0], label).toBeGreaterThan(-0.004);
      }
    }
  });

  it('全身人台的部位超过 32 个，集合运算不丢高位', () => {
    const [low, high] = [PART[3], PART[MAX_PARTS - 1]], both = union(low, high);
    expect(firstPart(without(both, low))).toBe(MAX_PARTS - 1);
    expect(common(both, high)).toBe(high);
    expect(meets(low, high)).toBe(false);
    expect(union(both, high)).toBe(both);
  });

  it('站立时双脚平踩地面，骨盆落在支撑范围中间', () => {
    const figure = FIGURES.lower;
    const { p, q, stool } = framesOf(torsoAnglesById('upright'), figure);
    const ankles = SIDES.map((side) => torsoJoint(limbName('ankle', side)));
    for (const ankle of ankles) {
      const up = new Vector3(0, 1, 0).applyQuaternion(q[ankle]);
      expect(up.y).toBeCloseTo(1, 5);
      expect(p[ankle].y).toBeCloseTo(figure.rest[ankle].y, 4);
    }
    expect(p[ankles[0]].x + p[ankles[1]].x).toBeCloseTo(2 * p[torsoJoint('pelvis')].x, 4);
    // 并腿时膝盖也要收拢，只把脚踝摆到一起会形成弓腿。
    const span = (joint: 'knee' | 'ankle') => 2 * Math.abs(p[torsoJoint(limbName(joint, 'right'))].x);
    expect(span('knee')).toBeLessThan(0.15);
    expect(span('ankle')).toBeLessThan(0.12);
    expect(stool).toBe(0);
  });

  it('蹲姿臀部收低，双膝靠拢高于髋部，不升起凳子', () => {
    const figure = FIGURES.lower;
    const squat = framesOf(torsoAnglesById('squat'), figure);
    const { p, stool } = squat;
    expect(stool).toBe(0);
    const standing = framesOf(standingAngles('trousers'), figure);
    const midway = createFrames(figure);
    for (let i = 1; i < 10; i++) expect(interpolateFrames(standing, squat, i / 10, midway).stool).toBe(0);
    for (const side of SIDES) {
      const hip = p[torsoJoint(limbName('hip', side))];
      const knee = p[torsoJoint(limbName('knee', side))];
      const ankle = p[torsoJoint(limbName('ankle', side))];
      expect(hip.y - ankle.y).toBeLessThan(0.19);
      expect(knee.y - hip.y).toBeGreaterThan(0.15);
      expect(Math.abs(knee.x)).toBeLessThan(Math.abs(hip.x));
      expect(knee.z - ankle.z).toBeGreaterThan(0.2);
    }
  });

  it('深蹲时腰头上方的躯干向膝盖前倾，前腰仍给布留出间隙', async () => {
    const figure = FIGURES.lower;
    const frames = framesOf(torsoAnglesById('squat'), figure);
    const { points, skin } = await formSkin(FIGURES.lower);
    skin.setPose(frames);
    const { waist } = specOf('trousers') as TrousersSpec;
    // 跟踪同一片蒙皮的前移量，避免只转动关节而没有带动显示网格。
    const out = new Float32Array(3);
    const forward = (level: number) => {
      let sum = 0, count = 0;
      for (let v = 0; v < points.count; v++) {
        if (Math.abs(points.getY(v) - level) > 0.012) continue;
        skin.apply(v, points.getX(v), points.getY(v), points.getZ(v), false, out, 0);
        sum += out[2] - points.getZ(v);
        count++;
      }
      return sum / count;
    };
    expect(forward(RIB_CUT.point.y) - forward(waist.top)).toBeGreaterThan(0.03);
    const body = new BodyShape(figure).setPose(frames);
    const mesh = meshOf('pleated');
    const pelvis = torsoJoint('pelvis');
    let gap = Infinity;
    for (let i = 0; i < mesh.pinned.length; i++) {
      if (!mesh.pinned[i]) continue;
      const p = new Vector3().fromArray(mesh.positions, i * 3).sub(figure.rest[pelvis]).applyQuaternion(frames.q[pelvis]).add(frames.p[pelvis]);
      gap = Math.min(gap, body.distance(p.x, p.y, p.z, body.parts.limb.left | body.parts.limb.right));
    }
    expect(gap).toBeGreaterThan(0);
  });

  it('双膝跪坐时小腿贴地，正坐收脚、鸭子坐分脚，切回坐姿仍有凳面支撑', () => {
    const figure = FIGURES.lower;
    const pose = (id: string) => framesOf(torsoAnglesById(id), figure);
    for (const id of ['seiza', 'wSit']) {
      const { p, stool } = pose(id);
      expect(stool, id).toBe(0);
      for (const side of SIDES) {
        const hip = p[torsoJoint(limbName('hip', side))];
        const knee = p[torsoJoint(limbName('knee', side))];
        const ankle = p[torsoJoint(limbName('ankle', side))];
        const toe = p[torsoJoint(limbName('toe', side))];
        expect(Math.max(knee.y, ankle.y), id).toBeLessThan(0.09);
        expect(Math.abs(knee.y - ankle.y), id).toBeLessThan(0.03);
        expect(knee.z - ankle.z, id).toBeGreaterThan(0.35);
        expect(toe.z, id).toBeLessThan(ankle.z);
        // 脚跟收到臀下或分到臀外，不能只靠转动脚尖区分两个姿势。
        if (id === 'seiza') expect(Math.abs(ankle.x)).toBeLessThan(Math.abs(hip.x));
        else expect(Math.abs(ankle.x)).toBeGreaterThan(Math.abs(hip.x) + 0.09);
      }
    }
    for (const id of ['sit', 'kneesTogether']) expect(pose(id).stool, id).toBeGreaterThan(0.3);
  });

  it.each(['sit', 'kneesTogether'])('坐下时凳子只出现一次，直接显示最终高度（%s）', (id) => {
    const figure = FIGURES.lower;
    const start = framesOf(standingAngles('trousers'), figure);
    const target = framesOf(torsoAnglesById(id), figure, id === 'sit' ? 'board' : true);
    if (target.board) standInFront(start, target);
    const shown = createFrames(figure);
    const heights: number[] = [];
    for (let i = 0; i <= 50; i++) {
      interpolateFrames(start, target, i / 50, shown);
      expect(shown.board).toBe(id === 'sit');
      const height = visibleStoolHeight(shown, target.stool);
      if (height !== heights.at(-1)) heights.push(height);
    }
    expect(heights).toEqual(id === 'sit' ? [target.stool] : [0, target.stool]);
  });

  it.each(['sit', 'kneesTogether'])('微调小腿后收时坐板、骨盆和布料碰撞面保持原高（%s）', (id) => {
    const figure = FIGURES.lower, seat = presetSeat(id)!;
    const initial = torsoAnglesById(id);
    const start = framesOf(initial, figure, seat.board ? 'board' : true);
    const angles = [...initial];
    const bend = jointDofs(torsoJoint('knee-left'))[0].index;
    angles[bend] = MathUtils.degToRad(128);
    const target = framesOf(angles, figure, seat);
    const received = readPose(poseArrays(target), createFrames(figure));
    const ankle = torsoJoint('ankle-left');
    expect(received.p[ankle].z).toBeLessThan(start.p[ankle].z - 0.15);
    const shown = createFrames(figure);
    for (let i = 1; i <= 20; i++) {
      interpolateFrames(start, received, i / 20, shown);
      expect(shown.p[PELVIS].y).toBeCloseTo(start.p[PELVIS].y, 6);
      expect(shown.stool).toBeCloseTo(start.stool, 6);
      expect(visibleStoolHeight(shown, start.stool)).toBe(start.stool);
    }
  });

  it('各姿势的腿脚和凳底落在地台平面内，双膝跪时两膝和两脚同时着地', async () => {
    const figure = FIGURES.lower;
    const { points, skin } = await formSkin(FIGURES.lower);
    const out = new Float32Array(3);
    const kneeY = figure.rest[torsoJoint('knee-right')].y;
    const ankleZ = figure.rest[torsoJoint('ankle-right')].z;
    for (const id of GARMENT_POSES.pleated) {
      const frames = framesOf(torsoAnglesById(id), figure);
      skin.setPose(frames);
      let radius = frames.stool > STOOL.round ? Math.abs(STOOL.z - FLOOR.z) + STOOL.radius : 0;
      // 按站立时的位置分区，弯腿后仍跟踪同一组顶点。只量关节中心会漏掉皮肤悬空。
      const feet = [Infinity, Infinity], knees = [Infinity, Infinity];
      const heels = [Infinity, Infinity], forefeet = [Infinity, Infinity], inner = [Infinity, Infinity];
      for (let v = 0; v < points.count; v++) {
        const x = points.getX(v), y = points.getY(v);
        const region = y < 0.18 ? feet : Math.abs(y - kneeY) < 0.13 ? knees : null;
        if (!region) continue;
        skin.apply(v, x, y, points.getZ(v), false, out, 0);
        if (out[1] < FLOOR.height) radius = Math.max(radius, Math.hypot(out[0], out[2] - FLOOR.z));
        const side = x < 0 ? 0 : 1;
        region[side] = Math.min(region[side], out[1]);
        if (id === 'squat' && region === feet) {
          // 单看最低点无法区分双脚平踩和踮脚，分别量踝后与前掌。
          const z = points.getZ(v) - ankleZ;
          if (z < 0) heels[side] = Math.min(heels[side], out[1]);
          if (z > 0.08) {
            forefeet[side] = Math.min(forefeet[side], out[1]);
            inner[side] = Math.min(inner[side], Math.sign(x) * out[0]);
          }
        }
      }
      if (id === 'squat') {
        feet.push(...heels, ...forefeet);
        expect(inner[0] + inner[1]).toBeGreaterThan(0.003);
        expect(inner[0] + inner[1]).toBeLessThan(0.025);
      }
      if (id === 'wSit' || id === 'seiza') feet.push(...knees);
      expect(radius, id).toBeLessThan(FLOOR.radius - FLOOR.round);
      for (const height of feet) expect(Math.abs(height), id).toBeLessThan(0.002);
    }
  });

  it('站姿下大腿前侧和小腿后侧的碰撞体贴合腿面，不在两段交接处顶出裤管', async () => {
    const { positions: points, body } = await standingLegs();
    const [hip, knee, ankle] = (['hip', 'knee', 'ankle'] as const).map((name) => body.pose.p[torsoJoint(limbName(name, 'right'))]);
    for (const [upper, lower, direction] of [[hip, knee, 1], [knee, ankle, -1]] as const) {
      // 只取腿段中部朝向裤线的皮肤。膝窝、脚踝的间隙另由弯腿动作决定。
      const gaps: number[] = [];
      for (let i = 0; i < points.count; i++) {
        const x = points.getX(i), y = points.getY(i), z = points.getZ(i);
        const t = (upper.y - y) / (upper.y - lower.y);
        if (t < 0.35 || t > 0.65 || Math.abs(x - MathUtils.lerp(upper.x, lower.x, t)) > 0.02) continue;
        if (direction * (z - MathUtils.lerp(upper.z, lower.z, t)) > 0) gaps.push(-body.distance(x, y, z));
      }
      expect(gaps.length).toBeGreaterThan(0);
      expect(Math.max(...gaps)).toBeLessThan(0.008);
    }
  });

  it('站姿两脚不内八、中间留出空隙且落地，迎风贴身时前腰到裆底的网格也不会顶出西裤', async () => {
    const { positions, body } = await standingLegs();
    const { waist, fabric } = specOf('trousers') as BottomSpec;
    const hip = body.pose.p[torsoJoint(limbName('hip', 'left'))];
    const soles = [Infinity, Infinity], inner = [Infinity, Infinity];
    let outside = -Infinity;
    for (let v = 0; v < positions.count; v++) {
      const p = new Vector3().fromBufferAttribute(positions, v);
      const foot = p.x < 0 ? 0 : 1;
      if (p.y < 0.08 && p.z > 0.1) inner[foot] = Math.min(inner[foot], Math.abs(p.x));
      soles[foot] = Math.min(soles[foot], p.y);
      if (Math.abs(p.x) < hip.x && p.z > 0 && p.y > hip.y - hip.x && p.y < waist.top) {
        outside = Math.max(outside, body.distance(p.x, p.y, p.z));
      }
    }
    // 前掌挨到一起就是内八，看着站不稳；分得太开则是外八
    expect(inner[0] + inner[1]).toBeGreaterThan(0.035);
    expect(inner[0] + inner[1]).toBeLessThan(0.055);
    for (const y of soles) expect(y).toBeCloseTo(0, 3);
    expect(outside).toBeLessThan(fabric.thickness);
  });

  it('两个姿势之间的过渡姿态里骨头不变长短，手臂不会脱节', () => {
    const from = framesOf(torsoAnglesById('akimbo')), to = framesOf(torsoAnglesById('raise'));
    const bones = ({ p }: TorsoFrames) => TORSO_PARENT.flatMap((parent, j) => (parent < 0 ? [] : [p[j].distanceTo(p[parent])]));
    const between = bones(interpolateFrames(from, to, 0.5, createFrames(BODY)));
    bones(from).forEach((length, i) => expect(between[i]).toBeCloseTo(length, 6));
  });

  it('同一组角度在左右两臂是镜像对称的动作，正方向与解剖含义一致', () => {
    const angles = restTorsoAngles();
    TORSO_DOFS.forEach((d, i) => {
      if (TORSO_JOINTS[d.joint].includes('-')) angles[i] = 0.3 * TORSO_UPPER[i] + 0.2 * TORSO_LOWER[i];
    });
    const { p } = framesOf(angles);
    for (const joint of ['elbow', 'wrist'] as const) {
      const right = p[torsoJoint(limbName(joint, 'right'))];
      const left = p[torsoJoint(limbName(joint, 'left'))];
      expect(left.distanceTo(new Vector3(-right.x, right.y, right.z)), joint).toBeLessThan(1e-9);
    }
    // 前抬：肘朝前（+Z）；侧抬：肘朝外（人的右侧为 −X）；肘弯曲：腕朝前
    const moved = (joint: string, key: string, child: string) => {
      const bent = restTorsoAngles();
      bent[TORSO_DOFS.find((d) => d.joint === torsoJoint(joint) && d.key === key)!.index] = 0.5;
      return framesOf(bent).p[torsoJoint(child)].clone().sub(framesOf(restTorsoAngles()).p[torsoJoint(child)]);
    };
    expect(moved('shoulder-right', 'forward', 'elbow-right').z).toBeGreaterThan(0.05);
    expect(moved('shoulder-right', 'sideways', 'elbow-right').x).toBeLessThan(-0.05);
    expect(moved('elbow-right', 'flexion', 'wrist-right').z).toBeGreaterThan(0.05);
  });
});
