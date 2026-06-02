import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import os from 'os';
import type { Agent, Metric, Heartbeat, AgentStatus } from './types';

const DB_DIR = path.join(os.homedir(), '.openclaw/swarm/config');
const DB_PATH = path.join(DB_DIR, 'zoe.db');

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

let dbInstance: Database.Database | null = null;

export function getDb(): Database.Database {
  if (dbInstance) return dbInstance;
  ensureDir(DB_DIR);
  dbInstance = new Database(DB_PATH);
  dbInstance.pragma('journal_mode = WAL');
  initSchema(dbInstance);
  migrateSchema(dbInstance);
  return dbInstance;
}

export function getMemoryDb(): Database.Database {
  const db = new Database(':memory:');
  initSchema(db);
  return db;
}

function initSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      task TEXT NOT NULL,
      repo TEXT,
      backend TEXT NOT NULL,
      status TEXT,
      tmux_session TEXT UNIQUE,
      worktree_path TEXT UNIQUE,
      branch TEXT,
      pr_number INTEGER,
      spawned_at INTEGER,
      completed_at INTEGER,
      exit_code INTEGER,
      retries INTEGER DEFAULT 0,
      max_retries INTEGER DEFAULT 3,
      auto_respawn INTEGER DEFAULT 1,
      respawned_at INTEGER,
      respawn_count INTEGER DEFAULT 0,
      enriched_task TEXT,
      parent_agent_id TEXT,
      handoff_type TEXT
    );

    CREATE TABLE IF NOT EXISTS metrics (
      agent_id TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      prompt TEXT NOT NULL,
      rewritten_prompt TEXT,
      runtime_seconds INTEGER,
      success INTEGER,
      error TEXT,
      PRIMARY KEY (agent_id, attempt)
    );

    CREATE TABLE IF NOT EXISTS heartbeats (
      scan_type TEXT NOT NULL,
      scanned_at INTEGER NOT NULL,
      issues_found INTEGER DEFAULT 0,
      agents_spawned INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL DEFAULT 'default',
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);
}

function migrateSchema(db: Database.Database): void {
  const columns = db.prepare("PRAGMA table_info(agents)").all() as Array<{ name: string }>;
  const hasColumn = (name: string) => columns.some((c) => c.name === name);

  if (!hasColumn('branch')) {
    db.exec(`ALTER TABLE agents ADD COLUMN branch TEXT`);
  }
  if (!hasColumn('pr_number')) {
    db.exec(`ALTER TABLE agents ADD COLUMN pr_number INTEGER`);
  }
  if (!hasColumn('auto_respawn')) {
    db.exec(`ALTER TABLE agents ADD COLUMN auto_respawn INTEGER DEFAULT 1`);
  }
  if (!hasColumn('respawned_at')) {
    db.exec(`ALTER TABLE agents ADD COLUMN respawned_at INTEGER`);
  }
  if (!hasColumn('respawn_count')) {
    db.exec(`ALTER TABLE agents ADD COLUMN respawn_count INTEGER DEFAULT 0`);
  }
  if (!hasColumn('enriched_task')) {
    db.exec(`ALTER TABLE agents ADD COLUMN enriched_task TEXT`);
  }
  if (!hasColumn('parent_agent_id')) {
    db.exec(`ALTER TABLE agents ADD COLUMN parent_agent_id TEXT`);
  }
  if (!hasColumn('handoff_type')) {
    db.exec(`ALTER TABLE agents ADD COLUMN handoff_type TEXT`);
  }

  // Migrate conversations table: add session_id if missing
  const convColumns = db.prepare("PRAGMA table_info(conversations)").all() as Array<{ name: string }>;
  const convHasColumn = (name: string) => convColumns.some((c) => c.name === name);
  if (!convHasColumn('session_id')) {
    db.exec(`ALTER TABLE conversations ADD COLUMN session_id TEXT NOT NULL DEFAULT 'default'`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_conversations_session ON conversations(session_id, created_at)`);
  }

  // If the old CHECK constraint still exists, recreate the table without it
  const tableSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='agents'").get() as { sql: string } | undefined;
  if (tableSql && tableSql.sql.includes("CHECK(status IN ('creating','running','completed','failed','killed'))")) {
    const migrate = db.transaction(() => {
      db.exec(`
        CREATE TABLE agents_new (
          id TEXT PRIMARY KEY,
          task TEXT NOT NULL,
          repo TEXT,
          backend TEXT NOT NULL,
          status TEXT,
          tmux_session TEXT UNIQUE,
          worktree_path TEXT UNIQUE,
          branch TEXT,
          pr_number INTEGER,
          spawned_at INTEGER,
          completed_at INTEGER,
          exit_code INTEGER,
          retries INTEGER DEFAULT 0,
          max_retries INTEGER DEFAULT 3,
          auto_respawn INTEGER DEFAULT 1,
          respawned_at INTEGER,
          respawn_count INTEGER DEFAULT 0,
          enriched_task TEXT,
          parent_agent_id TEXT,
          handoff_type TEXT
        );
        INSERT INTO agents_new SELECT id, task, repo, backend, status, tmux_session, worktree_path, branch, pr_number, spawned_at, completed_at, exit_code, retries, max_retries, COALESCE(auto_respawn, 1), respawned_at, COALESCE(respawn_count, 0), enriched_task, parent_agent_id, handoff_type FROM agents;
        DROP TABLE agents;
        ALTER TABLE agents_new RENAME TO agents;
      `);
    });
    migrate();
  }
}

// Agents
export function insertAgent(db: Database.Database, agent: Agent): void {
  const stmt = db.prepare(`
    INSERT INTO agents (id, task, repo, backend, status, tmux_session, worktree_path, branch, pr_number, spawned_at, completed_at, exit_code, retries, max_retries, auto_respawn, respawned_at, respawn_count, enriched_task, parent_agent_id, handoff_type)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    agent.id,
    agent.task,
    agent.repo ?? null,
    agent.backend,
    agent.status,
    agent.tmux_session ?? null,
    agent.worktree_path ?? null,
    agent.branch ?? null,
    agent.pr_number ?? null,
    agent.spawned_at ?? null,
    agent.completed_at ?? null,
    agent.exit_code ?? null,
    agent.retries ?? 0,
    agent.max_retries ?? 3,
    agent.auto_respawn ?? 1,
    agent.respawned_at ?? null,
    agent.respawn_count ?? 0,
    agent.enriched_task ?? null,
    agent.parent_agent_id ?? null,
    agent.handoff_type ?? null
  );
}

export function updateAgentStatus(db: Database.Database, id: string, status: AgentStatus, updates?: Partial<Agent>): void {
  const fields: string[] = ['status = ?'];
  const values: (string | number | null)[] = [status];

  if (updates) {
    for (const [key, val] of Object.entries(updates)) {
      fields.push(`${key} = ?`);
      values.push(val ?? null);
    }
  }

  values.push(id);
  const stmt = db.prepare(`UPDATE agents SET ${fields.join(', ')} WHERE id = ?`);
  stmt.run(...values);
}

export function getAgentById(db: Database.Database, id: string): Agent | undefined {
  const stmt = db.prepare('SELECT * FROM agents WHERE id = ?');
  return stmt.get(id) as Agent | undefined;
}

export function getAgentsByStatus(db: Database.Database, status: AgentStatus): Agent[] {
  const stmt = db.prepare('SELECT * FROM agents WHERE status = ?');
  return stmt.all(status) as Agent[];
}

export function getRunningAgents(db: Database.Database): Agent[] {
  const stmt = db.prepare("SELECT * FROM agents WHERE status = 'running'");
  return stmt.all() as Agent[];
}

export function getAllAgents(db: Database.Database): Agent[] {
  const stmt = db.prepare('SELECT * FROM agents ORDER BY spawned_at DESC');
  return stmt.all() as Agent[];
}

export function countRunningAgents(db: Database.Database): number {
  const stmt = db.prepare("SELECT COUNT(*) as count FROM agents WHERE status = 'running'");
  const row = stmt.get() as { count: number };
  return row.count;
}

export function getActiveAgents(db: Database.Database): Agent[] {
  const stmt = db.prepare(
    "SELECT * FROM agents WHERE status IN ('running', 'reviewing', 'pr-open', 'ci-pass')"
  );
  return stmt.all() as Agent[];
}

export function incrementAgentRetries(db: Database.Database, id: string): void {
  const stmt = db.prepare('UPDATE agents SET retries = retries + 1 WHERE id = ?');
  stmt.run(id);
}

// Metrics
export function insertMetric(db: Database.Database, metric: Metric): void {
  const stmt = db.prepare(`
    INSERT INTO metrics (agent_id, attempt, prompt, rewritten_prompt, runtime_seconds, success, error)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    metric.agent_id,
    metric.attempt,
    metric.prompt,
    metric.rewritten_prompt ?? null,
    metric.runtime_seconds ?? null,
    metric.success === null ? null : metric.success ? 1 : 0,
    metric.error ?? null
  );
}

export function getMetricsByAgent(db: Database.Database, agentId: string): Metric[] {
  const stmt = db.prepare('SELECT * FROM metrics WHERE agent_id = ? ORDER BY attempt');
  return stmt.all(agentId) as Metric[];
}

// Heartbeats
export function insertHeartbeat(db: Database.Database, heartbeat: Heartbeat): void {
  const stmt = db.prepare(`
    INSERT INTO heartbeats (scan_type, scanned_at, issues_found, agents_spawned)
    VALUES (?, ?, ?, ?)
  `);
  stmt.run(heartbeat.scan_type, heartbeat.scanned_at, heartbeat.issues_found, heartbeat.agents_spawned);
}

export function getLatestHeartbeats(db: Database.Database): Heartbeat[] {
  const stmt = db.prepare(`
    SELECT scan_type, MAX(scanned_at) as scanned_at, issues_found, agents_spawned
    FROM heartbeats
    GROUP BY scan_type
  `);
  return stmt.all() as Heartbeat[];
}

// Conversations
export function insertConversationMessage(
  db: Database.Database,
  role: string,
  content: string,
  created_at: number,
  sessionId: string = 'default'
): void {
  const stmt = db.prepare(`
    INSERT INTO conversations (session_id, role, content, created_at)
    VALUES (?, ?, ?, ?)
  `);
  stmt.run(sessionId, role, content, created_at);
}

export function getConversationMessages(
  db: Database.Database,
  limit: number = 1000,
  sessionId: string = 'default'
): Array<{ role: string; content: string; created_at: number }> {
  const stmt = db.prepare(`
    SELECT role, content, created_at FROM conversations
    WHERE session_id = ?
    ORDER BY created_at ASC, id ASC
    LIMIT ?
  `);
  return stmt.all(sessionId, limit) as Array<{ role: string; content: string; created_at: number }>;
}

export function clearConversationMessages(db: Database.Database, sessionId?: string): void {
  if (sessionId) {
    const stmt = db.prepare('DELETE FROM conversations WHERE session_id = ?');
    stmt.run(sessionId);
  } else {
    db.exec('DELETE FROM conversations');
  }
}

export function pruneConversationMessages(db: Database.Database, keepCount: number = 500, sessionId?: string): void {
  if (sessionId) {
    const stmt = db.prepare(`
      DELETE FROM conversations
      WHERE session_id = ? AND id NOT IN (
        SELECT id FROM conversations
        WHERE session_id = ?
        ORDER BY created_at DESC, id DESC
        LIMIT ?
      )
    `);
    stmt.run(sessionId, sessionId, keepCount);
  } else {
    const stmt = db.prepare(`
      DELETE FROM conversations
      WHERE id NOT IN (
        SELECT id FROM conversations
        ORDER BY created_at DESC, id DESC
        LIMIT ?
      )
    `);
    stmt.run(keepCount);
  }
}
