import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { isCommandAvailable, getOwnerRepo } from './exec';
import { writeSuccessPattern } from './patterns';
import { getAgentsByStatus, incrementAgentRetries } from './db';
import { transitionAgentStatus } from './state-machine';
import { respawnAgent } from './respawn';
import { spawnHandoffAgent } from './handoff';
import { sendNotification } from './notify';
import { PATHS } from './paths';
import type { AgentStatus, SwarmConfig, Agent } from './types';
import type Database from 'better-sqlite3';

export interface HealthCheckResult {
  agentId: string;
  previousStatus: AgentStatus;
  newStatus: AgentStatus;
  checks: { tmuxAlive: boolean; runtimeOk: boolean; ciStatus?: string; reviews?: number; e2eStatus?: string };
}

function getTodayLogPath(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return path.join(PATHS.logsDir, `health-${y}${m}${d}.log`);
}

function logHealth(entry: Record<string, unknown>): void {
  try {
    fs.appendFileSync(getTodayLogPath(), JSON.stringify(entry) + '\n', { encoding: 'utf-8' });
  } catch {
    // best-effort logging
  }
}

function isTmuxAlive(session: string): boolean {
  try {
    execSync(`tmux has-session -t ${session} 2>/dev/null`, { encoding: 'utf-8' });
    return true;
  } catch {
    return false;
  }
}

function countCommits(worktree: string): number {
  try {
    const out = execSync(`git -C "${worktree}" rev-list --count HEAD ^main 2>/dev/null`, {
      encoding: 'utf-8',
    });
    return parseInt(out.trim(), 10) || 0;
  } catch {
    return 0;
  }
}

function parseGhPrList(output: string): Array<{ number: number }> | null {
  try {
    const parsed = JSON.parse(output) as Array<{ number: number }>;
    if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    return null;
  } catch {
    return null;
  }
}

function parseCiStatus(output: string): 'pass' | 'fail' | 'pending' {
  const lines = output.split('\n');
  let hasPending = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.toLowerCase().includes('fail')) return 'fail';
    if (trimmed.toLowerCase().includes('pending')) hasPending = true;
  }
  return hasPending ? 'pending' : 'pass';
}

function parseReviewsJson(output: string): number {
  try {
    const parsed = JSON.parse(output) as { reviews?: Array<{ state: string }> };
    if (!Array.isArray(parsed.reviews)) return 0;
    return parsed.reviews.filter((r) => r.state === 'APPROVED').length;
  } catch {
    return 0;
  }
}

function parseChangesRequested(output: string): { hasChangesRequested: boolean; feedback: string } {
  try {
    const parsed = JSON.parse(output) as {
      reviews?: Array<{ state: string; body?: string; author?: { login: string } }>;
    };
    if (!Array.isArray(parsed.reviews)) return { hasChangesRequested: false, feedback: '' };
    const changesRequested = parsed.reviews.filter((r) => r.state === 'CHANGES_REQUESTED');
    if (changesRequested.length === 0) return { hasChangesRequested: false, feedback: '' };
    const feedback = changesRequested
      .map((r) => `${r.author?.login || 'Reviewer'}: ${r.body || 'Changes requested'}`)
      .join('\n');
    return { hasChangesRequested: true, feedback };
  } catch {
    return { hasChangesRequested: false, feedback: '' };
  }
}

function parseE2eStatus(output: string): { hasE2e: boolean; e2ePassing: boolean; e2ePending: boolean } {
  try {
    const checks = JSON.parse(output) as Array<{ name: string; bucket: string }>;
    const e2eChecks = checks.filter((c) => /e2e|playwright|preview|cypress|integration/i.test(c.name));
    if (e2eChecks.length === 0) return { hasE2e: false, e2ePassing: true, e2ePending: false };
    const failing = e2eChecks.some((c) => c.bucket === 'fail');
    const pending = e2eChecks.some((c) => c.bucket === 'pending');
    return { hasE2e: true, e2ePassing: !failing && !pending, e2ePending: pending };
  } catch {
    return { hasE2e: false, e2ePassing: true, e2ePending: false };
  }
}

export async function runHealthChecks(
  db: Database.Database,
  config: SwarmConfig
): Promise<HealthCheckResult[]> {
  const results: HealthCheckResult[] = [];
  const ghAvailable = isCommandAvailable('gh');

  const runningAgents = getAgentsByStatus(db, 'running');
  const reviewingAgents = getAgentsByStatus(db, 'reviewing');
  const prOpenAgents = getAgentsByStatus(db, 'pr-open');
  const ciPassAgents = getAgentsByStatus(db, 'ci-pass');

  const agentsToCheck: Agent[] = [...runningAgents, ...reviewingAgents, ...prOpenAgents, ...ciPassAgents];

  for (const agent of agentsToCheck) {
    const previousStatus = agent.status;
    let newStatus = agent.status;
    const checks: HealthCheckResult['checks'] = { tmuxAlive: true, runtimeOk: true };

    if (agent.status === 'running') {
      const alive = agent.tmux_session ? isTmuxAlive(agent.tmux_session) : false;
      checks.tmuxAlive = alive;

      const maxRuntimeMs = (config.maxRuntimeMinutes || 60) * 60 * 1000;
      const runtimeExceeded =
        agent.spawned_at !== null && Date.now() - agent.spawned_at > maxRuntimeMs;
      checks.runtimeOk = !runtimeExceeded;

      if (runtimeExceeded) {
        if (agent.tmux_session) {
          try {
            execSync(`tmux kill-session -t ${agent.tmux_session} 2>/dev/null`);
          } catch {
            // ignore
          }
        }
        if (agent.worktree_path) {
          try {
            execSync(`git worktree remove "${agent.worktree_path}" --force 2>/dev/null`);
          } catch {
            // ignore
          }
        }
        const ok = transitionAgentStatus(db, agent.id, 'running', 'killed', { completed_at: Date.now() });
        if (ok) newStatus = 'killed';
      } else if (!alive) {
        const commits = agent.worktree_path ? countCommits(agent.worktree_path) : 0;
        if (commits > 0) {
          const ok = transitionAgentStatus(db, agent.id, 'running', 'reviewing');
          if (ok) newStatus = 'reviewing';
        } else {
          const ok = transitionAgentStatus(db, agent.id, 'running', 'failed', {
            completed_at: Date.now(),
            exit_code: 1,
          });
          if (ok) {
            newStatus = 'failed';
            incrementAgentRetries(db, agent.id);
            try {
              await sendNotification(config, 'task-failed', agent.id, `Agent ${agent.id} failed (dead tmux, no commits)`);
            } catch {
              // best-effort notification
            }
          }
        }
      }
    }

    if (agent.status === 'reviewing' && ghAvailable) {
      const ownerRepo = agent.repo ? getOwnerRepo(agent.repo) : null;
      if (ownerRepo && agent.branch) {
        try {
          const output = execSync(
            `gh pr list --repo ${ownerRepo} --head ${agent.branch} --json number 2>/dev/null`,
            { encoding: 'utf-8' }
          );
          const prs = parseGhPrList(output);
          if (prs && prs.length > 0) {
            const pr = prs[0];
            const ok = transitionAgentStatus(db, agent.id, 'reviewing', 'pr-open', {
              pr_number: pr.number,
            });
            if (ok) newStatus = 'pr-open';
          }
        } catch {
          // stay reviewing
        }
      }
    }

    if (agent.status === 'pr-open' && ghAvailable) {
      const ownerRepo = agent.repo ? getOwnerRepo(agent.repo) : null;
      if (ownerRepo && agent.pr_number != null) {
        try {
          const output = execSync(
            `gh pr checks ${agent.pr_number} --repo ${ownerRepo} 2>/dev/null`,
            { encoding: 'utf-8' }
          );
          const ci = parseCiStatus(output);
          checks.ciStatus = ci;

          // E2E/preview check
          try {
            const jsonOutput = execSync(
              `gh pr checks ${agent.pr_number} --repo ${ownerRepo} --json name,bucket 2>/dev/null`,
              { encoding: 'utf-8' }
            );
            const e2e = parseE2eStatus(jsonOutput);
            checks.e2eStatus = e2e.e2ePassing ? 'pass' : e2e.e2ePending ? 'pending' : 'fail';
          } catch {
            // ignore e2e check errors
          }

          if (ci === 'pass') {
            const ok = transitionAgentStatus(db, agent.id, 'pr-open', 'ci-pass');
            if (ok) newStatus = 'ci-pass';
          } else if (ci === 'fail') {
            const ok = transitionAgentStatus(db, agent.id, 'pr-open', 'ci-fail');
            if (ok) newStatus = 'ci-fail';
          }
        } catch {
          // stay pr-open
        }
      }
    }

    // Distributed respawn policy: ci-fail agents transition to failed, then respawn
    // (see also cleanup.ts for the respawn path on dead-tmux failure)
    if (newStatus === 'ci-fail') {
      const failedOk = transitionAgentStatus(db, agent.id, 'ci-fail', 'failed', { completed_at: Date.now(), exit_code: 1 });
      if (failedOk) {
        newStatus = 'failed';
        try {
          await sendNotification(config, 'ci-failed', agent.id, `PR #${agent.pr_number} CI failed — needs attention`);
        } catch {
          // best-effort notification
        }
        if (agent.auto_respawn === 1 && agent.respawn_count < agent.max_retries) {
          await respawnAgent(db, agent, config);
        }
      }
    }

    if (agent.status === 'ci-pass' && ghAvailable) {
      const ownerRepo = agent.repo ? getOwnerRepo(agent.repo) : null;
      if (ownerRepo && agent.pr_number != null) {
        try {
          const output = execSync(
            `gh pr view ${agent.pr_number} --repo ${ownerRepo} --json reviews 2>/dev/null`,
            { encoding: 'utf-8' }
          );
          const approvedCount = parseReviewsJson(output);
          checks.reviews = approvedCount;

          const changes = parseChangesRequested(output);
          if (changes.hasChangesRequested) {
            const ok = transitionAgentStatus(db, agent.id, 'ci-pass', 'failed', {
              completed_at: Date.now(),
              exit_code: 1,
            });
            if (ok) {
              newStatus = 'failed';
              if (agent.auto_respawn === 1 && agent.respawn_count < agent.max_retries) {
                await respawnAgent(db, agent, config, changes.feedback);
              }
            }
          } else {
            const minReviews = config.minReviews ?? 1;
            if (approvedCount >= minReviews) {
              const ok = transitionAgentStatus(db, agent.id, 'ci-pass', 'ready-for-merge');
              if (ok) {
                newStatus = 'ready-for-merge';
                try {
                  writeSuccessPattern({ ...agent, completed_at: Date.now() }, config);
                } catch {
                  // best-effort pattern writing
                }
                try {
                  await spawnHandoffAgent(db, config, agent, 'design-to-impl');
                } catch {
                  // best-effort handoff
                }
                try {
                  await sendNotification(config, 'ready-for-merge', agent.id, `PR #${agent.pr_number} ready for merge`);
                } catch {
                  // best-effort notification
                }
              }
            }
          }
        } catch {
          // stay ci-pass
        }
      }
    }

    const result: HealthCheckResult = {
      agentId: agent.id,
      previousStatus,
      newStatus,
      checks,
    };
    results.push(result);
    logHealth({ ts: Date.now(), ...result });
  }

  console.log(JSON.stringify(results));
  return results;
}

export interface DoneCheckResult {
  passed: boolean;
  exitCode: 0 | 1 | 2;
  checks: {
    prExists: boolean;
    branchSynced: boolean;
    ciPassing: boolean;
    reviewsPosted: boolean;
    screenshotsPresent?: boolean;
    e2ePassing?: boolean;
  };
  failures: string[];
}

function isUiPr(title: string): boolean {
  const lower = title.toLowerCase();
  const keywords = ['ui', 'frontend', 'css', 'screenshot', 'visual'];
  return keywords.some((k) => lower.includes(k));
}

function hasScreenshotInPR(output: string): boolean {
  try {
    const parsed = JSON.parse(output) as {
      body?: string;
      comments?: Array<{ body: string }>;
      reviews?: Array<{ body?: string }>;
    };
    // Check PR body
    if (parsed.body && (/!\[|<img/i.test(parsed.body))) return true;
    // Check comments
    if (Array.isArray(parsed.comments)) {
      for (const c of parsed.comments) {
        if (/!\[|<img/i.test(c.body)) return true;
      }
    }
    // Check review bodies
    if (Array.isArray(parsed.reviews)) {
      for (const r of parsed.reviews) {
        if (r.body && /!\[|<img/i.test(r.body)) return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export async function checkDone(
  _db: Database.Database,
  config: SwarmConfig,
  prNumber: number,
  repo?: string
): Promise<DoneCheckResult> {
  const cwd = repo || process.cwd();
  const ownerRepo = getOwnerRepo(cwd);
  const ghAvailable = isCommandAvailable('gh');

  const checks: DoneCheckResult['checks'] = {
    prExists: false,
    branchSynced: false,
    ciPassing: false,
    reviewsPosted: false,
  };
  const failures: string[] = [];

  if (!ownerRepo) {
    failures.push('Could not derive owner/repo from git remote');
    return { passed: false, exitCode: 1, checks, failures };
  }

  if (!ghAvailable) {
    failures.push('gh CLI not available');
    return { passed: false, exitCode: 1, checks, failures };
  }

  // PR exists
  try {
    execSync(`gh pr view ${prNumber} --repo ${ownerRepo} 2>/dev/null`, { encoding: 'utf-8' });
    checks.prExists = true;
  } catch {
    failures.push(`PR #${prNumber} does not exist in ${ownerRepo}`);
  }

  // Branch synced
  if (checks.prExists) {
    try {
      const output = execSync(
        `gh pr view ${prNumber} --repo ${ownerRepo} --json mergeStateStatus 2>/dev/null`,
        { encoding: 'utf-8' }
      );
      const parsed = JSON.parse(output) as { mergeStateStatus?: string };
      const status = parsed.mergeStateStatus;
      if (status === 'CLEAN' || status === 'BEHIND') {
        checks.branchSynced = true;
      } else {
        failures.push(`Branch merge state is ${status || 'unknown'}`);
      }
    } catch {
      failures.push('Could not determine branch merge state');
    }
  }

  // CI passing
  if (checks.prExists) {
    try {
      const output = execSync(
        `gh pr checks ${prNumber} --repo ${ownerRepo} 2>/dev/null`,
        { encoding: 'utf-8' }
      );
      const ci = parseCiStatus(output);
      if (ci === 'pass') {
        checks.ciPassing = true;
      } else if (ci === 'pending') {
        failures.push('CI checks are pending');
      } else {
        failures.push('CI checks are failing');
      }

      // E2E/preview check
      try {
        const jsonOutput = execSync(
          `gh pr checks ${prNumber} --repo ${ownerRepo} --json name,bucket 2>/dev/null`,
          { encoding: 'utf-8' }
        );
        const e2e = parseE2eStatus(jsonOutput);
        if (e2e.hasE2e) {
          checks.e2ePassing = e2e.e2ePassing;
          if (!e2e.e2ePassing) {
            failures.push(e2e.e2ePending ? 'E2E/preview checks are pending' : 'E2E/preview checks are failing');
          }
        }
      } catch {
        // best-effort, ignore errors
      }
    } catch {
      failures.push('Could not determine CI status');
    }
  }

  // Reviews
  if (checks.prExists) {
    try {
      const output = execSync(
        `gh pr view ${prNumber} --repo ${ownerRepo} --json reviewRequests,reviews 2>/dev/null`,
        { encoding: 'utf-8' }
      );
      const parsed = JSON.parse(output) as {
        reviewRequests?: Array<{ login: string }>;
        reviews?: Array<{ state: string; author?: { login: string } }>;
      };
      const approvedCount = (parsed.reviews || []).filter((r) => r.state === 'APPROVED').length;
      const minReviews = config.minReviews ?? 1;
      checks.reviewsPosted = approvedCount >= minReviews;
      if (!checks.reviewsPosted) {
        failures.push(`Only ${approvedCount} of ${minReviews} required reviews approved`);
      }

      if (config.strictMode && parsed.reviewRequests && parsed.reviewRequests.length > 0) {
        const approvedLogins = new Set(
          (parsed.reviews || [])
            .filter((r) => r.state === 'APPROVED' && r.author?.login)
            .map((r) => r.author!.login)
        );
        const missing = parsed.reviewRequests
          .map((r) => r.login)
          .filter((login) => !approvedLogins.has(login));
        if (missing.length > 0) {
          checks.reviewsPosted = false;
          failures.push(`Requested reviewers not yet approved: ${missing.join(', ')}`);
        }
      }
    } catch {
      failures.push('Could not determine review status');
    }
  }

  // Screenshots hard enforcement for UI PRs
  if (checks.prExists) {
    try {
      const output = execSync(
        `gh pr view ${prNumber} --repo ${ownerRepo} --json title,body,comments,reviews 2>/dev/null`,
        { encoding: 'utf-8' }
      );
      const parsed = JSON.parse(output) as {
        title?: string;
        body?: string;
        comments?: Array<{ body: string }>;
        reviews?: Array<{ body?: string }>;
      };
      if (isUiPr(parsed.title || '')) {
        const present = hasScreenshotInPR(output);
        checks.screenshotsPresent = present;
        if (!present) {
          failures.push('UI PR is missing screenshots in PR body, comments, or reviews');
        }
      }
    } catch {
      // best-effort, ignore errors
    }
  }

  const passed =
    checks.prExists && checks.branchSynced && checks.ciPassing && checks.reviewsPosted && checks.e2ePassing !== false && checks.screenshotsPresent !== false;

  let exitCode: 0 | 1 | 2 = passed ? 0 : 1;
  if (!passed && failures.some((f) => f.toLowerCase().includes('pending'))) {
    exitCode = 2;
  }

  return { passed, exitCode, checks, failures };
}
