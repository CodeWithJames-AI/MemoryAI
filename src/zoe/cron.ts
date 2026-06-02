import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { PATHS } from './paths';

export interface CronEntry {
  schedule: string;
  command: string;
  description: string;
}

export const ZOE_CRON_ENTRIES: CronEntry[] = [
  { schedule: '0 8 * * *', command: 'heartbeat --type sentry', description: 'sentry-scan' },
  { schedule: '0 18 * * *', command: 'scan-git', description: 'git-log-scan' },
  { schedule: '*/30 9-18 * * 1-5', command: 'heartbeat --type obsidian', description: 'obsidian-scan' },
  { schedule: '0 2 * * *', command: 'cleanup', description: 'cleanup' },
  { schedule: '*/10 * * * *', command: 'ralph --task "Process queue"', description: 'ralph-loop' },
  { schedule: '*/10 * * * *', command: 'check', description: 'health-check' },
];

export async function setupCron(binaryPath?: string): Promise<{ added: number; removed: number; entries: string[] }> {
  const resolvedBinaryPath = binaryPath ?? process.argv[1];
  // Assumption: setup-cron must be invoked via the same path that cron should use.

  let lockFd: number | undefined;
  try {
    lockFd = fs.openSync(PATHS.cronLockFile, 'wx');
    fs.writeSync(lockFd, `${process.pid}\n${Date.now()}\n`);
    fs.closeSync(lockFd);
    lockFd = undefined;
  } catch (err) {
    throw new Error(`Cron lockfile exists at ${PATHS.cronLockFile}: ${(err as Error).message}`);
  }

  let currentCrontab = '';
  try {
    currentCrontab = execSync('crontab -l', { encoding: 'utf-8' });
  } catch {
    // crontab -l may fail if empty; treat as empty string
  }

  const lines = currentCrontab.split('\n');
  const zoeLines: string[] = [];
  const otherLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.includes('# zoe-orchestrator') || trimmed.includes('# openclaw-swarm')) {
      zoeLines.push(line);
    } else {
      otherLines.push(line);
    }
  }

  const backupFile = path.join(PATHS.stateDir, `crontab-backup-${Date.now()}`);
  fs.writeFileSync(backupFile, currentCrontab, { encoding: 'utf-8' });

  const newEntries: string[] = [];
  for (const entry of ZOE_CRON_ENTRIES) {
    const logFile = path.join(PATHS.logsDir, `${entry.description}.log`);
    const nvmLoad = `[ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh"`;
    const cronLine = `${entry.schedule} ${nvmLoad}; ${process.execPath} ${resolvedBinaryPath} ${entry.command} >> ${logFile} 2>&1 # zoe-orchestrator`;
    newEntries.push(cronLine);
  }

  const newCrontab = [...otherLines, ...newEntries].join('\n');

  try {
    execSync('crontab -', { input: newCrontab, encoding: 'utf-8' });
  } catch (err) {
    try {
      execSync(`crontab < ${backupFile}`, { encoding: 'utf-8' });
    } catch (restoreErr) {
      throw new Error(`Failed to write crontab and restore failed: ${(restoreErr as Error).message}. Original error: ${(err as Error).message}`);
    }
    throw new Error(`Failed to write crontab; restored from backup. Original error: ${(err as Error).message}`);
  }

  for (const entry of newEntries) {
    console.log(entry);
  }

  try {
    fs.unlinkSync(PATHS.cronLockFile);
  } catch {
    // ignore cleanup errors
  }

  return { added: ZOE_CRON_ENTRIES.length, removed: zoeLines.length, entries: newEntries };
}
