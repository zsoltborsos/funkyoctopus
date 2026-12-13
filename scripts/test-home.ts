import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export default async function setupTestHome(): Promise<() => Promise<void>> {
  const previousHome = process.env.HOME;
  const home = await mkdtemp(join(tmpdir(), 'funkyoctopus-vitest-home-'));
  process.env.HOME = home;

  return async () => {
    try {
      await rm(home, { recursive: true, force: true });
    } finally {
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
    }
  };
}
