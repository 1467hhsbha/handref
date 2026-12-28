import { FramebufferTexture, ShaderMaterial, Vector2, type Object3D, type WebGLRenderer } from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

/** 透明时衣服的不透明度：看得清里面的身体，也还看得出褶子 */
const OPACITY = 0.7;

/**
 * 半透明的衣服：把穿着衣服的画面叠在只有人台的画面上。
 * 不用材质的透明度：衣服有许多层，逐层混合会把内层、背面一起透出来，三角形的先后也排不对；线稿和二分也没有透明一说。
 * 整幅画面叠加时只看得见最外一层布和它里面的身体，人台上也没有衣服的投影。
 */
export class SeeThroughPass {
  private readonly size = new Vector2();
  private dressed = new FramebufferTexture(1, 1);
  private readonly material = new ShaderMaterial({
    uniforms: { dressed: { value: this.dressed } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
    `,
    // 取自画布，已经是显示用的颜色，不再转换
    fragmentShader: /* glsl */ `
      uniform sampler2D dressed;
      varying vec2 vUv;
      void main() { gl_FragColor = vec4(texture2D(dressed, vUv).rgb, ${OPACITY}); }
    `,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  private readonly quad = new FullScreenQuad(this.material);

  /** draw 把场景画到画布上，clothes 为其中的衣服 */
  render(renderer: WebGLRenderer, clothes: Object3D, draw: () => void): void {
    draw();
    renderer.getDrawingBufferSize(this.size);
    this.resize(this.size.x, this.size.y);
    renderer.copyFramebufferToTexture(this.dressed);

    clothes.visible = false;
    draw();
    clothes.visible = true;

    renderer.autoClear = false;
    this.quad.render(renderer);
    renderer.autoClear = true;
  }

  private resize(width: number, height: number): void {
    const { image } = this.dressed;
    if (image.width === width && image.height === height) return;
    this.dressed.dispose();
    this.dressed = new FramebufferTexture(width, height);
    this.material.uniforms.dressed.value = this.dressed;
  }
}
