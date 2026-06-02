import { TelegramBot } from '../../src/zoe/telegram-bot';
import { getMemoryDb, insertAgent } from '../../src/zoe/db';
import type { SwarmConfig } from '../../src/zoe/types';

jest.mock('../../src/zoe/harness');

import { ZoeHarness } from '../../src/zoe/harness';

const mockProcessMessage = jest.fn();
(ZoeHarness as jest.MockedClass<typeof ZoeHarness>).mockImplementation(() => {
  return { processMessage: mockProcessMessage, reset: jest.fn() } as unknown as ZoeHarness;
});

describe('TelegramBot', () => {
  let db: ReturnType<typeof getMemoryDb>;
  const config: SwarmConfig = {
    maxConcurrentAgents: 3,
    maxRuntimeMinutes: 60,
    maxRetries: 3,
    zoePort: 3001,
    telegramBotToken: 'test-token',
    telegramChatId: '999',
  };

  beforeEach(() => {
    db = getMemoryDb();
    jest.clearAllMocks();
  });

  afterEach(() => {
    db.close();
  });

  it('constructs with token and chatId', () => {
    const bot = new TelegramBot(db, config);
    expect(bot).toBeDefined();
  });

  it('throws when token is missing', () => {
    expect(() => new TelegramBot(db, { ...config, telegramBotToken: undefined })).toThrow(
      'Telegram bot token not configured'
    );
  });

  it('sendMessage chunks text over 4096 chars', async () => {
    const bot = new TelegramBot(db, config);
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, result: { message_id: 1 } }),
    });
    global.fetch = mockFetch;

    const longText = 'a'.repeat(5000);
    await bot.sendMessage('chat-123', longText);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('getUpdates returns updates', async () => {
    const bot = new TelegramBot(db, config);
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        result: [
          { update_id: 1, message: { message_id: 1, chat: { id: 999 }, text: 'hello' } },
        ],
      }),
    });
    global.fetch = mockFetch;

    const updates = await bot.getUpdates();
    expect(updates).toHaveLength(1);
    expect(updates[0].message?.text).toBe('hello');
  });

  it('handleUpdate processes message through harness and replies', async () => {
    const bot = new TelegramBot(db, config);
    mockProcessMessage.mockResolvedValue('Hello from Zoe');

    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, result: { message_id: 2 } }),
    });
    global.fetch = mockFetch;

    const update = {
      update_id: 1,
      message: {
        message_id: 1,
        chat: { id: 999 },
        text: 'spawn agent to fix bug',
        from: { username: 'alaxise' },
      },
    };

    // @ts-expect-error private method
    await bot.handleUpdate(update);
    expect(mockProcessMessage).toHaveBeenCalledWith('spawn agent to fix bug');
    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining('sendMessage'),
      expect.objectContaining({
        body: expect.stringContaining('Hello from Zoe'),
      })
    );
  });

  it('handleUpdate ignores messages without text', async () => {
    const bot = new TelegramBot(db, config);
    const update = {
      update_id: 1,
      message: {
        message_id: 1,
        chat: { id: 999 },
        from: { username: 'alaxise' },
      },
    };

    // @ts-expect-error private method
    await bot.handleUpdate(update);
    expect(mockProcessMessage).not.toHaveBeenCalled();
  });

  it('auto-discovers chatId from first message', async () => {
    const bot = new TelegramBot(db, { ...config, telegramChatId: undefined });
    mockProcessMessage.mockResolvedValue('Reply');

    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, result: { message_id: 2 } }),
    });
    global.fetch = mockFetch;

    const update = {
      update_id: 1,
      message: {
        message_id: 1,
        chat: { id: 777 },
        text: 'hello',
        from: { username: 'alaxise' },
      },
    };

    // @ts-expect-error private method
    await bot.handleUpdate(update);
    // After auto-discovery, notify should use chat 777
    mockFetch.mockClear();
    await bot.notify('test');
    const callArgs = JSON.parse((mockFetch.mock.calls[0][1] as { body: string }).body);
    expect(callArgs.chat_id).toBe('777');
  });

  it('handleUpdate resets conversation on /reset command', async () => {
    const bot = new TelegramBot(db, config);
    mockProcessMessage.mockResolvedValue('Reply');

    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, result: { message_id: 2 } }),
    });
    global.fetch = mockFetch;

    // First message to initialize harness
    const update1 = {
      update_id: 1,
      message: { message_id: 1, chat: { id: 999 }, text: 'hello', from: { username: 'alaxise' } },
    };
    // @ts-expect-error private method
    await bot.handleUpdate(update1);
    expect(mockProcessMessage).toHaveBeenCalledTimes(1);

    // Reset command
    mockFetch.mockClear();
    mockProcessMessage.mockClear();
    const resetUpdate = {
      update_id: 2,
      message: { message_id: 2, chat: { id: 999 }, text: '/reset', from: { username: 'alaxise' } },
    };
    // @ts-expect-error private method
    await bot.handleUpdate(resetUpdate);
    expect(mockProcessMessage).not.toHaveBeenCalled();
    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining('sendMessage'),
      expect.objectContaining({
        body: expect.stringContaining('Conversation history cleared'),
      })
    );

    // Next message should create a fresh harness (no persisted history)
    mockFetch.mockClear();
    mockProcessMessage.mockClear();
    const update2 = {
      update_id: 3,
      message: { message_id: 3, chat: { id: 999 }, text: 'new message', from: { username: 'alaxise' } },
    };
    // @ts-expect-error private method
    await bot.handleUpdate(update2);
    expect(mockProcessMessage).toHaveBeenCalledWith('new message');
  });

  it('handleUpdate returns agent status on /status command', async () => {
    const bot = new TelegramBot(db, config);
    insertAgent(db, { id: 'a1', task: 'task one', repo: null, backend: 'claude', status: 'running', tmux_session: 's1', worktree_path: 'w1', branch: null, pr_number: null, spawned_at: Date.now() - 5000, completed_at: null, exit_code: null, retries: 0, max_retries: 3, auto_respawn: 1, respawned_at: null, respawn_count: 0, enriched_task: null });

    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, result: { message_id: 2 } }),
    });
    global.fetch = mockFetch;

    const update = {
      update_id: 1,
      message: { message_id: 1, chat: { id: 999 }, text: '/status', from: { username: 'alaxise' } },
    };
    // @ts-expect-error private method
    await bot.handleUpdate(update);
    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining('sendMessage'),
      expect.objectContaining({
        body: expect.stringContaining('[running] a1'),
      })
    );
    expect(mockProcessMessage).not.toHaveBeenCalled();
  });

  it('handleUpdate returns no agents found when empty on /status', async () => {
    const bot = new TelegramBot(db, config);

    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, result: { message_id: 2 } }),
    });
    global.fetch = mockFetch;

    const update = {
      update_id: 1,
      message: { message_id: 1, chat: { id: 999 }, text: '/status', from: { username: 'alaxise' } },
    };
    // @ts-expect-error private method
    await bot.handleUpdate(update);
    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining('sendMessage'),
      expect.objectContaining({
        body: expect.stringContaining('No agents found.'),
      })
    );
    expect(mockProcessMessage).not.toHaveBeenCalled();
  });

  it('notify does nothing when chatId is missing', async () => {
    const bot = new TelegramBot(db, { ...config, telegramChatId: undefined });
    const mockFetch = jest.fn();
    global.fetch = mockFetch;

    await bot.notify('test');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('startPolling loops until stop is called', async () => {
    const bot = new TelegramBot(db, config);
    let pollCount = 0;

    const mockFetch = jest.fn().mockImplementation(() => {
      pollCount++;
      if (pollCount > 2) {
        bot.stop();
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ ok: true, result: [] }),
      });
    });
    global.fetch = mockFetch;

    await bot.startPolling();
    expect(pollCount).toBeGreaterThanOrEqual(3);
  });

  it('handles API errors with backoff', async () => {
    const bot = new TelegramBot(db, config);
    let pollCount = 0;

    const mockFetch = jest.fn().mockImplementation(() => {
      pollCount++;
      if (pollCount > 1) {
        bot.stop();
      }
      return Promise.reject(new Error('network error'));
    });
    global.fetch = mockFetch;

    // Override setTimeout to resolve immediately for this test
    const origSetTimeout = global.setTimeout;
    global.setTimeout = ((cb: () => void) => { cb(); return 0 as unknown as NodeJS.Timeout; }) as typeof global.setTimeout;
    const origConsoleError = console.error;
    const origConsoleLog = console.log;
    console.error = jest.fn();
    console.log = jest.fn();

    await bot.startPolling();
    expect(pollCount).toBeGreaterThanOrEqual(2);

    global.setTimeout = origSetTimeout;
    console.error = origConsoleError;
    console.log = origConsoleLog;
  }, 10000);
});
