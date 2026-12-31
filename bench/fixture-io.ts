export interface VerifiedFixtures {
  fetch: typeof globalThis.fetch;
  imageUrl(url: string): string;
}

export let verifiedFixtures: VerifiedFixtures | null = null;

export function installFixtures(fixtures: VerifiedFixtures): void {
  verifiedFixtures = fixtures;
}

export async function requireFetchText(skeleton: string, url: string, cache: RequestCache = 'default'): Promise<string> {
  let response: Response;
  try {
    response = await (verifiedFixtures?.fetch ?? fetch)(url, { cache });
  } catch (err) {
    throw new Error(
      `BENCH_ASSET_MISSING: ${skeleton} (${url}) network failure: ${err instanceof Error ? err.message : String(err)} — run "bash scripts/fetch-assets.sh"`,
    );
  }
  if (!response.ok) {
    throw new Error(
      `BENCH_ASSET_MISSING: ${skeleton} (${url}) HTTP ${response.status} — run "bash scripts/fetch-assets.sh"`,
    );
  }
  const text = await response.text();
  if (text.trimStart().startsWith('<!doctype html') || text.trimStart().startsWith('<html')) {
    throw new Error(
      `BENCH_ASSET_MISSING: ${skeleton} (${url}) returned HTML fallback instead of asset — run "bash scripts/fetch-assets.sh"`,
    );
  }
  return text;
}

export async function requireImage(skeleton: string, url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = verifiedFixtures?.imageUrl(url) ?? url;
  try {
    await img.decode();
  } catch {
    throw new Error(
      `BENCH_ASSET_MISSING: ${skeleton} (${url}) failed to decode image — run "bash scripts/fetch-assets.sh"`,
    );
  }
  if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
    throw new Error(
      `BENCH_ASSET_MISSING: ${skeleton} (${url}) decoded empty image — run "bash scripts/fetch-assets.sh"`,
    );
  }
  return img;
}

export async function verifyAssets(
  skeleton: string,
  baseUrl = '/bench',
): Promise<{ ok: true; skeleton: string; checkedFiles: string[] }> {
  if (skeleton !== 'spineboy' && skeleton !== 'raptor') {
    throw new Error(
      `BENCH_SKELETON_UNKNOWN: "${skeleton}" (expected "spineboy" or "raptor")`,
    );
  }
  const dir = `${baseUrl}/${skeleton}`;
  const required = [
    `${dir}/skeleton.model.json`,
    `${dir}/${skeleton}-pro.json`,
    `${dir}/${skeleton}.atlas`,
    `${dir}/${skeleton}.png`,
  ];
  for (const fileUrl of required) {
    if (fileUrl.endsWith('.png')) {
      await requireImage(skeleton, fileUrl);
    } else {
      await requireFetchText(skeleton, fileUrl, 'no-store');
    }
  }
  return { ok: true, skeleton, checkedFiles: required };
}
