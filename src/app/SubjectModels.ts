import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { downloadFiles, publicFile } from '../core/download';
import { buildHandAsset, type HandAsset } from '../hand/HandAsset';
import { buildSkinnedForm, type SkinnedForm } from '../torso/dressForm';
import type { FormName } from '../torso/figures';

/** 画面要用的模型文件（public/models/ 下的文件名）：手，或蒙皮的人台 */
export type ModelName = 'hand-right' | FormName;

/** 只保留已解析成功的模型，切换时取消尚未完成的下载。上半身人台由参数生成，不用下载。 */
export class SubjectModels {
  private handAsset?: HandAsset;
  private readonly forms = new Map<FormName, SkinnedForm>();
  private request?: AbortController;

  get hand(): HandAsset {
    if (!this.handAsset) throw new Error('Hand model is not ready');
    return this.handAsset;
  }

  form(name: FormName): SkinnedForm {
    const form = this.forms.get(name);
    if (!form) throw new Error(`Model ${name} is not ready`);
    return form;
  }

  /** 准备好画面要用的模型，null 为不需要。只有最新的一次选择可以切换画面或报告错误。 */
  async prepare(name: ModelName | null): Promise<boolean> {
    this.request?.abort();
    this.request = undefined;
    if (!name || (name === 'hand-right' ? this.handAsset : this.forms.has(name))) return true;
    const request = new AbortController();
    this.request = request;
    try {
      const [bytes] = await downloadFiles([publicFile(`models/${name}.glb`)], undefined, request.signal);
      const { scene } = await new GLTFLoader().parseAsync(bytes.buffer, '');
      if (request.signal.aborted) return false;
      if (name === 'hand-right') this.handAsset = buildHandAsset(scene);
      else this.forms.set(name, buildSkinnedForm(scene, name));
      return true;
    } catch (error) {
      if (request.signal.aborted) return false;
      throw error;
    } finally {
      if (this.request === request) this.request = undefined;
    }
  }
}
