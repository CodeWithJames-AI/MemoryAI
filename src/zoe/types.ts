export type AgentStatus = 'creating' | 'running' | 'completed' | 'failed' | 'killed' | 'reviewing' | 'pr-open' | 'ci-pass' | 'ci-fail' | 'ready-for-merge';
export type Backend = 'codex' | 'claude' | 'gemini';
export type ScanType = 'sentry' | 'git' | 'obsidian';

export interface Agent {
  id: string;
  task: string;
  repo: string | null;
  backend: Backend;
  status: AgentStatus;
  tmux_session: string | null;
  worktree_path: string | null;
  branch: string | null;
  pr_number: number | null;
  spawned_at: number | null;
  completed_at: number | null;
  exit_code: number | null;
  retries: number;
  max_retries: number;
  auto_respawn: number;
  respawned_at: number | null;
  respawn_count: number;
  enriched_task: string | null;
  parent_agent_id?: string | null;
  handoff_type?: 'design-to-impl' | 'review-to-fix' | null;
}

export interface Metric {
  agent_id: string;
  attempt: number;
  prompt: string;
  rewritten_prompt: string | null;
  runtime_seconds: number | null;
  success: boolean | null;
  error: string | null;
}

export interface Heartbeat {
  scan_type: ScanType;
  scanned_at: number;
  issues_found: number;
  agents_spawned: number;
}

export interface ConversationMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  created_at: number;
}

export interface SwarmConfig {
  maxConcurrentAgents: number;
  maxRuntimeMinutes: number;
  maxRetries: number;
  zoePort: number;
  sentryAutoFixRepo?: string;
  notifyOn?: string[];
  minReviews?: number;
  strictMode?: boolean;
  telegramBotToken?: string;
  telegramChatId?: string;
  smartRouting?: boolean;
  codexModel?: string;
  codexReasoningEffort?: string;
  codexBypassApprovals?: boolean;
  claudeModel?: string;
  claudeSkipPermissions?: boolean;
  skipDependencyInstall?: boolean;
  maxHistoryMessages?: number;
}
