import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import os from 'os';
import type Database from 'better-sqlite3';
import type { SwarmConfig, ScanType } from './types';
import { spawnAgent } from './spawn';
import { insertHeartbeat, getActiveAgents, countRunningAgents } from './db';
import { parseObsidianTodos, getObsidianVaultPath } from './obsidian-context';

const SENTRY_ORG = 'middletaste';
const SENTRY_PROJECT = 'memoryai-node';
const SENTRY_API_BASE = 'https://sentry.io/api/0';

function getSentryToken(): string | null {
  const tokenFile = path.join(os.homedir(), '.openclaw/swarm/.secrets/sentry-auth-token');
  if (fs.existsSync(tokenFile)) {
    try {
      return fs.readFileSync(tokenFile, 'utf-8').trim();
    } catch {
      // ignore
    }
  }
  const envToken = process.env.SENTRY_AUTH_TOKEN || process.env.SENTRY_TOKEN;
  if (envToken) return envToken;
  return null;
}

function getSentryAutoFixRepo(config: SwarmConfig): string | null {
  // config may be extended in future; for now read from swarm.conf via env fallback
  return (config as SwarmConfig & { sentryAutoFixRepo?: string }).sentryAutoFixRepo ??
    process.env.SENTRY_AUTO_FIX_REPO ??
    null;
}

async function scanSentry(db: Database.Database, config: SwarmConfig): Promise<void> {
  const token = getSentryToken();
  if (!token) {
    console.error('Sentry token not found. Set SENTRY_AUTH_TOKEN or write to ~/.openclaw/swarm/.secrets/sentry-auth-token');
    insertHeartbeat(db, { scan_type: 'sentry', scanned_at: Date.now(), issues_found: 0, agents_spawned: 0 });
    return;
  }

  let issues: Array<{ id: string; title: string; culprit?: string }> = [];
  try {
    const output = execSync(
      `curl -s --max-time 15 -H "Authorization: Bearer ${token}" "${SENTRY_API_BASE}/projects/${SENTRY_ORG}/${SENTRY_PROJECT}/issues/?query=is:unresolved+firstSeen:-24h&limit=20"`,
      { encoding: 'utf-8' }
    );
    const parsed = JSON.parse(output);
    if (Array.isArray(parsed)) {
      issues = parsed.map((issue: unknown) => ({
        id: (issue as Record<string, unknown>).id as string,
        title: (issue as Record<string, unknown>).title as string,
        culprit: ((issue as Record<string, unknown>).culprit as string) || undefined,
      }));
    }
  } catch (err) {
    console.error('Sentry API fetch failed:', (err as Error).message);
    insertHeartbeat(db, { scan_type: 'sentry', scanned_at: Date.now(), issues_found: 0, agents_spawned: 0 });
    return;
  }

  const repo = getSentryAutoFixRepo(config);
  let agentsSpawned = 0;

  for (const issue of issues) {
    if (!repo) {
      console.log(`  SENTRY_AUTO_FIX_REPO not set — skipping auto-fix for ${issue.id}`);
      continue;
    }
    const task = `Fix Sentry error: ${issue.title} (culprit: ${issue.culprit || 'unknown'}). https://sentry.io/organizations/${SENTRY_ORG}/issues/${issue.id}/`;
    try {
      const agent = await spawnAgent(db, config, 'codex', task, repo);
      console.log(`  Spawned agent ${agent.id} for Sentry issue ${issue.id}`);
      agentsSpawned++;
    } catch (err) {
      console.error(`  Failed to spawn agent for Sentry issue ${issue.id}:`, (err as Error).message);
    }
  }

  insertHeartbeat(db, {
    scan_type: 'sentry',
    scanned_at: Date.now(),
    issues_found: issues.length,
    agents_spawned: agentsSpawned,
  });

  console.log(`Sentry scan complete: ${issues.length} issue(s), ${agentsSpawned} agent(s) spawned`);
}

async function scanGit(db: Database.Database, config: SwarmConfig): Promise<void> {
  const repo = getSentryAutoFixRepo(config) || process.cwd();
  let changedFiles = 0;

  try {
    const output = execSync('git status --porcelain', { cwd: repo, encoding: 'utf-8' });
    const lines = output.split('\n').filter((l) => l.trim().length > 0);
    changedFiles = lines.length;
  } catch (err) {
    console.error('Git scan failed:', (err as Error).message);
  }

  insertHeartbeat(db, {
    scan_type: 'git',
    scanned_at: Date.now(),
    issues_found: changedFiles,
    agents_spawned: 0,
  });

  console.log(`Git scan complete: ${changedFiles} uncommitted file(s) in ${repo}`);
}

function tokenSet(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2)
  );
}

function jaccardOverlap(a: string, b: string): number {
  const setA = tokenSet(a);
  const setB = tokenSet(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  const intersection = new Set([...setA].filter((x) => setB.has(x)));
  const union = new Set([...setA, ...setB]);
  return intersection.size / union.size;
}

async function scanObsidian(db: Database.Database, config: SwarmConfig): Promise<void> {
  const vaultPath = getObsidianVaultPath();
  if (!vaultPath) {
    console.error('Obsidian vault not found');
    insertHeartbeat(db, { scan_type: 'obsidian', scanned_at: Date.now(), issues_found: 0, agents_spawned: 0 });
    return;
  }

  const todos = parseObsidianTodos(vaultPath);

  const autonomousSpawn = process.env.ZOE_AUTONOMOUS_SPAWN === 'true';
  if (!autonomousSpawn) {
    console.log('Autonomous spawn disabled, skipping TODO spawn');
    insertHeartbeat(db, {
      scan_type: 'obsidian',
      scanned_at: Date.now(),
      issues_found: todos.length,
      agents_spawned: 0,
    });
    return;
  }

  const runningCount = countRunningAgents(db);
  const capacity = config.maxConcurrentAgents - runningCount;
  if (capacity <= 0) {
    console.log(`At capacity (${runningCount}/${config.maxConcurrentAgents}), skipping TODO spawn`);
    insertHeartbeat(db, {
      scan_type: 'obsidian',
      scanned_at: Date.now(),
      issues_found: todos.length,
      agents_spawned: 0,
    });
    return;
  }

  const activeAgents = getActiveAgents(db);
  const spawned: string[] = [];
  const perTickCap = 3;

  for (const todo of todos) {
    if (spawned.length >= Math.min(capacity, perTickCap)) break;

    // Deduplicate: skip if an active agent has Jaccard overlap >= 0.5
    const isDuplicate = activeAgents.some((agent) => jaccardOverlap(agent.task, todo.task) >= 0.5);
    if (isDuplicate) {
      console.log(`  Skipping duplicate TODO: ${todo.task.slice(0, 60)}`);
      continue;
    }

    try {
      const agent = await spawnAgent(db, config, 'claude', todo.task);
      console.log(`  Spawned agent ${agent.id} for TODO: ${todo.task.slice(0, 60)}`);
      spawned.push(agent.id);
    } catch (err) {
      console.error(`  Failed to spawn agent for TODO:`, (err as Error).message);
    }
  }

  insertHeartbeat(db, {
    scan_type: 'obsidian',
    scanned_at: Date.now(),
    issues_found: todos.length,
    agents_spawned: spawned.length,
  });

  console.log(`Obsidian scan complete: ${todos.length} TODO(s), ${spawned.length} agent(s) spawned`);
}

export async function runHeartbeat(
  db: Database.Database,
  config: SwarmConfig,
  type: ScanType
): Promise<void> {
  switch (type) {
    case 'sentry':
      await scanSentry(db, config);
      break;
    case 'git':
      await scanGit(db, config);
      break;
    case 'obsidian':
      await scanObsidian(db, config);
      break;
    default:
      throw new Error(`Unknown heartbeat type: ${type}`);
  }
}
