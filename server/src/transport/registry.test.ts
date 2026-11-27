import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import WebSocket from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BAD_PARAMS, WireCallError } from '../../../src/shared/transport/errors.ts';
import { DEFAULT_WS_ALLOWED_ORIGINS } from '../config.ts';
import { registerUntypedForTest, registerUntypedStreamForTest, untypedRegistryForTest } from '../test/untyped-registry.ts';
import { MethodRegistry } from './registry.ts';
import { WIRE_PARAMS, WIRE_STREAM_PARAMS } from './wire-params.ts';
import { attachTransport } from './server.ts';

const apps: FastifyInstance[] = [];
const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

async function* chunks(): AsyncIterable<never> { await Promise.resolve(); yield* []; }

describe('MethodRegistry', () => {
  it('refuses to start when a wire method is unregistered', () => {
    const registry = new MethodRegistry();
    for (const name of Object.keys(WIRE_PARAMS)) {
      if (name !== 'chat.exists') registerUntypedForTest(registry, name, () => undefined);
    }
    for (const name of Object.keys(WIRE_STREAM_PARAMS)) {
      if (name !== 'helmraiser.observe') registerUntypedStreamForTest(registry, name, chunks);
    }
    expect(() => registry.assertComplete()).toThrow('Unregistered transport methods: chat.exists, helmraiser.observe');
    registry.call('chat.exists', () => ({ exists: true }));
    registry.stream('helmraiser.observe', chunks);
    expect(() => registry.assertComplete()).not.toThrow();
    // A raw fixture with the wrong registration kind cannot satisfy completeness.
    const wrongKind = new MethodRegistry();
    registerUntypedForTest(wrongKind, 'helmraiser.observe', () => undefined);
    expect(() => wrongKind.assertComplete()).toThrow('helmraiser.observe');
  });

  it('parses calls and streams before invoking handlers, preserving context', () => {
    const registry = new MethodRegistry();
    const ctx = { signal: new AbortController().signal };
    const call = vi.fn(() => ({ exists: true }));
    const stream = vi.fn(chunks);
    registry.call('chat.exists', call).stream('chat.send', stream);
    expect(registry.get('chat.exists')?.handler({ chatId: ' main ', path: ' /session ' }, ctx)).toEqual({ exists: true });
    expect(call).toHaveBeenCalledExactlyOnceWith({ chatId: 'main', path: '/session' }, ctx);
    expect(registry.get('chat.send')?.handler({ chatId: ' main ', text: ' text ' }, ctx)).toBeDefined();
    expect(stream).toHaveBeenCalledExactlyOnceWith({ chatId: 'main', text: ' text ' }, ctx);
    expect(() => registry.get('chat.exists')?.handler({ chatId: 'main', path: '' }, ctx)).toThrow(WireCallError);
    expect(() => registry.get('chat.send')?.handler({ chatId: 'main', text: false }, ctx)).toThrow(WireCallError);
    expect(call).toHaveBeenCalledTimes(1);
    expect(stream).toHaveBeenCalledTimes(1);
  });

  it('sends parser rejections to the client before call or stream handlers run', async () => {
    const registry = new MethodRegistry();
    const call = vi.fn(() => ({ exists: true }));
    const stream = vi.fn(chunks);
    registry.call('chat.exists', call).stream('chat.send', stream);
    const app = Fastify({ logger: false });
    apps.push(app);
    await app.register(websocket);
    attachTransport(app, registry, DEFAULT_WS_ALLOWED_ORIGINS);
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address() as AddressInfo;
    const socket = new WebSocket(`ws://127.0.0.1:${address.port}/ws`);
    sockets.push(socket);
    await once(socket, 'open');
    let received = once(socket, 'message');
    socket.send(JSON.stringify({ kind: 'request', id: 'call', method: 'chat.exists', params: { chatId: 'main', path: '' } }));
    let [data] = await received as [Buffer];
    expect(JSON.parse(data.toString())).toEqual({
      kind: 'response', id: 'call', ok: false, error: { code: BAD_PARAMS, message: 'chat.exists: path must be a non-empty string' },
    });
    received = once(socket, 'message');
    socket.send(JSON.stringify({ kind: 'request', id: 'stream', method: 'chat.send', params: { chatId: 'main', text: false } }));
    [data] = await received as [Buffer];
    expect(JSON.parse(data.toString())).toEqual({
      kind: 'stream-end', id: 'stream', error: { code: BAD_PARAMS, message: 'chat.send: text must be a string' },
    });
    expect(call).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
  });

  it('keeps synthetic registrations raw without disabling ordinary typed parsing', () => {
    const registry = new MethodRegistry();
    const ctx = { signal: new AbortController().signal };
    const raw = vi.fn((value: unknown) => value);
    const rawStream = vi.fn(chunks);
    expect(registerUntypedForTest(registry, 'synthetic.call', raw)).toBe(registry);
    expect(registerUntypedStreamForTest(registry, 'synthetic.stream', rawStream)).toBe(registry);
    expect(registry.get('synthetic.call')?.handler(null, ctx)).toBeNull();
    registry.get('synthetic.stream')?.handler(false, ctx);
    expect(rawStream).toHaveBeenCalledExactlyOnceWith(false, ctx);
    const view = untypedRegistryForTest(registry);
    expect(view.call('view.call', raw).stream('view.stream', rawStream)).toBe(view);
    expect(view.names()).toContain('view.call');
    expect(view.get('view.call')?.handler(42, ctx)).toBe(42);
    expect(() => view.call('synthetic.call', raw)).toThrow('Transport method already registered: synthetic.call');
    registry.call('chat.exists', () => ({ exists: true }));
    expect(() => registry.get('chat.exists')?.handler(null, ctx)).toThrow('chat.exists: params must be an object');
    expect(() => registry.call('chat.exists', () => ({ exists: false }))).toThrow('Transport method already registered: chat.exists');
  });
});
