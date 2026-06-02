import { getMemoryDb, insertAgent, getAgentById } from '../../src/zoe/db';
import { spawnHandoffAgent } from '../../src/zoe/handoff';
import { spawnAgent } from '../../src/zoe/spawn';

jest.mock('../../src/zoe/spawn');

describe('spawnHandoffAgent', () => {
  let db: ReturnType<typeof getMemoryDb>;
  const config = { maxConcurrentAgents: 3, maxRuntimeMinutes: 60, maxRetries: 3, zoePort: 3001 };

  beforeEach(() => {
    db = getMemoryDb();
    jest.clearAllMocks();
    delete process.env.ZOE_AUTONOMOUS_SPAWN;
  });

  afterEach(() => {
    db.close();
  });

  function makeAgent(overrides: Partial<any> = {}) {
    return {
      id: 'a1',
      task: 'Design new login page UI',
      repo: '/tmp/repo',
      backend: 'gemini' as const,
      status: 'ready-for-merge' as const,
      tmux_session: 'zoe-a1',
      worktree_path: '/tmp/wt',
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
      enriched_task: 'Enriched: Design new login page UI',
      parent_agent_id: null,
      handoff_type: null,
      ...overrides,
    };
  }

  it('spawns handoff agent with different backend for design task', async () => {
    process.env.ZOE_AUTONOMOUS_SPAWN = 'true';
    insertAgent(db, makeAgent());
    (spawnAgent as jest.Mock).mockResolvedValue({ id: 'a2', task: 'Design new login page UI' });

    const result = await spawnHandoffAgent(db, config, makeAgent(), 'design-to-impl');

    expect(result.spawned).toBe(true);
    expect(result.newAgentId).toBe('a2');
    expect(spawnAgent).toHaveBeenCalledWith(
      expect.anything(),
      config,
      'claude', // gemini -> claude
      expect.stringContaining('[Handoff: implement design from a1]'),
      '/tmp/repo',
      1,
      expect.stringContaining('[Handoff: implement design from a1]')
    );
  });

  it('stores handoff metadata in the new agent record', async () => {
    process.env.ZOE_AUTONOMOUS_SPAWN = 'true';
    insertAgent(db, makeAgent());
    (spawnAgent as jest.Mock).mockResolvedValue({ id: 'a2', task: 'Design new login page UI' });
    // Pre-insert the spawned agent so the UPDATE in spawnHandoffAgent has a target
    insertAgent(db, {
      id: 'a2',
      task: 'Design new login page UI',
      repo: '/tmp/repo',
      backend: 'claude',
      status: 'running',
      tmux_session: 'zoe-a2',
      worktree_path: '/tmp/wt2',
      branch: 'zoe-a2',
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
      parent_agent_id: null,
      handoff_type: null,
    });

    await spawnHandoffAgent(db, config, makeAgent(), 'design-to-impl');

    const updated = getAgentById(db, 'a2');
    expect(updated).toBeDefined();
    expect(updated!.parent_agent_id).toBe('a1');
    expect(updated!.handoff_type).toBe('design-to-impl');
  });

  it('prefixes task with handoff marker', async () => {
    process.env.ZOE_AUTONOMOUS_SPAWN = 'true';
    insertAgent(db, makeAgent());
    (spawnAgent as jest.Mock).mockResolvedValue({ id: 'a2', task: 'Design new login page UI' });

    await spawnHandoffAgent(db, config, makeAgent(), 'design-to-impl');

    const taskArg = (spawnAgent as jest.Mock).mock.calls[0][3];
    expect(taskArg).toBe('[Handoff: implement design from a1] Design new login page UI');
  });

  it('skips handoff when depth limit is reached', async () => {
    process.env.ZOE_AUTONOMOUS_SPAWN = 'true';
    // a0 is the grandparent
    insertAgent(db, makeAgent({ id: 'a0', task: 'Root design', parent_agent_id: null, tmux_session: 'zoe-a0', worktree_path: '/tmp/wt0' }));
    // a1 is the parent (depth 1 from root)
    insertAgent(db, makeAgent({ id: 'a1', task: 'Sub design', parent_agent_id: 'a0', tmux_session: 'zoe-a1', worktree_path: '/tmp/wt1' }));

    const result = await spawnHandoffAgent(db, config, makeAgent({ id: 'a1', parent_agent_id: 'a0', tmux_session: 'zoe-a1', worktree_path: '/tmp/wt1' }), 'design-to-impl');

    expect(result.spawned).toBe(false);
    expect(spawnAgent).not.toHaveBeenCalled();
  });

  it('skips when ZOE_AUTONOMOUS_SPAWN is not set', async () => {
    insertAgent(db, makeAgent());

    const result = await spawnHandoffAgent(db, config, makeAgent(), 'design-to-impl');

    expect(result.spawned).toBe(false);
    expect(spawnAgent).not.toHaveBeenCalled();
  });

  it('skips non-design tasks for design-to-impl handoff', async () => {
    process.env.ZOE_AUTONOMOUS_SPAWN = 'true';
    insertAgent(db, makeAgent({ task: 'Fix auth bug', backend: 'claude' }));

    const result = await spawnHandoffAgent(db, config, makeAgent({ task: 'Fix auth bug', backend: 'claude' }), 'design-to-impl');

    expect(result.spawned).toBe(false);
    expect(spawnAgent).not.toHaveBeenCalled();
  });

  it('swaps backend claude -> codex', async () => {
    process.env.ZOE_AUTONOMOUS_SPAWN = 'true';
    insertAgent(db, makeAgent({ backend: 'claude' }));
    (spawnAgent as jest.Mock).mockResolvedValue({ id: 'a2', task: 'Design new login page UI' });

    await spawnHandoffAgent(db, config, makeAgent({ backend: 'claude' }), 'design-to-impl');

    expect(spawnAgent).toHaveBeenCalledWith(
      expect.anything(),
      config,
      'codex',
      expect.any(String),
      '/tmp/repo',
      1,
      expect.any(String)
    );
  });

  it('swaps backend codex -> claude', async () => {
    process.env.ZOE_AUTONOMOUS_SPAWN = 'true';
    insertAgent(db, makeAgent({ backend: 'codex' }));
    (spawnAgent as jest.Mock).mockResolvedValue({ id: 'a2', task: 'Design new login page UI' });

    await spawnHandoffAgent(db, config, makeAgent({ backend: 'codex' }), 'design-to-impl');

    expect(spawnAgent).toHaveBeenCalledWith(
      expect.anything(),
      config,
      'claude',
      expect.any(String),
      '/tmp/repo',
      1,
      expect.any(String)
    );
  });

  it('returns spawned:false when spawnAgent throws', async () => {
    process.env.ZOE_AUTONOMOUS_SPAWN = 'true';
    insertAgent(db, makeAgent());
    (spawnAgent as jest.Mock).mockRejectedValue(new Error('spawn failed'));

    const result = await spawnHandoffAgent(db, config, makeAgent(), 'design-to-impl');

    expect(result.spawned).toBe(false);
  });
});
