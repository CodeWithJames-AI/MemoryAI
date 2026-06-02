import { execSync } from 'child_process';
import type Database from 'better-sqlite3';
import type { SwarmConfig, Agent } from './types';
import { getAllAgents } from './db';
import { transitionAgentStatus } from './state-machine';
import { respawnAgent } from './respawn';
import { tmuxSessionExists } from './exec';

function listTmuxSessions(): string[] {
  try {
    const output = execSync("tmux list-sessions -F '#{session_name}' 2>/dev/null", {
      encoding: 'utf-8',
    });
    return output.split('\n').map((s) => s.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function killTmuxSession(sessionName: string): void {
  try {
    execSync(`tmux kill-session -t ${sessionName} 2>/dev/null`);
  } catch {
    // Session may already be gone
  }
}

function removeWorktree(worktreePath: string): void {
  try {
    execSync(`git worktree remove "${worktreePath}" --force 2>/dev/null`);
  } catch {
    // Worktree may already be removed
  }
}

export async function cleanupAgents(
  db: Database.Database,
  config: SwarmConfig
): Promise<{ removed: number; markedFailed: number }> {
  let removed = 0;
  let markedFailed = 0;

  const allSessions = listTmuxSessions();
  const zoeSessions = allSessions.filter((s) => s.startsWith('zoe-'));
  const swarmSessions = allSessions.filter((s) => s.startsWith('swarm-'));

  // Safety check: never touch swarm-* sessions
  // (We simply don't include them in any operation below)
  void swarmSessions;

  const agents = getAllAgents(db);
  const sessionToAgent = new Map<string, Agent>();
  for (const agent of agents) {
    if (agent.tmux_session) {
      sessionToAgent.set(agent.tmux_session, agent);
    }
  }

  // 1. Remove zoe-* tmux sessions with no SQLite record (orphans)
  for (const session of zoeSessions) {
    if (!sessionToAgent.has(session)) {
      killTmuxSession(session);
      removed++;
    }
  }

  // 2. For each agent in the DB, check health and runtime
  const now = Date.now();
  const maxRuntimeMs = config.maxRuntimeMinutes * 60 * 1000;

  for (const agent of agents) {
    // Skip agents already in terminal states
    if (agent.status === 'completed' || agent.status === 'failed' || agent.status === 'killed') {
      // Remove worktrees for non-running agents if they still exist
      if (agent.worktree_path) {
        try {
          execSync(`test -d "${agent.worktree_path}" && git worktree remove "${agent.worktree_path}" --force 2>/dev/null`);
        } catch {
          // ignore
        }
      }
      continue;
    }

    // Agents with status 'creating' or 'running'
    const sessionExists = agent.tmux_session ? tmuxSessionExists(agent.tmux_session) : false;

    if (!sessionExists) {
      // Tmux session is gone — transition via state-machine
      const transitioned = transitionAgentStatus(db, agent.id, agent.status as 'creating' | 'running', 'failed', { completed_at: now, exit_code: 1 });
      if (transitioned) {
        markedFailed++;
        // Clean up worktree if present (only if we won the transition)
        if (agent.worktree_path) {
          removeWorktree(agent.worktree_path);
        }
        // Distributed respawn policy: attempt auto-respawn if enabled and retries allow
        // (see also check.ts for the respawn path on CI-fail)
        if (agent.auto_respawn === 1 && agent.respawn_count < agent.max_retries) {
          await respawnAgent(db, agent, config);
        }
      }
      continue;
    }

    // Session exists — check runtime
    if (agent.spawned_at && now - agent.spawned_at > maxRuntimeMs) {
      // Exceeded MAX_RUNTIME_MINUTES — kill it
      if (agent.tmux_session) {
        killTmuxSession(agent.tmux_session);
      }
      if (agent.worktree_path) {
        removeWorktree(agent.worktree_path);
      }
      const transitioned = transitionAgentStatus(db, agent.id, agent.status as 'creating' | 'running', 'killed', { completed_at: now, exit_code: 137 });
      if (transitioned) {
        removed++;
      }
      continue;
    }
  }

  // 3. Remove orphaned zoe worktrees under .claude/worktrees/zoe/ that have no DB record
  try {
    const zoeWorktreeBase = '.claude/worktrees/zoe';
    const repoRoots = new Set(agents.map((a) => a.repo).filter(Boolean) as string[]);
    for (const repo of repoRoots) {
      const zoeDir = `${repo}/${zoeWorktreeBase}`;
      try {
        const entries = execSync(`ls -1 "${zoeDir}" 2>/dev/null`, { encoding: 'utf-8' })
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean);
        for (const entry of entries) {
          const fullPath = `${zoeDir}/${entry}`;
          const hasAgent = agents.some((a) => a.worktree_path === fullPath);
          if (!hasAgent) {
            removeWorktree(fullPath);
          }
        }
      } catch {
        // Directory may not exist
      }
    }
  } catch {
    // Best-effort orphan worktree cleanup
  }

  return { removed, markedFailed };
}
