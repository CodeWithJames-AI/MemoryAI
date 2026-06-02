import { execSync } from 'child_process';

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function tmuxSessionExists(sessionName: string): boolean {
  try {
    execSync(`tmux has-session -t ${sessionName} 2>/dev/null`);
    return true;
  } catch {
    return false;
  }
}

export function isCommandAvailable(cmd: string): boolean {
  try {
    execSync(`which ${cmd} 2>/dev/null`, { encoding: 'utf-8' });
    return true;
  } catch {
    return false;
  }
}

export function getOwnerRepo(repo?: string): string | null {
  const cwd = repo || process.cwd();
  try {
    const remote = execSync('git remote -v', { cwd, encoding: 'utf-8' });
    const originLine = remote.split('\n').find((line) => line.startsWith('origin'));
    if (!originLine) return null;

    const match = originLine.match(/github\.com[/:]([^/]+)\/([^\s.]+)/);
    if (!match) return null;

    return `${match[1]}/${match[2]}`;
  } catch {
    return null;
  }
}
