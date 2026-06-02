import type Database from 'better-sqlite3';
import type { Agent, SwarmConfig, Backend } from './types';
import { spawnAgent } from './spawn';
import { getAgentById } from './db';

function isAutonomousSpawnEnabled(): boolean {
  return process.env.ZOE_AUTONOMOUS_SPAWN === 'true';
}

function isDesignTask(task: string): boolean {
  const lower = task.toLowerCase();
  const designKeywords = ['design', 'ui', 'frontend', 'visual', 'layout', 'spec', 'html', 'css', 'mockup', 'wireframe'];
  return designKeywords.some((kw) => lower.includes(kw));
}

function selectHandoffBackend(parentBackend: Backend): Backend {
  // Swap to a different backend for implementation
  if (parentBackend === 'gemini') return 'claude';
  if (parentBackend === 'claude') return 'codex';
  return 'claude';
}

function computeParentChainDepth(db: Database.Database, agentId: string): number {
  let depth = 0;
  let currentId: string | null = agentId;
  while (currentId) {
    const agent = getAgentById(db, currentId);
    if (!agent || !agent.parent_agent_id) break;
    depth++;
    currentId = agent.parent_agent_id;
  }
  return depth;
}

export async function spawnHandoffAgent(
  db: Database.Database,
  config: SwarmConfig,
  parentAgent: Agent,
  handoffType: 'design-to-impl' | 'review-to-fix'
): Promise<{ spawned: boolean; newAgentId?: string }> {
  if (!isAutonomousSpawnEnabled()) {
    console.log('Autonomous spawn disabled, skipping handoff');
    return { spawned: false };
  }

  if (handoffType === 'design-to-impl' && !isDesignTask(parentAgent.task)) {
    return { spawned: false };
  }

  const parentDepth = computeParentChainDepth(db, parentAgent.id);
  if (parentDepth >= 1) {
    console.log('Handoff depth limit reached');
    return { spawned: false };
  }

  const backend = selectHandoffBackend(parentAgent.backend);
  const task = `[Handoff: implement design from ${parentAgent.id}] ${parentAgent.task}`;
  const enrichedTask = parentAgent.enriched_task
    ? `[Handoff: implement design from ${parentAgent.id}] ${parentAgent.enriched_task}`
    : task;

  try {
    const newAgent = await spawnAgent(
      db,
      config,
      backend,
      task,
      parentAgent.repo ?? undefined,
      1,
      enrichedTask
    );

    // Update the new agent record with handoff metadata
    db.prepare(
      `UPDATE agents SET parent_agent_id = ?, handoff_type = ? WHERE id = ?`
    ).run(parentAgent.id, handoffType, newAgent.id);

    console.log(`Handoff agent ${newAgent.id} spawned from ${parentAgent.id} (${handoffType})`);
    return { spawned: true, newAgentId: newAgent.id };
  } catch (err) {
    console.error(`Failed to spawn handoff agent from ${parentAgent.id}:`, (err as Error).message);
    return { spawned: false };
  }
}
