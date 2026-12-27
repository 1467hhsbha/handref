import { writeFileSync } from 'node:fs';
import { BufferAttribute, BufferGeometry, Mesh, Scene, Vector3 } from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import type { Cut } from '../src/math/clip';
import { BodyShape } from '../src/torso/bodyShape';
import type { Figure } from '../src/torso/figures';
import { createTorsoPose, torsoPoseFromAngles, type TorsoAngles } from '../src/torso/joints';
import { INFLUENCES, LinearBlendSkin } from '../src/torso/skinning';
import { baseName, createFrames, restFrames, torsoForwardKinematics } from '../src/torso/skeleton';
import type { SkinnedMeshData } from './human';

/** 显示的网格比拟合的表面往里收这么多（米）：基本形贴不紧的地方也不会穿出衣服。脚和手露在外面，不收：手的基本形改为往外包这么多（body.ts） */
export const INSET = 0.003;
/** 内收量重新量几遍：两腿之间这样的凹处，沿法线收进去的比露出来的少，一遍收不到位 */
const INSET_ROUNDS = 4;
/** 数据文件中各数的小数位（0.1 毫米） */
const DIGITS = 4;

/** 把一个人台写成 public/models/{name}.glb（显示的网格，dressForm.ts）与 src/torso/{name}.json（关节与基本形，figures.ts） */
export async function writeForm(name: string, geometry: BufferGeometry, data: object): Promise<void> {
  const round = (_: string, value: unknown) => (typeof value === 'number' ? Number(value.toFixed(DIGITS)) : value);
  writeFileSync(new URL(`../src/torso/${name}.json`, import.meta.url), `${JSON.stringify(data, round)}\n`);
  const scene = new Scene().add(Object.assign(new Mesh(geometry), { name }));
  // GLTFExporter 用浏览器的 FileReader 读出 Blob，Node 没有
  Object.assign(globalThis, { FileReader: BlobReader });
  const glb = (await new GLTFExporter().parseAsync(scene, { binary: true })) as ArrayBuffer;
  writeFileSync(new URL(`../public/models/${name}.glb`, import.meta.url), new Uint8Array(glb));
}

/** 网格离基本形的距离（由小到大，米）的几个分位 */
export const reportFit = (name: string, errors: number[]) =>
  console.log(`${name}的网格离基本形（毫米）1%、50%、99%：`, ...[0.01, 0.5, 0.99].map((q) => (errors[Math.floor(q * errors.length)] * 1000).toFixed(1)));

class BlobReader {
  result: ArrayBuffer | null = null;
  onloadend: () => void = () => {};
  async readAsArrayBuffer(blob: Blob): Promise<void> {
    this.result = await blob.arrayBuffer();
    this.onloadend();
  }
}

/**
 * 量出所有预设里实际蒙皮后的外露量。固定内收量覆盖不了大腿根等局部曲面，
 * 只在有需要的顶点沿静姿法线进一步内收，直到离表面不少于 INSET，保留手、脚与人台上沿（top）。
 */
export function geometryOf({ positions, normals, index, joints, weights }: SkinnedMeshData, figure: Figure, poses: TorsoAngles[], top: Cut): BufferGeometry {
  const skin = new LinearBlendSkin(restFrames(figure), joints, weights);
  const body = new BodyShape(figure);
  const depth = new Float32Array(positions.length / 3).fill(INSET);
  const point = new Float32Array(3), rest = new Vector3();
  for (let round = 0; round < INSET_ROUNDS; round++) {
    const from = depth.slice();
    for (const angles of poses) {
      const frames = torsoForwardKinematics(torsoPoseFromAngles(angles, createTorsoPose()), createFrames(figure));
      skin.setPose(frames);
      body.setPose(frames);
      for (let v = 0; v < depth.length; v++) {
        const o = v * 3;
        if (rest.fromArray(positions, o).sub(top.point).dot(top.normal) >= -INSET) continue;
        const [x, y, z] = [0, 1, 2].map((k) => positions[o + k] - normals[o + k] * from[v]);
        skin.apply(v, x, y, z, false, point, 0);
        depth[v] = Math.max(depth[v], from[v] + body.distance(point[0], point[1], point[2]) + INSET);
      }
    }
  }
  const inset = positions.map((x, k) => {
    const v = Math.floor(k / 3);
    let bare = 0;
    for (let n = v * INFLUENCES; n < (v + 1) * INFLUENCES; n++) if (['ankle', 'wrist'].includes(baseName(joints[n]))) bare += weights[n];
    return x - normals[k] * depth[v] * (1 - bare);
  });
  // 法线由网页加载时重新计算，不存。
  const geometry = new BufferGeometry();
  geometry.setIndex(new BufferAttribute(Uint16Array.from(index), 1));
  geometry.setAttribute('position', new BufferAttribute(inset, 3));
  geometry.setAttribute('skinIndex', new BufferAttribute(Uint8Array.from(joints), INFLUENCES));
  geometry.setAttribute('skinWeight', new BufferAttribute(packWeights(weights), INFLUENCES, true));
  return geometry;
}

function packWeights(weights: Float32Array): Uint8Array<ArrayBuffer> {
  // 量化后每点的四个权重仍须恰好合为 255，否则骨骼平移时会多出几毫米的误差。
  const packed = Uint8Array.from(weights, (w) => Math.round(w * 255));
  for (let i = 0; i < packed.length; i += INFLUENCES) {
    let sum = 0, largest = i;
    for (let j = i; j < i + INFLUENCES; j++) {
      sum += packed[j];
      if (packed[j] > packed[largest]) largest = j;
    }
    packed[largest] += 255 - sum;
  }
  return packed;
}
