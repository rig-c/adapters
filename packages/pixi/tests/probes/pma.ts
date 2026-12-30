import { CanvasRenderer, type ModelAssets, type PosedFrame } from '@rig-c/play';
import { Container } from 'pixi.js';
import { PixiRenderer } from '../../src/index.ts';
import { getAssets, getPixiGl, poseAt } from './context.ts';
import { computeFrameBounds, compositeOnBackdrop } from './frames.ts';

// --- Lossless PNG encoder for building premultiplied (`pma: true`) twin pages ---

const PNG_CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function pngCrc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = PNG_CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngAdler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, pngCrc32(out.subarray(4, 8 + data.length)));
  return out;
}

function encodePng(pixels: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const stride = 1 + width * 4;
  const raw = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    raw.set(pixels.subarray(y * width * 4, (y + 1) * width * 4), y * stride + 1);
  }
  const blocks = Math.max(1, Math.ceil(raw.length / 65535));
  const zlib = new Uint8Array(2 + blocks * 5 + raw.length + 4);
  zlib[0] = 0x78;
  zlib[1] = 0x01;
  let at = 2;
  for (let block = 0; block < blocks; block++) {
    const start = block * 65535;
    const length = Math.min(65535, raw.length - start);
    zlib[at++] = block === blocks - 1 ? 1 : 0;
    zlib[at++] = length & 0xff;
    zlib[at++] = (length >> 8) & 0xff;
    zlib[at++] = ~length & 0xff;
    zlib[at++] = (~length >> 8) & 0xff;
    zlib.set(raw.subarray(start, start + length), at);
    at += length;
  }
  new DataView(zlib.buffer).setUint32(at, pngAdler32(raw));
  const ihdr = new Uint8Array(13);
  const header = new DataView(ihdr.buffer);
  header.setUint32(0, width);
  header.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  const png = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    png.set(part, offset);
    offset += part.length;
  }
  return png;
}

async function makePremultipliedTwinImage(page: HTMLImageElement): Promise<{
  image: HTMLImageElement;
  url: string;
}> {
  const width = page.naturalWidth || page.width;
  const height = page.naturalHeight || page.height;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2d context unavailable');
  ctx.drawImage(page, 0, 0);
  const src = ctx.getImageData(0, 0, width, height).data;
  const out = new Uint8ClampedArray(src.length);
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3];
    out[i] = Math.round((src[i] * a) / 255);
    out[i + 1] = Math.round((src[i + 1] * a) / 255);
    out[i + 2] = Math.round((src[i + 2] * a) / 255);
    out[i + 3] = a;
  }
  const pngBytes = encodePng(out, width, height);
  const url = URL.createObjectURL(new Blob([pngBytes.buffer as ArrayBuffer], { type: 'image/png' }));
  const img = new Image();
  img.src = url;
  await img.decode();
  return { image: img, url };
}

const cachedPmaPages = new Map<string, Promise<Map<string, HTMLImageElement>>>();

export function getPmaTwinPages(rigName: string, assets: ModelAssets): Promise<Map<string, HTMLImageElement>> {
  let promise = cachedPmaPages.get(rigName);
  if (!promise) {
    promise = (async () => {
      const map = new Map<string, HTMLImageElement>();
      for (const [name, img] of assets.pageImages.entries()) {
        const twin = await makePremultipliedTwinImage(img);
        map.set(name, twin.image);
      }
      return map;
    })();
    cachedPmaPages.set(rigName, promise);
  }
  return promise;
}

export interface PmaProbeOptions {
  rigName: string;
  animation?: string;
  time: number;
  pma: boolean;
  /** When true, passes `pma: false` on slots while feeding the premultiplied twin images (the double-premultiply mutant). */
  mutantIgnorePmaFlag?: boolean;
}

export interface PmaProbeResult {
  rigName: string;
  animation: string;
  time: number;
  pma: boolean;
  alphaModes: Record<string, string>;
  additiveSlots: string[];
  canvasPngBase64: string;
  pixiPngBase64: string;
}

export async function pmaProbe(options: PmaProbeOptions): Promise<PmaProbeResult> {
  const baseAssets = await getAssets(options.rigName);
  const pmaPages = options.pma ? await getPmaTwinPages(options.rigName, baseAssets) : baseAssets.pageImages;
  const assets: ModelAssets = {
    ...baseAssets,
    pageImages: pmaPages,
  };

  const samples = [0, 0.5, 1.2].map((t) => poseAt(baseAssets, t, options.animation));
  const bounds = computeFrameBounds(samples.map((s) => s.frame));
  const { animation, frame: baseFrame } = poseAt(baseAssets, options.time, options.animation);

  const refFrame: PosedFrame = {
    order: baseFrame.order.map((slot) => ({ ...slot, pma: options.pma })),
  };
  const pixiFrame: PosedFrame = {
    order: baseFrame.order.map((slot) => ({
      ...slot,
      pma: options.mutantIgnorePmaFlag ? false : options.pma,
    })),
  };

  // 1. CanvasRenderer reference on the same page set (`pma` or `straight`).
  const refRoot = document.createElement('div');
  const canvasRenderer = new CanvasRenderer(refRoot, pmaPages);
  canvasRenderer.pixelRatio = 1;
  canvasRenderer.backend = 'webgl';
  canvasRenderer.viewport = {
    x: bounds.left,
    y: bounds.bottomWorld,
    width: bounds.width,
    height: bounds.height,
  };
  canvasRenderer.render(refFrame);
  const canvasPngBase64 = compositeOnBackdrop(canvasRenderer.canvas, bounds.width, bounds.height);
  canvasRenderer.dispose();

  // 2. PixiRenderer on `pixiFrame`.
  const gl = await getPixiGl(bounds.width, bounds.height);
  const stage = new Container();
  const pixiRoot = new Container();
  pixiRoot.position.set(-bounds.left, bounds.topWorld);
  stage.addChild(pixiRoot);

  const pixiRenderer = new PixiRenderer(pixiRoot, assets);
  pixiRenderer.render(pixiFrame);
  gl.render({ container: stage });

  const alphaModes: Record<string, string> = {};
  const additiveSlots: string[] = [];
  for (const slot of pixiFrame.order) {
    const src = pixiRenderer.getPageSource(slot.page);
    if (src) {
      alphaModes[slot.page] = src.alphaMode;
    }
    if (slot.blend === 'Additive') {
      additiveSlots.push(slot.slot);
    }
  }

  const pixiPngBase64 = compositeOnBackdrop(
    gl.canvas as HTMLCanvasElement,
    bounds.width,
    bounds.height,
  );

  pixiRenderer.dispose();
  stage.destroy({ children: true });

  return {
    rigName: options.rigName,
    animation,
    time: options.time,
    pma: options.pma,
    alphaModes,
    additiveSlots,
    canvasPngBase64,
    pixiPngBase64,
  };
}
