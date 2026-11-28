import { mkdir, mkdtemp, open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messageOf } from './errors.ts';
import { readStateFile, writeStateFile } from './state-file.ts';

vi.mock('node:fs/promises', { spy: true });

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fo-state-file-'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const NAME = 'state.json';
const PREFIX = 'pending-state-';
const parse = (text: string): { value: string } => ({ value: text });

describe('state files', () => {
  it('reads a missing file as absent', async () => {
    const parser = vi.fn(parse);
    expect(await readStateFile(join(dir, NAME), parser)).toEqual({ kind: 'absent' });
    expect(parser).not.toHaveBeenCalled();
  });

  it('reads an unreadable file as unreadable with the reason', async () => {
    const path = join(dir, NAME);
    await mkdir(path);
    const reason = await readFile(path, 'utf8').then(() => '', messageOf);
    expect(reason).toContain('EISDIR');
    const parser = vi.fn(parse);
    expect(await readStateFile(path, parser)).toEqual({ kind: 'unreadable', reason });
    expect(parser).not.toHaveBeenCalled();
  });

  it('reads text the parser rejects as invalid with the parser reason', async () => {
    await writeFile(join(dir, NAME), 'not a state file');
    const parser = vi.fn(() => ({ invalid: 'not the expected version' }));
    expect(await readStateFile(join(dir, NAME), parser)).toEqual({
      kind: 'invalid', reason: 'not the expected version',
    });
    expect(parser).toHaveBeenCalledExactlyOnceWith('not a state file');
  });

  it('writes the text owner-only and replaces the old file whole', async () => {
    await writeFile(join(dir, NAME), 'an old file that is longer than the new text', { mode: 0o644 });
    const text = '{"new":true}\n';
    await writeStateFile(dir, NAME, PREFIX, text);
    expect((await stat(join(dir, NAME))).mode & 0o777).toBe(0o600);
    expect(await readFile(join(dir, NAME), 'utf8')).toBe(text);
    expect(await readStateFile(join(dir, NAME), (text) => ({ value: { text } }))).toEqual({
      kind: 'loaded', value: { text },
    });
  });

  it('removes the staging file and rejects when the rename fails', async () => {
    const target = join(dir, NAME);
    await mkdir(target);
    await writeFile(join(target, 'keep'), 'original');
    await expect(writeStateFile(dir, NAME, PREFIX, 'replacement')).rejects.toMatchObject({ code: 'EISDIR' });
    expect(await readdir(dir)).toEqual([NAME]);
    expect(await readFile(join(target, 'keep'), 'utf8')).toBe('original');

    // A write/sync error must survive a second failure while closing the file.
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    for (const operation of ['writeFile', 'sync', 'close'] as const) {
      const first = new Error(`${operation} failed`);
      const closeError = new Error('close also failed');
      const closed = vi.fn();
      vi.mocked(open).mockImplementationOnce(async (...args) => {
        const file = await fs.open(...args);
        if (operation !== 'close') vi.spyOn(file, operation).mockRejectedValueOnce(first);
        const close = file.close.bind(file);
        vi.spyOn(file, 'close').mockImplementationOnce(async () => {
          await close();
          closed();
          throw operation === 'close' ? first : closeError;
        });
        return file;
      });
      await expect(writeStateFile(dir, NAME, PREFIX, 'replacement')).rejects.toBe(first);
      expect(closed).toHaveBeenCalledExactlyOnceWith();
      expect(await readdir(dir)).toEqual([NAME]);
      expect(await readFile(join(target, 'keep'), 'utf8')).toBe('original');
    }
  });

  it('leaves no staging file after a successful write', async () => {
    await writeStateFile(dir, NAME, PREFIX, 'new text');
    expect(await readdir(dir)).toEqual([NAME]);
  });

});
