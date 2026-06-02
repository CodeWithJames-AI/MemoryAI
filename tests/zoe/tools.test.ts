import { getZoeTools, callTool, type ToolCall } from '../../src/zoe/tools';
import { getMemoryDb, insertAgent } from '../../src/zoe/db';
import type { SwarmConfig } from '../../src/zoe/types';

jest.mock('../../src/zoe/spawn');
jest.mock('../../src/zoe/kill');
jest.mock('../../src/zoe/redirect');
jest.mock('../../src/zoe/review');
jest.mock('../../src/zoe/check');
jest.mock('../../src/zoe/ralph');
jest.mock('../../src/zoe/patterns');
jest.mock('../../src/zoe/notify');
jest.mock('../../src/zoe/screenshot');

import { spawnAgent } from '../../src/zoe/spawn';
import { killAgent } from '../../src/zoe/kill';
import { redirectAgent } from '../../src/zoe/redirect';
import { reviewPR } from '../../src/zoe/review';
import { runHealthChecks, checkDone } from '../../src/zoe/check';
import { runRalph } from '../../src/zoe/ralph';
import { extractPatterns } from '../../src/zoe/patterns';
import { sendDirectNotification } from '../../src/zoe/notify';
import { captureScreenshot } from '../../src/zoe/screenshot';

const mockSpawnAgent = spawnAgent as jest.MockedFunction<typeof spawnAgent>;
const mockCaptureScreenshot = captureScreenshot as jest.MockedFunction<typeof captureScreenshot>;
const mockKillAgent = killAgent as jest.MockedFunction<typeof killAgent>;
const mockRedirectAgent = redirectAgent as jest.MockedFunction<typeof redirectAgent>;
const mockReviewPR = reviewPR as jest.MockedFunction<typeof reviewPR>;
const mockRunHealthChecks = runHealthChecks as jest.MockedFunction<typeof runHealthChecks>;
const mockCheckDone = checkDone as jest.MockedFunction<typeof checkDone>;
const mockRunRalph = runRalph as jest.MockedFunction<typeof runRalph>;
const mockExtractPatterns = extractPatterns as jest.MockedFunction<typeof extractPatterns>;
const mockSendDirectNotification = sendDirectNotification as jest.MockedFunction<typeof sendDirectNotification>;

const baseConfig: SwarmConfig = {
  maxConcurrentAgents: 3,
  maxRuntimeMinutes: 60,
  maxRetries: 3,
  zoePort: 3001,
};

describe('tools', () => {
  let db: ReturnType<typeof getMemoryDb>;

  beforeEach(() => {
    db = getMemoryDb();
    jest.clearAllMocks();
  });

  afterEach(() => {
    db.close();
  });

  describe('getZoeTools', () => {
    it('returns 16 tool definitions', () => {
      const tools = getZoeTools();
      expect(tools).toHaveLength(16);
      const names = tools.map((t) => t.name);
      expect(names).toEqual([
        'spawn_agent',
        'kill_agent',
        'redirect_agent',
        'list_agents',
        'get_agent_status',
        'run_health_checks',
        'review_pr',
        'check_done',
        'run_ralph',
        'extract_patterns',
        'read_workspace_file',
        'list_workspace_files',
        'write_memory',
        'write_workspace_file',
        'send_notification',
        'capture_screenshot',
      ]);
    });

    it('each tool has name, description, and input_schema', () => {
      const tools = getZoeTools();
      for (const tool of tools) {
        expect(tool.name).toBeTruthy();
        expect(tool.description).toBeTruthy();
        expect(tool.input_schema).toBeDefined();
      }
    });
  });

  describe('callTool', () => {
    it('spawn_agent calls spawnAgent and returns agent info', async () => {
      mockSpawnAgent.mockResolvedValue({
        id: 'zoe-123',
        backend: 'codex',
        branch: 'zoe-123',
        task: 'fix bug',
        repo: null,
        status: 'running',
        tmux_session: null,
        worktree_path: null,
        pr_number: null,
        spawned_at: null,
        completed_at: null,
        exit_code: null,
        retries: 0,
        max_retries: 3,
        auto_respawn: 1,
        respawned_at: null,
        respawn_count: 0,
        enriched_task: null,
      });

      const call: ToolCall = {
        id: 'tc-1',
        name: 'spawn_agent',
        input: { task: 'fix bug', backend: 'codex' },
      };
      const result = await callTool(db, baseConfig, call);
      expect(mockSpawnAgent).toHaveBeenCalledWith(db, baseConfig, 'codex', 'fix bug', undefined, undefined);
      expect(result).toContain('Spawned agent zoe-123');
    });

    it('kill_agent calls killAgent', async () => {
      mockKillAgent.mockResolvedValue(undefined);
      const call: ToolCall = { id: 'tc-1', name: 'kill_agent', input: { agent_id: 'zoe-123' } };
      const result = await callTool(db, baseConfig, call);
      expect(mockKillAgent).toHaveBeenCalledWith(db, 'zoe-123');
      expect(result).toBe('Killed agent zoe-123.');
    });

    it('redirect_agent calls redirectAgent', async () => {
      mockRedirectAgent.mockResolvedValue(undefined);
      const call: ToolCall = { id: 'tc-1', name: 'redirect_agent', input: { agent_id: 'zoe-123', message: 'stop', enter: false } };
      const result = await callTool(db, baseConfig, call);
      expect(mockRedirectAgent).toHaveBeenCalledWith(db, 'zoe-123', 'stop', false);
      expect(result).toBe('Redirected message to agent zoe-123.');
    });

    it('list_agents returns formatted agent list', async () => {
      insertAgent(db, { id: 'a1', task: 'task one', repo: null, backend: 'claude', status: 'running', tmux_session: 's1', worktree_path: 'w1', branch: null, pr_number: null, spawned_at: Date.now() - 5000, completed_at: null, exit_code: null, retries: 0, max_retries: 3, auto_respawn: 1, respawned_at: null, respawn_count: 0, enriched_task: null });
      const call: ToolCall = { id: 'tc-1', name: 'list_agents', input: {} };
      const result = await callTool(db, baseConfig, call);
      expect(result).toContain('[running] a1');
      expect(result).toContain('task one');
    });

    it('get_agent_status returns detailed status', async () => {
      insertAgent(db, { id: 'a1', task: 'task one', repo: null, backend: 'claude', status: 'running', tmux_session: 's1', worktree_path: 'w1', branch: 'main', pr_number: 42, spawned_at: Date.now() - 10000, completed_at: null, exit_code: null, retries: 1, max_retries: 3, auto_respawn: 1, respawned_at: null, respawn_count: 0, enriched_task: null });
      const call: ToolCall = { id: 'tc-1', name: 'get_agent_status', input: { agent_id: 'a1' } };
      const result = await callTool(db, baseConfig, call);
      expect(result).toContain('Agent: a1');
      expect(result).toContain('Status: running');
      expect(result).toContain('Branch: main');
      expect(result).toContain('PR: 42');
    });

    it('get_agent_status returns not found for missing agent', async () => {
      const call: ToolCall = { id: 'tc-1', name: 'get_agent_status', input: { agent_id: 'missing' } };
      const result = await callTool(db, baseConfig, call);
      expect(result).toBe('Agent missing not found.');
    });

    it('run_health_checks calls runHealthChecks', async () => {
      mockRunHealthChecks.mockResolvedValue([
        { agentId: 'a1', previousStatus: 'running', newStatus: 'reviewing', checks: { tmuxAlive: true, runtimeOk: true } },
      ]);
      const call: ToolCall = { id: 'tc-1', name: 'run_health_checks', input: {} };
      const result = await callTool(db, baseConfig, call);
      expect(mockRunHealthChecks).toHaveBeenCalledWith(db, baseConfig);
      expect(result).toContain('a1: running -> reviewing');
    });

    it('review_pr calls reviewPR', async () => {
      mockReviewPR.mockResolvedValue([
        { reviewer: 'codex', posted: true, skipped: false },
        { reviewer: 'claude', posted: false, skipped: true, reason: 'key missing' },
      ]);
      const call: ToolCall = { id: 'tc-1', name: 'review_pr', input: { pr_number: 42 } };
      const result = await callTool(db, baseConfig, call);
      expect(mockReviewPR).toHaveBeenCalledWith(db, baseConfig, 42, undefined);
      expect(result).toContain('codex: posted');
      expect(result).toContain('claude: skipped');
    });

    it('check_done calls checkDone', async () => {
      mockCheckDone.mockResolvedValue({
        passed: true,
        exitCode: 0,
        checks: { prExists: true, branchSynced: true, ciPassing: true, reviewsPosted: true },
        failures: [],
      });
      const call: ToolCall = { id: 'tc-1', name: 'check_done', input: { pr_number: 42 } };
      const result = await callTool(db, baseConfig, call);
      expect(mockCheckDone).toHaveBeenCalledWith(db, baseConfig, 42, undefined);
      expect(result).toContain('PASSED');
    });

    it('run_ralph calls runRalph', async () => {
      mockRunRalph.mockResolvedValue({ status: 'completed', attempts: 1 });
      const call: ToolCall = { id: 'tc-1', name: 'run_ralph', input: { task: 'refactor auth' } };
      const result = await callTool(db, baseConfig, call);
      expect(mockRunRalph).toHaveBeenCalledWith(db, baseConfig, 'refactor auth', undefined);
      expect(result).toBe('Ralph result: completed after 1 attempt(s).');
    });

    it('extract_patterns calls extractPatterns', async () => {
      mockExtractPatterns.mockReturnValue('pattern one\npattern two');
      const call: ToolCall = { id: 'tc-1', name: 'extract_patterns', input: { task: 'fix auth', count: 2 } };
      const result = await callTool(db, baseConfig, call);
      expect(mockExtractPatterns).toHaveBeenCalledWith('fix auth', 2);
      expect(result).toBe('pattern one\npattern two');
    });

    it('send_notification calls sendDirectNotification', async () => {
      mockSendDirectNotification.mockResolvedValue({ sent: true, method: 'telegram' });
      const call: ToolCall = { id: 'tc-1', name: 'send_notification', input: { message: 'Agent completed' } };
      const result = await callTool(db, baseConfig, call);
      expect(mockSendDirectNotification).toHaveBeenCalledWith(baseConfig, 'Agent completed');
      expect(result).toBe('Notification sent via telegram.');
    });

    it('capture_screenshot calls captureScreenshot', async () => {
      mockCaptureScreenshot.mockResolvedValue({ path: '/tmp/out.png', success: true });
      const call: ToolCall = { id: 'tc-1', name: 'capture_screenshot', input: { url: 'http://localhost:3000', width: 1920, height: 1080, full_page: true, output_path: '/tmp/out.png', wait_for_selector: '#app' } };
      const result = await callTool(db, baseConfig, call);
      expect(mockCaptureScreenshot).toHaveBeenCalledWith('http://localhost:3000', {
        width: 1920,
        height: 1080,
        fullPage: true,
        outputPath: '/tmp/out.png',
        waitForSelector: '#app',
      });
      expect(result).toBe('Screenshot saved to /tmp/out.png');
    });

    it('throws on unknown tool', async () => {
      const call: ToolCall = { id: 'tc-1', name: 'unknown_tool', input: {} };
      await expect(callTool(db, baseConfig, call)).rejects.toThrow('Unknown tool: unknown_tool');
    });

    it('throws when required params are missing', async () => {
      const call: ToolCall = { id: 'tc-1', name: 'spawn_agent', input: { backend: 'codex' } };
      await expect(callTool(db, baseConfig, call)).rejects.toThrow('spawn_agent requires');
    });
  });
});
