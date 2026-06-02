import { getMemoryDb, insertAgent, getAgentById, countRunningAgents, updateAgentStatus, insertMetric, getMetricsByAgent, insertHeartbeat, getLatestHeartbeats, insertConversationMessage, getConversationMessages, clearConversationMessages, pruneConversationMessages } from '../../src/zoe/db';

describe('Zoe Database', () => {
  let db: ReturnType<typeof getMemoryDb>;

  beforeEach(() => {
    db = getMemoryDb();
  });

  afterEach(() => {
    db.close();
  });

  it('should insert and retrieve an agent', () => {
    insertAgent(db, {
      id: 'zoe-test-1',
      task: 'test task',
      repo: '/tmp/repo',
      backend: 'claude',
      status: 'running',
      tmux_session: 'zoe-test-1',
      worktree_path: '/tmp/repo/.claude/worktrees/zoe/zoe-test-1',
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
    const retrieved = getAgentById(db, 'zoe-test-1');
    expect(retrieved).toBeDefined();
    expect(retrieved!.task).toBe('test task');
    expect(retrieved!.status).toBe('running');
  });

  it('should count running agents', () => {
    insertAgent(db, { id: 'a1', task: 't1', repo: null, backend: 'claude', status: 'running', tmux_session: 's1', worktree_path: 'w1', branch: null, pr_number: null, spawned_at: Date.now(), completed_at: null, exit_code: null, retries: 0, max_retries: 3, auto_respawn: 1, respawned_at: null, respawn_count: 0, enriched_task: null });
    insertAgent(db, { id: 'a2', task: 't2', repo: null, backend: 'claude', status: 'failed', tmux_session: 's2', worktree_path: 'w2', branch: null, pr_number: null, spawned_at: Date.now(), completed_at: null, exit_code: null, retries: 0, max_retries: 3, auto_respawn: 1, respawned_at: null, respawn_count: 0, enriched_task: null });
    insertAgent(db, { id: 'a3', task: 't3', repo: null, backend: 'codex', status: 'running', tmux_session: 's3', worktree_path: 'w3', branch: null, pr_number: null, spawned_at: Date.now(), completed_at: null, exit_code: null, retries: 0, max_retries: 3, auto_respawn: 1, respawned_at: null, respawn_count: 0, enriched_task: null });
    expect(countRunningAgents(db)).toBe(2);
  });

  it('should update agent status with optional fields', () => {
    insertAgent(db, { id: 'a1', task: 't1', repo: null, backend: 'claude', status: 'running', tmux_session: 's1', worktree_path: 'w1', branch: null, pr_number: null, spawned_at: Date.now(), completed_at: null, exit_code: null, retries: 0, max_retries: 3, auto_respawn: 1, respawned_at: null, respawn_count: 0, enriched_task: null });
    const now = Date.now();
    updateAgentStatus(db, 'a1', 'killed', { completed_at: now, exit_code: 137 });
    const agent = getAgentById(db, 'a1');
    expect(agent!.status).toBe('killed');
    expect(agent!.completed_at).toBe(now);
    expect(agent!.exit_code).toBe(137);
  });

  it('should insert and retrieve metrics', () => {
    insertAgent(db, { id: 'a1', task: 't1', repo: null, backend: 'claude', status: 'running', tmux_session: 's1', worktree_path: 'w1', branch: null, pr_number: null, spawned_at: Date.now(), completed_at: null, exit_code: null, retries: 0, max_retries: 3, auto_respawn: 1, respawned_at: null, respawn_count: 0, enriched_task: null });
    insertMetric(db, {
      agent_id: 'a1',
      attempt: 1,
      prompt: 'fix bug',
      rewritten_prompt: null,
      runtime_seconds: 30,
      success: true,
      error: null,
    });
    insertMetric(db, {
      agent_id: 'a1',
      attempt: 2,
      prompt: 'fix bug',
      rewritten_prompt: 'fix bug [REWRITE: ...]',
      runtime_seconds: 45,
      success: false,
      error: 'timeout',
    });
    const metrics = getMetricsByAgent(db, 'a1');
    expect(metrics).toHaveLength(2);
    expect(metrics[0].success).toBe(1);
    expect(metrics[1].success).toBe(0);
  });

  it('should insert and retrieve heartbeats', () => {
    insertHeartbeat(db, { scan_type: 'sentry', scanned_at: Date.now() - 1000, issues_found: 3, agents_spawned: 1 });
    insertHeartbeat(db, { scan_type: 'sentry', scanned_at: Date.now(), issues_found: 5, agents_spawned: 2 });
    insertHeartbeat(db, { scan_type: 'git', scanned_at: Date.now(), issues_found: 2, agents_spawned: 0 });

    const latest = getLatestHeartbeats(db);
    expect(latest).toHaveLength(2);
    const sentry = latest.find((h) => h.scan_type === 'sentry');
    expect(sentry!.issues_found).toBe(5);
  });

  it('should isolate conversation messages by session', () => {
    insertConversationMessage(db, 'user', 'hello', Date.now(), 'session-a');
    insertConversationMessage(db, 'assistant', 'hi', Date.now(), 'session-a');
    insertConversationMessage(db, 'user', 'hey', Date.now(), 'session-b');

    const sessionA = getConversationMessages(db, 10, 'session-a');
    const sessionB = getConversationMessages(db, 10, 'session-b');

    expect(sessionA).toHaveLength(2);
    expect(sessionB).toHaveLength(1);
    expect(sessionA[0].content).toBe('hello');
    expect(sessionB[0].content).toBe('hey');
  });

  it('should clear conversation messages for a specific session', () => {
    insertConversationMessage(db, 'user', 'hello', Date.now(), 'session-a');
    insertConversationMessage(db, 'user', 'hey', Date.now(), 'session-b');

    clearConversationMessages(db, 'session-a');

    expect(getConversationMessages(db, 10, 'session-a')).toHaveLength(0);
    expect(getConversationMessages(db, 10, 'session-b')).toHaveLength(1);
  });

  it('should prune conversation messages for a specific session', () => {
    const now = Date.now();
    insertConversationMessage(db, 'user', '1', now - 3000, 'session-a');
    insertConversationMessage(db, 'user', '2', now - 2000, 'session-a');
    insertConversationMessage(db, 'user', '3', now - 1000, 'session-a');
    insertConversationMessage(db, 'user', '4', now, 'session-a');

    insertConversationMessage(db, 'user', 'x', now, 'session-b');

    pruneConversationMessages(db, 2, 'session-a');

    const remaining = getConversationMessages(db, 10, 'session-a');
    expect(remaining).toHaveLength(2);
    expect(remaining[0].content).toBe('3');
    expect(remaining[1].content).toBe('4');
    expect(getConversationMessages(db, 10, 'session-b')).toHaveLength(1);
  });
});
