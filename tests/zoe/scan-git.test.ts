import { execSync } from 'child_process';
import fs from 'fs';
import { getMemoryDb } from '../../src/zoe/db';
import { scanGitLog } from '../../src/zoe/scan-git';
import { isCommandAvailable, getOwnerRepo } from '../../src/zoe/exec';
import { spawnAgent } from '../../src/zoe/spawn';

jest.mock('child_process');
jest.mock('fs', () => ({
  ...jest.requireActual('fs'),
  existsSync: jest.fn(),
}));
jest.mock('../../src/zoe/exec');
jest.mock('../../src/zoe/spawn');

const mockedGetOwnerRepo = getOwnerRepo as jest.MockedFunction<typeof getOwnerRepo>;

describe('scanGitLog', () => {
  let db: ReturnType<typeof getMemoryDb>;
  const config = { maxConcurrentAgents: 2, maxRuntimeMinutes: 60, maxRetries: 3, zoePort: 3001 };

  beforeEach(() => {
    db = getMemoryDb();
    jest.clearAllMocks();
    (isCommandAvailable as jest.Mock).mockReturnValue(true);
    mockedGetOwnerRepo.mockReturnValue('acme/widget');
  });

  afterEach(() => {
    db.close();
  });

  it('detects todays merged PRs via gh primary path', async () => {
    const today = new Date().toISOString().split('T')[0];
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('gh pr list')) {
        return JSON.stringify([
          { number: 42, title: 'Fix login bug', author: { login: 'alice' }, mergedAt: `${today}T10:00:00Z`, url: 'https://github.com/acme/widget/pull/42' },
        ]);
      }
      return '';
    });
    (fs.existsSync as jest.Mock).mockReturnValue(false);
    (spawnAgent as jest.Mock).mockResolvedValue({ id: 'a1', task: 't1', repo: null, backend: 'claude', status: 'running', tmux_session: null, worktree_path: null, branch: null, pr_number: null, spawned_at: Date.now(), completed_at: null, exit_code: null });

    const result = await scanGitLog(db, config);
    expect(result.prs).toHaveLength(1);
    expect(result.prs[0].number).toBe(42);
    expect(result.spawned).toBe(1);
    expect(spawnAgent).toHaveBeenCalledWith(
      db,
      config,
      'claude',
      expect.stringContaining('Update CHANGELOG.md'),
      expect.any(String)
    );
  });

  it('falls back to git log when gh unavailable', async () => {
    (isCommandAvailable as jest.Mock).mockReturnValue(false);
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('git log')) {
        return 'a1b2c3 Merge pull request #7 from acme/feature\n';
      }
      return '';
    });
    (fs.existsSync as jest.Mock).mockReturnValue(false);

    const result = await scanGitLog(db, config);
    expect(result.prs).toHaveLength(1);
    expect(result.prs[0].number).toBe(7);
    expect(result.spawned).toBe(1);
    expect(spawnAgent).toHaveBeenCalled();
  });

  it('prints "No PRs merged today." when empty', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('gh pr list')) {
        return '[]';
      }
      return '';
    });

    const result = await scanGitLog(db, config);
    expect(result.prs).toHaveLength(0);
    expect(result.spawned).toBe(0);
    expect(logSpy).toHaveBeenCalledWith('No PRs merged today.');
    logSpy.mockRestore();
  });

  it('spawns changelog agent; if limit reached, logs warning and continues', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('gh pr list')) {
        return JSON.stringify([{ number: 1, title: 'Fix bug', author: { login: 'bob' }, mergedAt: '2024-01-01T00:00:00Z', url: '' }]);
      }
      return '';
    });
    (fs.existsSync as jest.Mock).mockReturnValue(false);
    (spawnAgent as jest.Mock).mockRejectedValue(new Error('Max concurrent agents reached (2/2). Kill an existing agent first.'));

    const result = await scanGitLog(db, config);
    expect(result.prs).toHaveLength(1);
    expect(result.spawned).toBe(0);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Max concurrent agents'));
    warnSpy.mockRestore();
  });

  it('spawns docs agent when customer keywords + docs/ dir exist', async () => {
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('gh pr list')) {
        return JSON.stringify([
          { number: 3, title: 'Add billing feature for customer', author: { login: 'carol' }, mergedAt: '2024-01-01T00:00:00Z', url: '' },
        ]);
      }
      return '';
    });
    (fs.existsSync as jest.Mock).mockImplementation((p: string) => {
      return typeof p === 'string' && p.endsWith('/docs');
    });
    (spawnAgent as jest.Mock).mockResolvedValue({ id: 'a1', task: 't1', repo: null, backend: 'claude', status: 'running', tmux_session: null, worktree_path: null, branch: null, pr_number: null, spawned_at: Date.now(), completed_at: null, exit_code: null });

    const result = await scanGitLog(db, config);
    expect(result.prs).toHaveLength(1);
    expect(result.spawned).toBe(2);
    expect(spawnAgent).toHaveBeenCalledTimes(2);
    expect(spawnAgent).toHaveBeenLastCalledWith(
      db,
      config,
      'claude',
      expect.stringContaining('Update customer-facing docs for:'),
      expect.any(String)
    );
  });

  it('--dry-run prints without spawning', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('gh pr list')) {
        return JSON.stringify([{ number: 5, title: 'Update pricing', author: { login: 'dave' }, mergedAt: '2024-01-01T00:00:00Z', url: '' }]);
      }
      return '';
    });

    const result = await scanGitLog(db, config, undefined, true);
    expect(result.prs).toHaveLength(1);
    expect(result.spawned).toBe(0);
    expect(spawnAgent).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Update pricing'));
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Would spawn'));
    logSpy.mockRestore();
  });

  it('does not pre-check countRunningAgents before spawnAgent', async () => {
    // This test verifies behavior by ensuring spawnAgent is called directly
    // and that the module under test does not import countRunningAgents.
    // Since scan-git.ts does not import countRunningAgents, this is a structural guarantee.
    const scanGitSource = require('fs').readFileSync(require('path').join(__dirname, '../../src/zoe/scan-git.ts'), 'utf-8');
    expect(scanGitSource).not.toContain('countRunningAgents');
  });
});
