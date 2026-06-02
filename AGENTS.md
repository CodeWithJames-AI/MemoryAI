# Agent Roles and Model Routing

## Agent Lifecycle

| Status | Meaning |
|--------|---------|
| `creating` | Git worktree created, tmux session is spawning |
| `running` | Tmux session confirmed alive via polling |
| `completed` | Agent finished successfully |
| `failed` | Agent failed, timed out, or tmux session disappeared |
| `killed` | User or cleanup explicitly killed the agent |

## Backends

| Backend | CLI Invocation | Recommended Use |
|---------|---------------|-----------------|
| `codex` | `codex` | Fast, cost-effective fixes for well-scoped tasks |
| `claude` | `claude -p "<task>"` | Complex reasoning, multi-step changes, Ralph loops |

## Zoe CLI Commands

| Command | Purpose |
|---------|---------|
| `zoe spawn --backend <codex\|claude> --task "..." [--repo path]` | Create a new agent with isolated worktree + tmux session |
| `zoe status` | List all agents with runtime and status |
| `zoe kill --id <agent-id>` | Terminate an agent and clean up resources |
| `zoe cleanup` | Reconcile orphans, mark stale agents failed, enforce max runtime |
| `zoe ralph --task "..." [--repo path]` | Run Ralph Loop V2 with rule-based retry logic |
| `zoe heartbeat --type <sentry\|git\|obsidian>` | Scan external sources and record results |
| `zoe metrics` | Show success/failure rates and average runtime |
| `zoe --daemon [--port N]` | Start HTTP server for remote monitoring and control |

## HTTP Daemon Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/health` | Health check with PID |
| `GET` | `/agents` | List all agents from SQLite |
| `POST` | `/agents/:id/kill` | Trigger kill logic for an agent |

## Configuration

Zoe reads configuration from `~/.openclaw/swarm/config/swarm.conf`:

```ini
MAX_CONCURRENT_AGENTS=3
MAX_RUNTIME_MINUTES=60
MAX_RETRIES=3
ZOE_PORT=3001
SENTRY_AUTO_FIX_REPO=/path/to/repo
```

Environment variables and CLI flags override file values where applicable.

## Metrics Schema

The `metrics` table records every Ralph attempt:

- `agent_id` — Foreign key to the agent
- `attempt` — Attempt number (1-indexed)
- `prompt` — Original task prompt
- `rewritten_prompt` — Prompt after rule-based rewrite (null on first attempt)
- `runtime_seconds` — Wall-clock runtime of the attempt
- `success` — 1 if succeeded, 0 if failed
- `error` — Truncated error output or reason for failure
