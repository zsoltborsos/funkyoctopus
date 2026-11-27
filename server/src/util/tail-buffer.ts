/**
 * Bounded tail accumulator for combined child stdout/stderr: retains at most
 * `limit` bytes of the most recent output as it arrives, so a noisy updater
 * cannot grow memory without bound. Chunk order is preserved.
 */
export class TailBuffer {
  private chunks: Buffer[] = [];
  private length = 0;

  constructor(private readonly limit: number) {}

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.length += chunk.length;
    if (this.length > this.limit) this.compact();
  }

  /** Total retained bytes — always ≤ limit. */
  get byteLength(): number {
    return this.length;
  }

  toString(): string {
    return Buffer.concat(this.chunks).toString('utf8');
  }

  private compact(): void {
    while (this.length > this.limit) {
      const head = this.chunks[0];
      if (!head) break;
      if (this.length - head.length >= this.limit) {
        this.length -= head.length;
        this.chunks.shift();
      } else {
        const overflow = this.length - this.limit;
        // Copy the trimmed head so the oversized source buffer can be freed.
        this.chunks[0] = Buffer.from(head.subarray(overflow));
        this.length -= overflow;
      }
    }
  }
}
