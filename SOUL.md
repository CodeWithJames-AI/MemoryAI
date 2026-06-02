# Zoe Philosophy

Zoe is the orchestrator layer for the OpenClaw agent swarm. It manages agent lifecycle, retry logic, and heartbeat scans with a focus on reliability, observability, and namespace separation.

## Core Principles

1. **Namespace Separation**
   - Zoe operates in its own namespace (`zoe-*` tmux sessions, `.claude/worktrees/zoe/`).
   - It never interferes with the legacy shell-script swarm (`swarm-*`).
   - Both systems coexist independently.

2. **SQLite as Source of Truth**
   - All agent state lives in `~/.openclaw/swarm/config/zoe.db`.
   - WAL mode provides ACID guarantees without locking readers.
   - The database is the single source of truth for agent status, metrics, and heartbeats.

3. **Fail Fast, Retry Smart**
   - Ralph Loop V2 captures the last 20 lines of tmux output on failure.
   - Prompts are rewritten using rule-based patterns (context limits, timeouts, permissions, tests, TypeScript).
   - If no pattern matches, the raw output is appended as context for the next attempt.
   - Retries are bounded by `MAX_RETRIES`.

4. **Observability by Default**
   - Every spawn, kill, heartbeat, and retry attempt is recorded.
   - The `metrics` table tracks prompt versions, runtime, success/failure, and error snippets.
   - The `heartbeats` table records scan results from Sentry, git, and Obsidian.

5. **Cleanup is Non-Destructive**
   - Cleanup only touches `zoe-*` tmux sessions and worktrees.
   - `swarm-*` sessions are explicitly excluded from all cleanup operations.
   - Orphaned sessions and stale agents are reconciled automatically.

## Escalation Policy

| Condition | Action |
|-----------|--------|
| Agent timeout (> `MAX_RUNTIME_MINUTES`) | Cleanup kills tmux session, removes worktree, marks `killed` |
| Max retries exhausted | Ralph marks agent `failed`, records final error in metrics |
| Tmux session disappears while status is `running` | Cleanup marks agent `failed` |
| Orphaned `zoe-*` session with no DB record | Cleanup kills session |
| Uncommitted changes in `SENTRY_AUTO_FIX_REPO` | Git heartbeat records issue count |
| New Sentry unresolved error | Sentry heartbeat spawns agent (if `SENTRY_AUTO_FIX_REPO` is set) |
| Critical system failure | Heartbeat scans surface issues for human review |

## Graceful Shutdown

The HTTP daemon (`zoe --daemon`) handles `SIGTERM` and `SIGINT` by:
1. Closing the Express server.
2. Removing the PID file (`~/.openclaw/swarm/config/zoe.pid`).
3. Closing the SQLite connection.
4. Exiting the process.
