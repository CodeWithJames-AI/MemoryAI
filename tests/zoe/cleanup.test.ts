import { execSync } from 'child_process';
import { getMemoryDb, insertAgent, getAgentById } from '../../src/zoe/db';
import { cleanupAgents } from '../../src/zoe/cleanup';

jest.mock('child_process');

describe('cleanupAgents', () => {
  let db: ReturnType<typeof getMemoryDb>;
  const config = { maxConcurrentAgents: 3, maxRuntimeMinutes: 60, maxRetries: 3, zoePort: 3001 };

  beforeEach(() => {
    db = getMemoryDb();
    jest.clearAllMocks();
  });

  afterEach(() => {
    db.close();
  });

  it('should remove orphaned zoe-* tmux sessions', async () => {
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes("list-sessions -F")) return 'zoe-orphan-1\nswarm-safe\nzoe-orphan-2\n';
      return '';
    });

    const result = await cleanupAgents(db, config);
    expect(result.removed).toBe(2);
    const calls = (execSync as jest.Mock).mock.calls.map((c) => c[0] as string);
    expect(calls.some((c) => c.includes('tmux kill-session -t zoe-orphan-1'))).toBe(true);
    expect(calls.some((c) => c.includes('tmux kill-session -t zoe-orphan-2'))).toBe(true);
    expect(calls.some((c) => c.includes('swarm-safe'))).toBe(false);
  });

  it('should mark agents as failed when tmux session is gone', async () => {
    insertAgent(db, { id: 'a1', task: 't1', repo: null, backend: 'claude', status: 'running', tmux_session: 'zoe-a1', worktree_path: '/tmp/wt', branch: null, pr_number: null, spawned_at: Date.now(), completed_at: null, exit_code: null, retries: 0, max_retries: 3, auto_respawn: 1, respawned_at: null, respawn_count: 0, enriched_task: null });
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('list-sessions')) return '\n';
      if (cmd.includes('has-session')) throw new Error('not found');
      return '';
    });

    const result = await cleanupAgents(db, config);
    expect(result.markedFailed).toBe(1);
    const agent = getAgentById(db, 'a1');
    expect(agent!.status).toBe('failed');
    expect(agent!.exit_code).toBe(1);
  });

  it('should kill agents exceeding MAX_RUNTIME_MINUTES', async () => {
    const oldTime = Date.now() - 61 * 60 * 1000; // 61 minutes ago
    insertAgent(db, { id: 'a1', task: 't1', repo: null, backend: 'claude', status: 'running', tmux_session: 'zoe-a1', worktree_path: '/tmp/wt', branch: null, pr_number: null, spawned_at: oldTime, completed_at: null, exit_code: null, retries: 0, max_retries: 3, auto_respawn: 1, respawned_at: null, respawn_count: 0, enriched_task: null });
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('list-sessions')) return 'zoe-a1\n';
      if (cmd.includes('has-session')) return '';
      if (cmd.includes('kill-session')) return '';
      return '';
    });

    const result = await cleanupAgents(db, config);
    expect(result.removed).toBe(1);
    const agent = getAgentById(db, 'a1');
    expect(agent!.status).toBe('killed');
    expect(agent!.exit_code).toBe(137);
  });

  it('should not touch terminal-state agents', async () => {
    insertAgent(db, { id: 'a1', task: 't1', repo: null, backend: 'claude', status: 'completed', tmux_session: 'zoe-a1', worktree_path: '/tmp/wt', branch: null, pr_number: null, spawned_at: Date.now(), completed_at: Date.now(), exit_code: 0, retries: 0, max_retries: 3, auto_respawn: 1, respawned_at: null, respawn_count: 0, enriched_task: null });
    (execSync as jest.Mock).mockReturnValue('');

    const result = await cleanupAgents(db, config);
    expect(result.removed).toBe(0);
    expect(result.markedFailed).toBe(0);
  });
});
