import { certifyAttachments, isPlainTypedArray } from '@rig-c/adapters-shared';
import type { LiveFrame, PosedFrame } from '@rig-c/play';
import * as Pixi from 'pixi.js';

export const version = '8.22.0';
export const pixiVersion = String(Pixi.VERSION);
const enabledRigs = new WeakMap<Pixi.Container, WeakRef<Pixi.WebGLRenderer> | null>();

/** Internal experiment switch. The next rig draw applies the change. */
export function setDirectViewEnabled(
  rig: Pixi.Container,
  enabled: boolean,
  host?: Pixi.Renderer,
  hostVersion = pixiVersion,
): void {
  if (!enabled) {
    enabledRigs.delete(rig);
    return;
  }
  // A Pixi container has no renderer until its host submits it. The internal
  // opt-in can identify that host before the first synchronous rig draw.
  enabledRigs.set(rig, host?.type === Pixi.RendererType.WEBGL &&
    hostVersion === version && pixiVersion === version
    ? new WeakRef(host as Pixi.WebGLRenderer) : null);
}

export function isDirectViewEnabled(rig: Pixi.Container): boolean {
  return enabledRigs.has(rig);
}

export function canDrawDirect(rig: Pixi.Container, frame: LiveFrame | PosedFrame): boolean {
  const host = enabledRigs.get(rig)?.deref();
  if (!host?.gl || host.gl.isContextLost()) return false;
  if ('order' in frame) {
    return Array.isArray(frame.order) && !frame.order.some(slot => slot?.clip != null || slot?.dark != null);
  }
  const { count, drawOrder, attachments } = frame;
  if (!Number.isInteger(count) || count < 0 || count > drawOrder.length) return false;
  const certTable = isPlainTypedArray(drawOrder) ? certifyAttachments(attachments) : null;
  if (certTable !== null) {
    const tableLen = certTable.length;
    for (let i = 0; i < count; i++) {
      const idx = drawOrder[i];
      const cert = idx >= 0 && idx < tableLen ? certTable[idx] : undefined;
      if (cert != null) {
        if (cert.plainNullDarkClip) continue;
        const a = cert.attachment;
        if ((!cert.plainNullClip && a.clip != null) || (!cert.plainNullDark && a.dark != null)) return false;
        continue;
      }
      const attachment = attachments[idx];
      if (attachment?.clip != null || attachment?.dark != null) return false;
    }
    return true;
  }
  for (let i = 0; i < count; i++) {
    const attachment = attachments[drawOrder[i]];
    if (attachment?.clip != null || attachment?.dark != null) return false;
  }
  return true;
}

export function assertDirectRenderer(type: Pixi.RendererType, actualVersion: string): void {
  if (actualVersion !== version) {
    throw new Error(`PIXI_DIRECT_VERSION: found PixiJS ${actualVersion}; expected ${version}`);
  }
  if (type !== Pixi.RendererType.WEBGL) {
    throw new Error(`PIXI_DIRECT_BACKEND: found ${Pixi.RendererType[type] ?? type}; expected WEBGL`);
  }
}
