import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Agent, SwarmConfig } from './types';

const KEYWORDS = ['billing', 'auth', 'authentication', 'frontend', 'backend', 'general'];

const TAG_PRIORITY: string[][] = [
  ['design', 'spec', 'html', 'visual', 'layout'],
  ['ui', 'frontend', 'css', 'button', 'modal', 'page'],
  ['backend', 'api', 'bug', 'fix', 'refactor', 'database'],
  ['billing', 'auth', 'authentication'],
];
const TAG_NAMES = ['design', 'frontend', 'backend', 'auth'];

function extractTag(task: string): string {
  const lower = task.toLowerCase();
  for (let i = 0; i < TAG_PRIORITY.length; i++) {
    for (const kw of TAG_PRIORITY[i]) {
      if (lower.includes(kw)) return TAG_NAMES[i];
    }
  }
  return 'general';
}

function enforceRetention(dir: string, maxFiles: number): void {
  try {
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.md') && f.startsWith('success-'))
      .map((f) => {
        const fullPath = path.join(dir, f);
        const stat = fs.statSync(fullPath);
        return { filename: f, fullPath, mtime: stat.mtime.getTime() };
      })
      .sort((a, b) => b.mtime - a.mtime);

    if (files.length > maxFiles) {
      for (const file of files.slice(maxFiles)) {
        fs.unlinkSync(file.fullPath);
      }
    }
  } catch {
    // best-effort retention
  }
}

export function writeSuccessPattern(agent: Agent, _config?: SwarmConfig): string {
  const promptsDir = path.join(os.homedir(), '.openclaw/swarm/state/prompts');
  fs.mkdirSync(promptsDir, { recursive: true });

  const tag = extractTag(agent.task);
  const timestamp = Math.floor(Date.now() / 1000);
  const elapsedSeconds =
    agent.spawned_at && agent.completed_at
      ? Math.floor((agent.completed_at - agent.spawned_at) / 1000)
      : 0;

  const content = `## Task
${agent.task}

## Agent Backend
${agent.backend}

## Elapsed Time
${elapsedSeconds} seconds

## Prompt That Worked
${agent.enriched_task || agent.task}

## Pattern Tags
${tag}
`;

  const filename = path.join(promptsDir, `success-${timestamp}-${tag}.md`);
  fs.writeFileSync(filename, content, 'utf-8');

  enforceRetention(promptsDir, 100);

  return filename;
}

interface PatternFile {
  filename: string;
  tag: string | null;
  timestamp: number;
  content: string;
}

function extractKeywords(task: string): string[] {
  const lower = task.toLowerCase();
  return KEYWORDS.filter((k) => lower.includes(k));
}

function parseFilenameTag(filename: string): string | null {
  const match = filename.match(/^success-([a-zA-Z0-9_-]+)-(\d+)\.md$/);
  if (match) {
    return match[1].toLowerCase();
  }
  const matchNoTs = filename.match(/^success-([a-zA-Z0-9_-]+)\.md$/);
  if (matchNoTs) {
    return matchNoTs[1].toLowerCase();
  }
  return null;
}

function parseFilenameTimestamp(filename: string): number | null {
  const match = filename.match(/^success-[a-zA-Z0-9_-]+-(\d+)\.md$/);
  if (match) {
    return parseInt(match[1], 10);
  }
  return null;
}

function parseContentTags(content: string): string[] {
  const tags: string[] = [];
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.toLowerCase().startsWith('pattern tags:')) {
      const after = trimmed.slice('pattern tags:'.length).trim();
      const parts = after.split(',').map((p) => p.trim().toLowerCase()).filter((p) => p.length > 0);
      tags.push(...parts);
    }
  }
  return tags;
}

function parseHeader(content: string, header: string): string {
  const lines = content.split('\n');
  let found = false;
  const result: string[] = [];
  for (const line of lines) {
    if (line.trim().toLowerCase() === header.toLowerCase()) {
      found = true;
      continue;
    }
    if (found) {
      if (line.startsWith('## ')) break;
      result.push(line);
    }
  }
  return result.join('\n').trim();
}

function matches(file: PatternFile, keywords: string[]): boolean {
  const allTags: string[] = [];
  if (file.tag) allTags.push(file.tag);
  allTags.push(...parseContentTags(file.content));
  return keywords.some((k) => allTags.includes(k));
}

function formatPattern(file: PatternFile): string {
  const task = parseHeader(file.content, '## Task');
  const backend = parseHeader(file.content, '## Agent Backend');
  const prompt = parseHeader(file.content, '## Prompt That Worked');
  const date = new Date(file.timestamp * 1000).toISOString();
  return `## Pattern: ${task}\n- **Agent**: ${backend}\n- **Time**: ${date}\n- **Prompt**: ${prompt}\n`;
}

export function extractPatterns(task: string, count: number): string {
  const keywords = extractKeywords(task);
  if (keywords.length === 0) {
    return '';
  }

  const promptsDir = path.join(os.homedir(), '.openclaw/swarm/state/prompts');

  let files: string[];
  try {
    files = fs.readdirSync(promptsDir);
  } catch {
    return '';
  }

  const mdFiles = files.filter((f) => f.endsWith('.md') && f.startsWith('success-'));

  const patterns: PatternFile[] = [];
  for (const filename of mdFiles) {
    const filePath = path.join(promptsDir, filename);
    let content: string;
    try {
      content = fs.readFileSync(filePath, 'utf-8');
    } catch {
      continue;
    }

    let timestamp = parseFilenameTimestamp(filename);
    if (timestamp === null) {
      try {
        const stat = fs.statSync(filePath);
        timestamp = Math.floor(stat.mtime.getTime() / 1000);
      } catch {
        continue;
      }
    }

    const fileData: PatternFile = {
      filename,
      tag: parseFilenameTag(filename),
      timestamp,
      content,
    };

    if (matches(fileData, keywords)) {
      patterns.push(fileData);
    }
  }

  patterns.sort((a, b) => b.timestamp - a.timestamp);

  const cap = Math.min(count, 5);
  const selected = patterns.slice(0, cap);

  if (selected.length === 0) {
    return '';
  }

  return selected.map(formatPattern).join('\n');
}
