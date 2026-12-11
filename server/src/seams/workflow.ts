import { realpath, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join } from 'node:path';
import type { MethodRegistry } from '../transport/registry.ts';
import type { HelmraiserFactory } from '../helmraiser/factory.ts';
import type { HelmraiserCli } from '../helmraiser/cli.ts';
import { readHelmraiserPlan } from '../helmraiser/plan.ts';
import { readHelmraiserRunReview } from '../helmraiser/run-review.ts';
import { config } from '../config.ts';
import { knownProjects } from '../projects/registry.ts';
import { defaultLbRunner, type LbCliRunner } from '../leeboard/cli.ts';
import { BAD_PROJECT, BAD_TASK_PATH, WireCallError } from '../../../src/shared/transport/errors.ts';

/**
 * A task path is only usable when it is an absolute, canonical, regular `.md`
 * file whose direct parent is `<canonical-project>/.helmraiser/tasks`, where the
 * project is one known now or one this seam successfully drafted against.
 *
 * The submitted path is resolved with `realpath()` first, so `..` segments and
 * symlinks (file or parent directory) cannot smuggle the file somewhere else.
 * The expected `.helmraiser/tasks` directory itself is never canonicalized: a
 * symlinked task directory pointing outside the project must be rejected.
 */
async function guardedTaskPath(
  submitted: string,
  rememberedProjects: Set<string>,
  run: LbCliRunner,
): Promise<string> {
  if (!isAbsolute(submitted)) {
    throw new WireCallError('task path must be absolute', BAD_TASK_PATH);
  }
  let canonical: string;
  try {
    canonical = await realpath(submitted);
  } catch {
    throw new WireCallError(`task path does not exist: ${submitted}`, BAD_TASK_PATH);
  }
  const file = await stat(canonical).catch(() => null);
  if (!file?.isFile()) {
    throw new WireCallError(`task path is not a file: ${submitted}`, BAD_TASK_PATH);
  }
  if (extname(canonical) !== '.md') {
    throw new WireCallError(`task path is not a .md file: ${submitted}`, BAD_TASK_PATH);
  }

  const registry = await knownProjects(run).catch(() => []);
  const roots = new Set(rememberedProjects);
  for (const project of registry) {
    try {
      roots.add(await realpath(project.path));
    } catch {
      // A vanished registry project authorizes nothing.
    }
  }
  const parent = dirname(canonical);
  for (const root of roots) {
    if (parent === join(root, '.helmraiser', 'tasks')) return canonical;
  }
  throw new WireCallError(`task path is not inside a known project's tasks: ${submitted}`, BAD_TASK_PATH);
}

/** Helmraiser is observed and driven through the CLI; the factory is the abort path. */
export function registerWorkflowSeam(
  registry: MethodRegistry,
  factory: HelmraiserFactory,
  cli: HelmraiserCli,
  run: LbCliRunner = defaultLbRunner,
  helmraiserDataDir: string = config.helmraiserDataDir,
): void {
  // Canonical project roots this registration has successfully drafted into;
  // propose/queue stay authorized for them even if the registry read fails later.
  const draftedProjects = new Set<string>();

  registry
    .call('helmraiser.status', () => cli.status())
    .call('helmraiser.report', (params) => cli.report(params.since))
    .call('helmraiser.stats', (params) => {
      const { since, project } = params;
      return project === undefined ? cli.stats(since) : cli.stats(since, project);
    })
    .call('helmraiser.drafts', () => cli.drafts())
    .call('helmraiser.allDrafts', () => cli.allDrafts())
    .call('helmraiser.scoutSettings', () => cli.scoutSettings())
    .call('helmraiser.setScoutSettings', (params) => cli.setScoutSettings(params))
    .call('helmraiser.resetScoutSettings', (params) => cli.resetScoutSettings(params.lens))
    .call('helmraiser.requestScouts', (params) => {
      const { projects, lens } = params;
      return lens === undefined ? cli.requestScouts(projects) : cli.requestScouts(projects, lens);
    })
    .call('helmraiser.cancelScouts', (params) => {
      const { projects, lens } = params;
      return lens === undefined ? cli.cancelScouts(projects) : cli.cancelScouts(projects, lens);
    })
    .call('helmraiser.abort', (params) => factory.abort(params).finally(() => cli.invalidateStatus()))
    .call('helmraiser.plan', (params) => readHelmraiserPlan(params.runId, helmraiserDataDir))
    .call('helmraiser.runReview', (params) => readHelmraiserRunReview(params.runId, helmraiserDataDir))
    .call('helmraiser.log', (params) => {
      const { runId, sinceId } = params;
      return sinceId === undefined ? cli.log(runId) : cli.log(runId, sinceId);
    })
    .call('helmraiser.approve', (params) => {
      const { runId, note } = params;
      return cli.approve(runId, note);
    })
    .call('helmraiser.reject', (params) => {
      const { runId, note } = params;
      return cli.reject(runId, note);
    })
    .call('helmraiser.workerStart', () => cli.startWorker())
    .call('helmraiser.workerStop', () => cli.stopWorker())
    .call('helmraiser.pause', () => cli.pause())
    .call('helmraiser.resume', () => cli.resume())
    .call('helmraiser.draft', async (params) => {
      const { project, title, text } = params;
      const known = await knownProjects(run).catch(() => []);
      if (!known.some((entry) => entry.path === project)) {
        throw new WireCallError(`unknown project: ${project}`, BAD_PROJECT);
      }
      const result = await cli.draft(project, title, text);
      // Only a real CLI success authorizes the project for later propose/queue.
      draftedProjects.add(await realpath(project));
      return result;
    })
    .call('helmraiser.propose', async (params) => {
      const canonical = await guardedTaskPath(params.path, draftedProjects, run);
      return cli.propose(canonical);
    })
    .call('helmraiser.queue', async (params) => {
      const { path, origin } = params;
      const canonical = await guardedTaskPath(path, draftedProjects, run);
      return cli.queue(canonical, origin);
    })
    .call('helmraiser.dropDraft', (params) => {
      const { taskId, reason, class: dropClass } = params;
      return dropClass ? cli.dropDraft(taskId, reason, dropClass) : cli.dropDraft(taskId, reason);
    })
    .call('helmraiser.queueRemove', (params) => cli.queueRemove(params.taskId))
    .call('helmraiser.retry', (params) => {
      const { runId, implement } = params;
      return cli.retry(runId, implement === true);
    })
    .call('helmraiser.rework', (params) => {
      const { runId, note, rebase } = params;
      return cli.rework(runId, note, rebase === true);
    });
}
