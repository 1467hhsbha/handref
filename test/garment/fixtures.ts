import { SHIRT_FITS, TOP_KINDS, garmentSpec, type GarmentKind, type GarmentSpec, type TopKind, type TopSpec } from '../../src/garment/garments';
import { buildGarment, type GarmentMesh } from '../../src/garment/pattern';
import { bindForm } from '../../src/torso/dressForm';
import { FIGURES, UPPER_FIGURES, type Figure } from '../../src/torso/figures';
import { createTorsoPose, torsoPoseFromAngles } from '../../src/torso/joints';
import type { Support } from '../../src/torso/stool';
import { createFrames, torsoForwardKinematics, type TorsoFrames } from '../../src/torso/skeleton';
import { loadTestForm } from '../assets';

/** 不特别说明时用的人台 */
export const BODY = FIGURES.upper.female;

/** 用领座固定、有袖窿的西式上装。平裁的衣服结构不同，另外检查 */
export type TailoredKind = Exclude<TopKind, 'yukata' | 'daxiushan'>;
export const TAILORED = TOP_KINDS.filter((kind): kind is TailoredKind => kind !== 'yukata' && kind !== 'daxiushan');
export const shirts = UPPER_FIGURES.flatMap((figure) => SHIRT_FITS.map((fit) => [figure, fit] as const));

export const framesOf = (angles: ArrayLike<number>, figure = BODY, seat: Support = true): TorsoFrames =>
  torsoForwardKinematics(torsoPoseFromAngles(angles, createTorsoPose()), createFrames(figure), seat);

/** 蒙皮人台的显示网格 */
export async function formSkin(figure: Figure) {
  const form = await loadTestForm(figure.mesh!);
  return { points: form.getAttribute('position'), skin: bindForm(form, figure) };
}

/** 各件衣服（衬衫为标准版型） */
export const specOf = (kind: GarmentKind) => garmentSpec(kind, 'regular', 'female');
export const topSpec = (kind: TailoredKind): TopSpec => garmentSpec(kind, 'regular', 'female');
const meshes = new Map<GarmentSpec, GarmentMesh>();

export const meshOf = (kind: GarmentKind): GarmentMesh => {
  const spec = specOf(kind);
  if (!meshes.has(spec)) meshes.set(spec, buildGarment(spec));
  return meshes.get(spec)!;
};
