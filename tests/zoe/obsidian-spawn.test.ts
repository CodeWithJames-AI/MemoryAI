import { parseObsidianTodos } from '../../src/zoe/obsidian-context';
import { runHeartbeat } from '../../src/zoe/heartbeat';
import { getMemoryDb, insertAgent, countRunningAgents } from '../../src/zoe/db';
import { spawnAgent } from '../../src/zoe/spawn';
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';

jest.mock('child_process');
jest.mock('fs', () => ({
  ...jest.requireActual('fs'),
  existsSync: jest.fn(),
  readdirSync: jest.fn(),
  statSync: jest.fn(),
  readFileSync: jest.fn(),
}));
jest.mock('../../src/zoe/spawn');

describe('parseObsidianTodos', () => {
  const mockVaultPath = '/fake/vault';

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('finds checkbox and TODO items in recent markdown files', () => {
    (fs.existsSync as jest.Mock).mockImplementation((p: string) => {
      if (p === mockVaultPath) return true;
      if (p === path.join(mockVaultPath, 'Ideas')) return true;
      return false;
    });
    (fs.readdirSync as jest.Mock).mockImplementation((dir: string) => {
      if (dir === path.join(mockVaultPath, 'Ideas')) {
        return [{ name: 'ideas.md', isFile: () => true, isDirectory: () => false }];
      }
      return [];
    });
    (fs.statSync as jest.Mock).mockReturnValue({ mtimeMs: Date.now() });
    (fs.readFileSync as jest.Mock).mockReturnValue(
      `- [ ] Fix auth middleware\nTODO: Add tests for login\nACTION ITEM: Update docs\nFOLLOW UP: Deploy to staging\n- [x] Already done`
    );

    const todos = parseObsidianTodos(mockVaultPath);
    expect(todos).toHaveLength(4);
    expect(todos[0].task).toBe('Fix auth middleware');
    expect(todos[1].task).toBe('Add tests for login');
    expect(todos[2].task).toBe('Update docs');
    expect(todos[3].task).toBe('Deploy to staging');
  });

  it('skips old files', () => {
    (fs.existsSync as jest.Mock).mockImplementation((p: string) => {
      if (p === mockVaultPath) return true;
      if (p === path.join(mockVaultPath, 'Ideas')) return true;
      return false;
    });
    (fs.readdirSync as jest.Mock).mockReturnValue([
      { name: 'old.md', isFile: () => true, isDirectory: () => false },
    ]);
    (fs.statSync as jest.Mock).mockReturnValue({ mtimeMs: Date.now() - 14 * 24 * 3600 * 1000 });

    const todos = parseObsidianTodos(mockVaultPath);
    expect(todos).toHaveLength(0);
  });
});

describe('scanObsidian auto-spawn', () => {
  let db: ReturnType<typeof getMemoryDb>;
  const config = { maxConcurrentAgents: 2, maxRuntimeMinutes: 60, maxRetries: 3, zoePort: 3001 };
  const mockVaultPath = '/fake/vault';

  beforeEach(() => {
    db = getMemoryDb();
    jest.clearAllMocks();
    delete process.env.ZOE_AUTONOMOUS_SPAWN;

    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('obsidian-cli print-default')) {
        return `Default vault path: ${mockVaultPath}\n`;
      }
      return '';
    });
    (fs.existsSync as jest.Mock).mockImplementation((p: string) => {
      if (p === mockVaultPath) return true;
      if (p === path.join(mockVaultPath, 'Ideas')) return true;
      return false;
    });
    (fs.readdirSync as jest.Mock).mockImplementation((dir: string) => {
      if (dir === path.join(mockVaultPath, 'Ideas')) {
        return [{ name: 'ideas.md', isFile: () => true, isDirectory: () => false }];
      }
      return [];
    });
    (fs.statSync as jest.Mock).mockReturnValue({ mtimeMs: Date.now() });
    (fs.readFileSync as jest.Mock).mockReturnValue(`- [ ] Fix auth middleware\nTODO: Add tests for login`);
    (spawnAgent as jest.Mock).mockResolvedValue({ id: 'zoe-new', task: 'Fix auth middleware' });
  });

  afterEach(() => {
    db.close();
  });

  it('spawns agents for TODOs when ZOE_AUTONOMOUS_SPAWN is true', async () => {
    process.env.ZOE_AUTONOMOUS_SPAWN = 'true';
    await runHeartbeat(db, config, 'obsidian');
    expect(spawnAgent).toHaveBeenCalled();
  });

  it('skips spawning when ZOE_AUTONOMOUS_SPAWN is not set', async () => {
    await runHeartbeat(db, config, 'obsidian');
    expect(spawnAgent).not.toHaveBeenCalled();
  });

  it('skips spawning when at capacity', async () => {
    process.env.ZOE_AUTONOMOUS_SPAWN = 'true';
    insertAgent(db, {
      id: 'zoe-1',
      task: 'running task',
      repo: '/tmp/repo',
      backend: 'claude',
      status: 'running',
      tmux_session: 'zoe-1',
      worktree_path: '/tmp/wt1',
      branch: 'zoe-1',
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
    insertAgent(db, {
      id: 'zoe-2',
      task: 'running task 2',
      repo: '/tmp/repo',
      backend: 'claude',
      status: 'running',
      tmux_session: 'zoe-2',
      worktree_path: '/tmp/wt2',
      branch: 'zoe-2',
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

    expect(countRunningAgents(db)).toBe(2);
    await runHeartbeat(db, config, 'obsidian');
    expect(spawnAgent).not.toHaveBeenCalled();
  });

  it('deduplicates TODOs against active agents with Jaccard overlap >= 0.5', async () => {
    process.env.ZOE_AUTONOMOUS_SPAWN = 'true';
    insertAgent(db, {
      id: 'zoe-1',
      task: 'Fix auth middleware and add tests',
      repo: '/tmp/repo',
      backend: 'claude',
      status: 'running',
      tmux_session: 'zoe-1',
      worktree_path: '/tmp/wt1',
      branch: 'zoe-1',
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

    await runHeartbeat(db, config, 'obsidian');
    // Only "Add tests for login" should spawn; "Fix auth middleware" is a duplicate
    const calls = (spawnAgent as jest.Mock).mock.calls;
    expect(calls.length).toBe(1);
    expect(calls[0][3]).toBe('Add tests for login');
  });

  it('enforces per-tick spawn cap of 3', async () => {
    process.env.ZOE_AUTONOMOUS_SPAWN = 'true';
    const manyTodos = Array.from({ length: 10 }, (_, i) => `- [ ] Task number ${i + 1}`).join('\n');
    (fs.readFileSync as jest.Mock).mockReturnValue(manyTodos);

    const highCapConfig = { ...config, maxConcurrentAgents: 10 };
    await runHeartbeat(db, highCapConfig, 'obsidian');
    expect(spawnAgent).toHaveBeenCalledTimes(3);
  });
});
