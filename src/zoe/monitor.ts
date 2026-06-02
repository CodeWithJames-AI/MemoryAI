import { execSync } from 'child_process';
import type Database from 'better-sqlite3';
import type { SwarmConfig } from './types';
import { getAgentsByStatus } from './db';
import { redirectAgent } from './redirect';
import { sendNotification } from './notify';

const MONITOR_INTERVAL_MS = 30_000; // 30 seconds
const MAX_AUTO_REDIRECTS = 3;

interface AgentMonitorState {
  redirectCount: number;
  lastOutput: string;
  notified: boolean;
}

const monitorState = new Map<string, AgentMonitorState>();

function capturePaneOutput(sessionName: string, lines = 30): string {
  try {
    return execSync(
      `tmux capture-pane -p -t ${sessionName} 2>/dev/null | tail -n ${lines}`,
      { encoding: 'utf-8', timeout: 5000 }
    );
  } catch {
    return '';
  }
}

function looksLikeFailure(output: string): boolean {
  const lower = output.toLowerCase();
  return (
    lower.includes('error') ||
    lower.includes('fatal') ||
    lower.includes('exception') ||
    lower.includes('failed') ||
    lower.includes('permission denied') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('token limit') ||
    lower.includes('context length') ||
    lower.includes('test failed') ||
    lower.includes('type error') ||
    lower.includes('out of memory') ||
    lower.includes('oom') ||
    lower.includes('killed') ||
    /\bts\d{4,5}\b/i.test(output)
  );
}

function getCorrectiveMessage(output: string): string | null {
  const lower = output.toLowerCase();

  if (
    lower.includes('context length') ||
    lower.includes('token limit') ||
    lower.includes('maximum context') ||
    lower.includes('context window')
  ) {
    return '[Zoe Monitor] Context limit hit. Focus only on the single most critical file. Skip everything else.';
  }

  if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('deadline exceeded')) {
    return '[Zoe Monitor] Timeout detected. Skip non-essential work and commit what you have.';
  }

  if (
    lower.includes('permission denied') ||
    lower.includes('eacces') ||
    lower.includes('access denied')
  ) {
    return '[Zoe Monitor] Permission error. Do NOT run sudo or elevated commands. Suggest manual steps in comments.';
  }

  if (
    lower.includes('test failed') ||
    lower.includes('failing test') ||
    lower.includes('assertionerror')
  ) {
    return '[Zoe Monitor] Test failure detected. Run tests after each change. Fix regressions before proceeding.';
  }

  if (
    lower.includes('typescript error') ||
    lower.includes('type error') ||
    /\bts\d{4,5}\b/i.test(output)
  ) {
    return '[Zoe Monitor] TypeScript errors. Run npm run typecheck (or equivalent) and fix all type errors before finishing.';
  }

  if (lower.includes('merge conflict') || lower.includes('conflict')) {
    return '[Zoe Monitor] Merge conflict detected. Resolve conflicts manually, preferring the incoming changes unless they break logic.';
  }

  // Unrecoverable patterns — don't auto-redirect, just notify
  if (lower.includes('out of memory') || lower.includes('oom') || lower.includes('killed')) {
    return null; // signals unrecoverable
  }

  return '[Zoe Monitor] Error detected. Pause, assess the last 5 lines of output, and correct the approach.';
}

function isUnrecoverable(output: string): boolean {
  const lower = output.toLowerCase();
  return lower.includes('out of memory') || lower.includes('oom') || lower.includes('killed');
}

export async function monitorAgents(db: Database.Database, config: SwarmConfig): Promise<void> {
  const agents = getAgentsByStatus(db, 'running');
  if (agents.length === 0) return;

  for (const agent of agents) {
    if (!agent.tmux_session) continue;

    const output = capturePaneOutput(agent.tmux_session, 30);
    if (!output || output === monitorState.get(agent.id)?.lastOutput) {
      continue; // no new output
    }

    const state = monitorState.get(agent.id) || { redirectCount: 0, lastOutput: '', notified: false };
    state.lastOutput = output;

    if (!looksLikeFailure(output)) {
      monitorState.set(agent.id, state);
      continue;
    }

    // Failure detected
    if (isUnrecoverable(output)) {
      if (!state.notified) {
        try {
          await sendNotification(config, 'task-failed', agent.id, `Agent ${agent.id} hit unrecoverable error (OOM/killed). Manual intervention required.`);
        } catch {
          // best-effort
        }
        state.notified = true;
      }
      monitorState.set(agent.id, state);
      continue;
    }

    // Try corrective redirect if under limit
    if (state.redirectCount < MAX_AUTO_REDIRECTS) {
      const message = getCorrectiveMessage(output);
      if (message) {
        try {
          await redirectAgent(db, agent.id, message, true);
          state.redirectCount++;
          console.log(`[Monitor] Redirected agent ${agent.id} (${state.redirectCount}/${MAX_AUTO_REDIRECTS})`);
        } catch (err) {
          console.error(`[Monitor] Failed to redirect agent ${agent.id}:`, (err as Error).message);
        }
      }
    } else if (!state.notified) {
      // Max redirects reached — notify human
      try {
        await sendNotification(
          config,
          'task-failed',
          agent.id,
          `Agent ${agent.id} still failing after ${MAX_AUTO_REDIRECTS} auto-redirects. Needs manual intervention.`
        );
      } catch {
        // best-effort
      }
      state.notified = true;
    }

    monitorState.set(agent.id, state);
  }
}

export function startAgentMonitor(db: Database.Database, config: SwarmConfig): NodeJS.Timeout {
  // Run immediately
  monitorAgents(db, config).catch((err) => console.error('[Monitor] error:', err));

  const timer = setInterval(() => {
    monitorAgents(db, config).catch((err) => console.error('[Monitor] error:', err));
  }, MONITOR_INTERVAL_MS);

  return timer;
}

export function clearAgentMonitorState(agentId?: string): void {
  if (agentId) {
    monitorState.delete(agentId);
  } else {
    monitorState.clear();
  }
}
