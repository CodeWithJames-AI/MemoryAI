import { execSync, spawn } from 'child_process';
import fs from 'fs';
import { getMemoryDb, insertAgent } from '../../src/zoe/db';
import { spawnAgent } from '../../src/zoe/spawn';

jest.mock('child_process');

describe('spawnAgent', () => {
  let db: ReturnType<typeof getMemoryDb>;
  const config = { maxConcurrentAgents: 2, maxRuntimeMinutes: 60, maxRetries: 3, zoePort: 3001 };

  beforeEach(() => {
    db = getMemoryDb();
    jest.clearAllMocks();
  });

  afterEach(() => {
    db.close();
  });

  it('should reject when max concurrent agents reached', async () => {
    insertAgent(db, { id: 'a1', task: 't1', repo: null, backend: 'claude', status: 'running', tmux_session: 's1', worktree_path: 'w1', branch: null, pr_number: null, spawned_at: Date.now(), completed_at: null, exit_code: null, retries: 0, max_retries: 3, auto_respawn: 1, respawned_at: null, respawn_count: 0, enriched_task: null });
    insertAgent(db, { id: 'a2', task: 't2', repo: null, backend: 'claude', status: 'running', tmux_session: 's2', worktree_path: 'w2', branch: null, pr_number: null, spawned_at: Date.now(), completed_at: null, exit_code: null, retries: 0, max_retries: 3, auto_respawn: 1, respawned_at: null, respawn_count: 0, enriched_task: null });
    await expect(spawnAgent(db, config, 'claude', 'test')).rejects.toThrow('Max concurrent agents reached');
  });

  it('should reject on worktree creation failure', async () => {
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('worktree add')) throw new Error('git worktree failed');
      return '';
    });
    await expect(spawnAgent(db, config, 'claude', 'test')).rejects.toThrow('Failed to create worktree');
  });

  it('should rollback worktree when tmux creation fails', async () => {
    const mockTmux = { unref: jest.fn() };
    (spawn as jest.Mock).mockReturnValue(mockTmux);
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('worktree add')) return '';
      if (cmd.includes('worktree remove')) return '';
      if (cmd.includes('has-session')) throw new Error('not found');
      return '';
    });

    // tmux spawn throws
    (spawn as jest.Mock).mockImplementation(() => {
      throw new Error('tmux failed');
    });

    await expect(spawnAgent(db, config, 'claude', 'test')).rejects.toThrow('Failed to create tmux session');
    expect(execSync).toHaveBeenCalledWith(expect.stringContaining('worktree remove'), expect.anything());
  });

  it('uses smartRouting to resolve backend when enabled', async () => {
    const smartConfig = { ...config, smartRouting: true };
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('worktree add')) return '';
      if (cmd.includes('has-session')) return '';
      return '';
    });
    const mockTmux = { unref: jest.fn() };
    (spawn as jest.Mock).mockReturnValue(mockTmux);

    await spawnAgent(db, smartConfig, 'codex', 'Design the visual layout');
    const tmuxCommand = (spawn as jest.Mock).mock.calls[0][1][4];
    expect(tmuxCommand).toContain('gemini'); // gemini chosen for design task
  });

  it('runs npm install when package-lock.json exists', async () => {
    const existsSpy = jest.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
      return String(p).includes('package-lock.json');
    });
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('worktree add')) return '';
      if (cmd.includes('has-session')) return '';
      return '';
    });
    const mockTmux = { unref: jest.fn() };
    (spawn as jest.Mock).mockReturnValue(mockTmux);

    await spawnAgent(db, config, 'claude', 'test');
    expect(execSync).toHaveBeenCalledWith('npm install', expect.objectContaining({ cwd: expect.stringContaining('zoe-') }));
    existsSpy.mockRestore();
  });

  it('runs pnpm install when pnpm-lock.yaml exists', async () => {
    const existsSpy = jest.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
      return String(p).includes('pnpm-lock.yaml');
    });
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('worktree add')) return '';
      if (cmd.includes('has-session')) return '';
      return '';
    });
    const mockTmux = { unref: jest.fn() };
    (spawn as jest.Mock).mockReturnValue(mockTmux);

    await spawnAgent(db, config, 'claude', 'test');
    expect(execSync).toHaveBeenCalledWith('pnpm install', expect.objectContaining({ cwd: expect.stringContaining('zoe-') }));
    existsSpy.mockRestore();
  });

  it('skips dependency install when skipDependencyInstall is true', async () => {
    const existsSpy = jest.spyOn(fs, 'existsSync').mockImplementation((p: fs.PathLike) => {
      return String(p).includes('package-lock.json');
    });
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('worktree add')) return '';
      if (cmd.includes('has-session')) return '';
      return '';
    });
    const mockTmux = { unref: jest.fn() };
    (spawn as jest.Mock).mockReturnValue(mockTmux);

    const skipConfig = { ...config, skipDependencyInstall: true };
    await spawnAgent(db, skipConfig, 'claude', 'test');
    expect(execSync).not.toHaveBeenCalledWith('npm install', expect.anything());
    existsSpy.mockRestore();
  });
});
