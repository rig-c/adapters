import { WebGLRenderer } from 'pixi.js';
import type { GpuInfo } from './bench-types.ts';
import { CANVAS_WIDTH, CANVAS_HEIGHT } from './placement.ts';

interface GlCallCounters {
  drawCalls: number;
  triangles: number;
  reset(): void;
}

let sharedRenderer: WebGLRenderer | null = null;
let sharedCounters: GlCallCounters | null = null;

function instrumentGl(gl: WebGLRenderingContext | WebGL2RenderingContext): GlCallCounters {
  let drawCalls = 0;
  let triangles = 0;

  const origDrawElements = gl.drawElements.bind(gl);
  const origDrawArrays = gl.drawArrays.bind(gl);

  gl.drawElements = (mode: GLenum, count: GLsizei, type: GLenum, offset: GLintptr): void => {
    drawCalls += 1;
    if (mode === gl.TRIANGLES) {
      triangles += Math.floor(count / 3);
    } else if (mode === gl.TRIANGLE_STRIP || mode === gl.TRIANGLE_FAN) {
      triangles += Math.max(0, count - 2);
    }
    origDrawElements(mode, count, type, offset);
  };

  gl.drawArrays = (mode: GLenum, first: GLint, count: GLsizei): void => {
    drawCalls += 1;
    if (mode === gl.TRIANGLES) {
      triangles += Math.floor(count / 3);
    } else if (mode === gl.TRIANGLE_STRIP || mode === gl.TRIANGLE_FAN) {
      triangles += Math.max(0, count - 2);
    }
    origDrawArrays(mode, first, count);
  };

  if ('drawElementsInstanced' in gl && typeof gl.drawElementsInstanced === 'function') {
    const gl2 = gl as WebGL2RenderingContext;
    const origDrawElementsInstanced = gl2.drawElementsInstanced.bind(gl2);
    gl2.drawElementsInstanced = (
      mode: GLenum,
      count: GLsizei,
      type: GLenum,
      offset: GLintptr,
      instanceCount: GLsizei,
    ): void => {
      drawCalls += 1;
      if (mode === gl2.TRIANGLES) {
        triangles += Math.floor(count / 3) * instanceCount;
      }
      origDrawElementsInstanced(mode, count, type, offset, instanceCount);
    };
  }

  return {
    get drawCalls() {
      return drawCalls;
    },
    get triangles() {
      return triangles;
    },
    reset() {
      drawCalls = 0;
      triangles = 0;
    },
  };
}

export async function getRenderer(): Promise<{ renderer: WebGLRenderer; counters: GlCallCounters }> {
  if (!sharedRenderer || !sharedCounters) {
    const renderer = new WebGLRenderer();
    await renderer.init({
      width: CANVAS_WIDTH,
      height: CANVAS_HEIGHT,
      resolution: 1,
      antialias: false,
      backgroundAlpha: 0,
      preserveDrawingBuffer: true,
      clearBeforeRender: true,
      powerPreference: 'high-performance',
    });
    const host = document.getElementById('bench-host');
    if (host && renderer.canvas instanceof HTMLCanvasElement) {
      host.innerHTML = '';
      host.appendChild(renderer.canvas);
    }
    const counters = instrumentGl(renderer.gl);
    sharedRenderer = renderer;
    sharedCounters = counters;
  } else {
    sharedRenderer.resize(CANVAS_WIDTH, CANVAS_HEIGHT, 1);
  }
  return { renderer: sharedRenderer, counters: sharedCounters };
}

export async function getGpuInfo(): Promise<GpuInfo> {
  const { renderer } = await getRenderer();
  const gl = renderer.gl;
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const vendor = dbg
    ? String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL))
    : String(gl.getParameter(gl.VENDOR));
  const rendererName = dbg
    ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL))
    : String(gl.getParameter(gl.RENDERER));
  const webglVersion = String(gl.getParameter(gl.VERSION));
  return {
    vendor,
    renderer: rendererName,
    webglVersion,
    userAgent: navigator.userAgent,
  };
}
