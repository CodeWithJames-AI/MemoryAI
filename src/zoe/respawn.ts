import type Database from 'better-sqlite3';
import type { Agent, SwarmConfig } from './types';
import { spawnAgent } from './spawn';
import { selectBackend } from './backends';

const STALE_THRESHOLD_MS = 5 * 60 * 1000; // 5 minutes

export async function respawnAgent(
  db: Database.Database,
  agent: Agent,
  config: SwarmConfig,
  feedback?: string
): Promise<{ respawned: boolean; newAgentId?: string }> {
  if (agent.auto_respawn !== 1) {
    return { respawned: false };
  }

  const now = Date.now();
  const staleThreshold = now - STALE_THRESHOLD_MS;

  const result = db
    .prepare(
      `UPDATE agents
       SET respawned_at = ?, respawn_count = respawn_count + 1
       WHERE id = ? AND status = 'failed'
         AND (respawned_at IS NULL OR respawned_at < ?)
         AND respawn_count < ?`
    )
    .run(now, agent.id, staleThreshold, config.maxRetries);

  if (result.changes === 0) {
    return { respawned: false };
  }

  const backend = config.smartRouting ? selectBackend(agent.backend) : agent.backend;

  const enrichedTask = feedback
    ? `${agent.enriched_task || agent.task}\n\n[Review Feedback: ${feedback}]`
    : agent.enriched_task || agent.task;

  try {
    const newAgent = await spawnAgent(
      db,
      config,
      backend,
      agent.task,
      agent.repo ?? undefined,
      1,
      enrichedTask
    );
    return { respawned: true, newAgentId: newAgent.id };
  } catch {
    return { respawned: false };
  }
}
