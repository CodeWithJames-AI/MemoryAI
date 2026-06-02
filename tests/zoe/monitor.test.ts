import { monitorAgents, clearAgentMonitorState, startAgentMonitor } from '../../src/zoe/monitor';
import { getMemoryDb, insertAgent } from '../../src/zoe/db';
import type { SwarmConfig } from '../../src/zoe/types';

jest.mock('../../src/zoe/redirect');
jest.mock('../../src/zoe/notify');

import { redirectAgent } from '../../src/zoe/redirect';
import { sendNotification } from '../../src/zoe/notify';

const mockRedirectAgent = redirectAgent as jest.MockedFunction<typeof redirectAgent>;
const mockSendNotification = sendNotification as jest.MockedFunction<typeof sendNotification>;

jest.mock('child_process', () => ({
  ...jest.requireActual('child_process'),
  execSync: jest.fn(),
}));

import { execSync } from 'child_process';
const mockExecSync = execSync as jest.MockedFunction<typeof execSync>;

const baseConfig: SwarmConfig = {
  maxConcurrentAgents: 3,
  maxRuntimeMinutes: 60,
  maxRetries: 3,
  zoePort: 3001,
  telegramBotToken: 'test-token',
  telegramChatId: 'chat-123',
};

describe('monitorAgents', () => {
  let db: ReturnType<typeof getMemoryDb>;

  beforeEach(() => {
    db = getMemoryDb();
    jest.clearAllMocks();
    clearAgentMonitorState();
  });

  afterEach(() => {
    db.close();
  });

  function insertRunningAgent(id: string, task: string) {
    insertAgent(db, {
      id,
      task,
      repo: null,
      backend: 'codex',
      status: 'running',
      tmux_session: `zoe-${id}`,
      worktree_path: '/tmp/w1',
      branch: null,
      pr_number: null,
      spawned_at: Date.now(),
      completed_at: null,
      exit_code: null,
      retries: 0,
      max_retries: 3,
      auto_respawn: 1,
      respawned_at: null,
      respawn_count: 0,
      enriched_task: task,
    });
  }

  it('does nothing when no running agents', async () => {
    await monitorAgents(db, baseConfig);
    expect(mockExecSync).not.toHaveBeenCalled();
  });

  it('ignores agents without tmux session', async () => {
    insertAgent(db, {
      id: 'a1',
      task: 'task',
      repo: null,
      backend: 'codex',
      status: 'running',
      tmux_session: null,
      worktree_path: null,
      branch: null,
      pr_number: null,
      spawned_at: Date.now(),
      completed_at: null,
      exit_code: null,
      retries: 0,
      max_retries: 3,
      auto_respawn: 1,
      respawned_at: null,
      respawn_count: 0,
      enriched_task: 'task',
    });
    await monitorAgents(db, baseConfig);
    expect(mockExecSync).not.toHaveBeenCalled();
  });

  it('redirects agent on test failure', async () => {
    insertRunningAgent('a1', 'fix auth');
    mockExecSync.mockReturnValue('some output\nTest failed: assertion error\n');
    mockRedirectAgent.mockResolvedValue(undefined);

    await monitorAgents(db, baseConfig);
    expect(mockRedirectAgent).toHaveBeenCalledWith(
      db,
      'a1',
      expect.stringContaining('Test failure detected'),
      true
    );
  });

  it('redirects agent on timeout', async () => {
    insertRunningAgent('a1', 'fix auth');
    mockExecSync.mockReturnValue('Operation timed out after 30000ms\n');
    mockRedirectAgent.mockResolvedValue(undefined);

    await monitorAgents(db, baseConfig);
    expect(mockRedirectAgent).toHaveBeenCalledWith(
      db,
      'a1',
      expect.stringContaining('Timeout detected'),
      true
    );
  });

  it('redirects agent on context limit', async () => {
    insertRunningAgent('a1', 'refactor everything');
    mockExecSync.mockReturnValue('Error: context length exceeded\n');
    mockRedirectAgent.mockResolvedValue(undefined);

    await monitorAgents(db, baseConfig);
    expect(mockRedirectAgent).toHaveBeenCalledWith(
      db,
      'a1',
      expect.stringContaining('Context limit'),
      true
    );
  });

  it('notifies on unrecoverable error (OOM)', async () => {
    insertRunningAgent('a1', 'heavy task');
    mockExecSync.mockReturnValue('Process out of memory\nKilled\n');
    mockSendNotification.mockResolvedValue({ sent: true, method: 'telegram' });

    await monitorAgents(db, baseConfig);
    expect(mockRedirectAgent).not.toHaveBeenCalled();
    expect(mockSendNotification).toHaveBeenCalledWith(
      baseConfig,
      'task-failed',
      'a1',
      expect.stringContaining('unrecoverable')
    );
  });

  it('stops redirecting after max auto-redirects and notifies', async () => {
    insertRunningAgent('a1', 'fix auth');
    let callCount = 0;
    mockExecSync.mockImplementation(() => {
      callCount++;
      return `Error: something broke ${callCount}\n`;
    });
    mockRedirectAgent.mockResolvedValue(undefined);
    mockSendNotification.mockResolvedValue({ sent: true, method: 'telegram' });

    // 3 redirects
    await monitorAgents(db, baseConfig);
    await monitorAgents(db, baseConfig);
    await monitorAgents(db, baseConfig);
    expect(mockRedirectAgent).toHaveBeenCalledTimes(3);

    // 4th call should notify instead
    await monitorAgents(db, baseConfig);
    expect(mockRedirectAgent).toHaveBeenCalledTimes(3);
    expect(mockSendNotification).toHaveBeenCalledWith(
      baseConfig,
      'task-failed',
      'a1',
      expect.stringContaining('manual intervention')
    );
  });

  it('does not redirect on healthy output', async () => {
    insertRunningAgent('a1', 'fix auth');
    mockExecSync.mockReturnValue('All tests passed\nBuild successful\n');

    await monitorAgents(db, baseConfig);
    expect(mockRedirectAgent).not.toHaveBeenCalled();
    expect(mockSendNotification).not.toHaveBeenCalled();
  });

  it('skips duplicate output', async () => {
    insertRunningAgent('a1', 'fix auth');
    mockExecSync.mockReturnValue('Error: test failed\n');
    mockRedirectAgent.mockResolvedValue(undefined);

    await monitorAgents(db, baseConfig);
    await monitorAgents(db, baseConfig);
    // Should only redirect once since output hasn't changed
    expect(mockRedirectAgent).toHaveBeenCalledTimes(1);
  });

  describe('startAgentMonitor', () => {
    it('returns a timer that runs monitor on interval', () => {
      jest.useFakeTimers();
      const timer = startAgentMonitor(db, baseConfig);
      expect(timer).toBeDefined();
      jest.advanceTimersByTime(35_000);
      clearInterval(timer);
      jest.useRealTimers();
    });
  });
});
