import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LbCliRunner } from '../leeboard/cli.ts';
import { ProjectSetup } from './project-setup.ts';

vi.mock('node:fs/promises', { spy: true });

/** Real git in a temp root, a fake `lb` holding its registry in memory. */
let scratch = '';
let root = '';
let registry: { name: string; paths: string[] }[] = [];
let lbCalls: string[][] = [];
let addFails = false;

const lb: LbCliRunner = (args) => {
  lbCalls.push(args);
  if (args[1] === 'list') return Promise.resolve({ code: 0, stdout: JSON.stringify(registry), stderr: '' });
  if (addFails) return Promise.resolve({ code: 1, stdout: '', stderr: 'lb: store is locked\n' });
  registry.push({ name: args[2]!, paths: [args[3]!.replace('--path=', '')] });
  return Promise.resolve({ code: 0, stdout: '{}', stderr: '' });
};
const setup = (run: LbCliRunner = lb) => new ProjectSetup({ run, roots: [root, join(scratch, 'missing')] });
const adds = () => lbCalls.filter((args) => args[1] === 'add');

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const git = (cwd: string, ...args: string[]) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_') || key.startsWith('GIT_CONFIG_')));
  return execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
};
async function repo(path: string): Promise<string> {
  await mkdir(path, { recursive: true });
  git(path, 'init', '--quiet', '--initial-branch=main');
  await writeFile(join(path, 'a.txt'), 'a');
  git(path, 'add', 'a.txt');
  git(path, 'commit', '--quiet', '-m', 'first');
  return path;
}

beforeEach(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), 'funkyoctopus-setup-')));
  root = join(scratch, 'projects');
  await mkdir(root);
  const config = join(scratch, 'gitconfig');
  await writeFile(config, '[user]\n\tname = Test\n\temail = test@example.com\n');
  vi.stubEnv('GIT_CONFIG_GLOBAL', config);
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  registry = [];
  lbCalls = [];
  addFails = false;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(scratch, { recursive: true, force: true });
});

describe('create', () => {
  it('makes the folder, its starter files and one clean commit, then registers it', async () => {
    const path = join(root, 'new-thing');
    expect(await setup().create('new-thing', root)).toEqual({ id: path, name: 'new-thing', path, envTier: 'normal' });
    expect(git(path, 'log', '--format=%s')).toBe('Initial commit');
    expect(git(path, 'branch', '--show-current')).toBe('main');
    expect(git(path, 'status', '--porcelain')).toBe('');
    expect(git(path, 'remote')).toBe('');
    expect(git(path, 'ls-files').split('\n').sort()).toEqual(
      ['.gitignore', 'AGENTS.md', 'CLAUDE.md', 'CURRENT_STATE.md', 'README.md', 'TASKS.md'],
    );
    expect(await readFile(join(path, '.gitignore'), 'utf8')).toBe('.helmraiser/\n');
    expect(adds()).toEqual([['project', 'add', 'new-thing', `--path=${path}`, '--json']]);
  });

  it('works on its own folder when git settings are inherited from a hook', async () => {
    const other = await repo(join(scratch, 'other'));
    vi.stubEnv('GIT_DIR', join(other, '.git'));
    vi.stubEnv('GIT_INDEX_FILE', join(other, '.git', 'index'));
    await setup().create('new-thing', root);
    expect(git(join(root, 'new-thing'), 'log', '--format=%s')).toBe('Initial commit');
    expect(git(other, 'log', '--format=%s')).toBe('first');
  });

  it.each(['', '../up', 'a/b', '--path', '.hidden', 'with space', 'x'.repeat(65)])('refuses the name %j before anything is written', async (name) => {
    await expect(setup().create(name, root)).rejects.toMatchObject({ code: 'project_refused' });
    expect(adds()).toEqual([]);
    expect(await setup().scan()).toEqual([]);
  });

  it('refuses a taken name in any case, an existing folder, and a root that is not configured', async () => {
    registry = [{ name: 'Taken', paths: ['/elsewhere'] }];
    await mkdir(join(root, 'here'));
    await expect(setup().create('taken', root)).rejects.toThrow('Leeboard already has a project named Taken');
    await expect(setup().create('here', root)).rejects.toThrow(`${join(root, 'here')} already exists`);
    await expect(setup().create('fine', scratch)).rejects.toThrow('is not one of the configured project roots');
    expect(adds()).toEqual([]);
  });

  it('lets only one of two creations with the same name through', async () => {
    const otherRoot = join(scratch, 'other-projects');
    await mkdir(otherRoot);
    const path = join(root, 'twice');
    const firstAddStarted = deferred();
    const releaseFirstAdd = deferred();
    const run: LbCliRunner = async (args) => {
      if (args[0] === 'project' && args[1] === 'add' && args[3] === `--path=${path}`) {
        // Hold the add before it updates the registry, not just before it returns.
        firstAddStarted.resolve();
        await releaseFirstAdd.promise;
      }
      return lb(args);
    };
    const one = new ProjectSetup({ roots: [root, otherRoot], run });
    const first = one.create('twice', root);
    await Promise.race([firstAddStarted.promise, first]);

    let outcomes;
    try {
      // Make root resolution promise-only so an unlocked request can list
      // projects before the next turn, without racing filesystem callbacks.
      vi.mocked(realpath).mockImplementation((path) => Promise.resolve().then(() => realpathSync(path)));
      outcomes = Promise.allSettled([first, one.create('twice', otherRoot)]);
      await nextTurn();
    } finally {
      vi.mocked(realpath).mockRestore();
      releaseFirstAdd.resolve();
    }

    const [winner, loser] = await outcomes;
    expect([winner.status, loser.status], 'only one registration across roots').toEqual(['fulfilled', 'rejected']);
    expect(winner).toEqual({ status: 'fulfilled', value: { id: path, name: 'twice', path, envTier: 'normal' } });
    expect(loser).toMatchObject({
      status: 'rejected',
      reason: { code: 'project_refused', message: 'Leeboard already has a project named twice' },
    });
    expect(adds()).toEqual([['project', 'add', 'twice', `--path=${path}`, '--json']]);
    expect(await readdir(otherRoot)).toEqual([]);
  });

  it('writes nothing when Leeboard is missing or its project list cannot be read', async () => {
    await expect(setup(() => Promise.resolve({ code: 127, stdout: '', stderr: '' })).create('fine', root)).rejects.toMatchObject({ code: 'leeboard_unavailable' });
    await expect(setup(() => Promise.resolve({ code: 0, stdout: '{"odd":1}', stderr: '' })).create('fine', root)).rejects.toMatchObject({ code: 'project_refused' });
    expect(await setup().scan()).toEqual([]);
  });

  it('says what is left when registering fails, and the scan can finish the job', async () => {
    const path = join(root, 'half');
    addFails = true;
    await expect(setup().create('half', root)).rejects.toThrow(`${path} is ready but not registered: lb project add failed: lb: store is locked`);
    addFails = false;
    expect(await setup().scan()).toEqual([{ path, name: 'half', kind: 'repo' }]);
    await setup().register(path, 'half');
    expect(await setup().scan()).toEqual([]);
  });
});

describe('scan', () => {
  it('lists repos, repos without a commit and plain folders, with a usable name for each', async () => {
    await repo(join(root, 'a-repo'));
    await mkdir(join(root, 'b-empty'));
    git(join(root, 'b-empty'), 'init', '--quiet');
    await mkdir(join(root, 'c plain (old)'));
    expect(await setup().scan()).toEqual([
      { path: join(root, 'a-repo'), name: 'a-repo', kind: 'repo' },
      { path: join(root, 'b-empty'), name: 'b-empty', kind: 'empty-repo' },
      { path: join(root, 'c plain (old)'), name: 'c-plain-old-', kind: 'folder' },
    ]);
  });

  it('leaves out every registered path, not only the first, and whatever is inside one', async () => {
    const second = await repo(join(root, 'second'));
    await repo(join(root, 'group', 'inner'));
    registry = [
      { name: 'two-paths', paths: [join(scratch, 'gone'), second] },
      { name: 'group', paths: [join(root, 'group')] },
    ];
    expect(await setup().scan()).toEqual([]);
  });

  it('offers a grouped repo but not the folder grouping it, nor hidden folders and linked worktrees', async () => {
    const inner = await repo(join(root, 'games', 'inner'));
    await mkdir(join(root, '.cache'));
    git(inner, 'worktree', 'add', '--quiet', join(root, 'linked'));
    expect(await setup().scan()).toEqual([{ path: inner, name: 'inner', kind: 'repo' }]);
  });

  it('fails when the registry cannot be read, rather than offering everything', async () => {
    await expect(setup(() => Promise.resolve({ code: 1, stdout: '', stderr: 'lb: broken\n' })).scan()).rejects.toThrow('lb project list failed: lb: broken');
  });
});

describe('register', () => {
  it('only registers a repo that has a commit', async () => {
    const path = await repo(join(root, 'a-repo'));
    expect(await setup().register(path, 'renamed')).toMatchObject({ name: 'renamed', path });
    expect(git(path, 'log', '--format=%s')).toBe('first');
    expect(git(path, 'status', '--porcelain')).toBe('');
    expect(adds()).toEqual([['project', 'add', 'renamed', `--path=${path}`, '--json']]);
  });

  it('gives a plain folder a repo whose only committed file is .gitignore', async () => {
    const path = join(root, 'plain');
    await mkdir(path);
    await writeFile(join(path, 'secret.env'), 'KEY=1');
    await setup().register(path, 'plain');
    expect(git(path, 'ls-files')).toBe('.gitignore');
    expect(git(path, 'status', '--porcelain')).toBe('?? secret.env');
  });

  it("keeps a repo's own .gitignore and leaves what was already staged out of the first commit", async () => {
    const path = join(root, 'staged');
    await mkdir(path);
    git(path, 'init', '--quiet');
    await writeFile(join(path, '.gitignore'), 'dist/\n');
    await writeFile(join(path, 'staged.txt'), 'x');
    git(path, 'add', 'staged.txt');
    await setup().register(path, 'staged');
    expect(git(path, 'show', '--name-only', '--format=')).toBe('.gitignore');
    expect(await readFile(join(path, '.gitignore'), 'utf8')).toBe('dist/\n');
    expect(git(path, 'status', '--porcelain')).toBe('A  staged.txt');
  });

  it('refuses a path the scan does not offer, and a taken name, which lb would merge', async () => {
    const outside = await repo(join(scratch, 'outside'));
    const inside = await repo(join(root, 'inside'));
    registry = [{ name: 'other', paths: ['/elsewhere'] }];
    await expect(setup().register(outside, 'outside')).rejects.toThrow('is not an unregistered folder in the project roots');
    await expect(setup().register(`${root}/../outside`, 'outside')).rejects.toThrow('is not an unregistered folder');
    await expect(setup().register(inside, 'other')).rejects.toThrow('already has a project named other');
    expect(adds()).toEqual([]);
  });
});
