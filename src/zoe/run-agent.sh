#!/usr/bin/env bash
set -euo pipefail

# Zoe Agent Runner Wrapper
# Arguments: TASK_ID BACKEND TASK_DESCRIPTION [REPO_PATH]

TASK_ID="${1:-}"
BACKEND="${2:-}"
TASK_DESCRIPTION="${3:-}"
REPO_PATH="${4:-$(pwd)}"
BACKEND_CMD="${6:-}"

if [[ -z "$TASK_ID" || -z "$BACKEND" || -z "$TASK_DESCRIPTION" ]]; then
  echo "Usage: $0 TASK_ID BACKEND TASK_DESCRIPTION [REPO_PATH]"
  exit 1
fi

# Paths
LOG_DIR="${HOME}/.openclaw/swarm/logs/agents"
LOG_FILE="${LOG_DIR}/${TASK_ID}.log"
DB_PATH="${HOME}/.openclaw/swarm/config/zoe.db"

mkdir -p "$LOG_DIR"

# Export PATH for homebrew and local bins
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"

# Resolve backend command
WORKTREE_PATH="${REPO_PATH}/.claude/worktrees/zoe/${TASK_ID}"
ESCAPED_TASK=$(printf '%s\n' "$TASK_DESCRIPTION" | sed 's/"/\\"/g')

AGENT_CMD=""
if [[ -n "$BACKEND_CMD" ]]; then
  AGENT_CMD="$BACKEND_CMD"
else
  case "$BACKEND" in
    claude)
      AGENT_CMD="claude -p \"${TASK_DESCRIPTION}\""
      ;;
    codex)
      AGENT_CMD="codex -p \"${TASK_DESCRIPTION}\""
      ;;
    gemini)
      # Resolve gemini-wrapper.js relative to this script
      SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
      GEMINI_WRAPPER="${SCRIPT_DIR}/gemini-wrapper.js"
      if [[ ! -f "$GEMINI_WRAPPER" ]]; then
        GEMINI_WRAPPER="${SCRIPT_DIR}/gemini-wrapper.ts"
      fi
      AGENT_CMD="node \"${GEMINI_WRAPPER}\" \"${TASK_DESCRIPTION}\""
      ;;
    *)
      echo "Unknown backend: $BACKEND" | tee -a "$LOG_FILE"
      exit 1
      ;;
  esac
fi

# Helper: update agent status in SQLite
update_status() {
  local id="$1"
  local status="$2"
  local updates="${3:-}"

  if [[ -f "$DB_PATH" ]]; then
    if [[ -n "$updates" ]]; then
      sqlite3 "$DB_PATH" "UPDATE agents SET status = '${status}', ${updates} WHERE id = '${id}';" 2>/dev/null || true
    else
      sqlite3 "$DB_PATH" "UPDATE agents SET status = '${status}' WHERE id = '${id}';" 2>/dev/null || true
    fi
  fi
}

# Helper: log with timestamp
log() {
  local msg="$1"
  local ts
  ts=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
  echo "[${ts}] ${msg}" | tee -a "$LOG_FILE"
}

# Helper: write success pattern file
write_success_pattern() {
  local id="$1"
  local backend="$2"
  local task="$3"

  local prompts_dir="${HOME}/.openclaw/swarm/state/prompts"
  mkdir -p "$prompts_dir"

  local tag="general"
  local lower_task
  lower_task=$(echo "$task" | tr '[:upper:]' '[:lower:]')
  case "$lower_task" in
    *design*|*spec*|*html*|*visual*|*layout*) tag="design" ;;
    *ui*|*frontend*|*css*|*button*|*modal*|*page*) tag="frontend" ;;
    *backend*|*api*|*bug*|*fix*|*refactor*|*database*) tag="backend" ;;
    *billing*|*auth*|*authentication*) tag="auth" ;;
  esac

  local timestamp elapsed spawned_at
  timestamp=$(date +%s)
  elapsed=0
  if [[ -f "$DB_PATH" ]]; then
    spawned_at=$(sqlite3 "$DB_PATH" "SELECT spawned_at FROM agents WHERE id = '${id}';" 2>/dev/null || true)
    if [[ -n "$spawned_at" && "$spawned_at" =~ ^[0-9]+$ ]]; then
      local now_ms
      now_ms=$(date +%s)000
      elapsed=$(( (now_ms - spawned_at) / 1000 ))
    fi
  fi

  local filename="${prompts_dir}/success-${timestamp}-${tag}.md"
  cat > "$filename" <<EOF
## Task
${task}

## Agent Backend
${backend}

## Elapsed Time
${elapsed} seconds

## Prompt That Worked
${task}

## Pattern Tags
${tag}
EOF

  # Retention: keep only 100 most recent files
  local files_to_delete
  files_to_delete=$(ls -t "${prompts_dir}"/success-*.md 2>/dev/null | tail -n +101 || true)
  if [[ -n "$files_to_delete" ]]; then
    echo "$files_to_delete" | while read -r f; do
      rm -f "$f"
    done
  fi

  log "Wrote success pattern to ${filename}"
}

log "Starting agent ${TASK_ID} with backend ${BACKEND}"
log "Worktree: ${WORKTREE_PATH}"

# Run the agent command, tee output to log
{
  echo "=== Agent Output ==="
  cd "$WORKTREE_PATH"
  eval "$AGENT_CMD"
} 2>&1 | tee -a "$LOG_FILE"

AGENT_EXIT_CODE=${PIPESTATUS[0]}
log "Agent exited with code ${AGENT_EXIT_CODE}"

# Post-completion workflow
if [[ $AGENT_EXIT_CODE -ne 0 ]]; then
  log "Agent failed with exit code ${AGENT_EXIT_CODE}"
  update_status "$TASK_ID" "failed" "completed_at = $(date +%s)000, exit_code = ${AGENT_EXIT_CODE}"
  exit "$AGENT_EXIT_CODE"
fi

# Check for uncommitted changes
if [[ ! -d "$WORKTREE_PATH/.git" ]]; then
  log "No git repo found in worktree, skipping git workflow"
  update_status "$TASK_ID" "completed" "completed_at = $(date +%s)000, exit_code = 0"
  write_success_pattern "$TASK_ID" "$BACKEND" "$TASK_DESCRIPTION"
  exit 0
fi

CHANGES=$(cd "$WORKTREE_PATH" && git status --short || true)
if [[ -z "$CHANGES" ]]; then
  log "No uncommitted changes"
  update_status "$TASK_ID" "completed" "completed_at = $(date +%s)000, exit_code = 0"
  write_success_pattern "$TASK_ID" "$BACKEND" "$TASK_DESCRIPTION"
  exit 0
fi

log "Uncommitted changes detected, committing..."

# Commit changes
if ! (cd "$WORKTREE_PATH" && git add -A && git commit -m "zoe: ${TASK_DESCRIPTION}" 2>&1 | tee -a "$LOG_FILE"); then
  log "Git commit failed"
  update_status "$TASK_ID" "failed" "completed_at = $(date +%s)000, exit_code = 1"
  exit 1
fi

# Push to origin
BRANCH=$(cd "$WORKTREE_PATH" && git branch --show-current || true)
if [[ -z "$BRANCH" ]]; then
  log "Could not determine current branch"
  update_status "$TASK_ID" "failed" "completed_at = $(date +%s)000, exit_code = 1"
  exit 1
fi

if ! (cd "$WORKTREE_PATH" && git push origin "$BRANCH" 2>&1 | tee -a "$LOG_FILE"); then
  log "Git push failed"
  update_status "$TASK_ID" "failed" "completed_at = $(date +%s)000, exit_code = 1"
  exit 1
fi

log "Pushed branch ${BRANCH} to origin"

# Open PR via gh CLI
PR_URL=""
if command -v gh >/dev/null 2>&1; then
  log "Creating PR via gh..."
  if ! PR_URL=$(cd "$WORKTREE_PATH" && gh pr create --fill 2>&1 | tee -a "$LOG_FILE"); then
    # --fill may fail if no commits or body issues; try with explicit title/body
    log "gh pr create --fill failed, trying with explicit title/body..."
    PR_URL=$(cd "$WORKTREE_PATH" && gh pr create --title "zoe: ${TASK_DESCRIPTION}" --body "Automated PR created by Zoe agent ${TASK_ID}." 2>&1 | tee -a "$LOG_FILE") || true
  fi

  if [[ -n "$PR_URL" && "$PR_URL" == https://github.com/* ]]; then
    log "PR created: ${PR_URL}"
  else
    log "PR creation may have failed or returned unexpected output"
  fi
else
  log "gh CLI not available, skipping PR creation"
fi

# Update agent status to pr-open (or completed if no PR)
if [[ -n "$PR_URL" && "$PR_URL" == https://github.com/* ]]; then
  update_status "$TASK_ID" "pr-open" "completed_at = $(date +%s)000, exit_code = 0"
else
  update_status "$TASK_ID" "completed" "completed_at = $(date +%s)000, exit_code = 0"
  write_success_pattern "$TASK_ID" "$BACKEND" "$TASK_DESCRIPTION"
fi

log "Agent ${TASK_ID} finished successfully"
exit 0
