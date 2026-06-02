import { execSync } from 'child_process';
import { getMemoryDb, insertAgent, getAgentById } from '../../src/zoe/db';
import { killAgent } from '../../src/zoe/kill';

jest.mock('child_process');

describe('killAgent', () => {
  let db: ReturnType<typeof getMemoryDb>;

  beforeEach(() => {
    db = getMemoryDb();
    jest.clearAllMocks();
  });

  afterEach(() => {
    db.close();
  });

  it('should kill tmux session, remove worktree, and update status to killed', async () => {
    insertAgent(db, {
      id: 'a1',
      task: 't1',
      repo: null,
      backend: 'claude',
      status: 'running',
      tmux_session: 'zoe-a1',
      worktree_path: '/tmp/wt-a1',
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

    await killAgent(db, 'a1');

    const agent = getAgentById(db, 'a1');
    expect(agent!.status).toBe('killed');
    expect(agent!.completed_at).not.toBeNull();
    expect(execSync).toHaveBeenCalledWith(expect.stringContaining('tmux kill-session -t zoe-a1'));
    expect(execSync).toHaveBeenCalledWith(expect.stringContaining('git worktree remove "/tmp/wt-a1"'));
  });

  it('should throw if agent not found', async () => {
    await expect(killAgent(db, 'nonexistent')).rejects.toThrow('Agent not found');
  });

  it('should tolerate missing tmux session and worktree', async () => {
    insertAgent(db, {
      id: 'a1',
      task: 't1',
      repo: null,
      backend: 'claude',
      status: 'running',
      tmux_session: 'zoe-a1',
      worktree_path: '/tmp/wt-a1',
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
    (execSync as jest.Mock).mockImplementation(() => {
      throw new Error('not found');
    });

    // Should not throw
    await expect(killAgent(db, 'a1')).resolves.not.toThrow();
    expect(getAgentById(db, 'a1')!.status).toBe('killed');
  });
});
