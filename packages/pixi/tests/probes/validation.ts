import { RigPlayer, type LiveFrame } from '@rig-c/play';
import { Container } from 'pixi.js';
import { PixiRenderer } from '../../src/index.ts';
import { getAssets, defaultAnimationFor } from './context.ts';

/** Exercise the dynamic validation boundary through actual live-frame spans. */
export async function tupleValidationProbe(options: { checked: boolean; field: 'tint' | 'dark' | 'corners' | 'vertices'; invalid?: 'length' | 'finite'; mutant?: boolean }) {
  const mesh = options.field === 'vertices';
  const assets = await getAssets(mesh ? 'flex' : 'walk');
  const player = new RigPlayer(document.createElement('div'), assets, { poser: 'oracle', liveFrameChecks: options.checked });
  const root = new Container();
  const renderer = new PixiRenderer(root, assets);
  renderer.liveFrameChecks = options.mutant ? !options.checked : options.checked;
  const finite = Number.isFinite;
  let reads = 0;
  const sentinel = 0.123456789123;
  try {
    player.play(defaultAnimationFor(assets), { loop: true });
    player.seek(0.25);
    const borrowed = player.liveFrame();
    const index = borrowed.attachments.findIndex(a => a.kind === (mesh ? 'mesh' : 'region'));
    if (index < 0) throw new Error('TUPLE_PROBE: fixture has no matching attachment');
    const original = borrowed.attachments[index];
    const vertices = Float64Array.from(borrowed.vertices);
    const tint = Float64Array.from(borrowed.tint);
    const dark = [0, 0, 0];
    const badValue = options.invalid === 'finite' ? NaN : sentinel;
    if (options.field === 'tint') tint[original.slotIndex * 4] = badValue;
    else if (options.field === 'dark') dark[0] = badValue;
    else vertices[original.offset] = badValue;
    const attachment = { ...original, dark: options.field === 'dark' ? dark : original.dark,
      count: options.invalid === 'length' && options.field !== 'dark' && options.field !== 'tint' ? (mesh ? 5 : 7) : original.count };
    if (options.invalid === 'length' && options.field === 'dark') dark.pop();
    const frame: LiveFrame = { ...borrowed, vertices,
      tint: options.invalid === 'length' && options.field === 'tint' ? [] : tint,
      attachments: borrowed.attachments.map((a, i) => i === index ? attachment : a),
      count: 1, drawOrder: [index] };
    Number.isFinite = (value: unknown): boolean => {
      if (value === sentinel) reads++;
      return finite(value);
    };
    let message = '';
    try { renderer.render(frame); } catch (error) { message = String(error); }
    return { field: options.field, invalid: options.invalid, checked: options.checked, reads, message, slot: original.slot, page: original.page };
  } finally { Number.isFinite = finite; renderer.dispose(); root.destroy({ children: true }); player.dispose(); }
}
