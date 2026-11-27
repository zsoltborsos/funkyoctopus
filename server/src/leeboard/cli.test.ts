import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { DEFAULT_KILL_GRACE_MS, type SpawnFn } from '../util/run-command.ts';
import { LB_NOT_FOUND, LB_TIMED_OUT, LB_TIMEOUT_MS, createLbRunner } from './cli.ts';
import { backends, trackBackend } from '../health.ts';

function fakeChild() {
  return Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    kill: vi.fn((_signal?: NodeJS.Signals) => true),
  });
}

/** A stand-in at the spawn boundary: answers each call after listeners attach. */
function fakeSpawn(answer: { error?: Error & { code?: unknown }; stdout?: string; stderr?: string }) {
  return vi.fn<SpawnFn>(() => {
    const child = fakeChild();
    queueMicrotask(() => {
      child.stdout.emit('data', Buffer.from(answer.stdout ?? ''));
      child.stderr.emit('data', Buffer.from(answer.stderr ?? ''));
      if (answer.error && typeof answer.error.code !== 'number') child.emit('error', answer.error);
      else child.emit('close', answer.error?.code ?? 0, null);
    });
    return child;
  });
}

const enoent = Object.assign(new Error('spawn lb ENOENT'), { code: 'ENOENT' });

afterEach(() => {
  vi.useRealTimers();
  trackBackend('leeboard', false);
});

describe('the lb runner process contract', () => {
  it('an lb child that ignores SIGTERM on timeout is killed before the runner resolves', async () => {
    vi.useFakeTimers();
    const child = fakeChild();
    const run = createLbRunner(() => child, vi.fn());
    let settled = false;
    const pending = run(['brief', '--json']).then((result) => {
      settled = true;
      return result;
    });
    child.stdout.emit('data', Buffer.from('output'));
    child.stderr.emit('data', Buffer.from('diagnostic'));
    await vi.advanceTimersByTimeAsync(LB_TIMEOUT_MS);
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(DEFAULT_KILL_GRACE_MS);
    expect(child.kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
    expect(settled).toBe(false);
    child.emit('close', null, 'SIGKILL');
    await expect(pending).resolves.toEqual({ code: LB_TIMED_OUT, stdout: 'output', stderr: 'diagnostic' });
    expect(settled).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['stdout', 'stderr'] as const)('accepts exactly 8 MiB of %s', async (stream) => {
    const output = 'x'.repeat(8 * 1024 * 1024);
    const run = createLbRunner(fakeSpawn({ [stream]: output }), vi.fn());
    await expect(run(['brief'])).resolves.toEqual({
      code: 0, stdout: stream === 'stdout' ? output : '', stderr: stream === 'stderr' ? output : '',
    });
  });

  it.each(['stdout', 'stderr'] as const)('never reports truncated %s as success above 8 MiB', async (stream) => {
    const child = fakeChild();
    const run = createLbRunner(() => child, vi.fn());
    const pending = run(['brief']);
    child[stream].emit('data', Buffer.alloc(8 * 1024 * 1024, 'x'));
    child[stream].emit('data', Buffer.from('tail'));
    child.emit('close', 0, null);
    const result = await pending;
    expect(result.code).toBe(1);
    expect(Buffer.byteLength(result[stream])).toBe(8 * 1024 * 1024);
    expect(result[stream].endsWith('tail')).toBe(true);
    expect(result[stream === 'stdout' ? 'stderr' : 'stdout']).toBe('');
  });

  it('does not fail when only the interleaved combined log exceeds 8 MiB', async () => {
    const child = fakeChild();
    const pending = createLbRunner(() => child, vi.fn())(['brief']);
    const chunk = Buffer.alloc(4 * 1024 * 1024, 'x');
    for (let i = 0; i < 2; i++) {
      child.stdout.emit('data', chunk);
      child.stderr.emit('data', chunk);
    }
    child.emit('close', 0, null);
    const result = await pending;
    expect(result.code).toBe(0);
    expect(Buffer.byteLength(result.stdout)).toBe(8 * 1024 * 1024);
    expect(Buffer.byteLength(result.stderr)).toBe(8 * 1024 * 1024);
  });

  it('resolves synchronous spawn failures and null exit codes as failures', async () => {
    const run = createLbRunner(() => { throw new Error('cannot spawn'); }, vi.fn());
    await expect(run([])).resolves.toEqual({ code: 1, stdout: '', stderr: '' });
    const child = fakeChild();
    const pending = createLbRunner(() => child, vi.fn())([]);
    child.emit('close', null, 'SIGTERM');
    await expect(pending).resolves.toEqual({ code: 1, stdout: '', stderr: '' });
  });
});

describe('the lb runner when lb is not installed', () => {
  it('answers every call as not found, marks Leeboard not installed, and says so once per process', async () => {
    const warn = vi.fn();
    const run = createLbRunner(fakeSpawn({ error: enoent }), warn);

    for (let call = 0; call < 4; call += 1) {
      await expect(run(['brief', '--json'])).resolves.toEqual({ code: LB_NOT_FOUND, stdout: '', stderr: '' });
    }

    expect(backends.leeboard).toBe('not_installed');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[leeboard] lb is not installed (not found on PATH): the Leeboard panel and Leeboard's project list are off");
  });

  it('drops the not-installed mark once lb answers, even with a non-zero exit', async () => {
    const warn = vi.fn();
    const missing = createLbRunner(fakeSpawn({ error: enoent }), warn);
    await missing(['list']);
    expect(backends.leeboard).toBe('not_installed');

    const present = createLbRunner(fakeSpawn({ error: Object.assign(new Error('exit 4'), { code: 4 }), stderr: 'no such entry' }), warn);
    await expect(present(['show', 'rule-x'])).resolves.toEqual({ code: 4, stdout: '', stderr: 'no such entry' });
    expect(Object.keys(backends)).not.toContain('leeboard');
  });

  it('adds no Leeboard entry to the status strip while lb works', async () => {
    const run = createLbRunner(fakeSpawn({ stdout: '[]' }), vi.fn());
    await expect(run(['project', 'list', '--json'])).resolves.toEqual({ code: 0, stdout: '[]', stderr: '' });
    expect(Object.keys(backends)).not.toContain('leeboard');
  });
});
