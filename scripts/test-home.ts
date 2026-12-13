import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

export default async function setupTestHome(): Promise<() => Promise<void>> {
  const previousHome = process.env.HOME;
  // pi-contract.test.ts checks the owner's installed pi-crew, and reads it only from here.
  process.env.FUNKYOCTOPUS_TEST_PI_AGENT_DIR ??=
    process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi', 'agent');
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
