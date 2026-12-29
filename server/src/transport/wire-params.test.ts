import { describe, expect, it } from 'vitest';
import {
  CHAT_IMAGE_LIMITS, HELMRAISER_DROP_CLASSES, HELMRAISER_REPORT_WINDOWS,
  HELMRAISER_STATS_WINDOWS, HELMRAISER_SCOUT_LENSES,
  type WireCalls, type WireStreams,
} from '../../../src/shared/transport/protocol.ts';
import { BAD_PARAMS, WireCallError } from '../../../src/shared/transport/errors.ts';
import { WIRE_PARAMS, WIRE_STREAM_PARAMS } from './wire-params.ts';

// Every parser gets a valid fixture, so shape/unknown-field coverage cannot drift.
const calls: { [M in keyof WireCalls]: WireCalls[M]['params'] } = {
  'system.health': undefined, 'system.upkeep': undefined,
  'claude.status': {}, 'claude.sessions': { root: null },
  'chat.setRoot': { chatId: 'main', path: null }, 'chat.new': { chatId: 'main' },
  'chat.open': { chatId: 'main', path: '/session' }, 'chat.exists': { chatId: 'main', path: '/session' },
  'chat.transcript': { chatId: 'main' }, 'chat.list': { chatId: 'main', root: null },
  'chat.search': { query: 'find' }, 'chat.current': { chatId: 'main' }, 'chat.slots': undefined,
  'chat.create': { kind: 'pi', root: null }, 'chat.close': { chatId: 'main' },
  'chat.commands': { chatId: 'main' }, 'chat.compact': { chatId: 'main' },
  'chat.rename': { chatId: 'main', name: 'name' }, 'projects.discover': undefined,
  'projects.resolve': { path: '/project' }, 'projects.scan': undefined,
  'projects.create': { name: 'thing', root: '/projects' }, 'projects.register': { path: '/project', name: 'thing' },
  'vault.resolve': { requestId: 'request', approved: false },
  'models.list': undefined, 'leeboard.brief': { chatId: 'main' }, 'leeboard.show': { id: 'rule-example-1234' },
  'leeboard.review': undefined, 'leeboard.open': undefined, 'leeboard.holds': undefined,
  'leeboard.asked': { chatId: 'main' }, 'helmraiser.status': undefined,
  'helmraiser.report': { since: '24h' }, 'helmraiser.stats': { since: 'all' },
  'helmraiser.allDrafts': undefined, 'helmraiser.scoutSettings': undefined,
  'helmraiser.setScoutSettings': { lens: 'state', auto: false },
  'helmraiser.resetScoutSettings': { lens: 'docs' }, 'helmraiser.drafts': undefined,
  'helmraiser.requestScouts': { projects: ['/project'] }, 'helmraiser.cancelScouts': { projects: ['/project'] },
  'helmraiser.abort': { projectPath: '/project', runId: 'a1' },
  'helmraiser.plan': { runId: 'a1' }, 'helmraiser.runReview': { runId: 'a1' },
  'helmraiser.log': { runId: 'a1' }, 'helmraiser.approve': { runId: 'a1' }, 'helmraiser.reject': { runId: 'a1' },
  'helmraiser.workerStart': undefined, 'helmraiser.workerStop': undefined,
  'helmraiser.pause': undefined, 'helmraiser.resume': undefined,
  'helmraiser.draft': { project: '/project', title: 'title', text: 'goal' },
  'helmraiser.propose': { path: '/task.md' }, 'helmraiser.queue': { path: '/task.md' },
  'helmraiser.dropDraft': { taskId: 'project:task', reason: 'done' },
  'helmraiser.queueRemove': { taskId: 'project:task' },
  'helmraiser.retry': { runId: 'a1' }, 'helmraiser.rework': { runId: 'a1', rebase: true },
};
const streams: { [M in keyof WireStreams]: WireStreams[M]['params'] } = {
  'chat.send': { chatId: 'main', text: '' }, 'chat.observe': { chatId: 'main' },
  'chat.slotsObserve': undefined, 'helmraiser.observe': undefined,
};
const parsers = { ...WIRE_PARAMS, ...WIRE_STREAM_PARAMS };
const fixtures = { ...calls, ...streams };
const methods = Object.keys(parsers) as (keyof typeof parsers)[];

function rejects(method: keyof typeof parsers, raw: unknown, message: string): void {
  let error: unknown;
  try { parsers[method](raw); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(WireCallError);
  expect(error).toHaveProperty('code', BAD_PARAMS);
  expect(error).toHaveProperty('message', `${method}: ${message}`);
}

describe('wire params rules', () => {
  it('rejects params that are not undefined or a plain object', () => {
    class Instance {}
    for (const method of methods) {
      for (const raw of [null, [], 'string', 0, false, new Date(), new Map(), new Instance()]) {
        rejects(method, raw, 'params must be an object');
      }
      const fixture = fixtures[method];
      expect(parsers[method]({ ...fixture })).toEqual(parsers[method](fixture));
      expect(parsers[method](Object.assign(Object.create(null) as object, fixture))).toEqual(parsers[method](fixture));
      if (fixture === undefined) expect(parsers[method](undefined)).toBeUndefined();
    }
  });

  it('ignores unknown fields', () => {
    for (const method of methods) {
      expect(parsers[method]({ ...fixtures[method], retiredField: null })).toEqual(parsers[method](fixtures[method]));
    }
    expect(WIRE_STREAM_PARAMS['chat.send']({ chatId: 'main', text: '', images: [{ mimeType: 'image/png', data: 'x', extra: 1 }] }))
      .toEqual({ chatId: 'main', text: '', images: [{ mimeType: 'image/png', data: 'x' }] });
  });

  it('rejects a present field of the wrong type instead of dropping it', () => {
    const fields = [
      ['chat.send', 'provider'], ['chat.send', 'model'], ['chat.send', 'effort'],
      ['chat.observe', 'clientId'], ['chat.close', 'force'], ['chat.compact', 'instructions'],
      ['claude.status', 'refreshUsage'], ['chat.search', 'limit'],
      ['helmraiser.retry', 'implement'], ['helmraiser.rework', 'rebase'],
      ['helmraiser.approve', 'note'], ['helmraiser.reject', 'note'], ['helmraiser.rework', 'note'],
      ['helmraiser.stats', 'project'], ['helmraiser.queue', 'origin'],
      ['helmraiser.setScoutSettings', 'auto'], ['helmraiser.setScoutSettings', 'cooldownHours'],
    ] as const;
    for (const [method, field] of fields) {
      expect(() => parsers[method]({ ...fixtures[method], [field]: null })).toThrow(WireCallError);
      if (method !== 'helmraiser.setScoutSettings' || field !== 'auto') {
        const otherRequired = method === 'helmraiser.rework' && field === 'rebase' ? { note: 'fix' } : {};
        expect(parsers[method]({ ...fixtures[method], ...otherRequired, [field]: undefined })).not.toHaveProperty(field);
      }
    }
    for (const field of ['provider', 'model', 'effort']) {
      for (const raw of [0, false, {}, []]) rejects('chat.send', { ...streams['chat.send'], [field]: raw }, `${field} must be a string`);
    }
    expect(WIRE_PARAMS['claude.status'](undefined)).toEqual({});
    expect(WIRE_PARAMS['claude.status']({ refreshUsage: false })).toEqual({ refreshUsage: false });
    expect(WIRE_PARAMS['chat.close']({ chatId: 'main', force: false })).toEqual({ chatId: 'main', force: false });
    expect(WIRE_PARAMS['helmraiser.log']({ runId: 'a1', sinceId: 0 })).toEqual({ runId: 'a1', sinceId: 0 });
    expect(WIRE_PARAMS['helmraiser.dropDraft']({ ...calls['helmraiser.dropDraft'], class: undefined })).not.toHaveProperty('class');
  });

  it('trims identifiers and rejects blank ones', () => {
    const fields = [
      ['chat.new', 'chatId'], ['chat.new', 'clientId'], ['chat.open', 'path'],
      ['chat.list', 'root'], ['chat.create', 'root'], ['chat.setRoot', 'path'],
      ['claude.sessions', 'root'], ['projects.resolve', 'path'],
      ['projects.create', 'name'], ['projects.create', 'root'], ['projects.register', 'path'], ['vault.resolve', 'requestId'],
      ['leeboard.show', 'id'], ['helmraiser.stats', 'project'], ['helmraiser.abort', 'projectPath'],
      ['helmraiser.draft', 'project'], ['helmraiser.propose', 'path'], ['helmraiser.queue', 'path'],
      ['helmraiser.dropDraft', 'taskId'], ['helmraiser.queueRemove', 'taskId'],
    ] as const;
    for (const [method, field] of fields) {
      const value = field === 'id' ? 'rule-example-1234' : '/some path/';
      expect(parsers[method]({ ...fixtures[method], [field]: `  ${value} \n` })).toHaveProperty(field, value);
      expect(() => parsers[method]({ ...fixtures[method], [field]: ' \t' })).toThrow(WireCallError);
    }
    expect(WIRE_PARAMS['helmraiser.requestScouts']({ projects: [' /one ', ' /two/ '] })).toEqual({ projects: ['/one', '/two/'] });
    for (const projects of [[], [' '], ['relative'], ['/bad\0path'], [null]]) {
      expect(() => WIRE_PARAMS['helmraiser.cancelScouts']({ projects })).toThrow(WireCallError);
    }
    expect(WIRE_PARAMS['chat.list']({ chatId: 'main', root: null })).toEqual({ chatId: 'main', root: null });
    expect(WIRE_STREAM_PARAMS['chat.send']({ chatId: ' main ', text: ' text ', provider: ' p ' })).toEqual({ chatId: 'main', text: ' text ', provider: ' p ' });
    expect(WIRE_PARAMS['helmraiser.approve']({ runId: 'a1', note: ' note ' })).toEqual({ runId: 'a1', note: ' note ' });
    expect(WIRE_PARAMS['helmraiser.draft']({ project: ' /project ', title: ' title ', text: ' goal ' })).toEqual({ project: '/project', title: 'title', text: ' goal ' });
    expect(WIRE_PARAMS['chat.compact']({ chatId: 'main', instructions: '  ' })).toEqual({ chatId: 'main' });
    expect(WIRE_PARAMS['chat.compact']({ chatId: 'main', instructions: ' focus ' })).toEqual({ chatId: 'main', instructions: 'focus' });
    expect(WIRE_PARAMS['chat.rename']({ chatId: 'main', name: ' name ' })).toEqual({ chatId: 'main', name: 'name' });
    expect(WIRE_PARAMS['chat.search']({ query: ' query ' })).toEqual({ query: 'query' });
  });

  it('applies one run id rule to every helmraiser method that takes a run id', () => {
    const methods = ['helmraiser.log', 'helmraiser.retry', 'helmraiser.rework', 'helmraiser.approve', 'helmraiser.reject', 'helmraiser.plan', 'helmraiser.runReview', 'helmraiser.abort'] as const;
    for (const method of methods) {
      for (const runId of ['a', 'ABC-123', '01234567-89ab-4cde-8123-0123456789ab']) {
        expect(WIRE_PARAMS[method]({ ...calls[method], runId: ` ${runId} ` })).toHaveProperty('runId', runId);
      }
      for (const runId of [undefined, null, 1, '', ' ', '--help', '/tmp/x', 'run-1', 'g123', 'a'.repeat(37)]) {
        rejects(method, { ...calls[method], runId }, 'runId must be a run id prefix');
      }
    }
  });

  it('takes window and lens literals from the protocol constants', () => {
    const cases = [
      ['helmraiser.report', 'since', HELMRAISER_REPORT_WINDOWS],
      ['helmraiser.stats', 'since', HELMRAISER_STATS_WINDOWS],
      ['helmraiser.setScoutSettings', 'lens', HELMRAISER_SCOUT_LENSES],
      ['helmraiser.resetScoutSettings', 'lens', HELMRAISER_SCOUT_LENSES],
      ['helmraiser.requestScouts', 'lens', HELMRAISER_SCOUT_LENSES],
      ['helmraiser.cancelScouts', 'lens', HELMRAISER_SCOUT_LENSES],
      ['helmraiser.dropDraft', 'class', HELMRAISER_DROP_CLASSES],
    ] as const;
    for (const [method, field, values] of cases) {
      for (const value of values) expect(WIRE_PARAMS[method]({ ...calls[method], [field]: value })).toHaveProperty(field, value);
      for (const value of ['typo', ` ${values[0]} `, null, 0, false]) {
        rejects(method, { ...calls[method], [field]: value }, `${field} must be one of ${values.join(', ')}`);
      }
    }
  });

  it('rejects every bad input with bad_params and a message naming the method and field', () => {
    rejects('helmraiser.drafts', [], 'params must be an object');
    rejects('chat.exists', { chatId: 'main', path: '' }, 'path must be a non-empty string');
    rejects('vault.resolve', { requestId: 'request', approved: 0 }, 'approved must be a boolean');
    rejects('chat.send', { chatId: 'main', text: 0 }, 'text must be a string');
    rejects('chat.send', { chatId: 'main', text: '', images: [null] }, 'images[0] must be an object');
    rejects('chat.send', { chatId: 'main', text: '', images: [{ mimeType: 'text/plain', data: 'x' }] }, 'images[0].mimeType must be image/*');
    rejects('chat.send', { chatId: 'main', text: '', images: [{ mimeType: 'image/png', data: '' }] }, 'images[0].data must be a non-empty base64 string');
    rejects('chat.search', { query: 'x', limit: 0 }, 'limit must be a positive integer');
    for (const sinceId of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, Infinity]) rejects('helmraiser.log', { runId: 'a1', sinceId }, 'sinceId must be a non-negative integer');
    rejects('helmraiser.rework', { runId: 'a1', note: ' ' }, 'note must be non-empty unless rebase is true');
    rejects('helmraiser.setScoutSettings', { lens: 'state' }, 'params must include auto or cooldownHours');
    for (const cooldownHours of [0, -1, NaN, Infinity]) rejects('helmraiser.setScoutSettings', { lens: 'state', cooldownHours }, 'cooldownHours must be finite and greater than zero');
    const image = { mimeType: 'image/png', data: 'x'.repeat(CHAT_IMAGE_LIMITS.base64Length) };
    expect(WIRE_STREAM_PARAMS['chat.send']({ chatId: 'main', text: '', images: Array.from({ length: CHAT_IMAGE_LIMITS.count }, () => image) })).toHaveProperty('images.length', CHAT_IMAGE_LIMITS.count);
    rejects('chat.send', { chatId: 'main', text: '', images: [ { ...image, data: image.data + 'x' } ] }, `images[0].data exceeds ${CHAT_IMAGE_LIMITS.base64Length} base64 characters`);
    rejects('chat.send', { chatId: 'main', text: '', images: Array.from({ length: CHAT_IMAGE_LIMITS.count + 1 }, () => image) }, `images at most ${CHAT_IMAGE_LIMITS.count} images`);
    expect(WIRE_STREAM_PARAMS['chat.send']({ chatId: 'main', text: '', images: [] })).not.toHaveProperty('images');
    expect(WIRE_PARAMS['helmraiser.draft']({ project: '/p', title: 'x'.repeat(120), text: 'x'.repeat(20_000) })).toHaveProperty('text.length', 20_000);
    rejects('helmraiser.draft', { project: '/p', title: 'x'.repeat(121), text: 'x' }, 'title is longer than 120 characters');
    rejects('helmraiser.draft', { project: '/p', title: 'x', text: 'x'.repeat(20_001) }, 'text is longer than 20,000 characters');
    expect(WIRE_PARAMS['helmraiser.rework']({ runId: 'a1', note: 'x'.repeat(20_000) })).toHaveProperty('note.length', 20_000);
    rejects('helmraiser.rework', { runId: 'a1', note: 'x'.repeat(20_001) }, 'note is longer than 20,000 characters');
  });
});
