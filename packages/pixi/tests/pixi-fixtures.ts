import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

export const HARNESS_URL = '/packages/pixi/tests/harness.html';

export const RIGS_DIR = join(process.cwd(), 'public', 'rigs');
export const SRC_DIR = join(process.cwd(), 'packages', 'pixi', 'src');

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results.sort();
}

export function snapshotDigests(baseDir: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const file of walkFiles(baseDir)) {
    const rel = relative(baseDir, file);
    const hash = createHash('sha256').update(readFileSync(file)).digest('hex');
    map.set(rel, hash);
  }
  return map;
}

export function compareDigests(before: Map<string, string>, after: Map<string, string>): string[] {
  const diffs: string[] = [];
  for (const [file, hash] of before.entries()) {
    const afterHash = after.get(file);
    if (afterHash === undefined) {
      diffs.push(`deleted: ${file}`);
    } else if (afterHash !== hash) {
      diffs.push(`modified: ${file} (${hash.slice(0, 12)} -> ${afterHash.slice(0, 12)})`);
    }
  }
  for (const file of after.keys()) {
    if (!before.has(file)) {
      diffs.push(`added: ${file}`);
    }
  }
  return diffs;
}

const FORBIDDEN_PATTERNS = [/@esotericsoftware/i, /\bspine\b/i, /spine-core/i];

export function scanForForbiddenReferences(
  srcDir: string,
  lockfilePath: string,
  pkgJsonPath: string,
): string[] {
  const hits: string[] = [];

  for (const file of walkFiles(srcDir)) {
    const text = readFileSync(file, 'utf8');
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      for (const pat of FORBIDDEN_PATTERNS) {
        if (pat.test(lines[i])) {
          hits.push(`${relative(srcDir, file)}:${i + 1}: ${lines[i].trim()}`);
        }
      }
    }
  }

  if (statSync(lockfilePath, { throwIfNoEntry: false })) {
    const lockText = readFileSync(lockfilePath, 'utf8');
    const lines = lockText.split('\n');
    for (let i = 0; i < lines.length; i++) {
      for (const pat of FORBIDDEN_PATTERNS) {
        if (pat.test(lines[i])) {
          hits.push(`bun.lock:${i + 1}: ${lines[i].trim()}`);
        }
      }
    }
  }

  if (statSync(pkgJsonPath, { throwIfNoEntry: false })) {
    const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    for (const section of ['dependencies', 'devDependencies', 'peerDependencies'] as const) {
      const deps = pkg[section] ?? {};
      for (const name of Object.keys(deps)) {
        for (const pat of FORBIDDEN_PATTERNS) {
          if (pat.test(name)) {
            hits.push(`package.json#${section}: ${name}`);
          }
        }
      }
    }
  }

  return hits;
}

export async function openHarness(page: Page): Promise<void> {
  await page.goto(HARNESS_URL);
  await page.waitForFunction(() => Boolean(window.rigAdaptersHarness));
}

export let initialRigDigests: Map<string, string>;

test.beforeAll(() => {
  initialRigDigests = snapshotDigests(RIGS_DIR);
  expect(initialRigDigests.size).toBeGreaterThan(0);
});
