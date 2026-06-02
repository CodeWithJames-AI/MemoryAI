import { execSync } from 'child_process';
import { getMemoryDb, getMetricsByAgent } from '../../src/zoe/db';
import { runRalph } from '../../src/zoe/ralph';

jest.mock('child_process');
jest.mock('../../src/zoe/spawn', () => ({
  spawnAgent: jest.fn(),
}));
jest.mock('../../src/zoe/kill', () => ({
  killAgent: jest.fn(),
}));
jest.mock('../../src/zoe/obsidian-context', () => ({
  enrichPromptWithObsidian: jest.fn((task: string) => `${task}\n\n[OBSIDIAN CONTEXT]\nTest context`),
}));
jest.mock('../../src/zoe/backends', () => ({
  routeBackend: jest.fn(() => 'gemini'),
}));

import { spawnAgent } from '../../src/zoe/spawn';
import { enrichPromptWithObsidian } from '../../src/zoe/obsidian-context';
import { routeBackend } from '../../src/zoe/backends';

describe('runRalph', () => {
  let db: ReturnType<typeof getMemoryDb>;
  const config = { maxConcurrentAgents: 3, maxRuntimeMinutes: 60, maxRetries: 2, zoePort: 3001 };

  beforeEach(() => {
    db = getMemoryDb();
    jest.clearAllMocks();
  });

  afterEach(() => {
    db.close();
  });

  it('should return failed after max retries exhausted when spawn fails', async () => {
    (spawnAgent as jest.Mock).mockRejectedValue(new Error('spawn failed'));
    const result = await runRalph(db, config, 'test task');
    expect(result.status).toBe('failed');
    expect(result.attempts).toBe(3); // initial + 2 retries
  });

  it('should return completed on successful agent run', async () => {
    (spawnAgent as jest.Mock).mockResolvedValue({
      id: 'zoe-test-1',
      tmux_session: 'zoe-test-1',
      status: 'running',
    });

    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('has-session')) throw new Error('session gone');
      if (cmd.includes('capture-pane')) return 'All tasks completed successfully\n';
      return '';
    });

    const result = await runRalph(db, config, 'test task');
    expect(result.status).toBe('completed');
    expect(result.attempts).toBe(1);

    expect(enrichPromptWithObsidian).toHaveBeenCalledWith('test task');
    expect(spawnAgent).toHaveBeenCalledWith(
      db,
      config,
      'claude',
      'test task',
      undefined,
      0,
      'test task\n\n[OBSIDIAN CONTEXT]\nTest context'
    );
  });

  it('should record metrics for failed attempts', async () => {
    (spawnAgent as jest.Mock).mockResolvedValue({
      id: 'zoe-test-1',
      tmux_session: 'zoe-test-1',
      status: 'running',
    });

    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('has-session')) throw new Error('session gone');
      if (cmd.includes('capture-pane')) return 'Error: TypeScript compilation failed with TS2345\n';
      return '';
    });

    const result = await runRalph(db, config, 'test task');
    expect(result.status).toBe('failed');
    expect(result.attempts).toBeGreaterThanOrEqual(1);

    const metrics = getMetricsByAgent(db, 'zoe-test-1');
    expect(metrics.length).toBeGreaterThanOrEqual(1);
  }, 10000);

  it('should use smartRouting backend when enabled', async () => {
    (spawnAgent as jest.Mock).mockResolvedValue({
      id: 'zoe-test-1',
      tmux_session: 'zoe-test-1',
      status: 'running',
    });

    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('has-session')) throw new Error('session gone');
      if (cmd.includes('capture-pane')) return 'All tasks completed successfully\n';
      return '';
    });

    const smartConfig = { ...config, smartRouting: true };
    const result = await runRalph(db, smartConfig, 'smart task');
    expect(result.status).toBe('completed');
    expect(routeBackend).toHaveBeenCalledWith('smart task');
    expect(spawnAgent).toHaveBeenCalledWith(
      db,
      smartConfig,
      'gemini',
      'smart task',
      undefined,
      0,
      'smart task\n\n[OBSIDIAN CONTEXT]\nTest context'
    );
  });
});
