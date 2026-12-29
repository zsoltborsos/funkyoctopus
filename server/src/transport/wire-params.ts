import { isAbsolute } from 'node:path';
import {
  CHAT_IMAGE_LIMITS,
  HELMRAISER_DROP_CLASSES,
  HELMRAISER_REPORT_WINDOWS,
  HELMRAISER_STATS_WINDOWS,
  HELMRAISER_SCOUT_LENSES,
  type ChatImageAttachment,
  type WireCalls,
  type WireStreams,
} from '../../../src/shared/transport/protocol.ts';
import { BAD_PARAMS, WireCallError } from '../../../src/shared/transport/errors.ts';
import { isEntryId } from '../leeboard/reads.ts';

export type ParamsParser<P> = (raw: unknown) => P;

// No-params methods intentionally return undefined rather than an empty record.
type ParsedParams<P> = [P] extends [Record<string, never> | undefined] ? undefined : P;

/** Check inferred output types and table keys before widening; exported for type tests. */
export type CompleteParamsParsers<
  Contract extends { [M in keyof Contract]: { params: unknown } },
  // This constraint checks parsed -> declared assignability and missing methods.
  Parsers extends { [M in keyof Contract]: ParamsParser<Contract[M]['params']> },
> = {
  readonly [M in keyof Contract]: [
    Exclude<keyof ParsedParams<ReturnType<Parsers[M]>>, keyof ParsedParams<Contract[M]['params']>>
    | Exclude<keyof ParsedParams<Contract[M]['params']>, keyof ParsedParams<ReturnType<Parsers[M]>>>,
  ] extends [never]
    // Check declared -> parsed too: a widened protocol field needs a parser update.
    ? [ParsedParams<Contract[M]['params']>] extends [ParsedParams<ReturnType<Parsers[M]>>] ? Parsers[M] : never
    : never;
} & { readonly [M in Exclude<keyof Parsers, keyof Contract>]: never };

function fail(method: string, field: string, problem: string): never {
  throw new WireCallError(`${method}: ${field} ${problem}`, BAD_PARAMS);
}

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null) return false;
  const prototype: unknown = Object.getPrototypeOf(raw);
  return prototype === Object.prototype || prototype === null;
}

function objectParams(method: string, raw: unknown): Record<string, unknown> {
  if (raw === undefined) return {};
  if (!isPlainObject(raw)) fail(method, 'params', 'must be an object');
  return raw;
}

function string(method: string, field: string, raw: unknown): string {
  if (typeof raw !== 'string') fail(method, field, 'must be a string');
  return raw;
}

function identifier(method: string, field: string, raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) fail(method, field, 'must be a non-empty string');
  return raw.trim();
}

function nullableIdentifier(method: string, field: string, raw: unknown): string | null {
  if (raw === null) return null;
  if (typeof raw !== 'string' || !raw.trim()) fail(method, field, 'must be a non-empty string or null');
  return raw.trim();
}

function boolean(method: string, field: string, raw: unknown): boolean {
  if (typeof raw !== 'boolean') fail(method, field, 'must be a boolean');
  return raw;
}

function literalOf<const T extends readonly string[]>(method: string, field: string, raw: unknown, values: T): T[number] {
  const value = values.find((value) => value === raw);
  if (value === undefined) fail(method, field, `must be one of ${values.join(', ')}`);
  return value;
}

/** Omit absent optional fields, including explicitly supplied undefined. */
function optional<K extends string, T>(key: K, raw: unknown, read: (raw: unknown) => T): { [P in K]?: T } {
  return raw === undefined ? {} : { [key]: read(raw) } as { [P in K]?: T };
}

function parser<P>(method: string, read: (p: Record<string, unknown>) => P): ParamsParser<P> {
  return (raw) => read(objectParams(method, raw));
}

function noParams(method: string): ParamsParser<undefined> {
  return parser(method, () => undefined);
}

function chatId(method: string, p: Record<string, unknown>): { chatId: string } {
  return { chatId: identifier(method, 'chatId', p.chatId) };
}

function clientId(method: string, p: Record<string, unknown>): { clientId?: string } {
  return optional('clientId', p.clientId, (raw) => identifier(method, 'clientId', raw));
}

/** The CLI accepts a full UUID or any unique hexadecimal prefix. */
function runId(method: string, raw: unknown): string {
  if (typeof raw !== 'string' || !/^[0-9a-f][0-9a-f-]{0,35}$/i.test(raw.trim())) {
    fail(method, 'runId', 'must be a run id prefix');
  }
  return raw.trim();
}

function notedAction(method: string): ParamsParser<{ runId: string; note?: string }> {
  return parser(method, (p) => {
    const id = runId(method, p.runId);
    const note = p.note === undefined ? undefined : string(method, 'note', p.note);
    return { runId: id, ...(note?.trim() ? { note } : {}) };
  });
}

function scoutProjects(method: string, raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) fail(method, 'projects', 'must be a non-empty array of absolute project paths');
  return raw.map((raw: unknown, index) => {
    const project = identifier(method, `projects[${index}]`, raw);
    if (!isAbsolute(project) || project.includes('\0')) fail(method, `projects[${index}]`, 'must be an absolute project path without NUL');
    return project;
  });
}

function scouts(method: string) {
  return parser(method, (p) => ({
    projects: scoutProjects(method, p.projects),
    ...optional('lens', p.lens, (raw) => literalOf(method, 'lens', raw, HELMRAISER_SCOUT_LENSES)),
  }));
}

function images(method: string, raw: unknown): ChatImageAttachment[] {
  if (!Array.isArray(raw)) fail(method, 'images', 'must be an array');
  if (raw.length > CHAT_IMAGE_LIMITS.count) fail(method, 'images', `at most ${CHAT_IMAGE_LIMITS.count} images`);
  return raw.map((item: unknown, index) => {
    const field = `images[${index}]`;
    if (!isPlainObject(item)) fail(method, field, 'must be an object');
    const { mimeType, data } = item;
    if (typeof mimeType !== 'string' || !mimeType.startsWith('image/')) fail(method, `${field}.mimeType`, 'must be image/*');
    if (typeof data !== 'string' || !data) fail(method, `${field}.data`, 'must be a non-empty base64 string');
    if (data.length > CHAT_IMAGE_LIMITS.base64Length) fail(method, `${field}.data`, `exceeds ${CHAT_IMAGE_LIMITS.base64Length} base64 characters`);
    return { mimeType, data };
  });
}

const callParsers = {
  'system.health': noParams('system.health'),
  'system.upkeep': noParams('system.upkeep'),
  'claude.status': parser('claude.status', (p) => optional('refreshUsage', p.refreshUsage, (raw) => boolean('claude.status', 'refreshUsage', raw))),
  'claude.sessions': parser('claude.sessions', (p) => ({ root: nullableIdentifier('claude.sessions', 'root', p.root) })),
  'chat.setRoot': parser('chat.setRoot', (p) => ({ ...chatId('chat.setRoot', p), path: nullableIdentifier('chat.setRoot', 'path', p.path), ...clientId('chat.setRoot', p) })),
  'chat.new': parser('chat.new', (p) => ({ ...chatId('chat.new', p), ...clientId('chat.new', p) })),
  'chat.open': parser('chat.open', (p) => ({ ...chatId('chat.open', p), path: identifier('chat.open', 'path', p.path), ...clientId('chat.open', p) })),
  'chat.exists': parser('chat.exists', (p) => ({ ...chatId('chat.exists', p), path: identifier('chat.exists', 'path', p.path) })),
  'chat.transcript': parser('chat.transcript', (p) => chatId('chat.transcript', p)),
  'chat.list': parser('chat.list', (p) => ({ ...chatId('chat.list', p), root: nullableIdentifier('chat.list', 'root', p.root) })),
  'chat.search': parser('chat.search', (p) => ({
    query: identifier('chat.search', 'query', p.query),
    ...optional('limit', p.limit, (raw) => {
      if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) fail('chat.search', 'limit', 'must be a positive integer');
      return raw;
    }),
  })),
  'chat.current': parser('chat.current', (p) => chatId('chat.current', p)),
  'chat.slots': noParams('chat.slots'),
  'chat.create': parser('chat.create', (p) => ({
    kind: literalOf('chat.create', 'kind', p.kind, ['pi', 'claude-code']),
    root: nullableIdentifier('chat.create', 'root', p.root),
    ...clientId('chat.create', p),
  })),
  'chat.close': parser('chat.close', (p) => ({ ...chatId('chat.close', p), ...optional('force', p.force, (raw) => boolean('chat.close', 'force', raw)), ...clientId('chat.close', p) })),
  'chat.commands': parser('chat.commands', (p) => chatId('chat.commands', p)),
  'chat.compact': parser('chat.compact', (p) => {
    const id = chatId('chat.compact', p);
    const instructions = p.instructions === undefined ? undefined : string('chat.compact', 'instructions', p.instructions).trim();
    return { ...id, ...(instructions ? { instructions } : {}), ...clientId('chat.compact', p) };
  }),
  'chat.rename': parser('chat.rename', (p) => ({ ...chatId('chat.rename', p), name: identifier('chat.rename', 'name', p.name) })),
  'projects.discover': noParams('projects.discover'),
  'projects.resolve': parser('projects.resolve', (p) => ({ path: identifier('projects.resolve', 'path', p.path) })),
  'projects.scan': noParams('projects.scan'),
  'projects.create': parser('projects.create', (p) => ({ name: identifier('projects.create', 'name', p.name), root: identifier('projects.create', 'root', p.root) })),
  'projects.register': parser('projects.register', (p) => ({ path: identifier('projects.register', 'path', p.path), name: identifier('projects.register', 'name', p.name) })),
  'vault.resolve': parser('vault.resolve', (p) => ({ requestId: identifier('vault.resolve', 'requestId', p.requestId), approved: boolean('vault.resolve', 'approved', p.approved) })),
  'models.list': noParams('models.list'),
  'leeboard.brief': parser('leeboard.brief', (p) => chatId('leeboard.brief', p)),
  'leeboard.show': parser('leeboard.show', (p) => {
    const id = identifier('leeboard.show', 'id', p.id);
    if (!isEntryId(id)) fail('leeboard.show', 'id', 'must name a Leeboard entry');
    return { id };
  }),
  'leeboard.review': noParams('leeboard.review'),
  'leeboard.open': noParams('leeboard.open'),
  'leeboard.holds': noParams('leeboard.holds'),
  'leeboard.asked': parser('leeboard.asked', (p) => chatId('leeboard.asked', p)),
  'helmraiser.status': noParams('helmraiser.status'),
  'helmraiser.report': parser('helmraiser.report', (p) => ({ since: literalOf('helmraiser.report', 'since', p.since, HELMRAISER_REPORT_WINDOWS) })),
  'helmraiser.stats': parser('helmraiser.stats', (p) => ({ since: literalOf('helmraiser.stats', 'since', p.since, HELMRAISER_STATS_WINDOWS), ...optional('project', p.project, (raw) => identifier('helmraiser.stats', 'project', raw)) })),
  'helmraiser.allDrafts': noParams('helmraiser.allDrafts'),
  'helmraiser.scoutSettings': noParams('helmraiser.scoutSettings'),
  'helmraiser.setScoutSettings': parser('helmraiser.setScoutSettings', (p) => {
    const method = 'helmraiser.setScoutSettings';
    const lens = literalOf(method, 'lens', p.lens, HELMRAISER_SCOUT_LENSES);
    const auto = optional('auto', p.auto, (raw) => boolean(method, 'auto', raw));
    const cooldownHours = optional('cooldownHours', p.cooldownHours, (raw) => {
      if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) fail(method, 'cooldownHours', 'must be finite and greater than zero');
      return raw;
    });
    if (p.auto === undefined && p.cooldownHours === undefined) fail(method, 'params', 'must include auto or cooldownHours');
    return { lens, ...auto, ...cooldownHours };
  }),
  'helmraiser.resetScoutSettings': parser('helmraiser.resetScoutSettings', (p) => ({ lens: literalOf('helmraiser.resetScoutSettings', 'lens', p.lens, HELMRAISER_SCOUT_LENSES) })),
  'helmraiser.drafts': noParams('helmraiser.drafts'),
  'helmraiser.requestScouts': scouts('helmraiser.requestScouts'),
  'helmraiser.cancelScouts': scouts('helmraiser.cancelScouts'),
  'helmraiser.abort': parser('helmraiser.abort', (p) => ({ projectPath: identifier('helmraiser.abort', 'projectPath', p.projectPath), runId: runId('helmraiser.abort', p.runId) })),
  'helmraiser.plan': parser('helmraiser.plan', (p) => ({ runId: runId('helmraiser.plan', p.runId) })),
  'helmraiser.runReview': parser('helmraiser.runReview', (p) => ({ runId: runId('helmraiser.runReview', p.runId) })),
  'helmraiser.log': parser('helmraiser.log', (p) => ({
    runId: runId('helmraiser.log', p.runId),
    ...optional('sinceId', p.sinceId, (raw) => {
      if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) fail('helmraiser.log', 'sinceId', 'must be a non-negative integer');
      return raw;
    }),
  })),
  'helmraiser.approve': notedAction('helmraiser.approve'),
  'helmraiser.reject': notedAction('helmraiser.reject'),
  'helmraiser.workerStart': noParams('helmraiser.workerStart'),
  'helmraiser.workerStop': noParams('helmraiser.workerStop'),
  'helmraiser.pause': noParams('helmraiser.pause'),
  'helmraiser.resume': noParams('helmraiser.resume'),
  'helmraiser.draft': parser('helmraiser.draft', (p) => {
    const method = 'helmraiser.draft';
    const project = identifier(method, 'project', p.project);
    const title = identifier(method, 'title', p.title);
    const text = string(method, 'text', p.text);
    if (!text.trim()) fail(method, 'text', 'must be a non-empty string');
    if (title.length > 120) fail(method, 'title', 'is longer than 120 characters');
    if (text.length > 20_000) fail(method, 'text', 'is longer than 20,000 characters');
    return { project, title, text };
  }),
  'helmraiser.propose': parser('helmraiser.propose', (p) => ({ path: identifier('helmraiser.propose', 'path', p.path) })),
  'helmraiser.queue': parser('helmraiser.queue', (p) => ({
    path: identifier('helmraiser.queue', 'path', p.path),
    ...optional('origin', p.origin, (raw) => {
      const origin = string('helmraiser.queue', 'origin', raw);
      if (!origin.trim()) fail('helmraiser.queue', 'origin', 'must be a non-empty string');
      return origin;
    }),
  })),
  'helmraiser.dropDraft': parser('helmraiser.dropDraft', (p) => ({
    taskId: identifier('helmraiser.dropDraft', 'taskId', p.taskId),
    reason: identifier('helmraiser.dropDraft', 'reason', p.reason),
    ...optional('class', p.class, (raw) => literalOf('helmraiser.dropDraft', 'class', raw, HELMRAISER_DROP_CLASSES)),
  })),
  'helmraiser.queueRemove': parser('helmraiser.queueRemove', (p) => ({ taskId: identifier('helmraiser.queueRemove', 'taskId', p.taskId) })),
  'helmraiser.retry': parser('helmraiser.retry', (p) => ({ runId: runId('helmraiser.retry', p.runId), ...optional('implement', p.implement, (raw) => boolean('helmraiser.retry', 'implement', raw)) })),
  'helmraiser.rework': parser('helmraiser.rework', (p) => {
    const method = 'helmraiser.rework';
    const id = runId(method, p.runId);
    const note = p.note === undefined ? undefined : string(method, 'note', p.note).trim();
    const rebase = optional('rebase', p.rebase, (raw) => boolean(method, 'rebase', raw));
    if (note && note.length > 20_000) fail(method, 'note', 'is longer than 20,000 characters');
    if (!note && p.rebase !== true) fail(method, 'note', 'must be non-empty unless rebase is true');
    return { runId: id, ...(note ? { note } : {}), ...rebase };
  }),
};

// Keep this check on the inferred table: contextual typing would hide omitted optional fields.
export const WIRE_PARAMS: { readonly [M in keyof WireCalls]: ParamsParser<WireCalls[M]['params']> } =
  callParsers satisfies CompleteParamsParsers<WireCalls, typeof callParsers>;

const streamParsers = {
  'chat.send': parser('chat.send', (p) => {
    const id = chatId('chat.send', p);
    const text = string('chat.send', 'text', p.text);
    const attachments = p.images === undefined ? [] : images('chat.send', p.images);
    return {
      ...id, text,
      ...optional('provider', p.provider, (raw) => string('chat.send', 'provider', raw)),
      ...optional('model', p.model, (raw) => string('chat.send', 'model', raw)),
      ...optional('effort', p.effort, (raw) => string('chat.send', 'effort', raw)),
      ...(attachments.length ? { images: attachments } : {}),
      ...clientId('chat.send', p),
    };
  }),
  'chat.observe': parser('chat.observe', (p) => ({ ...chatId('chat.observe', p), ...clientId('chat.observe', p) })),
  'chat.slotsObserve': noParams('chat.slotsObserve'),
  'helmraiser.observe': noParams('helmraiser.observe'),
};

export const WIRE_STREAM_PARAMS: { readonly [M in keyof WireStreams]: ParamsParser<WireStreams[M]['params']> } =
  streamParsers satisfies CompleteParamsParsers<WireStreams, typeof streamParsers>;
