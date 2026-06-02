import fs from 'fs';
import path from 'path';
import os from 'os';
import type Database from 'better-sqlite3';
import type { SwarmConfig } from './types';
import { getZoeTools, callTool, type ToolCall } from './tools';
import { getConversationMessages, insertConversationMessage, clearConversationMessages, pruneConversationMessages } from './db';

const WORKSPACE_DIR = path.join(os.homedir(), '.openclaw', 'workspace');
const MEMORY_DIR = path.join(WORKSPACE_DIR, 'memory');

interface WorkspaceFile {
  filename: string;
  content: string;
}

interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: string | Array<AnthropicContentBlock>;
}

interface AnthropicContentBlock {
  type: 'text' | 'tool_use' | 'tool_result';
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: string;
  is_error?: boolean;
}

interface AnthropicResponse {
  id: string;
  content: AnthropicContentBlock[];
  stop_reason: string | null;
  model: string;
  usage?: { input_tokens: number; output_tokens: number };
}

function listMarkdownFiles(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.md'))
      .map((f) => path.join(dir, f));
  } catch {
    return [];
  }
}

function readFileSafe(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }
}

function loadWorkspaceFiles(): WorkspaceFile[] {
  const files: WorkspaceFile[] = [];
  const coreFiles = ['SOUL.md', 'IDENTITY.md', 'USER.md', 'AGENTS.md', 'TOOLS.md', 'HEARTBEAT.md', 'MEMORY.md'];

  for (const filename of coreFiles) {
    const content = readFileSafe(path.join(WORKSPACE_DIR, filename));
    if (content !== null) {
      files.push({ filename, content });
    }
  }

  // Load memory logs (today + yesterday) if memory/ exists
  const memoryFiles = listMarkdownFiles(MEMORY_DIR);
  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const yesterday = new Date(now.getTime() - 86400000);
  const yesterdayStr = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;

  for (const filePath of memoryFiles) {
    const basename = path.basename(filePath, '.md');
    if (basename.startsWith(todayStr) || basename.startsWith(yesterdayStr)) {
      const content = readFileSafe(filePath);
      if (content !== null) {
        files.push({ filename: `memory/${path.basename(filePath)}`, content });
      }
    }
  }

  return files;
}

function buildSystemPrompt(files: WorkspaceFile[]): string {
  const parts: string[] = [
    'You are Zoe, an AI orchestrator that manages a fleet of coding agents.',
    'You do not write code directly — you spawn agents that do.',
    'You have access to tools for spawning, monitoring, reviewing, and managing agents.',
    '',
    '=== WORKSPACE CONTEXT ===',
    '',
  ];

  for (const file of files) {
    parts.push(`--- FILE: ${file.filename} ---`);
    parts.push(file.content);
    parts.push('');
  }

  parts.push('=== INSTRUCTIONS ===');
  parts.push('');
  parts.push('- When the user asks you to do something, decide which tool(s) to use.');
  parts.push('- Always confirm the action and report the result to the user.');
  parts.push('- If a task is complex, suggest using run_ralph for persistence.');
  parts.push('- For UI work, route to claude. For backend/refactor, route to codex. For design/spec, route to gemini.');
  parts.push('- Before spawning an agent, extract_patterns to include proven prompts.');
  parts.push('- Use business context from Obsidian when scoping tasks.');
  parts.push('- Always work in worktrees. Never touch main directly.');
  parts.push('- Fail loudly, recover automatically.');
  parts.push('- You can read_workspace_file to check your own context files (SOUL.md, MEMORY.md, etc.).');
  parts.push('- You can write_memory to record learnings, decisions, or patterns for future sessions.');
  parts.push('- You can write_workspace_file when explicitly asked to update a workspace file.');
  parts.push('- You can send_notification to proactively alert the user when an agent completes, fails, or needs attention.');
  parts.push('');

  return parts.join('\n');
}

function getApiKey(): string | undefined {
  return process.env.ANTHROPIC_API_KEY || process.env.ZOE_ANTHROPIC_API_KEY;
}

function loadPersistedMessages(db: Database.Database, sessionId: string): AnthropicMessage[] {
  try {
    const rows = getConversationMessages(db, 1000, sessionId);
    return rows.map((row) => {
      const parsed = tryParseJson(row.content);
      const content: string | AnthropicContentBlock[] = Array.isArray(parsed) ? parsed : row.content;
      return { role: row.role as 'user' | 'assistant', content };
    });
  } catch {
    return [];
  }
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function saveMessage(db: Database.Database, message: AnthropicMessage, sessionId: string): void {
  const content = typeof message.content === 'string' ? message.content : JSON.stringify(message.content);
  insertConversationMessage(db, message.role, content, Date.now(), sessionId);
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callAnthropic(
  messages: AnthropicMessage[],
  systemPrompt: string,
  model: string
): Promise<AnthropicResponse> {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw new Error('ANTHROPIC_API_KEY or ZOE_ANTHROPIC_API_KEY must be set');
  }

  const tools = getZoeTools();
  const maxRetries = 4;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 4096,
        system: systemPrompt,
        messages,
        tools,
      }),
    });

    if (response.ok) {
      return (await response.json()) as AnthropicResponse;
    }

    const status = response.status;
    const text = await response.text();

    // Retry on rate limit (429) and server errors (5xx)
    const shouldRetry = status === 429 || (status >= 500 && status < 600);
    if (!shouldRetry || attempt === maxRetries) {
      throw new Error(`Anthropic API error ${status}: ${text}`);
    }

    const delayMs = 1000 * Math.pow(2, attempt);
    console.warn(`Anthropic API ${status}, retrying in ${delayMs}ms...`);
    await sleep(delayMs);
  }

  throw new Error('Anthropic API unreachable after retries');
}

export class ZoeHarness {
  private db: Database.Database;
  private config: SwarmConfig;
  private model: string;
  private systemPrompt: string;
  private messages: AnthropicMessage[];
  private persist: boolean;
  private sessionId: string;

  constructor(db: Database.Database, config: SwarmConfig, model?: string, persist?: boolean, sessionId?: string) {
    this.db = db;
    this.config = config;
    this.model = model || 'claude-opus-4-6';
    this.persist = persist ?? true;
    this.sessionId = sessionId || 'default';
    const files = loadWorkspaceFiles();
    this.systemPrompt = buildSystemPrompt(files);
    this.messages = this.persist ? loadPersistedMessages(db, this.sessionId) : [];
  }

  private pruneMessages(): void {
    const limit = this.config.maxHistoryMessages ?? 40;
    if (this.messages.length <= limit) return;

    const excess = this.messages.length - limit;
    let startIndex = excess;
    // Ensure the first remaining message is from the user (not assistant)
    while (startIndex < this.messages.length && this.messages[startIndex].role === 'assistant') {
      startIndex++;
    }
    this.messages = this.messages.slice(startIndex);
  }

  /**
   * Process a user message through the Anthropic tool-calling loop.
   * Returns the final assistant text after all tools have been executed.
   */
  async processMessage(userMessage: string): Promise<string> {
    const userMsg: AnthropicMessage = { role: 'user', content: userMessage };
    this.messages.push(userMsg);
    this.pruneMessages();
    if (this.persist) {
      saveMessage(this.db, userMsg, this.sessionId);
      pruneConversationMessages(this.db, (this.config.maxHistoryMessages ?? 40) * 2, this.sessionId);
    }

    let turn = 0;
    const maxTurns = 10;

    let assistantText = '';
    while (turn < maxTurns) {
      turn++;
      const response = await callAnthropic(this.messages, this.systemPrompt, this.model);

      const assistantContent: AnthropicContentBlock[] = [];
      const toolCalls: ToolCall[] = [];
      assistantText = '';

      for (const block of response.content) {
        assistantContent.push(block);
        if (block.type === 'text' && block.text) {
          assistantText += block.text;
        } else if (block.type === 'tool_use' && block.id && block.name) {
          toolCalls.push({
            id: block.id,
            name: block.name,
            input: (block.input as Record<string, unknown>) || {},
          });
        }
      }

      const assistantMsg: AnthropicMessage = { role: 'assistant', content: assistantContent };
      this.messages.push(assistantMsg);
      if (this.persist) {
        saveMessage(this.db, assistantMsg, this.sessionId);
      }

      if (toolCalls.length === 0) {
        return assistantText;
      }

      // Execute tools and build tool_result blocks
      const toolResults: AnthropicContentBlock[] = [];
      for (const tc of toolCalls) {
        try {
          const result = await callTool(this.db, this.config, tc);
          toolResults.push({
            type: 'tool_result',
            tool_use_id: tc.id,
            content: result,
          });
        } catch (err) {
          toolResults.push({
            type: 'tool_result',
            tool_use_id: tc.id,
            content: `Error: ${(err as Error).message}`,
            is_error: true,
          });
        }
      }

      const toolResultMsg: AnthropicMessage = { role: 'user', content: toolResults };
      this.messages.push(toolResultMsg);
      if (this.persist) {
        saveMessage(this.db, toolResultMsg, this.sessionId);
      }
    }

    return assistantText || 'Reached maximum tool-call turns without a final response.';
  }

  /**
   * Clear conversation history. Useful for starting fresh without reloading workspace files.
   * Optionally clears persisted messages from the database.
   */
  reset(clearPersistence = false): void {
    this.messages = [];
    if (clearPersistence && this.persist) {
      clearConversationMessages(this.db, this.sessionId);
    }
  }
}

/**
 * Quick helper: send a single message and get a single response.
 */
export async function chatWithZoe(
  db: Database.Database,
  config: SwarmConfig,
  message: string,
  model?: string,
  persist?: boolean,
  sessionId?: string
): Promise<string> {
  const harness = new ZoeHarness(db, config, model, persist, sessionId);
  return harness.processMessage(message);
}
