/**
 * The one walk over pi's session store, shared by global history (which stats
 * candidates to find the newest) and chat search (which also stamps each file
 * to know when to read it again).
 *
 * pi's layout is `<agentDir>/sessions/<per-cwd directory>/<session>.jsonl`. Only
 * one level of directories is walked; files directly under the root and files
 * nested deeper are not sessions. A dangling symlink (`stat` fails) is skipped,
 * while a directory that happens to end `.jsonl` is kept — `stat` succeeds and
 * the reader skips it.
 */

import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

export interface PiSessionFile {
  path: string;
  modified: Date; // stats.mtime
  stamp: string; // `${stats.mtimeMs}:${stats.size}`, as chat search builds it today
}

/** Every `.jsonl` under every per-cwd directory of `root`. */
export async function piSessionFiles(root: string): Promise<PiSessionFile[]> {
  const dirs = await readdir(root, { withFileTypes: true }).catch(() => []);
  const found: PiSessionFile[] = [];
  await Promise.all(
    dirs
      .filter((entry) => entry.isDirectory())
      .map(async (entry) => {
        const dir = join(root, entry.name);
        const files = await readdir(dir).catch(() => []);
        await Promise.all(
          files
            .filter((file) => file.endsWith('.jsonl'))
            .map(async (file) => {
              const path = join(dir, file);
              const stats = await stat(path).catch(() => null);
              if (stats) found.push({ path, modified: stats.mtime, stamp: `${stats.mtimeMs}:${stats.size}` });
            }),
        );
      }),
  );
  return found;
}
