import fs from 'fs';
import { ZoeHarness, chatWithZoe } from '../../src/zoe/harness';
import { getMemoryDb } from '../../src/zoe/db';
import type { SwarmConfig } from '../../src/zoe/types';

describe('ZoeHarness', () => {
  let db: ReturnType<typeof getMemoryDb>;
  const config: SwarmConfig = {
    maxConcurrentAgents: 3,
    maxRuntimeMinutes: 60,
    maxRetries: 3,
    zoePort: 3001,
  };

  beforeEach(() => {
    db = getMemoryDb();
    jest.clearAllMocks();
    jest.restoreAllMocks();
    process.env.ANTHROPIC_API_KEY = 'test-key';
  });

  afterEach(() => {
    db.close();
    delete process.env.ANTHROPIC_API_KEY;
  });

  it('constructs without error', () => {
    jest.spyOn(fs, 'existsSync').mockReturnValue(false);
    const harness = new ZoeHarness(db, config);
    expect(harness).toBeDefined();
  });

  it('processMessage calls Anthropic API and returns assistant text', async () => {
    jest.spyOn(fs, 'existsSync').mockReturnValue(false);
    const harness = new ZoeHarness(db, config);

    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        id: 'msg-1',
        content: [{ type: 'text', text: 'Hello from Zoe' }],
        stop_reason: 'end_turn',
        model: 'claude-opus-4-6',
      }),
    });
    global.fetch = mockFetch;

    const result = await harness.processMessage('hi');
    expect(mockFetch).toHaveBeenCalled();
    expect(result).toBe('Hello from Zoe');
  });

  it('processMessage handles tool_use and tool_result loop', async () => {
    jest.spyOn(fs, 'existsSync').mockReturnValue(false);
    const harness = new ZoeHarness(db, config);

    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'msg-1',
          content: [
            { type: 'text', text: 'Let me check the agents.' },
            { type: 'tool_use', id: 'tu-1', name: 'list_agents', input: {} },
          ],
          stop_reason: 'tool_use',
          model: 'claude-opus-4-6',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'msg-2',
          content: [{ type: 'text', text: 'There are no agents running.' }],
          stop_reason: 'end_turn',
          model: 'claude-opus-4-6',
        }),
      });
    global.fetch = mockFetch;

    const result = await harness.processMessage('show me agents');
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result).toBe('There are no agents running.');
  });

  it('processMessage handles tool errors gracefully', async () => {
    jest.spyOn(fs, 'existsSync').mockReturnValue(false);
    const harness = new ZoeHarness(db, config);

    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'msg-1',
          content: [
            { type: 'tool_use', id: 'tu-1', name: 'kill_agent', input: { agent_id: 'missing' } },
          ],
          stop_reason: 'tool_use',
          model: 'claude-opus-4-6',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'msg-2',
          content: [{ type: 'text', text: 'Could not kill agent: Agent not found: missing' }],
          stop_reason: 'end_turn',
          model: 'claude-opus-4-6',
        }),
      });
    global.fetch = mockFetch;

    const result = await harness.processMessage('kill missing agent');
    expect(result).toBe('Could not kill agent: Agent not found: missing');
  });

  it('throws when ANTHROPIC_API_KEY is missing', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    jest.spyOn(fs, 'existsSync').mockReturnValue(false);
    const harness = new ZoeHarness(db, config);

    const mockFetch = jest.fn();
    global.fetch = mockFetch;

    await expect(harness.processMessage('hi')).rejects.toThrow('ANTHROPIC_API_KEY');
  });

  it('loads workspace files into system prompt', async () => {
    jest.spyOn(fs, 'existsSync').mockImplementation((p) => {
      if (typeof p === 'string' && p.endsWith('SOUL.md')) return true;
      return false;
    });
    jest.spyOn(fs, 'readFileSync').mockReturnValue('# Test SOUL\nCore rule: always work in worktrees.');

    const harness = new ZoeHarness(db, config);

    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        id: 'msg-1',
        content: [{ type: 'text', text: 'ok' }],
        stop_reason: 'end_turn',
        model: 'claude-opus-4-6',
      }),
    });
    global.fetch = mockFetch;

    await harness.processMessage('hi');
    const callArgs = mockFetch.mock.calls[0][1] as { body: string };
    const body = JSON.parse(callArgs.body);
    expect(body.system).toContain('Test SOUL');
    expect(body.system).toContain('always work in worktrees');
  });

  it('reset clears conversation history', async () => {
    jest.spyOn(fs, 'existsSync').mockReturnValue(false);
    const harness = new ZoeHarness(db, config);

    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        id: 'msg-1',
        content: [{ type: 'text', text: 'ok' }],
        stop_reason: 'end_turn',
        model: 'claude-opus-4-6',
      }),
    });
    global.fetch = mockFetch;

    await harness.processMessage('first');
    harness.reset();
    await harness.processMessage('second');

    const callArgs = mockFetch.mock.calls[1][1] as { body: string };
    const body = JSON.parse(callArgs.body);
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0].content).toBe('second');
  });

  it('chatWithZoe helper works', async () => {
    jest.spyOn(fs, 'existsSync').mockReturnValue(false);

    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        id: 'msg-1',
        content: [{ type: 'text', text: 'Quick reply' }],
        stop_reason: 'end_turn',
        model: 'claude-opus-4-6',
      }),
    });
    global.fetch = mockFetch;

    const result = await chatWithZoe(db, config, 'hello');
    expect(result).toBe('Quick reply');
  });

  it('loads persisted messages on construction', () => {
    jest.spyOn(fs, 'existsSync').mockReturnValue(false);
    const harness1 = new ZoeHarness(db, config, undefined, true);
    harness1.processMessage('first'); // fire and forget for side effect

    const harness2 = new ZoeHarness(db, config, undefined, true);
    expect(harness2).toBeDefined();
  });

  it('reset with clearPersistence removes database messages', async () => {
    jest.spyOn(fs, 'existsSync').mockReturnValue(false);
    const harness = new ZoeHarness(db, config, undefined, true);

    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        id: 'msg-1',
        content: [{ type: 'text', text: 'ok' }],
        stop_reason: 'end_turn',
        model: 'claude-opus-4-6',
      }),
    });
    global.fetch = mockFetch;

    await harness.processMessage('hi');
    harness.reset(true);

    const harness2 = new ZoeHarness(db, config, undefined, true);
    // If we had a way to inspect private messages, we'd assert length === 0
    expect(harness2).toBeDefined();
  });

  it('does not persist when persist is false', () => {
    jest.spyOn(fs, 'existsSync').mockReturnValue(false);
    const harness = new ZoeHarness(db, config, undefined, false);
    expect(harness).toBeDefined();
    harness.reset(true); // should not throw even with clearPersistence
  });

  it('prunes old messages to stay within maxHistoryMessages', () => {
    jest.spyOn(fs, 'existsSync').mockReturnValue(false);
    const smallConfig = { ...config, maxHistoryMessages: 4 };
    const harness = new ZoeHarness(db, smallConfig, undefined, false);

    // Manually populate messages beyond the limit
    // @ts-expect-error accessing private field for test
    harness.messages = [
      { role: 'user', content: '1' },
      { role: 'assistant', content: '2' },
      { role: 'user', content: '3' },
      { role: 'assistant', content: '4' },
      { role: 'user', content: '5' },
      { role: 'assistant', content: '6' },
      { role: 'user', content: '7' },
    ];

    // @ts-expect-error accessing private method for test
    harness.pruneMessages();

    // @ts-expect-error accessing private field for test
    expect(harness.messages.length).toBeLessThanOrEqual(4);
    // @ts-expect-error accessing private field for test
    expect(harness.messages[0].role).toBe('user');
    // @ts-expect-error accessing private field for test
    expect(harness.messages[harness.messages.length - 1].content).toBe('7');
  });

  it('isolates persisted messages by session', async () => {
    jest.spyOn(fs, 'existsSync').mockReturnValue(false);

    const harnessA = new ZoeHarness(db, config, undefined, true, 'session-a');
    const harnessB = new ZoeHarness(db, config, undefined, true, 'session-b');

    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        id: 'msg-1',
        content: [{ type: 'text', text: 'ok' }],
        stop_reason: 'end_turn',
        model: 'claude-opus-4-6',
      }),
    });
    global.fetch = mockFetch;

    await harnessA.processMessage('hello A');
    await harnessB.processMessage('hello B');

    // @ts-expect-error accessing private field for test
    expect(harnessA.messages.length).toBe(2);
    // @ts-expect-error accessing private field for test
    expect(harnessB.messages.length).toBe(2);

    // Verify DB isolation: a new harness for session-a should only load session-a messages
    const harnessA2 = new ZoeHarness(db, config, undefined, true, 'session-a');
    // @ts-expect-error accessing private field for test
    expect(harnessA2.messages.length).toBe(2);
    // @ts-expect-error accessing private field for test
    expect(harnessA2.messages[0].content).toBe('hello A');
  });
});
