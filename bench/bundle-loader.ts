import type { loadModel } from '@rig-c/play';
import type { PixiRig } from '@rig-c/pixi';

export interface CompareBundleModule {
  loadModel: typeof loadModel;
  PixiRig: typeof PixiRig;
}

export async function importBundle(
  source: { moduleUrl?: string; moduleCode?: string; label?: string } | string,
): Promise<{ bundle: CompareBundleModule; label: string }> {
  const opts = typeof source === 'string' ? { moduleUrl: source, label: source } : { ...source };
  const label = opts.label ?? opts.moduleUrl ?? 'inline-compare-bundle';
  let importUrl = opts.moduleUrl ?? '';
  let revokeUrl = '';
  if (typeof opts.moduleCode === 'string' && opts.moduleCode.length > 0) {
    revokeUrl = URL.createObjectURL(new Blob([opts.moduleCode], { type: 'text/javascript' }));
    importUrl = revokeUrl;
  }
  if (!importUrl) {
    throw new Error(`BENCH_COMPARE_BUNDLE: missing moduleUrl or moduleCode for "${label}"`);
  }
  let imported: unknown;
  try {
    imported = await import(/* @vite-ignore */ importUrl);
  } catch (err) {
    throw new Error(
      `BENCH_COMPARE_BUNDLE: failed to load "${label}": ${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    if (revokeUrl) URL.revokeObjectURL(revokeUrl);
  }
  const candidate = imported as Partial<CompareBundleModule> | null;
  if (
    !candidate ||
    typeof candidate.loadModel !== 'function' ||
    typeof candidate.PixiRig !== 'function'
  ) {
    throw new Error(
      `BENCH_COMPARE_BUNDLE: "${label}" must export functions { loadModel, PixiRig }`,
    );
  }
  return { label, bundle: { loadModel: candidate.loadModel, PixiRig: candidate.PixiRig } };
}
