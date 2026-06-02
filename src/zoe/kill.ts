import { execSync } from 'child_process';
import type Database from 'better-sqlite3';
import { getAgentById } from './db';
import { transitionAgentStatus } from './state-machine';

export async function killAgent(db: Database.Database, id: string): Promise<void> {
  const agent = getAgentById(db, id);
  if (!agent) {
    throw new Error(`Agent not found: ${id}`);
  }

  // Kill tmux session if it exists
  if (agent.tmux_session) {
    try {
      execSync(`tmux kill-session -t ${agent.tmux_session} 2>/dev/null`);
    } catch {
      // Session may already be gone
    }
  }

  // Remove worktree if it exists
  if (agent.worktree_path) {
    try {
      execSync(`git worktree remove "${agent.worktree_path}" --force 2>/dev/null`);
    } catch {
      // Worktree may already be removed
    }
  }

  // Transition via state-machine; if already transitioned by another process, that's fine
  transitionAgentStatus(db, id, agent.status as 'creating' | 'running' | 'reviewing' | 'pr-open' | 'ci-pass' | 'ci-fail' | 'ready-for-merge', 'killed', { completed_at: Date.now() });
}
