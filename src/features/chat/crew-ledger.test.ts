import { describe, expect, it } from 'vitest';
import type { ChatChunk } from '@shared/transport/protocol.ts';
import type { ChatEventItem } from './chat.types.ts';
import { CrewLedger } from './crew-ledger.ts';

const spawnCall = (callId: string, agent: string): ChatChunk => ({
  kind: 'tool-call',
  callId,
  tool: 'crew_spawn',
  summary: `crew_spawn: ${agent}`,
  args: { subagent: agent },
});

const spawnResult = (callId: string, agentId: string): ChatChunk => ({
  kind: 'tool-result',
  callId,
  ok: true,
  output: `Subagent spawned as ${agentId}.`,
  details: { id: agentId },
});

const crewResult = (
  overrides: Partial<ChatEventItem> & { details: unknown },
): ChatEventItem => ({
  kind: 'custom-message',
  id: 'event-1',
  customType: 'crew-result',
  display: true,
  content: 'result body',
  timestamp: 500,
  ...overrides,
});

const crewStatus = (id: string, agents: { id: string; status: string }[], at = 900): ChatEventItem => ({
  kind: 'custom-message',
  id,
  customType: 'crew-status',
  display: false,
  content: JSON.stringify({ type: 'crew_status', agents }),
  details: {},
  timestamp: at,
});

/** Bind a real row the way a live turn does: spawn call then successful result. */
function boundLedger(callId = 'c1', agent = 'scout', agentId = 'agent-1'): CrewLedger {
  const ledger = new CrewLedger();
  ledger.ingestChunk(spawnCall(callId, agent), 1000);
  ledger.ingestChunk(spawnResult(callId, agentId), 1001);
  return ledger;
}

describe('CrewLedger transitions', () => {
  it('reports a terminal crew-result for a bound row with the row name', () => {
    const ledger = boundLedger();
    let parses = 0;
    const details = {
      status: 'completed',
      agentName: 'Renamed',
      get agentId(): string {
        parses += 1;
        return 'agent-1';
      },
    };
    const transitions = ledger.ingestEvent(crewResult({ details, timestamp: 5000 }));

    expect(transitions).toEqual([{ agentName: 'scout', status: 'completed', at: 5000 }]);
    expect(ledger.rows[0]?.status).toBe('completed');
    // One parse reads agentId twice; the live event, the transition name and
    // the unread rule all reuse it instead of parsing the event again.
    expect(parses).toBe(2);
  });

  it('reports a crew-result for an agent without a row with its own name or Crew agent', () => {
    const ledger = new CrewLedger();
    expect(
      ledger.ingestEvent(
        crewResult({
          id: 'named',
          details: { agentId: 'ghost-1', agentName: 'Ghost', status: 'completed' },
        }),
      ),
    ).toEqual([{ agentName: 'Ghost', status: 'completed', at: 500 }]);
    expect(
      ledger.ingestEvent(
        crewResult({
          id: 'unnamed',
          details: { agentId: 'ghost-2', status: 'error' },
          timestamp: 600,
        }),
      ),
    ).toEqual([{ agentName: 'Crew agent', status: 'error', at: 600 }]);
    // A crew-result never invents a row for an agent this tab does not hold.
    expect(ledger.rows).toEqual([]);
  });

  it('does not report a crew-result whose status the row already shows', () => {
    const ledger = boundLedger();
    expect(
      ledger.ingestEvent(
        crewResult({ id: 'first', details: { agentId: 'agent-1', status: 'completed' } }),
      ),
    ).toHaveLength(1);
    expect(
      ledger.ingestEvent(
        crewResult({ id: 'repeat', details: { agentId: 'agent-1', status: 'completed' } }),
      ),
    ).toEqual([]);
  });

  it('does not report a crew-result without an agent id', () => {
    const ledger = new CrewLedger();
    expect(
      ledger.ingestEvent(
        crewResult({ details: { agentName: 'Scout', status: 'completed' } }),
      ),
    ).toEqual([]);
  });

  it('reports a crew-status change to completed or needs_input for a bound row', () => {
    const ledger = boundLedger();
    expect(
      ledger.ingestEvent(crewStatus('s1', [{ id: 'agent-1', status: 'completed' }], 900)),
    ).toEqual([{ agentName: 'scout', status: 'completed', at: 900 }]);
    // The same snapshot repeated is not a new transition.
    expect(
      ledger.ingestEvent(crewStatus('s2', [{ id: 'agent-1', status: 'completed' }], 901)),
    ).toEqual([]);
    expect(
      ledger.ingestEvent(crewStatus('s3', [{ id: 'agent-1', status: 'needs_input' }], 902)),
    ).toEqual([{ agentName: 'scout', status: 'needs_input', at: 902 }]);
    // running is not attention.
    expect(
      ledger.ingestEvent(crewStatus('s4', [{ id: 'agent-1', status: 'running' }], 903)),
    ).toEqual([]);
  });

  it('does not report crew-status agents that have no row', () => {
    const ledger = boundLedger();
    expect(
      ledger.ingestEvent(
        crewStatus('s1', [
          { id: 'agent-1', status: 'running' },
          { id: 'stranger', status: 'completed' },
        ]),
      ),
    ).toEqual([]);
  });

  it('counts unread only while not viewed and clears it when seen', () => {
    const ledger = new CrewLedger();
    const event = (id: string): ChatEventItem =>
      crewResult({ id, details: { agentId: 'agent-1', status: 'completed' } });

    expect(ledger.unread).toBe(0);
    ledger.ingestEvent(event('a'));
    ledger.ingestEvent(event('b'));
    expect(ledger.unread).toBe(2);

    ledger.setViewed(true);
    ledger.ingestEvent(event('c'));
    expect(ledger.unread).toBe(2);

    ledger.markSeen();
    expect(ledger.unread).toBe(0);

    ledger.setViewed(false);
    ledger.ingestEvent(event('d'));
    expect(ledger.unread).toBe(1);
  });

  it('drops unbound provisional rows and pending control calls at turn end', () => {
    const ledger = new CrewLedger();
    // Provisional row with no spawn result: dies with the turn.
    ledger.ingestChunk(spawnCall('c1', 'provisional'), 1000);
    expect(ledger.rows).toHaveLength(1);

    // A bound row and a control call whose result never arrives.
    ledger.ingestChunk(spawnCall('c2', 'scout'), 1001);
    ledger.ingestChunk(spawnResult('c2', 'agent-2'), 1002);
    ledger.ingestChunk(
      { kind: 'tool-call', callId: 'control', tool: 'crew_done', summary: 'x', args: { subagent_id: 'agent-2' } },
      1003,
    );

    ledger.endTurn();
    expect(ledger.rows.map((row) => row.callId)).toEqual(['c2']);

    // The forgotten control call's result is not paired with the old call; the
    // bound row survives.
    ledger.ingestChunk({
      kind: 'tool-result',
      callId: 'control',
      ok: true,
      output: '{"subagent_id":"agent-2"}',
    }, 1004);
    expect(ledger.rows.map((row) => row.callId)).toEqual(['c2']);
    expect(ledger.rows[0]?.agentId).toBe('agent-2');
  });
});
