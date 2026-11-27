import type { ChatChunk, ProjectOption, WireCalls, WireStreams } from '../../../src/shared/transport/protocol.ts';
import type { FoClient } from '../cli/fo-client.ts';
import { MethodRegistry } from './registry.ts';
import { WIRE_PARAMS, WIRE_STREAM_PARAMS, type CompleteParamsParsers, type ParamsParser } from './wire-params.ts';

const project: ProjectOption = {
  id: 'fo',
  name: 'FunkyOctopus',
  path: '/work/fo',
  envTier: 'normal',
};

/** Compile-only assertions for sidecar registration and CLI call contracts. */
export function assertSidecarWireContract(registry: MethodRegistry, client: FoClient): void {
  registry.call('projects.resolve', () => project);
  registry.call('projects.resolve', async () => Promise.resolve(project));

  // @ts-expect-error — registrations must use exact WireCalls keys.
  registry.call('projects.resovle', () => project);
  // @ts-expect-error — handler params must match the selected method.
  registry.call('projects.resolve', (_params: { root: null }) => project);
  // @ts-expect-error — synchronous handler results must match the map.
  registry.call('projects.resolve', () => 'not a project');
  // @ts-expect-error — asynchronous handler results must match the map.
  registry.call('projects.resolve', async () => Promise.resolve('not a project'));

  async function* textChunks(text: string): AsyncIterable<ChatChunk> {
    await Promise.resolve();
    yield { kind: 'text', delta: text };
  }

  async function* wrongChunks(): AsyncIterable<number> {
    await Promise.resolve();
    yield 42;
  }

  registry.stream('chat.send', (params, ctx) => {
    void ctx.signal;
    return textChunks(params.text);
  });

  // @ts-expect-error — registrations must use exact WireStreams keys.
  registry.stream('chat.sned', () => textChunks('ok'));
  // @ts-expect-error — handler params must match the selected stream.
  registry.stream('chat.send', (_params: { text: number }) => textChunks('ok'));
  // @ts-expect-error — yielded chunks must match the selected stream.
  registry.stream('chat.send', () => wrongChunks());

  const resolved: Promise<ProjectOption> = client.call(
    'projects.resolve',
    { path: '/work/fo' },
  );
  // @ts-expect-error — CLI method names must be exact WireCalls keys.
  void client.call('projects.resovle', { path: '/work/fo' });
  // @ts-expect-error — CLI params must match the selected method.
  void client.call('projects.resolve', { root: null });

  const parsedPath: { path: string } = WIRE_PARAMS['projects.resolve']({ path: '/work/fo' });
  const parsedText: string = WIRE_STREAM_PARAMS['chat.send']({ chatId: 'main', text: '' }).text;
  // @ts-expect-error — a parser cannot return a different method's params.
  const wrongParser: ParamsParser<{ path: string }> = WIRE_PARAMS['chat.current'];
  // Simulate adding an optional protocol field without changing its parser.
  type ExtendedCalls = Omit<WireCalls, 'chat.exists'> & {
    'chat.exists': { params: WireCalls['chat.exists']['params'] & { clientId?: string } };
  };
  const stillAssignable: ParamsParser<ExtendedCalls['chat.exists']['params']> = WIRE_PARAMS['chat.exists'];
  // @ts-expect-error — assignability alone misses the newly declared optional field.
  const missingNewField: CompleteParamsParsers<ExtendedCalls, typeof WIRE_PARAMS> = WIRE_PARAMS;

  const omittedCallField = { ...WIRE_PARAMS, 'chat.new': () => ({ chatId: 'main' }) };
  // @ts-expect-error — an existing optional clientId must not disappear from a call parser.
  const missingCallField: CompleteParamsParsers<WireCalls, typeof omittedCallField> = omittedCallField;
  const omittedStreamField = { ...WIRE_STREAM_PARAMS, 'chat.observe': () => ({ chatId: 'main' }) };
  // @ts-expect-error — stream parsers must cover optional fields too.
  const missingStreamField: CompleteParamsParsers<WireStreams, typeof omittedStreamField> = omittedStreamField;
  const extraField = { ...WIRE_PARAMS, 'chat.exists': () => ({ chatId: 'main', path: '/session', retired: true }) };
  // @ts-expect-error — inferred output keys must not include undeclared fields either.
  const undeclaredField: CompleteParamsParsers<WireCalls, typeof extraField> = extraField;
  void [parsedPath, parsedText, wrongParser, stillAssignable, missingNewField, missingCallField, missingStreamField, undeclaredField];
  void resolved;
}

/** Inferred parser tables must track field types and method retirement too. */
export function assertExactWireParamsContract(): void {
  type WidenedCalls = Omit<WireCalls, 'chat.create'> & {
    'chat.create': {
      params: Omit<WireCalls['chat.create']['params'], 'kind'> & {
        kind: WireCalls['chat.create']['params']['kind'] | 'another-engine';
      };
    };
  };
  // @ts-expect-error — an unchanged parser cannot cover a new engine kind.
  const narrowCall: CompleteParamsParsers<WidenedCalls, typeof WIRE_PARAMS> = WIRE_PARAMS;

  type WidenedStreams = Omit<WireStreams, 'chat.send'> & {
    'chat.send': {
      params: Omit<WireStreams['chat.send']['params'], 'effort'> & { effort?: string | null };
    };
  };
  // @ts-expect-error — optional field types must match in both directions too.
  const narrowStream: CompleteParamsParsers<WidenedStreams, typeof WIRE_STREAM_PARAMS> = WIRE_STREAM_PARAMS;

  type RetiredCalls = Omit<WireCalls, 'chat.exists'>;
  // @ts-expect-error — retiring a call must also retire its parser.
  const staleCall: CompleteParamsParsers<RetiredCalls, typeof WIRE_PARAMS> = WIRE_PARAMS;
  type RetiredStreams = Omit<WireStreams, 'chat.observe'>;
  // @ts-expect-error — retiring a stream must also retire its parser.
  const staleStream: CompleteParamsParsers<RetiredStreams, typeof WIRE_STREAM_PARAMS> = WIRE_STREAM_PARAMS;

  const missingCall: Omit<typeof WIRE_PARAMS, 'chat.exists'> = WIRE_PARAMS;
  // @ts-expect-error — every declared call must have a parser.
  const incompleteCall: CompleteParamsParsers<WireCalls, typeof missingCall> = missingCall;
  const missingStream: Omit<typeof WIRE_STREAM_PARAMS, 'chat.observe'> = WIRE_STREAM_PARAMS;
  // @ts-expect-error — every declared stream must have a parser.
  const incompleteStream: CompleteParamsParsers<WireStreams, typeof missingStream> = missingStream;

  const noParamsCall = { ...WIRE_PARAMS, 'system.health': () => undefined };
  const validCall: CompleteParamsParsers<WireCalls, typeof noParamsCall> = noParamsCall;
  const noParamsStream = { ...WIRE_STREAM_PARAMS, 'helmraiser.observe': () => undefined };
  const validStream: CompleteParamsParsers<WireStreams, typeof noParamsStream> = noParamsStream;
  void [narrowCall, narrowStream, staleCall, staleStream, incompleteCall, incompleteStream, validCall, validStream];
}
