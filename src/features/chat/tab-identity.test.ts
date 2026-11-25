import { describe, expect, it, vi } from 'vitest';
import type { EngineKind } from '@shared/transport/protocol.ts';
import { slotInfo as slot } from '../../test/tab-identity.ts';
import { TabIdentities } from './tab-identity.ts';

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** A tab `b` whose moves wait on the returned handle. */
function tab(kind: EngineKind = 'pi', root: string | null = '/work/old') {
  const identities = new TabIdentities();
  const moves: { folder: string | null; answer: ReturnType<typeof deferred> }[] = [];
  const move = vi.fn((folder: string | null) => {
    const answer = deferred();
    moves.push({ folder, answer });
    return answer.promise;
  });
  const onFolder = vi.fn<(folder: string | null) => void>();
  const identity = identities.forTab('b', { move, onFolder });
  identities.follow(slot('b', kind, root));
  return { identities, identity, move, moves, onFolder };
}

describe('TabIdentities', () => {
  it('shows the slot’s engine and folder, and nothing for a tab it has not heard of', () => {
    const { identities, identity } = tab('claude-code', '/work/old');

    expect(identity.get()).toEqual({ kind: 'claude-code', folder: '/work/old', switching: false, error: null });
    expect(identities.get('b')).toBe(identity.get());
    expect(identities.get('gone')).toEqual({ kind: null, folder: null, switching: false, error: null });
  });

  it('pick → switching → landed: the pick shows at once, and the answer ends the switch', async () => {
    const { identity, moves, onFolder } = tab();

    const picked = identity.pick('/work/new');

    expect(identity.get()).toMatchObject({ folder: '/work/new', switching: true, error: null });
    expect(moves.map((m) => m.folder)).toEqual(['/work/new']);
    expect(onFolder).toHaveBeenLastCalledWith('/work/new');

    moves[0]?.answer.resolve();
    await picked;

    expect(identity.get()).toEqual({ kind: 'pi', folder: '/work/new', switching: false, error: null });
  });

  it('pick → failure → back to the folder before, with the error', async () => {
    const { identity, moves, onFolder } = tab();

    const picked = identity.pick(null);
    expect(identity.get()).toMatchObject({ folder: null, switching: true });

    moves[0]?.answer.reject(new Error('folder not found: /work/new'));
    await picked;

    expect(identity.get()).toEqual({
      kind: 'pi',
      folder: '/work/old',
      switching: false,
      error: 'folder not found: /work/new',
    });
    expect(onFolder).toHaveBeenLastCalledWith('/work/old');

    // The next pick clears it.
    void identity.pick('/work/third');
    expect(identity.get().error).toBeNull();
  });

  it('ignores a stale slot update while the switch is out', async () => {
    const { identities, identity, moves } = tab();

    const picked = identity.pick('/work/new');
    // Sent before the sidecar took the move in.
    identities.follow({ ...slot('b', 'pi', '/work/old'), busy: true });

    expect(identity.get()).toMatchObject({ folder: '/work/new', switching: true });
    moves[0]?.answer.resolve();
    await picked;
    expect(identity.get().folder).toBe('/work/new');
  });

  it('shows another window’s move after the switch has landed', async () => {
    const { identities, identity, moves } = tab();
    const picked = identity.pick('/work/new');
    moves[0]?.answer.resolve();
    await picked;

    identities.follow(slot('b', 'pi', '/work/elsewhere'));

    expect(identity.get()).toMatchObject({ folder: '/work/elsewhere', switching: false });
  });

  it('runs one pick at a time, and does not move to the folder the tab is already in', async () => {
    const { identity, move, moves } = tab();

    await identity.pick('/work/old');
    expect(move).not.toHaveBeenCalled();

    const first = identity.pick('/work/new');
    await identity.pick('/work/other');
    expect(moves.map((m) => m.folder)).toEqual(['/work/new']);
    moves[0]?.answer.resolve();
    await first;
  });

  it('forgets a closed tab, and its late answer changes nothing', async () => {
    const { identities, identity, moves } = tab();
    const picked = identity.pick('/work/new');

    identities.retain(['main']);
    moves[0]?.answer.resolve();
    await picked;

    expect(identities.get('b')).toEqual({ kind: null, folder: null, switching: false, error: null });
  });

  it('keeps the same view object, and tells no one, when a slot update changes nothing it shows', () => {
    const { identities, identity } = tab();
    const before = identity.get();
    const heard = vi.fn();
    identities.subscribe(heard);

    identities.follow({ ...slot('b', 'pi', '/work/old'), busy: true });

    expect(identity.get()).toBe(before);
    expect(heard).not.toHaveBeenCalled();
  });
});
