import { execSync } from 'child_process';
import type Database from 'better-sqlite3';
import type { SwarmConfig } from './types';
import { spawnAgent } from './spawn';
import { killAgent } from './kill';
import { insertMetric } from './db';
import { sleep, tmuxSessionExists } from './exec';
import { enrichPromptWithObsidian } from './obsidian-context';
import { routeBackend } from './backends';

function capturePaneOutput(sessionName: string): string {
  try {
    return execSync(`tmux capture-pane -p -t ${sessionName} 2>/dev/null | tail -n 20`, {
      encoding: 'utf-8',
      timeout: 5000,
    });
  } catch {
    return '';
  }
}

function rewritePrompt(originalTask: string, output: string): string {
  const lower = output.toLowerCase();

  // Rule 1: Context / token limit
  if (
    lower.includes('context length') ||
    lower.includes('token limit') ||
    lower.includes('maximum context') ||
    lower.includes('context window')
  ) {
    return `${originalTask}\n\n[REWRITE: Previous attempt hit context/token limits. Break this into smaller, focused steps.]`;
  }

  // Rule 2: Timeout
  if (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('deadline exceeded')
  ) {
    return `${originalTask}\n\n[REWRITE: Previous attempt timed out. Focus only on the most critical changes and skip non-essential work.]`;
  }

  // Rule 3: Permissions
  if (
    lower.includes('permission denied') ||
    lower.includes('eacces') ||
    lower.includes('access denied')
  ) {
    return `${originalTask}\n\n[REWRITE: Previous attempt encountered permission errors. Do NOT run commands that require elevated privileges. Suggest manual steps instead.]`;
  }

  // Rule 4: Test failures
  if (
    lower.includes('test failed') ||
    lower.includes('failing test') ||
    lower.includes('assertionerror') ||
    lower.includes('expect(')
  ) {
    return `${originalTask}\n\n[REWRITE: Previous attempt caused test failures. Run tests after each change and fix regressions before proceeding.]`;
  }

  // Rule 5: TypeScript errors
  if (
    lower.includes('typescript error') ||
    lower.includes('type error') ||
    /\bts\d{4,5}\b/i.test(output)
  ) {
    return `${originalTask}\n\n[REWRITE: Previous attempt introduced TypeScript errors. Run 'npm run typecheck' after changes and fix all type errors before finishing.]`;
  }

  // Fallback: append last 20 lines
  return `${originalTask}\n\n[PREVIOUS ATTEMPT OUTPUT]:\n${output}`;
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
    lower.includes('token limit') ||
    lower.includes('context length') ||
    lower.includes('test failed') ||
    lower.includes('type error') ||
    /\bts\d{4,5}\b/i.test(output)
  );
}

export async function runRalph(
  db: Database.Database,
  config: SwarmConfig,
  task: string,
  repo?: string
): Promise<{ status: string; attempts: number }> {
  let currentTask = task;
  let attempts = 0;
  const maxAttempts = config.maxRetries + 1; // initial + retries

  while (attempts < maxAttempts) {
    attempts++;
    const attemptStart = Date.now();
    let lastOutput = '';
    let agentId: string | null = null;

    try {
      // Spawn agent with current (possibly rewritten) task
      const enrichedTask = enrichPromptWithObsidian(currentTask);
      const backend = config.smartRouting ? routeBackend(currentTask) : 'claude';
      const agent = await spawnAgent(db, config, backend, currentTask, repo, 0, enrichedTask);
      agentId = agent.id;

      // Wait for tmux session to exit or timeout
      const maxRuntimeMs = config.maxRuntimeMinutes * 60 * 1000;
      const pollIntervalMs = 2000;
      let elapsed = 0;

      while (elapsed < maxRuntimeMs) {
        await sleep(pollIntervalMs);
        elapsed += pollIntervalMs;

        // Capture output periodically so we don't lose it when session dies
        if (agent.tmux_session) {
          lastOutput = capturePaneOutput(agent.tmux_session);
        }

        if (!tmuxSessionExists(agent.tmux_session || '')) {
          break;
        }
      }

      // If still running after max runtime, kill it
      if (agent.tmux_session && tmuxSessionExists(agent.tmux_session)) {
        await killAgent(db, agent.id);
        lastOutput = capturePaneOutput(agent.tmux_session) || lastOutput;
        const runtimeSec = Math.floor((Date.now() - attemptStart) / 1000);
        insertMetric(db, {
          agent_id: agent.id,
          attempt: attempts,
          prompt: currentTask,
          rewritten_prompt: attempts > 1 ? currentTask : null,
          runtime_seconds: runtimeSec,
          success: false,
          error: `Exceeded MAX_RUNTIME_MINUTES (${config.maxRuntimeMinutes})`,
        });

        // Retry with rewritten prompt
        currentTask = rewritePrompt(task, lastOutput || 'Agent exceeded max runtime');
        continue;
      }

      // Session exited — determine success or failure from captured output
      const runtimeSec = Math.floor((Date.now() - attemptStart) / 1000);
      const failed = looksLikeFailure(lastOutput);

      if (!failed) {
        // Success
        insertMetric(db, {
          agent_id: agent.id,
          attempt: attempts,
          prompt: currentTask,
          rewritten_prompt: attempts > 1 ? currentTask : null,
          runtime_seconds: runtimeSec,
          success: true,
          error: null,
        });
        return { status: 'completed', attempts };
      }

      // Failure — record metric and retry
      insertMetric(db, {
        agent_id: agent.id,
        attempt: attempts,
        prompt: currentTask,
        rewritten_prompt: attempts > 1 ? currentTask : null,
        runtime_seconds: runtimeSec,
        success: false,
        error: lastOutput.slice(0, 500), // truncate for storage
      });

      currentTask = rewritePrompt(task, lastOutput);
    } catch (err) {
      const runtimeSec = Math.floor((Date.now() - attemptStart) / 1000);
      const errorMsg = (err as Error).message;

      // If agent was spawned, record metric; otherwise log and treat as fatal
      if (!agentId) {
        // Spawn itself failed — no DB agent record. We can't insert metric without agent_id FK.
        // For now, log to console and treat as fatal for this attempt.
        console.error(`Ralph attempt ${attempts} spawn failed: ${errorMsg}`);
      } else {
        insertMetric(db, {
          agent_id: agentId,
          attempt: attempts,
          prompt: currentTask,
          rewritten_prompt: attempts > 1 ? currentTask : null,
          runtime_seconds: runtimeSec,
          success: false,
          error: errorMsg.slice(0, 500),
        });
      }

      currentTask = rewritePrompt(task, errorMsg);
    }
  }

  // All attempts exhausted
  return { status: 'failed', attempts };
}
