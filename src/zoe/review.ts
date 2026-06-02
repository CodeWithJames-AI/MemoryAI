import { execSync } from 'child_process';
import { isCommandAvailable, getOwnerRepo } from './exec';
import type { SwarmConfig } from './types';
import type Database from 'better-sqlite3';

export interface ReviewResult {
  reviewer: 'codex' | 'claude' | 'gemini';
  posted: boolean;
  skipped: boolean;
  reason?: string;
}

function postComment(prNumber: number, ownerRepo: string, body: string): void {
  execSync(
    `gh pr review ${prNumber} --repo ${ownerRepo} --comment --body "${body.replace(/"/g, '\\"')}"`,
    { encoding: 'utf-8' }
  );
}

export async function reviewPR(
  _db: Database.Database,
  _config: SwarmConfig,
  prNumber: number,
  repo?: string
): Promise<ReviewResult[]> {
  const ownerRepo = getOwnerRepo(repo);
  if (!ownerRepo) {
    console.error('Could not derive owner/repo from git remote');
    return [{ reviewer: 'codex', posted: false, skipped: true, reason: 'Could not derive owner/repo' }];
  }

  if (!isCommandAvailable('gh')) {
    console.warn('gh CLI not available, skipping PR reviews');
    return [
      { reviewer: 'codex', posted: false, skipped: true, reason: 'gh CLI not available' },
      { reviewer: 'claude', posted: false, skipped: true, reason: 'gh CLI not available' },
      { reviewer: 'gemini', posted: false, skipped: true, reason: 'gh CLI not available' },
    ];
  }

  let diff: string;
  try {
    diff = execSync(`gh pr diff ${prNumber} --repo ${ownerRepo}`, { encoding: 'utf-8' });
  } catch (err) {
    console.warn(`Failed to fetch PR diff: ${err instanceof Error ? err.message : String(err)}`);
    return [
      { reviewer: 'codex', posted: false, skipped: true, reason: 'Failed to fetch PR diff' },
      { reviewer: 'claude', posted: false, skipped: true, reason: 'Failed to fetch PR diff' },
      { reviewer: 'gemini', posted: false, skipped: true, reason: 'Failed to fetch PR diff' },
    ];
  }

  const results: ReviewResult[] = [];

  // Codex review
  if (isCommandAvailable('codex')) {
    try {
      const cwd = repo || process.cwd();
      const output = execSync('codex review --base main', { cwd, encoding: 'utf-8' });
      const body = `## Codex Review\n\n${output}\n\n---\n*Reviewed by Codex CLI via Zoe*`;
      postComment(prNumber, ownerRepo, body);
      results.push({ reviewer: 'codex', posted: true, skipped: false });
    } catch (err) {
      console.warn(`Codex review failed: ${err instanceof Error ? err.message : String(err)}`);
      results.push({ reviewer: 'codex', posted: false, skipped: true, reason: 'Codex review failed' });
    }
  } else {
    console.warn('Codex CLI not available, skipping Codex review');
    results.push({ reviewer: 'codex', posted: false, skipped: true, reason: 'Codex CLI not available' });
  }

  // Claude review
  if (process.env.ANTHROPIC_API_KEY) {
    try {
      const truncatedDiff = diff.slice(0, 80000);
      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': process.env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: 'claude-3-5-sonnet-20241022',
          max_tokens: 4096,
          messages: [
            {
              role: 'user',
              content: 'Review this PR diff and provide structured feedback:\n\n' + truncatedDiff,
            },
          ],
        }),
      });

      if (!response.ok) {
        throw new Error(`Claude API returned ${response.status}`);
      }

      const data = (await response.json()) as { content: Array<{ text: string }> };
      const content = data.content[0]?.text ?? '';
      const body = `## Claude Review\n\n${content}\n\n---\n*Reviewed by Claude API via Zoe*`;
      postComment(prNumber, ownerRepo, body);
      results.push({ reviewer: 'claude', posted: true, skipped: false });
    } catch (err) {
      console.warn(`Claude review failed: ${err instanceof Error ? err.message : String(err)}`);
      results.push({ reviewer: 'claude', posted: false, skipped: true, reason: 'Claude review failed' });
    }
  } else {
    console.warn('ANTHROPIC_API_KEY not set, skipping Claude review');
    results.push({ reviewer: 'claude', posted: false, skipped: true, reason: 'ANTHROPIC_API_KEY not set' });
  }

  // Gemini review
  if (process.env.GEMINI_API_KEY) {
    try {
      const truncatedDiff = diff.slice(0, 80000);
      const apiKey = process.env.GEMINI_API_KEY;
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [{ text: 'Review this PR diff and provide structured feedback:\n\n' + truncatedDiff }],
              },
            ],
          }),
        }
      );

      if (!response.ok) {
        throw new Error(`Gemini API returned ${response.status}`);
      }

      const data = (await response.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const content = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      const body = `## Gemini Review\n\n${content}\n\n---\n*Reviewed by Gemini API via Zoe*`;
      postComment(prNumber, ownerRepo, body);
      results.push({ reviewer: 'gemini', posted: true, skipped: false });
    } catch (err) {
      console.warn(`Gemini review failed: ${err instanceof Error ? err.message : String(err)}`);
      results.push({ reviewer: 'gemini', posted: false, skipped: true, reason: 'Gemini review failed' });
    }
  } else {
    console.warn('GEMINI_API_KEY not set, skipping Gemini review');
    results.push({ reviewer: 'gemini', posted: false, skipped: true, reason: 'GEMINI_API_KEY not set' });
  }

  const summary = results
    .map((r) => {
      const status = r.posted ? 'posted' : `skipped (${r.reason})`;
      return `${r.reviewer.charAt(0).toUpperCase() + r.reviewer.slice(1)} ${status}`;
    })
    .join(', ');
  console.log(`Reviews: ${summary}`);

  return results;
}
