import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import type { SwarmConfig } from './types';
import { isCommandAvailable, getOwnerRepo } from './exec';
import { spawnAgent } from './spawn';

export interface MergedPR {
  number: number;
  title: string;
  author: string;
  mergedAt: string;
  url: string;
}

function getRepoPath(repo: string | undefined, config: SwarmConfig): string {
  if (repo) return path.resolve(repo);
  if (config.sentryAutoFixRepo) return path.resolve(config.sentryAutoFixRepo);
  return process.cwd();
}

function getTodayDate(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getMergedPRsViaGh(ownerRepo: string, today: string): MergedPR[] {
  const cmd = `gh pr list --repo ${ownerRepo} --search "merged:${today}" --state merged --json number,title,author,mergedAt,url`;
  const output = execSync(cmd, { encoding: 'utf-8', stdio: 'pipe' });
  const parsed = JSON.parse(output) as Array<{
    number: number;
    title: string;
    author: { login: string } | string;
    mergedAt: string;
    url: string;
  }>;
  return parsed.map((pr) => ({
    number: pr.number,
    title: pr.title,
    author: typeof pr.author === 'string' ? pr.author : pr.author?.login ?? '',
    mergedAt: pr.mergedAt,
    url: pr.url,
  }));
}

function getMergedPRsViaGitLog(repoPath: string, today: string): MergedPR[] {
  const cmd = `git log --since="${today}T00:00:00" --grep="Merge pull request" --pretty=format:"%H %s"`;
  let output: string;
  try {
    output = execSync(cmd, { cwd: repoPath, encoding: 'utf-8', stdio: 'pipe' });
  } catch {
    return [];
  }
  const prs: MergedPR[] = [];
  for (const line of output.split('\n').filter(Boolean)) {
    const spaceIdx = line.indexOf(' ');
    const subject = spaceIdx >= 0 ? line.slice(spaceIdx + 1) : line;
    const match = subject.match(/Merge pull request #(\d+)\s+from\s+[^\s]+\s*(.*)/);
    if (match) {
      prs.push({
        number: parseInt(match[1], 10),
        title: match[2] || subject,
        author: '',
        mergedAt: '',
        url: '',
      });
    }
  }
  return prs;
}

function generateChangelog(prs: MergedPR[]): string {
  const lines = prs.map((pr) => `- ${pr.title}`);
  return lines.join('\n');
}

function hasCustomerKeyword(title: string): boolean {
  const keywords = ['customer', 'client', 'user-facing', 'billing', 'pricing', 'subscription'];
  const lower = title.toLowerCase();
  return keywords.some((k) => lower.includes(k));
}

export async function scanGitLog(
  db: Database.Database,
  config: SwarmConfig,
  repo?: string,
  dryRun?: boolean
): Promise<{ prs: MergedPR[]; spawned: number }> {
  const repoPath = getRepoPath(repo, config);
  const today = getTodayDate();

  // Derive owner/name from git remote
  const ownerRepo = getOwnerRepo(repoPath);
  if (!ownerRepo) {
    throw new Error('Failed to determine owner/repo from git remote');
  }

  // Fetch merged PRs
  let prs: MergedPR[];
  if (isCommandAvailable('gh')) {
    try {
      prs = getMergedPRsViaGh(ownerRepo, today);
    } catch (err) {
      prs = getMergedPRsViaGitLog(repoPath, today);
    }
  } else {
    prs = getMergedPRsViaGitLog(repoPath, today);
  }

  if (prs.length === 0) {
    console.log('No PRs merged today.');
    return { prs: [], spawned: 0 };
  }

  const changelog = generateChangelog(prs);

  if (dryRun) {
    console.log(changelog);
    console.log(`Would spawn 1 agent(s)`);
    return { prs, spawned: 0 };
  }

  let spawned = 0;

  try {
    await spawnAgent(
      db,
      config,
      'claude',
      `Update CHANGELOG.md with:\n${changelog}`,
      repoPath
    );
    spawned++;
  } catch (err) {
    const msg = (err as Error).message;
    if (msg.includes('Max concurrent agents')) {
      console.warn(`Warning: ${msg}`);
    } else {
      throw err;
    }
  }

  const customerPRs = prs.filter((pr) => hasCustomerKeyword(pr.title));
  const docsDir = path.join(repoPath, 'docs');
  if (customerPRs.length > 0 && fs.existsSync(docsDir)) {
    const titles = customerPRs.map((pr) => pr.title).join(', ');
    try {
      await spawnAgent(
        db,
        config,
        'claude',
        `Update customer-facing docs for: ${titles}`,
        repoPath
      );
      spawned++;
    } catch (err) {
      const msg = (err as Error).message;
      if (msg.includes('Max concurrent agents')) {
        console.warn(`Warning: ${msg}`);
      } else {
        throw err;
      }
    }
  }

  return { prs, spawned };
}
