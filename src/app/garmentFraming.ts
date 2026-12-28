import { Plane, Vector3 } from 'three';
import { scenePoint } from '../garment/DressedForm';
import type { GarmentSpec } from '../garment/garments';
import { limbJoints } from '../torso/bodyShape';
import { PELVIS, SIDES, torsoJoint, type TorsoFrames } from '../torso/skeleton';

/**
 * 只包住当前人台的实体。各类衣服共用全身骨架，不能直接用所有关节定取景范围。
 * 取景只跟随姿势和版型，不随布料每一帧的褶皱抖动。
 */
export function garmentPoints({ figure, p, q }: TorsoFrames, spec: GarmentSpec): Vector3[] {
  const points: Vector3[] = [];
  const corners = (center: Vector3, radius: Vector3, visit: (point: Vector3) => void) => {
    for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
      visit(new Vector3(x, y, z).multiply(radius).add(center));
    }
  };
  const plane = new Plane();
  let hipWidth = 0;
  for (const { joint, shape, cut } of figure.primitives) {
    if (cut) plane.setFromNormalAndCoplanarPoint(cut.normal, cut.point);
    // 椭球的包围盒，或圆锥台两端球的包围盒。先应用人台的颈、腰、胯切面，再随骨骼转动。
    const place = (point: Vector3) => {
      if (cut && plane.distanceToPoint(point) > 0) plane.projectPoint(point, point);
      point.sub(figure.rest[joint]).applyQuaternion(q[joint]).add(p[joint]);
      if (joint === PELVIS) hipWidth = Math.max(hipWidth, Math.abs(point.x - p[joint].x));
      points.push(point);
    };
    if (shape.kind === 'ellipsoid') corners(shape.c, shape.r, place);
    else {
      corners(shape.a, new Vector3().setScalar(shape.r1), place);
      corners(shape.b, new Vector3().setScalar(shape.r2), place);
    }
  }
  if (spec.style === 'robe') {
    // 袖兜从小臂垂下，羽根在背后伸出腰外。两者都大过人台的轮廓
    const { sleeve: { drop }, waist: { half: [width, depth], z }, obi, hem } = spec;
    for (const x of [-width, width]) for (const y of [obi.top, hem.height]) for (const back of [depth, obi.bow.width]) {
      points.push(new Vector3(x, y, z - back), new Vector3(x, y, z + depth));
    }
    for (const side of SIDES) {
      const [shoulder, elbow, wrist] = limbJoints(figure, side);
      // 手臂越平，袖子垂得越长；手臂竖直时袖子顺着手臂，不再往下伸
      const level = (from: number, to: number) => Math.hypot(p[to].x - p[from].x, p[to].z - p[from].z) / p[to].distanceTo(p[from]);
      const forearm = level(elbow, wrist);
      for (const [joint, share] of [[elbow, Math.max(forearm, level(shoulder, elbow))], [wrist, forearm]]) {
        points.push(p[joint].clone().setY(p[joint].y - drop * share));
      }
    }
  } else if (spec.style === 'openRobe') {
    const { length, side, sleeve } = spec;
    const [neck, chest] = [figure.rest[torsoJoint('neck')], figure.rest[torsoJoint('chest')]];
    // 后片比人高还长，多出来的一段拖在身后的地上
    const trail = Math.max(length.back - neck.y, 0);
    for (const x of [-side.hem, side.hem]) {
      points.push(new Vector3(x, neck.y - length.front, chest.z + side.waist / 2), new Vector3(x, Math.max(neck.y - length.back, 0), chest.z - side.waist / 2 - trail));
    }
    for (const hand of SIDES) {
      // 袖口越过手腕后软垂下来：水平方向伸出多出的一截，竖直方向垂下一个袖口的深度，四周留出敞开的宽度
      const [shoulder, elbow, wrist] = limbJoints(figure, hand);
      const arm = Math.abs(figure.rest[shoulder].x) + figure.rest[shoulder].distanceTo(figure.rest[elbow]) + figure.rest[elbow].distanceTo(figure.rest[wrist]);
      const beyond = p[wrist].clone().sub(p[elbow]).normalize().setY(0).multiplyScalar(sleeve.span - arm);
      corners(p[wrist].clone().add(beyond).setY(p[wrist].y - sleeve.opening / 2), new Vector3(sleeve.opening / 4, sleeve.opening / 2, sleeve.opening / 4), (point) => points.push(point));
    }
  } else if (spec.category === 'upper') {
    // 大衣下摆会低于人台，宽袖也可能超过手臂轮廓。
    const [width, depth] = spec.drape.hem;
    for (const x of [-width, width]) for (const z of [-depth, depth]) points.push(new Vector3(x, spec.hem, z));
    const { sleeve } = spec;
    if (sleeve) for (const side of SIDES) {
      const [shoulder, elbow, wrist] = limbJoints(figure, side);
      const { reach: { arm, beyond }, end } = sleeve;
      const [from, to] = arm > 1 ? [p[elbow], p[wrist]] : [p[shoulder], p[elbow]];
      const opening = from.clone().lerp(to, arm > 1 ? arm - 1 : arm).addScaledVector(to.clone().sub(from).normalize(), beyond);
      corners(opening, new Vector3().setScalar(end), (point) => points.push(point));
    }
  } else if (spec.style !== 'trousers') {
    // 坐、蹲、跪时，超过腰头到地面距离的裙长会向外铺开。用落地的一圈预留裙摆空间。
    const drop = spec.waist.top - spec.waist.width + p[PELVIS].y - figure.rest[PELVIS].y;
    if (spec.length > drop) {
      const radius = hipWidth + spec.length - drop;
      const samples = 24;
      for (let i = 0; i < samples; i++) {
        const angle = (i / samples) * 2 * Math.PI;
        points.push(new Vector3(radius * Math.cos(angle), 0, radius * Math.sin(angle)));
      }
    }
  }
  return points.map((point) => scenePoint(figure, point, point));
}
