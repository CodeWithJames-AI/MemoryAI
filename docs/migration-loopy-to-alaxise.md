# Migration Guide: Loopy Projects → Alaxise

## Goal
Migrate all projects from `/Users/loopy/Desktop/project_tracking/repos/` to `/Users/alaxise/repo/` **without deleting the loopy versions**. Keep loopy as a backup.

## Prerequisites

The agent running as `alaxise` **cannot read** `loopy`'s home directory without explicit permission. Before starting, the user must do ONE of the following:

### Option A: Grant Read Permissions (Recommended)
Run this in a terminal as `loopy`:
```bash
chmod -R +r /Users/loopy/Desktop/project_tracking/repos/
```

### Option B: Copy as Loopy
Run this in a terminal as `loopy`:
```bash
cp -r /Users/loopy/Desktop/project_tracking/repos/* /tmp/loopy-repos-backup/
chmod -R +r /tmp/loopy-repos-backup/
```
Then update `SOURCE_DIR` below to `/tmp/loopy-repos-backup/`.

### Option C: Push to Remote (Cleanest for Git Repos)
For each git repo under loopy, push to a private remote (GitHub/GitLab), then clone as alaxise.

---

## Migration Steps

### Step 1: Discovery
List all projects in the source directory:
```bash
SOURCE_DIR="/Users/loopy/Desktop/project_tracking/repos"
ls -la "$SOURCE_DIR"
```

For each subdirectory, determine:
- Is it a git repo? (`ls -la <dir>/.git`)
- Is it readable by alaxise? (`cat <dir>/README* 2>/dev/null || echo "NOT_READABLE"`)

### Step 2: Create Destination
```bash
mkdir -p /Users/alaxise/repo
```

### Step 3: Migrate Each Project

For **git repos**:
```bash
# Navigate to the source repo to get the remote URL
cd /Users/loopy/Desktop/project_tracking/repos/PROJECT_NAME
REMOTE_URL=$(git remote get-url origin 2>/dev/null || echo "")

if [ -n "$REMOTE_URL" ]; then
    # Clone from remote (preserves full history + branches)
    git clone "$REMOTE_URL" /Users/alaxise/repo/PROJECT_NAME
else
    # No remote — mirror the local repo
    git clone --mirror "$(pwd)" /Users/alaxise/repo/PROJECT_NAME.git
    # Or just copy with history
    cp -r "$(pwd)" /Users/alaxise/repo/PROJECT_NAME
fi
```

For **non-git directories**:
```bash
cp -r /Users/loopy/Desktop/project_tracking/repos/PROJECT_NAME /Users/alaxise/repo/PROJECT_NAME
```

### Step 4: Verify
For each migrated project:
```bash
cd /Users/alaxise/repo/PROJECT_NAME

# If git repo:
git status
git log --oneline -5
git branch -a

# Check key files exist:
ls -la
```

### Step 5: Report
Print a summary:
```bash
echo "=== Migration Summary ==="
echo "Source: /Users/loopy/Desktop/project_tracking/repos/"
echo "Destination: /Users/alaxise/repo/"
echo ""
echo "Migrated projects:"
ls /Users/alaxise/repo/
echo ""
echo "Loopy backup (untouched):"
ls /Users/loopy/Desktop/project_tracking/repos/
```

---

## Post-Migration

1. **Update Zoe config** if any migrated repos should be tracked by the orchestrator:
   ```bash
   zoe spawn --task "Setup project" --repo /Users/alaxise/repo/PROJECT_NAME
   ```

2. **Delete loopy copies only when confident** — keep them as backup until you've verified everything works under alaxise.

3. **Fix permissions** if you granted read access in Step 1:
   ```bash
   # Run as loopy when migration is complete:
   chmod -R o-r /Users/loopy/Desktop/project_tracking/repos/
   ```

---

## Safety Rules

- **NEVER** delete anything under `/Users/loopy/`.
- **NEVER** use `sudo` or `rm -rf`.
- If a project already exists in `/Users/alaxise/repo/`, **skip it** and warn the user.
- If a project is **not readable**, stop and ask the user to grant permissions rather than fail silently.
