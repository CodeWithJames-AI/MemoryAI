import type Database from 'better-sqlite3';
import type { SwarmConfig, Backend } from './types';
import { spawnAgent } from './spawn';
import { killAgent } from './kill';
import { redirectAgent } from './redirect';
import { reviewPR } from './review';
import { runHealthChecks, checkDone } from './check';
import { runRalph } from './ralph';
import { extractPatterns } from './patterns';
import { getAllAgents, getAgentById } from './db';
import { readWorkspaceFile, listWorkspaceFiles, writeMemory, writeWorkspaceFile } from './workspace-tools';
import { sendDirectNotification } from './notify';
import { captureScreenshot } from './screenshot';

/**
 * Anthropic-compatible tool definition.
 */
export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: object;
}

/**
 * A tool call issued by the LLM.
 */
export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

const zoeTools: ToolDefinition[] = [
  {
    name: 'spawn_agent',
    description:
      'Spawn a new coding agent in an isolated git worktree + tmux session. Choose the backend based on task type (codex for backend/refactor, claude for frontend/ui, gemini for design/spec). Returns the agent ID.',
    input_schema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The task description with acceptance criteria.' },
        backend: {
          type: 'string',
          enum: ['codex', 'claude', 'gemini'],
          description: 'Which agent backend to use. Use smart routing if unsure.',
        },
        repo: {
          type: 'string',
          description: 'Absolute path to the git repository. Defaults to current working directory.',
        },
        auto_respawn: {
          type: 'number',
          description: 'Set to 1 to auto-retry on failure, 0 to disable. Default 1.',
        },
      },
      required: ['task', 'backend'],
    },
  },
  {
    name: 'kill_agent',
    description: 'Kill a running agent by ID, removing its tmux session and git worktree.',
    input_schema: {
      type: 'object',
      properties: {
        agent_id: { type: 'string', description: 'The agent ID (e.g. zoe-1714672800-a3f9).' },
      },
      required: ['agent_id'],
    },
  },
  {
    name: 'redirect_agent',
    description:
      'Send a message to a running agent\'s tmux session. Use this to steer an agent mid-flight.',
    input_schema: {
      type: 'object',
      properties: {
        agent_id: { type: 'string', description: 'The agent ID.' },
        message: { type: 'string', description: 'The message to send.' },
        enter: {
          type: 'boolean',
          description: 'Whether to press Enter after sending the message. Default true.',
        },
      },
      required: ['agent_id', 'message'],
    },
  },
  {
    name: 'list_agents',
    description: 'List all agents with their status, backend, and runtime.',
    input_schema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'get_agent_status',
    description: 'Get detailed status for a specific agent.',
    input_schema: {
      type: 'object',
      properties: {
        agent_id: { type: 'string', description: 'The agent ID.' },
      },
      required: ['agent_id'],
    },
  },
  {
    name: 'run_health_checks',
    description:
      'Run health checks on all active agents. Checks tmux aliveness, runtime limits, CI status, and reviews. Transitions agents through the state machine automatically.',
    input_schema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'review_pr',
    description:
      'Request multi-model code reviews (Codex + Claude + Gemini) on a GitHub PR and post comments.',
    input_schema: {
      type: 'object',
      properties: {
        pr_number: { type: 'number', description: 'The PR number.' },
        repo: {
          type: 'string',
          description: 'Path to the repo (defaults to current working directory).',
        },
      },
      required: ['pr_number'],
    },
  },
  {
    name: 'check_done',
    description:
      'Check whether a PR meets the definition of done (PR exists, branch synced, CI passing, reviews approved, E2E passing, screenshots for UI PRs).',
    input_schema: {
      type: 'object',
      properties: {
        pr_number: { type: 'number', description: 'The PR number.' },
        repo: {
          type: 'string',
          description: 'Path to the repo (defaults to current working directory).',
        },
      },
      required: ['pr_number'],
    },
  },
  {
    name: 'run_ralph',
    description:
      'Run Ralph Loop V2 on a task: spawn an agent, monitor, retry on failure with rewritten prompts, up to max retries. Best for complex tasks that need persistence.',
    input_schema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The task description.' },
        repo: {
          type: 'string',
          description: 'Path to the repo (defaults to current working directory).',
        },
      },
      required: ['task'],
    },
  },
  {
    name: 'extract_patterns',
    description:
      'Extract past success patterns for a given task type from the prompt pattern library. Use before spawning an agent to include proven prompts.',
    input_schema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The task to find patterns for.' },
        count: {
          type: 'number',
          description: 'Number of patterns to return (max 5). Default 3.',
        },
      },
      required: ['task'],
    },
  },
  {
    name: 'read_workspace_file',
    description:
      'Read a workspace context file (SOUL.md, IDENTITY.md, USER.md, AGENTS.md, TOOLS.md, HEARTBEAT.md, MEMORY.md). Use this to check current context before making changes.',
    input_schema: {
      type: 'object',
      properties: {
        filename: {
          type: 'string',
          description: 'Name of the workspace file to read (e.g. MEMORY.md).',
        },
      },
      required: ['filename'],
    },
  },
  {
    name: 'list_workspace_files',
    description: 'List all available workspace markdown files.',
    input_schema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'write_memory',
    description:
      'Append a new memory entry to MEMORY.md with a timestamp. Use this to record learnings, decisions, or important context for future sessions.',
    input_schema: {
      type: 'object',
      properties: {
        entry: {
          type: 'string',
          description: 'The memory entry text to append. Keep it concise and factual.',
        },
      },
      required: ['entry'],
    },
  },
  {
    name: 'write_workspace_file',
    description:
      'Write or overwrite a workspace file entirely. Use with caution — prefer write_memory for MEMORY.md. Only use this when explicitly asked to rewrite a workspace file.',
    input_schema: {
      type: 'object',
      properties: {
        filename: {
          type: 'string',
          description: 'Name of the workspace file to write (e.g. IDENTITY.md).',
        },
        content: {
          type: 'string',
          description: 'The full content to write to the file.',
        },
      },
      required: ['filename', 'content'],
    },
  },
  {
    name: 'send_notification',
    description:
      'Send a notification message to the user (via Telegram if configured). Use this to proactively alert the user when an agent completes, fails, or needs attention.',
    input_schema: {
      type: 'object',
      properties: {
        message: {
          type: 'string',
          description: 'The notification message to send. Keep it concise and actionable.',
        },
      },
      required: ['message'],
    },
  },
  {
    name: 'capture_screenshot',
    description:
      'Capture a screenshot of a web page using Playwright. Useful for UI PRs to generate visual evidence. Returns the saved file path.',
    input_schema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL to capture.' },
        width: { type: 'number', description: 'Viewport width. Default 1280.' },
        height: { type: 'number', description: 'Viewport height. Default 720.' },
        full_page: { type: 'boolean', description: 'Capture full page. Default false.' },
        output_path: { type: 'string', description: 'Where to save the screenshot. Defaults to ./screenshot-{timestamp}.png' },
        wait_for_selector: { type: 'string', description: 'Wait for this CSS selector before capturing.' },
      },
      required: ['url'],
    },
  },
];

export function getZoeTools(): ToolDefinition[] {
  return zoeTools;
}

/**
 * Execute a tool call and return a human-readable result string.
 */
export async function callTool(
  db: Database.Database,
  config: SwarmConfig,
  toolCall: ToolCall
): Promise<string> {
  const { name, input } = toolCall;

  switch (name) {
    case 'spawn_agent': {
      const task = String(input.task ?? '');
      const backend = String(input.backend ?? 'codex') as Backend;
      const repo = input.repo ? String(input.repo) : undefined;
      const auto_respawn = input.auto_respawn !== undefined ? Number(input.auto_respawn) : undefined;
      if (!task) throw new Error('spawn_agent requires "task"');
      const agent = await spawnAgent(db, config, backend, task, repo, auto_respawn);
      return `Spawned agent ${agent.id} (${agent.backend}) on branch ${agent.branch}.`;
    }

    case 'kill_agent': {
      const agent_id = String(input.agent_id ?? '');
      if (!agent_id) throw new Error('kill_agent requires "agent_id"');
      await killAgent(db, agent_id);
      return `Killed agent ${agent_id}.`;
    }

    case 'redirect_agent': {
      const agent_id = String(input.agent_id ?? '');
      const message = String(input.message ?? '');
      const enter = input.enter !== false;
      if (!agent_id || !message) throw new Error('redirect_agent requires "agent_id" and "message"');
      await redirectAgent(db, agent_id, message, enter);
      return `Redirected message to agent ${agent_id}.`;
    }

    case 'list_agents': {
      const agents = getAllAgents(db);
      const lines = agents.map((a) => {
        const runtime = a.spawned_at ? Math.floor((Date.now() - a.spawned_at) / 1000) : 0;
        return `- [${a.status}] ${a.id} | ${a.backend} | ${runtime}s | ${a.task.slice(0, 60)}`;
      });
      return lines.length > 0 ? lines.join('\n') : 'No agents found.';
    }

    case 'get_agent_status': {
      const agent_id = String(input.agent_id ?? '');
      if (!agent_id) throw new Error('get_agent_status requires "agent_id"');
      const agent = getAgentById(db, agent_id);
      if (!agent) return `Agent ${agent_id} not found.`;
      const runtime = agent.spawned_at ? Math.floor((Date.now() - agent.spawned_at) / 1000) : 0;
      return [
        `Agent: ${agent.id}`,
        `Status: ${agent.status}`,
        `Backend: ${agent.backend}`,
        `Branch: ${agent.branch || 'none'}`,
        `PR: ${agent.pr_number || 'none'}`,
        `Runtime: ${runtime}s`,
        `Retries: ${agent.retries}/${agent.max_retries}`,
        `Task: ${agent.task}`,
      ].join('\n');
    }

    case 'run_health_checks': {
      const results = await runHealthChecks(db, config);
      const lines = results.map((r) => {
        const checks = Object.entries(r.checks)
          .map(([k, v]) => `${k}=${v}`)
          .join(', ');
        return `${r.agentId}: ${r.previousStatus} -> ${r.newStatus} (${checks})`;
      });
      return lines.length > 0 ? lines.join('\n') : 'No active agents to check.';
    }

    case 'review_pr': {
      const pr_number = Number(input.pr_number);
      const repo = input.repo ? String(input.repo) : undefined;
      if (!pr_number || isNaN(pr_number)) throw new Error('review_pr requires "pr_number"');
      const results = await reviewPR(db, config, pr_number, repo);
      return results
        .map((r) => `${r.reviewer}: ${r.posted ? 'posted' : `skipped (${r.reason})`}`)
        .join('\n');
    }

    case 'check_done': {
      const pr_number = Number(input.pr_number);
      const repo = input.repo ? String(input.repo) : undefined;
      if (!pr_number || isNaN(pr_number)) throw new Error('check_done requires "pr_number"');
      const result = await checkDone(db, config, pr_number, repo);
      const header = result.passed ? 'PASSED' : 'FAILED';
      const checks = Object.entries(result.checks)
        .map(([k, v]) => `${k}=${v}`)
        .join(', ');
      const failures = result.failures.length > 0 ? `\nFailures:\n${result.failures.map((f) => `- ${f}`).join('\n')}` : '';
      return `Definition of Done: ${header}\nChecks: ${checks}${failures}`;
    }

    case 'run_ralph': {
      const task = String(input.task ?? '');
      const repo = input.repo ? String(input.repo) : undefined;
      if (!task) throw new Error('run_ralph requires "task"');
      const result = await runRalph(db, config, task, repo);
      return `Ralph result: ${result.status} after ${result.attempts} attempt(s).`;
    }

    case 'extract_patterns': {
      const task = String(input.task ?? '');
      const count = input.count !== undefined ? Number(input.count) : 3;
      if (!task) throw new Error('extract_patterns requires "task"');
      const output = extractPatterns(task, count);
      return output || 'No matching patterns found.';
    }

    case 'read_workspace_file': {
      const filename = String(input.filename ?? '');
      if (!filename) throw new Error('read_workspace_file requires "filename"');
      return readWorkspaceFile(filename);
    }

    case 'list_workspace_files': {
      const files = listWorkspaceFiles();
      return files.length > 0 ? files.join('\n') : 'No workspace files found.';
    }

    case 'write_memory': {
      const entry = String(input.entry ?? '');
      if (!entry) throw new Error('write_memory requires "entry"');
      return writeMemory(entry);
    }

    case 'write_workspace_file': {
      const filename = String(input.filename ?? '');
      const content = String(input.content ?? '');
      if (!filename || !content) throw new Error('write_workspace_file requires "filename" and "content"');
      return writeWorkspaceFile(filename, content);
    }

    case 'send_notification': {
      const message = String(input.message ?? '');
      if (!message) throw new Error('send_notification requires "message"');
      const result = await sendDirectNotification(config, message);
      return result.sent ? `Notification sent via ${result.method}.` : 'Notification could not be sent (no Telegram configured). Message logged.';
    }

    case 'capture_screenshot': {
      const url = String(input.url ?? '');
      const width = input.width !== undefined ? Number(input.width) : 1280;
      const height = input.height !== undefined ? Number(input.height) : 720;
      const fullPage = input.full_page === true;
      const outputPath = input.output_path ? String(input.output_path) : undefined;
      const waitForSelector = input.wait_for_selector ? String(input.wait_for_selector) : undefined;
      if (!url) throw new Error('capture_screenshot requires "url"');
      const result = await captureScreenshot(url, { width, height, fullPage, outputPath, waitForSelector });
      return result.success ? `Screenshot saved to ${result.path}` : `Screenshot failed: ${result.error}`;
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}
