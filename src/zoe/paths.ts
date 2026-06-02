import path from 'path';
import os from 'os';

const BASE = path.join(os.homedir(), '.openclaw/swarm');

export const PATHS = {
  configDir: path.join(BASE, 'config'),
  dbPath: path.join(BASE, 'config', 'zoe.db'),
  swarmConf: path.join(BASE, 'config', 'swarm.conf'),
  pidFile: path.join(BASE, 'config', 'zoe.pid'),
  logsDir: path.join(BASE, 'logs'),
  stateDir: path.join(BASE, 'state'),
  notificationsDir: path.join(BASE, 'state', 'notifications'),
  promptsDir: path.join(BASE, 'state', 'prompts'),
  secretsDir: path.join(BASE, '.secrets'),
  cronLockFile: path.join(BASE, 'state', 'zoe-cron.lock'),
} as const;
