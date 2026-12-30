import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REQUIRED_SKELETON_FILES = (name) => [
  'skeleton.model.json',
  `${name}-pro.json`,
  `${name}.atlas`,
  `${name}.png`,
  'license.txt',
];

export function verifyBenchDiskAssets(benchDir, skeletons = ['spineboy', 'raptor']) {
  const manifestPath = join(benchDir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    throw new Error(
      'BENCH_ASSET_MISSING: manifest (public/bench/manifest.json) — run "bash scripts/fetch-assets.sh" first',
    );
  }
  for (const skeleton of skeletons) {
    const skelDir = join(benchDir, skeleton);
    for (const file of REQUIRED_SKELETON_FILES(skeleton)) {
      const fullPath = join(skelDir, file);
      if (!existsSync(fullPath)) {
        throw new Error(
          `BENCH_ASSET_MISSING: ${skeleton} (public/bench/${skeleton}/${file}) — run "bash scripts/fetch-assets.sh" first`,
        );
      }
    }
  }
  return JSON.parse(readFileSync(manifestPath, 'utf8'));
}

export function verifyRefusalMutantOnDisk() {
  const tmpDir = mkdtempSync(join(tmpdir(), 'bench-refusal-mutant-'));
  mkdirSync(join(tmpDir, 'spineboy'), { recursive: true });
  writeFileSync(join(tmpDir, 'manifest.json'), '{}\n');
  writeFileSync(join(tmpDir, 'spineboy/spineboy-pro.json'), '{}\n');
  // Intentionally omit skeleton.model.json to trigger named refusal
  let refusedMessage = '';
  try {
    verifyBenchDiskAssets(tmpDir, ['spineboy']);
  } catch (err) {
    refusedMessage = err instanceof Error ? err.message : String(err);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
  const pass =
    refusedMessage.includes('BENCH_ASSET_MISSING: spineboy') &&
    refusedMessage.includes('skeleton.model.json');
  if (!pass) {
    throw new Error(
      `BENCH_MUTANT_SURVIVED: missing asset mutant did not refuse by name (got "${refusedMessage}")`,
    );
  }
  return { pass: true, refusedMessage };
}
