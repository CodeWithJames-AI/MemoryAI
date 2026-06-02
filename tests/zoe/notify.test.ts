import fs from 'fs';
import { execSync } from 'child_process';
import {
  shouldNotify,
  getSentinelPath,
  markSent,
  isAlreadySent,
  sendNotification,
} from '../../src/zoe/notify';
import { isCommandAvailable } from '../../src/zoe/exec';

jest.mock('fs');
jest.mock('child_process');
jest.mock('../../src/zoe/exec');

const mockFs = fs as jest.Mocked<typeof fs>;
const mockExecSync = execSync as jest.MockedFunction<typeof execSync>;
const mockIsCommandAvailable = isCommandAvailable as jest.MockedFunction<
  typeof isCommandAvailable
>;

describe('notify', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('shouldNotify', () => {
    it('returns true when event is in config.notifyOn', () => {
      const config = { notifyOn: ['task-completed'] } as any;
      expect(shouldNotify(config, 'task-completed')).toBe(true);
    });

    it('returns false when event is not in config.notifyOn', () => {
      const config = { notifyOn: ['task-failed'] } as any;
      expect(shouldNotify(config, 'task-completed')).toBe(false);
    });

    it('uses default list when notifyOn is undefined', () => {
      const config = {} as any;
      expect(shouldNotify(config, 'task-spawned')).toBe(true);
      expect(shouldNotify(config, 'unknown-event')).toBe(false);
    });
  });

  describe('getSentinelPath', () => {
    it('returns correct sentinel path', () => {
      const path = getSentinelPath('agent-1', 'task-completed');
      expect(path).toContain('agent-1-task-completed.sent');
    });
  });

  describe('markSent', () => {
    it('creates dir and writes sentinel file', () => {
      markSent('agent-1', 'task-completed');
      expect(mockFs.mkdirSync).toHaveBeenCalled();
      expect(mockFs.writeFileSync).toHaveBeenCalled();
    });
  });

  describe('isAlreadySent', () => {
    it('returns true when sentinel exists', () => {
      mockFs.existsSync.mockReturnValue(true);
      expect(isAlreadySent('agent-1', 'task-completed')).toBe(true);
    });

    it('returns false when sentinel does not exist', () => {
      mockFs.existsSync.mockReturnValue(false);
      expect(isAlreadySent('agent-1', 'task-completed')).toBe(false);
    });
  });

  describe('sendNotification', () => {
    const baseConfig = {
      maxConcurrentAgents: 2,
      maxRuntimeMinutes: 60,
      maxRetries: 3,
      zoePort: 3001,
      telegramBotToken: 'bot-token',
      telegramChatId: 'chat-id',
    };

    it('returns sent false when event not in notifyOn', async () => {
      const config = { ...baseConfig, notifyOn: ['other'] };
      const result = await sendNotification(config, 'task-completed', 'a1');
      expect(result).toEqual({ sent: false, method: null });
    });

    it('returns sent false when already sent', async () => {
      mockFs.existsSync.mockReturnValue(true);
      const result = await sendNotification(baseConfig, 'task-completed', 'a1');
      expect(result).toEqual({ sent: false, method: null });
    });

    it('tries openclaw first when available', async () => {
      mockFs.existsSync.mockReturnValue(false);
      mockIsCommandAvailable.mockReturnValue(true);
      mockExecSync.mockReturnValue('');

      const result = await sendNotification(baseConfig, 'task-completed', 'a1');
      expect(mockExecSync).toHaveBeenCalledWith(
        expect.stringContaining('openclaw agent --channel telegram'),
        expect.anything()
      );
      expect(result).toEqual({ sent: true, method: 'openclaw' });
      expect(mockFs.writeFileSync).toHaveBeenCalled();
    });

    it('falls back to telegram-api when openclaw unavailable', async () => {
      mockFs.existsSync.mockReturnValue(false);
      mockIsCommandAvailable.mockReturnValue(false);
      const mockFetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ ok: true }),
      } as any);
      global.fetch = mockFetch;

      const result = await sendNotification(baseConfig, 'task-completed', 'a1');
      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.telegram.org/botbot-token/sendMessage',
        expect.objectContaining({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: expect.stringContaining('chat-id'),
        })
      );
      expect(result).toEqual({ sent: true, method: 'telegram-api' });
    });

    it('writes failure log when both methods fail', async () => {
      mockFs.existsSync.mockReturnValue(false);
      mockIsCommandAvailable.mockReturnValue(false);
      const mockFetch = jest.fn().mockRejectedValue(new Error('network'));
      global.fetch = mockFetch;

      const result = await sendNotification(baseConfig, 'task-completed', 'a1');
      expect(mockFs.appendFileSync).toHaveBeenCalledWith(
        expect.stringContaining('notification-failures.log'),
        expect.stringContaining('agentId=a1')
      );
      expect(result).toEqual({ sent: false, method: null });
    });

    it('marks sent even on failure', async () => {
      mockFs.existsSync.mockReturnValue(false);
      mockIsCommandAvailable.mockReturnValue(false);
      const mockFetch = jest.fn().mockRejectedValue(new Error('network'));
      global.fetch = mockFetch;

      await sendNotification(baseConfig, 'task-completed', 'a1');
      expect(mockFs.writeFileSync).toHaveBeenCalled();
    });

    it('deduplicates: second call returns sent false after first succeeds', async () => {
      mockFs.existsSync.mockReturnValue(false);
      mockIsCommandAvailable.mockReturnValue(true);
      mockExecSync.mockReturnValue('');

      const result1 = await sendNotification(baseConfig, 'task-completed', 'a1');
      expect(result1.sent).toBe(true);

      mockFs.existsSync.mockReturnValue(true);
      const result2 = await sendNotification(baseConfig, 'task-completed', 'a1');
      expect(result2).toEqual({ sent: false, method: null });
    });
  });
});
