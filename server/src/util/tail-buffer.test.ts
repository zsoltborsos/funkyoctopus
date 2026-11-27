import { describe, expect, it } from 'vitest';
import { TailBuffer } from './tail-buffer.ts';

describe('TailBuffer', () => {
  it('retains a bounded tail as data arrives, newest bytes last', () => {
    const buf = new TailBuffer(32);
    for (let i = 0; i < 100; i++) {
      buf.push(Buffer.from(`|${i}`));
      expect(buf.byteLength).toBeLessThanOrEqual(32);
    }
    expect(buf.toString().endsWith('|99')).toBe(true);
  });

  it('trims a single oversized chunk to the tail', () => {
    const buf = new TailBuffer(16);
    buf.push(Buffer.from('a'.repeat(1000)));
    expect(buf.byteLength).toBe(16);
    expect(buf.toString()).toBe('a'.repeat(16));
  });

  it('drops the head chunks while keeping the newest in order', () => {
    const buf = new TailBuffer(64);
    for (let i = 0; i < 50; i++) buf.push(Buffer.from(`chunk-${i};`));
    const out = buf.toString();
    expect(out).toContain('chunk-49;');
    expect(out).not.toContain('chunk-0;');
    expect(out).not.toContain('chunk-4;');
  });
});
