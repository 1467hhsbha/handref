import { Vector3 } from 'three';
import { BODY_NECK_CUT, fullFigure, type BodyData, type FittedShape, type LegData } from '../src/torso/figures';
import legs from '../src/torso/legs.json';
import { TORSO_PRESETS, torsoAnglesById } from '../src/torso/presets';
import { bakeBody, type BodyForm } from './bodyMesh';
import { cone, ellipsoid, fitShapes } from './fit';
import { geometryOf, reportFit, writeForm } from './formFile';

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);

/** 躯干与手臂的基本形的排法：中线四个，每侧七个；骨盆和腿用下半身人台的 */
const templates = ({ neck, shoulder, elbow, wrist }: BodyForm['rest']): FittedShape[] => {
  const from = (joint: Vector3, x: number, y: number, z: number) => v(x, y, z).add(joint);
  return [
    // 腰、肋骨、上胸
    ellipsoid('chest', true, 0.06, v(0, 1.12, 0), v(0.12, 0.1, 0.085)),
    ellipsoid('chest', true, 0.06, v(0, 1.25, 0.01), v(0.125, 0.15, 0.095)),
    ellipsoid('chest', true, 0.05, v(0, 1.345, 0.005), v(0.136, 0.075, 0.08)),
    cone('neck', true, 0.035, from(neck, 0, -0.04, 0), from(neck, 0, 0.09, 0.02), 0.052, 0.048, true),
    // 胸部、锁骨下到腋前、肩胛、斜方肌到肩峰
    ellipsoid('chest', false, 0.035, v(-0.072, 1.262, 0.09), v(0.06, 0.062, 0.05)),
    ellipsoid('chest', false, 0.04, v(-0.09, 1.355, 0.03), v(0.074, 0.06, 0.06)),
    ellipsoid('chest', false, 0.04, v(-0.08, 1.33, -0.045), v(0.074, 0.094, 0.045)),
    cone('chest', false, 0.05, from(neck, -0.026, -0.015, -0.01), from(shoulder, 0.02, -0.005, -0.01), 0.04, 0.036),
    // 三角肌、上臂、前臂
    ellipsoid('shoulder', false, 0.04, from(shoulder, -0.005, -0.03, -0.005), v(0.043, 0.058, 0.05)),
    cone('shoulder', false, 0.03, from(shoulder, 0, -0.03, 0), from(elbow, 0, 0.012, 0), 0.042, 0.035),
    cone('elbow', false, 0.025, from(elbow, 0, -0.018, 0), from(wrist, 0, 0.012, 0), 0.037, 0.026),
  ];
};

/** 与下半身人台重叠的部分由它的基本形包住，这个高度（米）以上才参与拟合 */
const FITTED_ABOVE = 1.03;

/**
 * 离线生成全身人台（npm run fit-forms）：public/models/body.glb 为从颈到脚一张连续的网格，
 * src/torso/body.json 为躯干、手臂的关节与基本形。腿的基本形取自 legs.json，要先生成它
 */
export async function generateBody(): Promise<void> {
  const poses = TORSO_PRESETS.upper.map(({ id }) => torsoAnglesById(id));
  const form = bakeBody();
  const { chest, neck, shoulder, elbow, wrist } = form.rest;
  const joints: BodyData['joints'] = { chest: [...chest], neck: [...neck], shoulder: [...shoulder], elbow: [...elbow], wrist: [...wrist] };
  const figureOf = (shapes: FittedShape[]) => fullFigure(legs as LegData, { joints, shapes }, legs.support);
  const at = new Vector3();
  const fits = (i: number) => {
    at.fromArray(form.positions, 3 * i);
    const forearm = Math.abs(at.x) > Math.abs(elbow.x) && at.y < elbow.y;
    return forearm ? at.y > wrist.y + 0.005 : at.y > FITTED_ABOVE && at.sub(BODY_NECK_CUT.point).dot(BODY_NECK_CUT.normal) < -0.005;
  };
  const { shapes, errors } = fitShapes(form, poses, templates(form.rest), figureOf, fits);
  reportFit('全身', errors(shapes));
  await writeForm('body', geometryOf(form, figureOf(shapes), poses, BODY_NECK_CUT), { joints, shapes });
}
