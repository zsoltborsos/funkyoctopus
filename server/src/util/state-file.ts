import { randomUUID } from 'node:crypto';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { messageOf } from './errors.ts';

export type StateFileRead<T> =
  | { kind: 'absent' }
  | { kind: 'loaded'; value: T }
  | { kind: 'unreadable'; reason: string }
  | { kind: 'invalid'; reason: string };

/** Read `path` and parse it. ENOENT is `absent`; any other read error is `unreadable`. */
export async function readStateFile<T>(
  path: string,
  parse: (text: string) => { value: T } | { invalid: string },
): Promise<StateFileRead<T>> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'absent' };
    return { kind: 'unreadable', reason: messageOf(error) };
  }
  const parsed = parse(text);
  return 'invalid' in parsed
    ? { kind: 'invalid', reason: parsed.invalid }
    : { kind: 'loaded', value: parsed.value };
}

/** Atomically replace the target with private, fsync'd text; clean up staging on failure. */
export async function writeStateFile(
  dir: string,
  name: string,
  stagingPrefix: string,
  text: string,
): Promise<void> {
  const pending = join(dir, `${stagingPrefix}${randomUUID()}.json`);
  try {
    const file = await open(pending, 'w', 0o600);
    try {
      await file.writeFile(text);
      await file.sync();
    } catch (error) {
      // Closing is still required, but must not hide the write/sync failure.
      await file.close().catch(() => undefined);
      throw error;
    }
    await file.close();
    await rename(pending, join(dir, name));
  } catch (error) {
    await unlink(pending).catch(() => undefined);
    throw error;
  }
}
