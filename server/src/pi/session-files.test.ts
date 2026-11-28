import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { piSessionFiles } from './session-files.ts';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('pi session files', () => {
  it('walks only jsonl files and stamps them', async () => {
    const root = await mkdtemp(join(tmpdir(), 'funkyoctopus-session-files-'));
    roots.push(root);
    const project = join(root, 'project');
    const nested = join(project, 'nested');
    await mkdir(nested, { recursive: true });
    const path = join(project, 'session.jsonl');
    await writeFile(path, '{"type":"session","id":"kept"}\n');
    await writeFile(join(project, 'notes.txt'), 'not a session\n');
    await writeFile(join(root, 'root-level.jsonl'), '{"type":"session","id":"root"}\n');
    await writeFile(join(nested, 'deep.jsonl'), '{"type":"session","id":"deep"}\n');
    await symlink(join(root, 'does-not-exist'), join(project, 'missing.jsonl'));

    const stats = await stat(path);

    await expect(piSessionFiles(root)).resolves.toEqual([
      { path, modified: stats.mtime, stamp: `${stats.mtimeMs}:${stats.size}` },
    ]);
  });
});
