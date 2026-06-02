import type Database from 'better-sqlite3';
import type { AgentStatus } from './types';

const VALID_TRANSITIONS: Record<AgentStatus, AgentStatus[]> = {
  creating: ['running', 'failed', 'killed'],
  running: ['completed', 'failed', 'killed', 'reviewing'],
  reviewing: ['pr-open', 'failed', 'killed'],
  'pr-open': ['ci-pass', 'ci-fail', 'failed', 'killed'],
  'ci-pass': ['ready-for-merge', 'failed', 'killed'],
  'ci-fail': ['failed', 'killed'],
  'ready-for-merge': ['completed', 'failed', 'killed'],
  completed: [],
  failed: ['creating', 'killed'],
  killed: [],
};

export function isValidTransition(from: AgentStatus, to: AgentStatus): boolean {
  if (from === to) return true;
  return VALID_TRANSITIONS[from]?.includes(to) ?? false;
}

export function transitionAgentStatus(
  db: Database.Database,
  id: string,
  fromStatus: AgentStatus,
  toStatus: AgentStatus,
  updates?: Record<string, string | number | null>
): boolean {
  if (!isValidTransition(fromStatus, toStatus)) {
    return false;
  }

  const fields: string[] = ['status = ?'];
  const values: (string | number | null)[] = [toStatus];

  if (updates) {
    for (const [key, val] of Object.entries(updates)) {
      fields.push(`${key} = ?`);
      values.push(val ?? null);
    }
  }

  values.push(id, fromStatus);
  const stmt = db.prepare(`UPDATE agents SET ${fields.join(', ')} WHERE id = ? AND status = ?`);
  const info = stmt.run(...values);
  return info.changes > 0;
}
