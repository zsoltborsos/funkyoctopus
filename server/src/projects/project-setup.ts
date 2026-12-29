import { mkdir, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, join, sep } from 'node:path';
import { LB_NOT_FOUND, type LbCliRunner } from '../leeboard/cli.ts';
import { nodeSpawn, runCommand } from '../util/run-command.ts';
import { messageOf } from '../util/errors.ts';
import { discoverProjects, expandHome } from './project-discovery.ts';
import { projectFiles } from './project-files.ts';
import { PROJECT_REFUSED, UNAVAILABLE_CODES, WireCallError } from '../../../src/shared/transport/errors.ts';
import type { ProjectCandidate, ProjectOption } from '../../../src/shared/transport/protocol.ts';

/**
 * Creating a project, and finding and registering ones Leeboard does not know
 * (T14, T15). Every write here follows an explicit owner click (decision 14):
 * folders and a first commit under the configured project roots, and
 * `lb project add`. Helmraiser needs no registration of its own, only a git
 * repo with a commit.
 *
 * Nothing is ever deleted: a failure part-way says what it left behind, and
 * the scan can finish the job.
 */

/** Leeboard's own rule for a project name. It starts with a letter or digit, so it is never read as an option. */
const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_NAME_LENGTH = 64;
const GIT_TIMEOUT_MS = 30_000;

/** Runs git in `cwd`; rejects with git's own words when it fails. */
export type GitRunner = (cwd: string, args: string[]) => Promise<void>;

/**
 * git, told only where to work by `cwd`. Inherited `GIT_*` settings are
 * dropped (a git hook exports `GIT_DIR` and `GIT_INDEX_FILE`, which would aim
 * these commands at another repository); the config-file overrides stay.
 */
export const defaultGitRunner: GitRunner = async (cwd, args) => {
  const keep = new Set(['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM']);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_') || keep.has(key)));
  const outcome = await runCommand({ spawn: nodeSpawn }, { command: 'git', args, cwd, env, timeoutMs: GIT_TIMEOUT_MS });
  if (outcome.kind === 'exit' && outcome.code === 0) return;
  const detail = outcome.kind === 'error' ? outcome.message : outcome.facts.stderr.trim() || outcome.facts.stdout.trim() || outcome.kind;
  throw new Error(`git ${args[0]} failed: ${detail}`);
};

export interface ProjectSetupDeps {
  run: LbCliRunner;
  git?: GitRunner;
  /** The configured project roots, before `~` expansion. */
  roots: string[];
}

export class ProjectSetup {
  private readonly run: LbCliRunner;
  private readonly git: GitRunner;
  private readonly configuredRoots: string[];
  /** One write at a time, so two clicks cannot both pass the "is it free" checks. */
  private last: Promise<unknown> = Promise.resolve();

  constructor({ run, git = defaultGitRunner, roots }: ProjectSetupDeps) {
    this.run = run;
    this.git = git;
    this.configuredRoots = roots;
  }

  /** The configured roots that exist, canonical. */
  async roots(): Promise<string[]> {
    const found = await Promise.all(this.configuredRoots.map((root) => realpath(expandHome(root)).catch(() => null)));
    return [...new Set(found.filter((root): root is string => root !== null))];
  }

  /** A new folder under a root, with starter files and a first commit, registered with Leeboard. */
  create(name: string, root: string): Promise<ProjectOption> {
    return this.exclusive(async () => {
      if (!(await this.roots()).includes(root)) refuse(`${root} is not one of the configured project roots`);
      await this.assertNameFree(name);
      const path = join(root, name);
      await mkdir(path).catch((error: unknown) => {
        refuse((error as NodeJS.ErrnoException).code === 'EEXIST' ? `${path} already exists` : `could not create ${path}: ${messageOf(error)}`);
      });
      try {
        const files = projectFiles(name, new Date());
        for (const [file, text] of files) await writeFile(join(path, file), text, { flag: 'wx' });
        await this.git(path, ['init', '--quiet', '--initial-branch=main']);
        await this.git(path, ['add', '--', ...files.map(([file]) => file)]);
        await this.git(path, ['commit', '--quiet', '-m', 'Initial commit']);
      } catch (error) {
        refuse(`${path} was created but not finished, and is not registered: ${messageOf(error)}`);
      }
      return this.add(name, path);
    });
  }

  /** What the roots hold that Leeboard does not know: git repos, and plain folders that could become one. */
  async scan(): Promise<ProjectCandidate[]> {
    const roots = await this.roots();
    const registered = await this.registered();
    const known = await Promise.all(registered.flatMap((project) => project.paths).map((path) => realpath(path).catch(() => path)));
    const found: ProjectCandidate[] = [];
    for (const { path } of await discoverProjects(roots)) {
      if (roots.includes(path) || basename(path).startsWith('.')) continue;
      // Leeboard already files everything inside a registered folder under that project.
      if (known.some((other) => contains(other, path))) continue;
      const git = await stat(join(path, '.git')).catch(() => null);
      // A `.git` file is a linked worktree or a submodule: its main repository is the project.
      if (git && !git.isDirectory()) continue;
      const kind = !git ? 'folder' : (await this.hasCommit(path)) ? 'repo' : 'empty-repo';
      // A folder that only groups projects is not one itself, and a repo there would swallow them.
      if (kind === 'folder' && (known.some((other) => contains(path, other)) || (await holdsRepo(path)))) continue;
      found.push({ path, name: suggestedName(path), kind });
    }
    return found;
  }

  /** Register one scanned folder, giving it a repo and a first commit when it has none. */
  register(path: string, name: string): Promise<ProjectOption> {
    return this.exclusive(async () => {
      // Scanned again here: the answer that counts is today's, and it keeps the path inside the roots.
      const candidate = (await this.scan()).find((found) => found.path === path);
      if (!candidate) refuse(`${path} is not an unregistered folder in the project roots`);
      await this.assertNameFree(name);
      if (candidate.kind !== 'repo') {
        try {
          if (candidate.kind === 'folder') await this.git(path, ['init', '--quiet', '--initial-branch=main']);
          await writeFile(join(path, '.gitignore'), '.helmraiser/\n', { flag: 'wx' }).catch((error: unknown) => {
            // The folder's own .gitignore is committed as it is.
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          });
          await this.git(path, ['add', '--', '.gitignore']);
          // Only that file, whatever else is there or already staged: the owner decides what else is committed.
          await this.git(path, ['commit', '--quiet', '-m', 'Initial commit', '--only', '--', '.gitignore']);
        } catch (error) {
          refuse(`${path} is not registered: ${messageOf(error)}`);
        }
      }
      return this.add(name, path);
    });
  }

  private async hasCommit(path: string): Promise<boolean> {
    return this.git(path, ['rev-parse', '--quiet', '--verify', 'HEAD']).then(() => true, () => false);
  }

  /** `lb project add` merges into an existing project of the same name, so a taken name is refused first. */
  private async assertNameFree(name: string): Promise<void> {
    if (name.length > MAX_NAME_LENGTH || !PROJECT_NAME.test(name)) {
      refuse(`"${name}" is not a project name: use letters, digits, ".", "_" and "-", starting with a letter or digit`);
    }
    const taken = (await this.registered()).find((project) => project.name.toLowerCase() === name.toLowerCase());
    if (taken) refuse(`Leeboard already has a project named ${taken.name}`);
  }

  /** Every registered project and path. Unlike the selector's read, a failure is an error: it must not pass for "none". */
  private async registered(): Promise<{ name: string; paths: string[] }[]> {
    const { stdout } = await this.lb(['project', 'list', '--json']);
    let value: unknown;
    try {
      value = JSON.parse(stdout);
    } catch {
      value = null;
    }
    const valid = (entry: unknown): entry is { name: string; paths: string[] } => {
      const { name, paths } = (entry ?? {}) as { name?: unknown; paths?: unknown };
      return typeof name === 'string' && Array.isArray(paths) && paths.every((path) => typeof path === 'string');
    };
    if (!Array.isArray(value) || !value.every(valid)) return refuse('lb project list printed something FunkyOctopus cannot read');
    return value;
  }

  private async add(name: string, path: string): Promise<ProjectOption> {
    await this.lb(['project', 'add', name, `--path=${path}`, '--json']).catch((error: unknown) => {
      refuse(`${path} is ready but not registered: ${messageOf(error)}`);
    });
    return { id: path, name, path, envTier: 'normal' };
  }

  private async lb(args: string[]): Promise<{ stdout: string }> {
    const result = await this.run(args);
    if (result.code === LB_NOT_FOUND) throw new WireCallError('lb was not found on PATH', UNAVAILABLE_CODES.leeboard);
    if (result.code !== 0) refuse(`lb ${args[0]} ${args[1]} failed: ${result.stderr.trim().split('\n')[0] || `exit ${result.code}`}`);
    return result;
  }

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const next = this.last.then(task, task);
    this.last = next.catch(() => undefined);
    return next;
  }
}

function refuse(message: string): never {
  throw new WireCallError(message, PROJECT_REFUSED);
}

function contains(parent: string, child: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

async function holdsRepo(folder: string): Promise<boolean> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isDirectory() && (await stat(join(folder, entry.name, '.git')).catch(() => null))) return true;
  }
  return false;
}

/** The folder's name as a valid project name; the owner can change it before registering. */
function suggestedName(path: string): string {
  return basename(path).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, MAX_NAME_LENGTH) || 'project';
}
