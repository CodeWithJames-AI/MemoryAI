import { execSync } from 'child_process';
import { getMemoryDb, insertAgent } from '../../src/zoe/db';
import { redirectAgent } from '../../src/zoe/redirect';

jest.mock('child_process');

describe('redirectAgent', () => {
  let db: ReturnType<typeof getMemoryDb>;

  beforeEach(() => {
    db = getMemoryDb();
    jest.clearAllMocks();
  });

  afterEach(() => {
    db.close();
  });

  it('sends keys to a running agent tmux session', async () => {
    insertAgent(db, {
      id: 'zoe-123',
      task: 'test',
      repo: null,
      backend: 'claude',
      status: 'running',
      tmux_session: 'zoe-123',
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
      enriched_task: null,
    });

    (execSync as jest.Mock).mockReturnValue('');

    await redirectAgent(db, 'zoe-123', 'hello world');

    expect(execSync).toHaveBeenCalledWith(
      `tmux send-keys -t zoe-123 "hello world"`,
      { encoding: 'utf-8' }
    );
  });

  it('appends Enter when enter flag is true', async () => {
    insertAgent(db, {
      id: 'zoe-456',
      task: 'test',
      repo: null,
      backend: 'claude',
      status: 'running',
      tmux_session: 'zoe-456',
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
      enriched_task: null,
    });

    (execSync as jest.Mock).mockReturnValue('');

    await redirectAgent(db, 'zoe-456', 'ls -la', true);

    expect(execSync).toHaveBeenCalledWith(
      `tmux send-keys -t zoe-456 "ls -la" Enter`,
      { encoding: 'utf-8' }
    );
  });

  it('throws if agent not found', async () => {
    await expect(redirectAgent(db, 'missing-id', 'test')).rejects.toThrow('Agent not found');
  });

  it('throws if agent is not running', async () => {
    insertAgent(db, {
      id: 'zoe-789',
      task: 'test',
      repo: null,
      backend: 'claude',
      status: 'completed',
      tmux_session: 'zoe-789',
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
      enriched_task: null,
    });

    await expect(redirectAgent(db, 'zoe-789', 'test')).rejects.toThrow('not running');
  });

  it('throws if agent has no tmux session', async () => {
    insertAgent(db, {
      id: 'zoe-abc',
      task: 'test',
      repo: null,
      backend: 'claude',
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
      enriched_task: null,
    });

    await expect(redirectAgent(db, 'zoe-abc', 'test')).rejects.toThrow('no tmux session');
  });
});
