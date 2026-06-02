import fs from 'fs';
import path from 'path';
import os from 'os';

const WORKSPACE_DIR = path.join(os.homedir(), '.openclaw', 'workspace');

function readFileSafe(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }
}

function writeFileSafe(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(filePath, content, 'utf-8');
}

function appendFileSafe(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.appendFileSync(filePath, content, 'utf-8');
}

/**
 * Read a workspace file by name (e.g. 'SOUL.md', 'MEMORY.md').
 */
export function readWorkspaceFile(filename: string): string {
  const filePath = path.join(WORKSPACE_DIR, filename);
  const content = readFileSafe(filePath);
  if (content === null) {
    throw new Error(`Workspace file not found: ${filename}`);
  }
  return content;
}

/**
 * List available workspace markdown files.
 */
export function listWorkspaceFiles(): string[] {
  try {
    return fs
      .readdirSync(WORKSPACE_DIR)
      .filter((f) => f.endsWith('.md'))
      .sort();
  } catch {
    return [];
  }
}

/**
 * Append a memory entry to MEMORY.md with an ISO timestamp.
 */
export function writeMemory(entry: string): string {
  const memoryPath = path.join(WORKSPACE_DIR, 'MEMORY.md');
  const now = new Date().toISOString();
  const block = `\n## ${now}\n${entry}\n`;
  appendFileSafe(memoryPath, block);
  return `Appended memory entry at ${now}.`;
}

/**
 * Write or overwrite a workspace file entirely.
 * Use with caution — prefer writeMemory for MEMORY.md.
 */
export function writeWorkspaceFile(filename: string, content: string): string {
  const filePath = path.join(WORKSPACE_DIR, filename);
  writeFileSafe(filePath, content);
  return `Wrote ${filename} (${content.length} chars).`;
}
