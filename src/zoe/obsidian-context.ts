import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import os from 'os';

export function getObsidianVaultPath(): string | null {
  try {
    const output = execSync('obsidian-cli print-default 2>/dev/null', { encoding: 'utf-8' });
    const match = output.match(/Default vault path:\s*(.+)/);
    if (match) return match[1].trim();
  } catch {
    // ignore
  }
  const defaultPath = path.join(os.homedir(), 'Documents/Obsidian/Zoe');
  if (fs.existsSync(defaultPath)) return defaultPath;
  return null;
}

function extractKeywords(task: string): string[] {
  const stopWords = new Set([
    'a', 'an', 'the', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by',
    'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did',
    'will', 'would', 'could', 'should', 'may', 'might', 'can', 'this', 'that', 'these', 'those',
    'i', 'you', 'he', 'she', 'it', 'we', 'they', 'me', 'him', 'her', 'us', 'them',
    'my', 'your', 'his', 'its', 'our', 'their',
  ]);
  return task
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !stopWords.has(w));
}

function scoreNote(content: string, keywords: string[]): number {
  const lower = content.toLowerCase();
  let score = 0;
  for (const kw of keywords) {
    const regex = new RegExp(kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
    const matches = lower.match(regex);
    if (matches) {
      score += matches.length;
    }
  }
  return score;
}

function getSnippet(content: string, maxLength = 400): string {
  const lines = content.split('\n').filter((l) => l.trim().length > 0);
  const snippet = lines.slice(0, 8).join('\n');
  if (snippet.length > maxLength) {
    return snippet.slice(0, maxLength) + '...';
  }
  return snippet;
}

export interface ObsidianTodo {
  task: string;
  file: string;
  line: number;
}

export function parseObsidianTodos(vaultPath: string): ObsidianTodo[] {
  const sinceMs = 7 * 24 * 3600 * 1000; // 7 days
  const now = Date.now();
  const todos: ObsidianTodo[] = [];

  const folders = ['Meeting Notes', 'Ideas', 'Decisions', 'Customers'];
  for (const folder of folders) {
    const folderPath = path.join(vaultPath, folder);
    if (!fs.existsSync(folderPath)) continue;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(folderPath, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const filePath = path.join(folderPath, entry.name);

      try {
        const stat = fs.statSync(filePath);
        if (now - stat.mtimeMs > sinceMs) continue;

        const content = fs.readFileSync(filePath, 'utf-8');
        const lines = content.split('\n');
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          const trimmed = line.trim();
          // Match `- [ ] ...` or `TODO: ...`
          const checkboxMatch = trimmed.match(/^- \[ \]\s*(.+)$/);
          const todoMatch = trimmed.match(/^TODO:\s*(.+)$/i);
          const actionMatch = trimmed.match(/^ACTION ITEM:\s*(.+)$/i);
          const followUpMatch = trimmed.match(/^FOLLOW UP:\s*(.+)$/i);

          const taskText = checkboxMatch?.[1] || todoMatch?.[1] || actionMatch?.[1] || followUpMatch?.[1];
          if (taskText) {
            todos.push({
              task: taskText.trim(),
              file: filePath,
              line: i + 1,
            });
          }
        }
      } catch {
        // ignore unreadable files
      }
    }
  }

  return todos;
}

export function enrichPromptWithObsidian(task: string): string {
  const vaultPath = getObsidianVaultPath();
  if (!vaultPath) {
    return task;
  }

  const sinceMs = 7 * 24 * 3600 * 1000; // 7 days
  const now = Date.now();
  const keywords = extractKeywords(task);

  if (keywords.length === 0) {
    return task;
  }

  const scored: Array<{ path: string; score: number; snippet: string }> = [];

  function walk(dir: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        try {
          const stat = fs.statSync(fullPath);
          if (now - stat.mtimeMs > sinceMs) continue;
          const content = fs.readFileSync(fullPath, 'utf-8');
          const noteScore = scoreNote(content, keywords);
          if (noteScore > 0) {
            scored.push({ path: fullPath, score: noteScore, snippet: getSnippet(content) });
          }
        } catch {
          // ignore unreadable files
        }
      }
    }
  }

  walk(vaultPath);

  if (scored.length === 0) {
    return task;
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, 3);

  const contextBlocks = top.map((s, i) => {
    const rel = path.relative(vaultPath, s.path);
    return `--- Context ${i + 1}: ${rel} ---\n${s.snippet}`;
  });

  return `${task}\n\n[OBSIDIAN CONTEXT]\n${contextBlocks.join('\n\n')}`;
}
