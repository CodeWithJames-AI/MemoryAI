import { execSync, spawn } from 'child_process';
import path from 'path';
import crypto from 'crypto';
import fs from 'fs';
import type Database from 'better-sqlite3';
import type { Agent, SwarmConfig, Backend } from './types';
import { insertAgent, updateAgentStatus, countRunningAgents } from './db';
import { getAgentWrapperCommand, routeBackend } from './backends';
import { sleep, tmuxSessionExists } from './exec';

function generateAgentId(): string {
  return `zoe-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
}

export async function spawnAgent(
  db: Database.Database,
  config: SwarmConfig,
  backend: Backend,
  task: string,
  repo?: string,
  auto_respawn?: number,
  enrichedTask?: string
): Promise<Agent> {
  // 1. Enforce MAX_CONCURRENT_AGENTS
  const runningCount = countRunningAgents(db);
  if (runningCount >= config.maxConcurrentAgents) {
    throw new Error(
      `Max concurrent agents reached (${runningCount}/${config.maxConcurrentAgents}). Kill an existing agent first.`
    );
  }

  const id = generateAgentId();
  const repoPath = repo ? path.resolve(repo) : process.cwd();
  const worktreePath = path.join(repoPath, '.claude', 'worktrees', 'zoe', id);
  const tmuxSession = `zoe-${id}`;
  const branch = `zoe-${id}`;

  // 2. Create branch and worktree
  try {
    execSync(`git branch "${branch}"`, {
      cwd: repoPath,
      stdio: 'pipe',
    });
  } catch (err) {
    // Branch may already exist, continue
  }

  try {
    execSync(`git worktree add "${worktreePath}" "${branch}"`, {
      cwd: repoPath,
      stdio: 'pipe',
    });
  } catch (err) {
    throw new Error(`Failed to create worktree: ${(err as Error).message}`);
  }

  // 3. Install dependencies if lockfile exists and not skipped
  if (!config.skipDependencyInstall) {
    try {
      if (fs.existsSync(path.join(worktreePath, 'pnpm-lock.yaml'))) {
        execSync('pnpm install', { cwd: worktreePath, stdio: 'pipe', timeout: 120_000 });
      } else if (fs.existsSync(path.join(worktreePath, 'yarn.lock'))) {
        execSync('yarn install', { cwd: worktreePath, stdio: 'pipe', timeout: 120_000 });
      } else if (fs.existsSync(path.join(worktreePath, 'package-lock.json'))) {
        execSync('npm install', { cwd: worktreePath, stdio: 'pipe', timeout: 120_000 });
      }
    } catch {
      // best-effort install; do not block spawn
    }
  }

  // 4. Resolve backend (smart routing or explicit)
  const resolvedBackend = config.smartRouting ? routeBackend(task) : backend;

  // 5. Create tmux session
  const command = getAgentWrapperCommand(id, resolvedBackend, worktreePath, enrichedTask || task, repoPath, config);

  try {
    const tmux = spawn('tmux', ['new-session', '-d', '-s', tmuxSession, command], {
      detached: true,
      stdio: 'ignore',
    });
    tmux.unref();
  } catch (err) {
    // Rollback: remove worktree and branch
    try {
      execSync(`git worktree remove "${worktreePath}" --force`, { cwd: repoPath });
      execSync(`git branch -D "${branch}"`, { cwd: repoPath, stdio: 'ignore' });
    } catch {
      // ignore rollback error
    }
    throw new Error(`Failed to create tmux session: ${(err as Error).message}`);
  }

  // 5. Insert SQLite record
  const agent: Agent = {
    id,
    task,
    repo: repoPath,
    backend: resolvedBackend,
    status: 'creating',
    tmux_session: tmuxSession,
    worktree_path: worktreePath,
    branch,
    pr_number: null,
    spawned_at: Date.now(),
    completed_at: null,
    exit_code: null,
    retries: 0,
    max_retries: config.maxRetries,
    auto_respawn: auto_respawn ?? 1,
    respawned_at: null,
    respawn_count: 0,
    enriched_task: enrichedTask || task,
  };
  insertAgent(db, agent);

  // 5. Poll tmux session existence (max 5s, every 200ms)
  const startTime = Date.now();
  let confirmed = false;
  while (Date.now() - startTime < 5000) {
    if (tmuxSessionExists(tmuxSession)) {
      confirmed = true;
      break;
    }
    await sleep(200);
  }

  if (!confirmed) {
    // Tmux session didn't start — mark as failed, don't auto-cleanup (let user inspect)
    updateAgentStatus(db, id, 'failed', { exit_code: 1 });
    throw new Error(`Tmux session ${tmuxSession} did not start within 5s`);
  }

  updateAgentStatus(db, id, 'running');
  return { ...agent, status: 'running' };
}
