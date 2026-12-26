// 人台的距离场，与 torso/bodyShape.ts 的 BodyShape.distance 相同，数据由 BodyField.ts 写入。

struct Primitive {
  /** 圆锥台：两个端点与半径；椭球：中心、三轴半径 */
  a: vec4f,
  b: vec4f,
  /** 平切：法线，w 为平面沿法线的位置 */
  cut: vec4f,
  /** 包围球 */
  ball: vec4f,
  blend: f32,
  joint: u32,
  cone: u32,
  /** 这一帧里它上面的点最多移动多远（米） */
  moved: f32,
}
struct Press { one: u32, other: u32, joined: u32 }
struct Crevice { proximal: u32, distal: u32, length: f32 }
/** 一条缝在某一姿态下的位置：w 为单侧宽度 */
struct Slot { at: vec4f, across: vec4f, into: vec4f }
struct Pose {
  /** 当前姿态到静止姿态的刚体变换，每个关节三行 */
  joints: array<array<vec4f, 3>, JOINTS>,
  slots: array<Slot, 2>,
}
struct Body {
  count: u32,
  /** 小腿和脚 */
  shins: u32,
  crevice: f32,
  /** 抓取时为手的动作预留的行程（米） */
  grip: f32,
  presses: array<Press, 2>,
  crevices: array<Crevice, 2>,
  primitives: array<Primitive, 31>,
  /** 帧初、帧末的姿态 */
  poses: array<Pose, 2>,
}
@group(0) @binding(7) var<storage, read> body: Body;

/** 筛选附近基本形的范围（米）：两侧的面相距这么远时，缝不影响离得近的一侧 */
const REACH = 0.04;

/** 各基本形到当前点的距离，combine 从这里取 */
var<private> parts: array<f32, 31>;

fn shapeDistance(k: u32, p: vec3f) -> f32 {
  let a = body.primitives[k].a;
  let b = body.primitives[k].b;
  if (body.primitives[k].cone == 1u) { return roundCone(p, a.xyz, b.xyz, a.w, b.w); }
  let q = (p - a.xyz) / b.xyz;
  let k0 = length(q);
  let k1 = length(q / b.xyz);
  if (k1 == 0.0) { return -min(b.x, min(b.y, b.z)); }
  let d = k0 * (k0 - 1.0) / k1;
  if (d <= 0.0) { return d; }
  return max(d, length(max(abs(p - a.xyz) - b.xyz, vec3f(0.0))));
}

fn roundCone(p: vec3f, a: vec3f, b: vec3f, r1: f32, r2: f32) -> f32 {
  let ba = b - a;
  let l2 = dot(ba, ba);
  let rr = r1 - r2;
  let a2 = l2 - rr * rr;
  let pa = p - a;
  let y = dot(pa, ba);
  let z = y - l2;
  let q = pa * l2 - ba * y;
  let x2 = dot(q, q);
  let y2 = y * y * l2;
  let z2 = z * z * l2;
  let k = sign(rr) * rr * rr * x2;
  if (sign(z) * a2 * z2 > k) { return sqrt(x2 + z2) / l2 - r2; }
  if (sign(y) * a2 * y2 < k) { return sqrt(x2 + y2) / l2 - r1; }
  return (sqrt(x2 * a2 / l2) + y * rr) / l2 - r1;
}

fn toRest(pose: u32, joint: u32, p: vec3f) -> vec3f {
  let at = vec4f(p, 1.0);
  return vec3f(dot(body.poses[pose].joints[joint][0], at), dot(body.poses[pose].joints[joint][1], at), dot(body.poses[pose].joints[joint][2], at));
}

/** 固定在骨骼上的点从姿态 before 带到姿态 after */
fn carry(p: vec3f, joint: u32, before: u32, after: u32) -> vec3f {
  let rest = toRest(before, joint, p);
  let x = body.poses[after].joints[joint][0];
  let y = body.poses[after].joints[joint][1];
  let z = body.poses[after].joints[joint][2];
  return x.xyz * (rest.x - x.w) + y.xyz * (rest.y - y.w) + z.xyz * (rest.z - z.w);
}

fn primitiveDistance(pose: u32, k: u32, p: vec3f) -> f32 {
  let rest = toRest(pose, body.primitives[k].joint, p);
  let cut = body.primitives[k].cut;
  return max(shapeDistance(k, rest), dot(rest, cut.xyz) - cut.w);
}

/** 离 p 不超过 reach 的基本形（位掩码），距离记在 parts 里 */
fn nearby(pose: u32, p: vec3f, reach: f32) -> u32 {
  var mask = 0u;
  for (var k = 0u; k < body.count; k++) {
    let ball = body.primitives[k].ball;
    let far = reach + body.primitives[k].blend;
    if (distance(toRest(pose, body.primitives[k].joint, p), ball.xyz) > ball.w + far) { continue; }
    parts[k] = primitiveDistance(pose, k, p);
    if (parts[k] <= far) { mask |= 1u << k; }
  }
  return mask;
}

/** 掩码中最近的基本形 */
fn closestPart(mask: u32) -> u32 {
  var best = firstTrailingBit(mask);
  for (var bits = mask; bits != 0u; bits &= bits - 1u) {
    let k = firstTrailingBit(bits);
    if (parts[k] < parts[best]) { best = k; }
  }
  return best;
}

fn nearest(mask: u32) -> f32 {
  var d = 1e9;
  for (var bits = mask; bits != 0u; bits &= bits - 1u) { d = min(d, parts[firstTrailingBit(bits)]); }
  return d;
}

fn unionOf(mask: u32) -> f32 {
  if (mask == 0u) { return 1e9; }
  var d = parts[firstTrailingBit(mask)];
  for (var bits = mask & (mask - 1u); bits != 0u; bits &= bits - 1u) {
    let k = firstTrailingBit(bits);
    let blend = body.primitives[k].blend;
    let h = max(blend - abs(d - parts[k]), 0.0) / blend;
    d = min(d, parts[k]) - h * h * blend * 0.25;
  }
  return d;
}

fn combine(pose: u32, p: vec3f, mask: u32) -> f32 {
  var d = unionOf(mask);
  if (params.floor == 0.0) { d = max(d, 2.0 * body.crevice - p.y); }
  for (var i = 0u; i < 2u; i++) {
    let press = body.presses[i];
    if ((mask & press.one) == 0u || (mask & press.other) == 0u) { continue; }
    let apart = abs(nearest(mask & press.one) - nearest(mask & press.other)) / 2.0;
    d = max(d, min(body.crevice - apart, nearest(mask & press.joined)));
  }
  for (var i = 0u; i < 2u; i++) {
    let crevice = body.crevices[i];
    let slot = body.poses[pose].slots[i];
    let width = slot.at.w;
    if (width == 0.0 || (mask & crevice.proximal) == 0u || (mask & crevice.distal) == 0u) { continue; }
    let offset = p - slot.at.xyz;
    let into = dot(offset, slot.into.xyz);
    if (into <= 0.0) { continue; }
    let straight = max(d, min(width, into) - abs(dot(offset, slot.across.xyz)));
    let blend = select(0.0, smoothstep(0.5, 0.85, into / crevice.length), body.shins != 0u);
    if (blend > 0.0) {
      let thigh = unionOf(mask & ~body.shins);
      let shin = unionOf(mask & body.shins);
      let side = min(thigh, shin);
      d = mix(straight, max(d, max(side, width + (side - max(thigh, shin)) / 2.0)), blend);
    } else { d = straight; }
  }
  return d;
}

fn bodyDistance(pose: u32, p: vec3f, mask: u32) -> f32 {
  for (var bits = mask; bits != 0u; bits &= bits - 1u) {
    let k = firstTrailingBit(bits);
    parts[k] = primitiveDistance(pose, k, p);
  }
  return combine(pose, p, mask);
}

/** 四面体差分求外法线。步长取单精度下舍入误差与曲率误差都小的 1 毫米 */
fn bodyNormal(pose: u32, p: vec3f, mask: u32) -> vec3f {
  let e = vec2f(1.0, -1.0) * 1e-3;
  return normalize(e.xyy * bodyDistance(pose, p + e.xyy, mask) + e.yyx * bodyDistance(pose, p + e.yyx, mask)
    + e.yxy * bodyDistance(pose, p + e.yxy, mask) + e.xxx * bodyDistance(pose, p + e.xxx, mask));
}
