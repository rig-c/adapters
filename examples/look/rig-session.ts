import { loadModel, type ModelAssets } from '@rig-c/play';
import { readModel, type CompiledDocument } from 'rig-c/core';
import type { LookHost } from './hosts.ts';
import { LookController, type LookRig } from './look.ts';

interface MountedRig {
  readonly assets: ModelAssets;
  readonly doc: CompiledDocument;
  readonly rig: LookRig;
  readonly controller: LookController;
}

export class RigSession {
  private generation = 0;
  private loading = false;
  private disposed = false;
  private mounted: MountedRig | null = null;

  constructor(private readonly host: LookHost) {}

  get current(): MountedRig | null {
    return this.mounted;
  }

  get ready(): boolean {
    return !this.loading && this.mounted !== null;
  }

  private unmount(): void {
    if (!this.mounted) return;
    this.host.unmount(this.mounted.rig);
    this.mounted.assets.dispose();
    this.mounted = null;
  }

  dispose(): void {
    this.disposed = true;
    this.unmount();
  }

  async load(modelUrl: string): Promise<LookController> {
    const generation = ++this.generation;
    this.loading = true;
    try {
      return await this.replace(modelUrl, generation);
    } finally {
      if (generation === this.generation) this.loading = false;
    }
  }

  private async replace(modelUrl: string, generation: number): Promise<LookController> {
    const checkCurrent = (): void => {
      if (this.disposed) throw new Error(`LookDemo: disposed, cannot load ${modelUrl}`);
      if (generation !== this.generation) throw new Error(`LookDemo: superseded load of ${modelUrl}`);
    };
    checkCurrent();
    const response = await fetch(modelUrl);
    if (!response.ok) throw new Error(`LookDemo: model fetch ${modelUrl} failed (${response.status})`);
    const text = await response.text();
    checkCurrent();
    const doc = readModel(text, modelUrl);
    // Give both public readers the exact same response bytes.
    const assets = await loadModel({
      modelUrl, regions: 'none',
      fetch: (input, init) => input === modelUrl
        ? Promise.resolve(new Response(text, { headers: { 'Content-Type': 'application/json' } }))
        : fetch(input, init),
    });

    // Keep the previous rig live until the replacement assets are ready.
    let rig: LookRig | undefined;
    try {
      checkCurrent();
      this.unmount();
      rig = this.host.mount(assets);
      const controller = new LookController(rig, assets, doc);
      this.host.render();
      this.mounted = { assets, doc, rig, controller };
      return controller;
    } catch (error) {
      if (rig) this.host.unmount(rig);
      assets.dispose();
      throw error;
    }
  }
}
