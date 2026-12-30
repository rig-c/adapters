import { CustomBlending, DoubleSide, GLSL3, LinearFilter, NoColorSpace, ShaderMaterial, Texture } from 'three';
import type { Prepared } from './prepare.ts';

type SharedPage = { texture: Texture; pma: boolean; holders: Set<object> };
const pages = new WeakMap<HTMLImageElement, SharedPage>();
const livePages = new Set<Texture>();
export const getLivePageTextureCount = () => livePages.size;
export const getPageRefCount = (image: HTMLImageElement) => pages.get(image)?.holders.size ?? 0;
export const getSharedPageTexture = (image: HTMLImageElement) => pages.get(image)?.texture;

export const pagePma = (image: HTMLImageElement) => pages.get(image)?.pma;

const VERTEX = `
out vec2 vUV;
out vec2 vPosition;
void main() {
  vUV = uv;
  vPosition = position.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const FRAGMENT = `
precision highp float;
uniform sampler2D page;
uniform sampler2D polygon;
uniform int points;
uniform bool inverse;
uniform vec4 light;
uniform vec3 dark;
in vec2 vUV;
in vec2 vPosition;
out vec4 outColor;
void main() {
  if (points > 0) {
    bool inside = false;
    vec2 b = texelFetch(polygon, ivec2(points - 1, 0), 0).xy;
    for (int i = 0; i < points; i++) {
      vec2 a = texelFetch(polygon, ivec2(i, 0), 0).xy;
      if ((a.y > vPosition.y) != (b.y > vPosition.y)) {
        float x = (b.x - a.x) * (vPosition.y - a.y) / (b.y - a.y) + a.x;
        if (vPosition.x < x) inside = !inside;
      }
      b = a;
    }
    if (inverse ? inside : !inside) discard;
  }
  vec4 t = texture(page, vUV);
  outColor = vec4((t.rgb * light.rgb + (t.a - t.rgb) * dark) * light.a, t.a * light.a);
}`;

export function retainMaterial(item: Prepared, owner: object): ShaderMaterial {
  let page = pages.get(item.image);
  if (!page) {
    const texture = new Texture(item.image);
    texture.flipY = false; texture.premultiplyAlpha = !item.slot.pma;
    texture.generateMipmaps = false; texture.minFilter = texture.magFilter = LinearFilter;
    texture.colorSpace = NoColorSpace; texture.needsUpdate = true;
    page = { texture, pma: item.slot.pma, holders: new Set() }; pages.set(item.image, page); livePages.add(texture);
  }
  page.holders.add(owner);
  return new ShaderMaterial({
    glslVersion: GLSL3, vertexShader: VERTEX, fragmentShader: FRAGMENT,
    uniforms: { page: { value: page.texture }, polygon: { value: page.texture }, points: { value: 0 }, inverse: { value: false }, light: { value: [1, 1, 1, 1] }, dark: { value: [0, 0, 0] } },
    transparent: true, depthWrite: false, depthTest: true, side: DoubleSide, forceSinglePass: true, toneMapped: false, blending: CustomBlending,
  });
}

export function releasePage(image: HTMLImageElement, owner: object): void {
  const page = pages.get(image); if (!page) return;
  page.holders.delete(owner);
  if (page.holders.size === 0) { page.texture.dispose(); livePages.delete(page.texture); pages.delete(image); }
}
