import { execSync } from 'child_process';
import type Database from 'better-sqlite3';
import { getAgentById } from './db';

export async function redirectAgent(
  db: Database.Database,
  id: string,
  message: string,
  enter = false
): Promise<void> {
  const agent = getAgentById(db, id);
  if (!agent) {
    throw new Error(`Agent not found: ${id}`);
  }

  if (agent.status !== 'running') {
    throw new Error(`Agent ${id} is not running (status: ${agent.status})`);
  }

  if (!agent.tmux_session) {
    throw new Error(`Agent ${id} has no tmux session`);
  }

  const keys = JSON.stringify(message);
  const enterFlag = enter ? ' Enter' : '';

  execSync(`tmux send-keys -t ${agent.tmux_session} ${keys}${enterFlag}`, {
    encoding: 'utf-8',
  });
}
