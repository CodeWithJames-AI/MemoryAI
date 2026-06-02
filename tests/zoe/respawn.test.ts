import { getMemoryDb, insertAgent, getAgentById } from '../../src/zoe/db';
import { respawnAgent } from '../../src/zoe/respawn';
import { spawnAgent } from '../../src/zoe/spawn';

jest.mock('../../src/zoe/spawn');

describe('respawnAgent', () => {
  let db: ReturnType<typeof getMemoryDb>;
  const config = { maxConcurrentAgents: 3, maxRuntimeMinutes: 60, maxRetries: 3, zoePort: 3001 };

  beforeEach(() => {
    db = getMemoryDb();
    jest.clearAllMocks();
  });

  afterEach(() => {
    db.close();
  });

  function makeAgent(overrides: Partial<any> = {}) {
    return {
      id: 'a1',
      task: 't1',
      repo: '/tmp/repo',
      backend: 'claude' as const,
      status: 'failed' as const,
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
      enriched_task: null,
      ...overrides,
    };
  }

  it('respawns successfully and updates respawned_at / respawn_count', async () => {
    insertAgent(db, makeAgent());
    (spawnAgent as jest.Mock).mockResolvedValue({ id: 'a2', task: 't1' });

    const result = await respawnAgent(db, makeAgent(), config);

    expect(result.respawned).toBe(true);
    expect(result.newAgentId).toBe('a2');

    const updated = getAgentById(db, 'a1');
    expect(updated!.respawn_count).toBe(1);
    expect(updated!.respawned_at).not.toBeNull();
  });

  it('skips when auto_respawn is 0', async () => {
    insertAgent(db, makeAgent({ auto_respawn: 0 }));

    const result = await respawnAgent(db, makeAgent({ auto_respawn: 0 }), config);

    expect(result.respawned).toBe(false);
    expect(spawnAgent).not.toHaveBeenCalled();
  });

  it('skips when respawn_count >= maxRetries', async () => {
    insertAgent(db, makeAgent({ respawn_count: 3 }));

    const result = await respawnAgent(db, makeAgent({ respawn_count: 3 }), config);

    expect(result.respawned).toBe(false);
    expect(spawnAgent).not.toHaveBeenCalled();
  });

  it('skips when respawned within stale threshold (5 minutes)', async () => {
    const recent = Date.now() - 60 * 1000; // 1 minute ago
    insertAgent(db, makeAgent({ respawned_at: recent, respawn_count: 1 }));

    const result = await respawnAgent(db, makeAgent({ respawned_at: recent, respawn_count: 1 }), config);

    expect(result.respawned).toBe(false);
    expect(spawnAgent).not.toHaveBeenCalled();
  });

  it('allows respawn when previous respawn is stale (>5 minutes)', async () => {
    const stale = Date.now() - 10 * 60 * 1000; // 10 minutes ago
    insertAgent(db, makeAgent({ respawned_at: stale, respawn_count: 1 }));
    (spawnAgent as jest.Mock).mockResolvedValue({ id: 'a2', task: 't1' });

    const result = await respawnAgent(db, makeAgent({ respawned_at: stale, respawn_count: 1 }), config);

    expect(result.respawned).toBe(true);
    expect(spawnAgent).toHaveBeenCalled();
  });

  it('respects smartRouting to cycle backend', async () => {
    insertAgent(db, makeAgent({ backend: 'claude' }));
    (spawnAgent as jest.Mock).mockResolvedValue({ id: 'a2', task: 't1' });

    const smartConfig = { ...config, smartRouting: true };
    await respawnAgent(db, makeAgent({ backend: 'claude' }), smartConfig);

    // selectBackend('claude') => 'gemini'
    expect(spawnAgent).toHaveBeenCalledWith(
      expect.anything(),
      smartConfig,
      'gemini',
      't1',
      '/tmp/repo',
      1,
      't1'
    );
  });

  it('keeps same backend when smartRouting is false', async () => {
    insertAgent(db, makeAgent({ backend: 'claude' }));
    (spawnAgent as jest.Mock).mockResolvedValue({ id: 'a2', task: 't1' });

    await respawnAgent(db, makeAgent({ backend: 'claude' }), config);

    expect(spawnAgent).toHaveBeenCalledWith(
      expect.anything(),
      config,
      'claude',
      't1',
      '/tmp/repo',
      1,
      't1'
    );
  });

  it('returns respawned:false when spawnAgent throws', async () => {
    insertAgent(db, makeAgent());
    (spawnAgent as jest.Mock).mockRejectedValue(new Error('spawn failed'));

    const result = await respawnAgent(db, makeAgent(), config);

    expect(result.respawned).toBe(false);
  });
});
