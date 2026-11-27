import type { WireCalls, WireStreams } from '../../../src/shared/transport/protocol.ts';
import { WIRE_PARAMS, WIRE_STREAM_PARAMS } from './wire-params.ts';

/**
 * The method table the transport dispatches against. Seams register handlers
 * here at boot; the transport never knows what a method does, only how to route
 * to it. Two shapes: `call` resolves one value, `stream` yields many.
 *
 * Dispatch params remain `unknown` — the wire can't be trusted — but the
 * parser table validates them before each registered handler runs.
 */

export interface CallContext {
  /** Aborted when the client cancels or disconnects mid-flight. */
  readonly signal: AbortSignal;
}

export type CallHandler = (params: unknown, ctx: CallContext) => unknown;
export type StreamHandler = (params: unknown, ctx: CallContext) => AsyncIterable<unknown>;

type WireCallHandler<M extends keyof WireCalls> = (
  params: WireCalls[M]['params'],
  ctx: CallContext,
) => WireCalls[M]['result'] | Promise<WireCalls[M]['result']>;

type WireStreamHandler<M extends keyof WireStreams> = (
  params: WireStreams[M]['params'],
  ctx: CallContext,
) => AsyncIterable<WireStreams[M]['chunk']>;

interface CallEntry {
  readonly kind: 'call';
  readonly handler: CallHandler;
}
interface StreamEntry {
  readonly kind: 'stream';
  readonly handler: StreamHandler;
}
export type MethodEntry = CallEntry | StreamEntry;

export class MethodRegistry {
  private readonly methods = new Map<string, MethodEntry>();

  call<M extends keyof WireCalls>(name: M, handler: WireCallHandler<M>): this {
    const parser = WIRE_PARAMS[name];
    return this.addEntry(name, { kind: 'call', handler: (raw, ctx) => handler(parser(raw), ctx) });
  }

  stream<M extends keyof WireStreams>(name: M, handler: WireStreamHandler<M>): this {
    const parser = WIRE_STREAM_PARAMS[name];
    return this.addEntry(name, { kind: 'stream', handler: (raw, ctx) => handler(parser(raw), ctx) });
  }

  get(name: string): MethodEntry | undefined {
    return this.methods.get(name);
  }

  names(): string[] {
    return [...this.methods.keys()];
  }

  assertComplete(): void {
    const missing = [
      ...Object.keys(WIRE_PARAMS).filter((name) => this.methods.get(name)?.kind !== 'call'),
      ...Object.keys(WIRE_STREAM_PARAMS).filter((name) => this.methods.get(name)?.kind !== 'stream'),
    ];
    if (missing.length > 0) throw new Error(`Unregistered transport methods: ${missing.join(', ')}`);
  }

  protected addEntry(name: string, entry: MethodEntry): this {
    if (this.methods.has(name)) {
      throw new Error(`Transport method already registered: ${name}`);
    }
    this.methods.set(name, entry);
    return this;
  }
}
