import path from 'path';
import type { Backend, SwarmConfig } from './types';

const BACKENDS: Backend[] = ['codex', 'claude', 'gemini'];

export function getBackendCommand(
  backend: Backend,
  worktreePath: string,
  task: string,
  config?: SwarmConfig
): string {
  const pathExport = `export PATH=$PATH:/opt/homebrew/bin:/usr/local/bin`;
  const cd = `cd "${worktreePath}"`;
  const escapedTask = JSON.stringify(task);

  const flags: string[] = [];

  switch (backend) {
    case 'codex': {
      if (config?.codexModel) {
        flags.push(`--model ${config.codexModel}`);
      }
      if (config?.codexReasoningEffort) {
        flags.push(`-c "model_reasoning_effort=${config.codexReasoningEffort}"`);
      }
      if (config?.codexBypassApprovals) {
        flags.push('--dangerously-bypass-approvals-and-sandbox');
      }
      const flagStr = flags.length > 0 ? ` ${flags.join(' ')}` : '';
      return `${pathExport} && ${cd} && codex -p ${escapedTask}${flagStr}`;
    }
    case 'claude': {
      if (config?.claudeModel) {
        flags.push(`--model ${config.claudeModel}`);
      }
      if (config?.claudeSkipPermissions) {
        flags.push('--dangerously-skip-permissions');
      }
      const flagStr = flags.length > 0 ? ` ${flags.join(' ')}` : '';
      return `${pathExport} && ${cd} && claude -p ${escapedTask}${flagStr}`;
    }
    case 'gemini': {
      const wrapperPath = require.resolve('./gemini-wrapper');
      return `${pathExport} && ${cd} && node "${wrapperPath}" ${escapedTask}`;
    }
    default:
      throw new Error(`Unknown backend: ${backend}`);
  }
}

/**
 * Returns the shell command that invokes the run-agent.sh wrapper.
 * Used when spawning agents via tmux so that post-completion git/PR
 * workflow is handled automatically.
 */
export function getAgentWrapperCommand(
  taskId: string,
  backend: Backend,
  worktreePath: string,
  task: string,
  repoPath?: string,
  config?: SwarmConfig
): string {
  const wrapperPath = path.resolve(__dirname, 'run-agent.sh');
  const resolvedRepo = repoPath || worktreePath.replace(/\/\.claude\/worktrees\/zoe\/[^/]+$/, '');
  const backendCmd = getBackendCommand(backend, worktreePath, task, config);
  return `bash "${wrapperPath}" "${taskId}" "${backend}" ${JSON.stringify(task)} "${resolvedRepo}" ${JSON.stringify(backendCmd)}`;
}

export function selectBackend(current?: Backend): Backend {
  if (!current) return BACKENDS[0];
  const idx = BACKENDS.indexOf(current);
  return BACKENDS[(idx + 1) % BACKENDS.length];
}

// Priority-ordered keyword lists for task-type-aware backend routing.
// First match wins; if no match, fallback to codex.
const ROUTE_GEMINI = ['design', 'spec', 'html', 'visual', 'layout'];
const ROUTE_CLAUDE = ['ui', 'frontend', 'css', 'button', 'modal', 'page'];
const ROUTE_CODEX = ['backend', 'api', 'bug', 'fix', 'refactor', 'database', 'auth'];

export function routeBackend(task: string): Backend {
  const lower = task.toLowerCase();
  for (const kw of ROUTE_GEMINI) {
    if (lower.includes(kw)) return 'gemini';
  }
  for (const kw of ROUTE_CLAUDE) {
    if (lower.includes(kw)) return 'claude';
  }
  for (const kw of ROUTE_CODEX) {
    if (lower.includes(kw)) return 'codex';
  }
  return 'codex';
}
