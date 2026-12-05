import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const run = promisify(execFile);
const require = createRequire(import.meta.url);
const playwrightRequire = createRequire(require.resolve('playwright/package.json'));
const { registry } = playwrightRequire('playwright-core/lib/coreBundle').registry;

export async function exportProofVideo(source) {
  const target = source.replace(/\.webm$/, '.gif');
  if (target === source) throw new Error('Expected a Playwright WebM recording');
  const frames = await mkdtemp(join(tmpdir(), 'memnoter-proof-'));
  try {
    await run(registry.findExecutable('ffmpeg').executablePath(),
      ['-v', 'error', '-i', source, '-r', '10', join(frames, '%06d.png')]);
    await run('python3', ['-c', `
from PIL import Image
from pathlib import Path
import sys
frames = [Image.open(p).convert('RGB').quantize(colors=128) for p in sorted(Path(sys.argv[1]).glob('*.png'))]
if not frames:
    raise ValueError('Recording has no frames')
frames[0].save(sys.argv[2], format='GIF', save_all=True, append_images=frames[1:], duration=100, loop=0)
`, frames, target + '.tmp']);
    await rename(target + '.tmp', target);
    await rm(source);
    return target;
  } finally {
    await rm(frames, { recursive: true, force: true });
    await rm(target + '.tmp', { force: true });
  }
}
