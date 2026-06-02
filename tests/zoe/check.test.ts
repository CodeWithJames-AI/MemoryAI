import { execSync } from 'child_process';
import { getMemoryDb, insertAgent, getAgentById } from '../../src/zoe/db';
import { runHealthChecks, checkDone } from '../../src/zoe/check';
import { isCommandAvailable, getOwnerRepo } from '../../src/zoe/exec';
import { spawnAgent } from '../../src/zoe/spawn';
import { sendNotification } from '../../src/zoe/notify';

jest.mock('child_process');
jest.mock('fs', () => ({
  ...jest.requireActual('fs'),
  appendFileSync: jest.fn(),
}));
jest.mock('../../src/zoe/exec');
jest.mock('../../src/zoe/spawn');
jest.mock('../../src/zoe/notify');

const mockedGetOwnerRepo = getOwnerRepo as jest.MockedFunction<typeof getOwnerRepo>;
const mockedSendNotification = sendNotification as jest.MockedFunction<typeof sendNotification>;

describe('runHealthChecks', () => {
  let db: ReturnType<typeof getMemoryDb>;
  const config = { maxConcurrentAgents: 2, maxRuntimeMinutes: 60, maxRetries: 3, zoePort: 3001, minReviews: 1 };

  beforeEach(() => {
    db = getMemoryDb();
    jest.clearAllMocks();
    (isCommandAvailable as jest.Mock).mockReturnValue(true);
    mockedGetOwnerRepo.mockReturnValue('acme/widget');
    mockedSendNotification.mockResolvedValue({ sent: true, method: 'test' });
  });

  afterEach(() => {
    db.close();
  });

  it('transitions dead tmux + commits to reviewing', async () => {
    insertAgent(db, {
      id: 'a1',
      task: 't1',
      repo: '/tmp/repo',
      backend: 'claude',
      status: 'running',
      tmux_session: 'zoe-a1',
      worktree_path: '/tmp/wt-a1',
      branch: 'zoe-a1',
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

    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('has-session')) throw new Error('not found');
      if (cmd.includes('rev-list')) return '3\n';
      return '';
    });

    const results = await runHealthChecks(db, config);
    expect(results).toHaveLength(1);
    expect(results[0].newStatus).toBe('reviewing');
    expect(getAgentById(db, 'a1')!.status).toBe('reviewing');
  });

  it('transitions dead tmux + no commits to failed with retry', async () => {
    insertAgent(db, {
      id: 'a1',
      task: 't1',
      repo: '/tmp/repo',
      backend: 'claude',
      status: 'running',
      tmux_session: 'zoe-a1',
      worktree_path: '/tmp/wt-a1',
      branch: 'zoe-a1',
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

    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('has-session')) throw new Error('not found');
      if (cmd.includes('rev-list')) return '0\n';
      return '';
    });

    const results = await runHealthChecks(db, config);
    expect(results[0].newStatus).toBe('failed');
    const agent = getAgentById(db, 'a1')!;
    expect(agent.status).toBe('failed');
    expect(agent.retries).toBe(1);
    expect(mockedSendNotification).toHaveBeenCalledWith(
      config,
      'task-failed',
      'a1',
      expect.stringContaining('failed')
    );
  });

  it('kills agent when runtime exceeded', async () => {
    insertAgent(db, {
      id: 'a1',
      task: 't1',
      repo: '/tmp/repo',
      backend: 'claude',
      status: 'running',
      tmux_session: 'zoe-a1',
      worktree_path: '/tmp/wt-a1',
      branch: 'zoe-a1',
      pr_number: null,
      spawned_at: Date.now() - 1000 * 60 * 61,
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

    const results = await runHealthChecks(db, config);
    expect(results[0].newStatus).toBe('killed');
    expect(getAgentById(db, 'a1')!.status).toBe('killed');
  });

  it('transitions reviewing agent with opened PR to pr-open', async () => {
    insertAgent(db, {
      id: 'a1',
      task: 't1',
      repo: '/tmp/repo',
      backend: 'claude',
      status: 'reviewing',
      tmux_session: 'zoe-a1',
      worktree_path: '/tmp/wt-a1',
      branch: 'zoe-a1',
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

    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('gh pr list')) {
        return JSON.stringify([{ number: 42 }]);
      }
      return '';
    });

    const results = await runHealthChecks(db, config);
    const a1Result = results.find((r) => r.agentId === 'a1');
    expect(a1Result!.newStatus).toBe('pr-open');
    expect(getAgentById(db, 'a1')!.pr_number).toBe(42);
  });

  it('transitions pr-open with passing CI to ci-pass', async () => {
    insertAgent(db, {
      id: 'a1',
      task: 't1',
      repo: '/tmp/repo',
      backend: 'claude',
      status: 'pr-open',
      tmux_session: 'zoe-a1',
      worktree_path: '/tmp/wt-a1',
      branch: 'zoe-a1',
      pr_number: 42,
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

    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('gh pr checks')) {
        return 'build\tpass\nlint\tpass\n';
      }
      return '';
    });

    const results = await runHealthChecks(db, config);
    const a1Result = results.find((r) => r.agentId === 'a1');
    expect(a1Result!.newStatus).toBe('ci-pass');
  });

  it('transitions pr-open with failing CI to failed and respawns', async () => {
    insertAgent(db, {
      id: 'a1',
      task: 't1',
      repo: '/tmp/repo',
      backend: 'claude',
      status: 'pr-open',
      tmux_session: 'zoe-a1',
      worktree_path: '/tmp/wt-a1',
      branch: 'zoe-a1',
      pr_number: 42,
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

    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('gh pr checks')) {
        return 'build\tfail\n';
      }
      return '';
    });
    (spawnAgent as jest.Mock).mockResolvedValue({ id: 'a2', task: 't1' });

    const results = await runHealthChecks(db, config);
    const a1Result = results.find((r) => r.agentId === 'a1');
    expect(a1Result!.newStatus).toBe('failed');

    const updated = getAgentById(db, 'a1')!;
    expect(updated.status).toBe('failed');
    expect(updated.respawn_count).toBe(1);
    expect(spawnAgent).toHaveBeenCalled();
    expect(mockedSendNotification).toHaveBeenCalledWith(
      config,
      'ci-failed',
      'a1',
      expect.stringContaining('CI failed')
    );
  });

  it('transitions ci-pass with enough reviews to ready-for-merge', async () => {
    insertAgent(db, {
      id: 'a1',
      task: 't1',
      repo: '/tmp/repo',
      backend: 'claude',
      status: 'ci-pass',
      tmux_session: 'zoe-a1',
      worktree_path: '/tmp/wt-a1',
      branch: 'zoe-a1',
      pr_number: 42,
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

    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('gh pr view') && cmd.includes('reviews')) {
        return JSON.stringify({ reviews: [{ state: 'APPROVED' }] });
      }
      return '';
    });

    const results = await runHealthChecks(db, config);
    const a1Result = results.find((r) => r.agentId === 'a1');
    expect(a1Result!.newStatus).toBe('ready-for-merge');
    expect(mockedSendNotification).toHaveBeenCalledWith(
      config,
      'ready-for-merge',
      'a1',
      expect.stringContaining('ready for merge')
    );
  });

  it('records e2eStatus for pr-open agents', async () => {
    insertAgent(db, {
      id: 'a1',
      task: 't1',
      repo: '/tmp/repo',
      backend: 'claude',
      status: 'pr-open',
      tmux_session: 'zoe-a1',
      worktree_path: '/tmp/wt-a1',
      branch: 'zoe-a1',
      pr_number: 42,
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

    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('gh pr checks') && cmd.includes('--json')) {
        return JSON.stringify([
          { name: 'build', bucket: 'pass' },
          { name: 'playwright-e2e', bucket: 'pass' },
        ]);
      }
      if (cmd.includes('gh pr checks')) {
        return 'build\tpass\nplaywright-e2e\tpass\n';
      }
      return '';
    });

    const results = await runHealthChecks(db, config);
    const a1Result = results.find((r) => r.agentId === 'a1');
    expect(a1Result!.checks.e2eStatus).toBe('pass');
  });

  it('transitions ci-pass with CHANGES_REQUESTED to failed and respawns', async () => {
    insertAgent(db, {
      id: 'a1',
      task: 't1',
      repo: '/tmp/repo',
      backend: 'claude',
      status: 'ci-pass',
      tmux_session: 'zoe-a1',
      worktree_path: '/tmp/wt-a1',
      branch: 'zoe-a1',
      pr_number: 42,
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

    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('gh pr view') && cmd.includes('reviews')) {
        return JSON.stringify({
          reviews: [
            { state: 'APPROVED', author: { login: 'alice' } },
            { state: 'CHANGES_REQUESTED', author: { login: 'bob' }, body: 'Fix the null check' },
          ],
        });
      }
      return '';
    });
    (spawnAgent as jest.Mock).mockResolvedValue({ id: 'a2', task: 't1' });

    const results = await runHealthChecks(db, config);
    const a1Result = results.find((r) => r.agentId === 'a1');
    expect(a1Result!.newStatus).toBe('failed');

    const updated = getAgentById(db, 'a1')!;
    expect(updated.status).toBe('failed');
    expect(updated.respawn_count).toBe(1);
    expect(spawnAgent).toHaveBeenCalled();
  });

  it('does not respawn ci-pass with CHANGES_REQUESTED when auto_respawn is 0', async () => {
    insertAgent(db, {
      id: 'a1',
      task: 't1',
      repo: '/tmp/repo',
      backend: 'claude',
      status: 'ci-pass',
      tmux_session: 'zoe-a1',
      worktree_path: '/tmp/wt-a1',
      branch: 'zoe-a1',
      pr_number: 42,
      spawned_at: Date.now(),
      completed_at: null,
      exit_code: null,
      retries: 0,
      max_retries: 3,
      auto_respawn: 0,
      respawned_at: null,
      respawn_count: 0,
      enriched_task: null,
    });

    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('gh pr view') && cmd.includes('reviews')) {
        return JSON.stringify({
          reviews: [
            { state: 'CHANGES_REQUESTED', author: { login: 'bob' }, body: 'Fix the null check' },
          ],
        });
      }
      return '';
    });

    const results = await runHealthChecks(db, config);
    const a1Result = results.find((r) => r.agentId === 'a1');
    expect(a1Result!.newStatus).toBe('failed');

    const updated = getAgentById(db, 'a1')!;
    expect(updated.status).toBe('failed');
    expect(spawnAgent).not.toHaveBeenCalled();
  });
});

describe('checkDone', () => {
  const config = { maxConcurrentAgents: 2, maxRuntimeMinutes: 60, maxRetries: 3, zoePort: 3001, minReviews: 1 };

  beforeEach(() => {
    jest.clearAllMocks();
    (isCommandAvailable as jest.Mock).mockReturnValue(true);
    mockedGetOwnerRepo.mockReturnValue('acme/widget');
  });

  it('returns exit code 0 when all checks pass', async () => {
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('gh pr view') && cmd.includes('mergeStateStatus')) {
        return JSON.stringify({ mergeStateStatus: 'CLEAN' });
      }
      if (cmd.includes('gh pr checks')) {
        return 'build\tpass\nlint\tpass\n';
      }
      if (cmd.includes('gh pr view') && cmd.includes('reviewRequests')) {
        return JSON.stringify({ reviews: [{ state: 'APPROVED', author: { login: 'alice' } }], reviewRequests: [] });
      }
      if (cmd.includes('gh pr view') && !cmd.includes('mergeStateStatus') && !cmd.includes('reviewRequests')) {
        return '';
      }
      return '';
    });

    const result = await checkDone({} as any, config, 42);
    expect(result.passed).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.checks.prExists).toBe(true);
    expect(result.checks.branchSynced).toBe(true);
    expect(result.checks.ciPassing).toBe(true);
    expect(result.checks.reviewsPosted).toBe(true);
  });

  it('returns exit code 1 when checks fail', async () => {
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('gh pr view') && cmd.includes('mergeStateStatus')) {
        return JSON.stringify({ mergeStateStatus: 'BLOCKED' });
      }
      if (cmd.includes('gh pr checks')) {
        return 'build\tfail\n';
      }
      if (cmd.includes('gh pr view') && cmd.includes('reviewRequests')) {
        return JSON.stringify({ reviews: [], reviewRequests: [] });
      }
      if (cmd.includes('gh pr view') && !cmd.includes('mergeStateStatus') && !cmd.includes('reviewRequests')) {
        return '';
      }
      return '';
    });

    const result = await checkDone({} as any, config, 42);
    expect(result.passed).toBe(false);
    expect(result.exitCode).toBe(1);
  });

  it('returns exit code 2 when CI is pending', async () => {
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('gh pr view') && cmd.includes('mergeStateStatus')) {
        return JSON.stringify({ mergeStateStatus: 'CLEAN' });
      }
      if (cmd.includes('gh pr checks')) {
        return 'build\tpending\n';
      }
      if (cmd.includes('gh pr view') && cmd.includes('reviewRequests')) {
        return JSON.stringify({ reviews: [{ state: 'APPROVED' }], reviewRequests: [] });
      }
      if (cmd.includes('gh pr view') && !cmd.includes('mergeStateStatus') && !cmd.includes('reviewRequests')) {
        return '';
      }
      return '';
    });

    const result = await checkDone({} as any, config, 42);
    expect(result.exitCode).toBe(2);
  });

  it('fails strict mode when requested reviewer has not approved', async () => {
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('gh pr view') && cmd.includes('mergeStateStatus')) {
        return JSON.stringify({ mergeStateStatus: 'CLEAN' });
      }
      if (cmd.includes('gh pr checks')) {
        return 'build\tpass\n';
      }
      if (cmd.includes('gh pr view') && cmd.includes('reviewRequests')) {
        return JSON.stringify({
          reviews: [{ state: 'APPROVED', author: { login: 'alice' } }],
          reviewRequests: [{ login: 'bob' }],
        });
      }
      if (cmd.includes('gh pr view') && !cmd.includes('mergeStateStatus') && !cmd.includes('reviewRequests')) {
        return '';
      }
      return '';
    });

    const strictConfig = { ...config, strictMode: true };
    const result = await checkDone({} as any, strictConfig, 42);
    expect(result.passed).toBe(false);
    expect(result.failures.some((f) => f.includes('Requested reviewers not yet approved'))).toBe(true);
  });

  it('fails when gh is unavailable', async () => {
    (isCommandAvailable as jest.Mock).mockReturnValue(false);
    const result = await checkDone({} as any, config, 42);
    expect(result.passed).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(result.failures[0]).toContain('gh CLI not available');
  });

  it('fails when E2E/preview checks are failing', async () => {
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('gh pr view') && cmd.includes('mergeStateStatus')) {
        return JSON.stringify({ mergeStateStatus: 'CLEAN' });
      }
      if (cmd.includes('gh pr checks') && cmd.includes('--json')) {
        return JSON.stringify([
          { name: 'build', bucket: 'pass' },
          { name: 'playwright-e2e', bucket: 'fail' },
        ]);
      }
      if (cmd.includes('gh pr checks')) {
        return 'build\tpass\nplaywright-e2e\tfail\n';
      }
      if (cmd.includes('gh pr view') && cmd.includes('reviewRequests')) {
        return JSON.stringify({ reviews: [{ state: 'APPROVED', author: { login: 'alice' } }], reviewRequests: [] });
      }
      if (cmd.includes('gh pr view') && !cmd.includes('mergeStateStatus') && !cmd.includes('reviewRequests')) {
        return '';
      }
      return '';
    });

    const result = await checkDone({} as any, config, 42);
    expect(result.passed).toBe(false);
    expect(result.checks.e2ePassing).toBe(false);
    expect(result.failures.some((f) => f.includes('E2E/preview checks are failing'))).toBe(true);
  });

  it('passes UI PR with screenshots', async () => {
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('gh pr view') && cmd.includes('mergeStateStatus')) {
        return JSON.stringify({ mergeStateStatus: 'CLEAN' });
      }
      if (cmd.includes('gh pr checks')) {
        return 'build\tpass\n';
      }
      if (cmd.includes('gh pr view') && cmd.includes('reviewRequests')) {
        return JSON.stringify({ reviews: [{ state: 'APPROVED', author: { login: 'alice' } }], reviewRequests: [] });
      }
      if (cmd.includes('gh pr view') && cmd.includes('title,body,comments,reviews')) {
        return JSON.stringify({
          title: 'Fix UI button styling',
          body: 'Before and after screenshots:\n\n![before](https://example.com/before.png)',
          comments: [],
          reviews: [],
        });
      }
      if (cmd.includes('gh pr view') && !cmd.includes('mergeStateStatus') && !cmd.includes('reviewRequests')) {
        return '';
      }
      return '';
    });

    const result = await checkDone({} as any, config, 42);
    expect(result.passed).toBe(true);
    expect(result.checks.screenshotsPresent).toBe(true);
  });

  it('fails UI PR without screenshots', async () => {
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('gh pr view') && cmd.includes('mergeStateStatus')) {
        return JSON.stringify({ mergeStateStatus: 'CLEAN' });
      }
      if (cmd.includes('gh pr checks')) {
        return 'build\tpass\n';
      }
      if (cmd.includes('gh pr view') && cmd.includes('reviewRequests')) {
        return JSON.stringify({ reviews: [{ state: 'APPROVED', author: { login: 'alice' } }], reviewRequests: [] });
      }
      if (cmd.includes('gh pr view') && cmd.includes('title,body,comments,reviews')) {
        return JSON.stringify({
          title: 'Fix UI button styling',
          body: 'No screenshots here',
          comments: [],
          reviews: [],
        });
      }
      if (cmd.includes('gh pr view') && !cmd.includes('mergeStateStatus') && !cmd.includes('reviewRequests')) {
        return '';
      }
      return '';
    });

    const result = await checkDone({} as any, config, 42);
    expect(result.passed).toBe(false);
    expect(result.checks.screenshotsPresent).toBe(false);
    expect(result.failures.some((f) => f.includes('UI PR is missing screenshots'))).toBe(true);
  });

  it('skips screenshot check for non-UI PR', async () => {
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('gh pr view') && cmd.includes('mergeStateStatus')) {
        return JSON.stringify({ mergeStateStatus: 'CLEAN' });
      }
      if (cmd.includes('gh pr checks')) {
        return 'build\tpass\n';
      }
      if (cmd.includes('gh pr view') && cmd.includes('reviewRequests')) {
        return JSON.stringify({ reviews: [{ state: 'APPROVED', author: { login: 'alice' } }], reviewRequests: [] });
      }
      if (cmd.includes('gh pr view') && cmd.includes('title,body,comments,reviews')) {
        return JSON.stringify({
          title: 'Fix auth middleware',
          body: 'No screenshots needed',
          comments: [],
          reviews: [],
        });
      }
      if (cmd.includes('gh pr view') && !cmd.includes('mergeStateStatus') && !cmd.includes('reviewRequests')) {
        return '';
      }
      return '';
    });

    const result = await checkDone({} as any, config, 42);
    expect(result.passed).toBe(true);
    expect(result.checks.screenshotsPresent).toBeUndefined();
  });
});
