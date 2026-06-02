import fs from 'fs';
import path from 'path';
import os from 'os';
import type { SwarmConfig } from './types';

const SWARM_CONF = path.join(os.homedir(), '.openclaw/swarm/config/swarm.conf');
const TELEGRAM_SECRET = path.join(os.homedir(), '.openclaw/swarm/.secrets/telegram-bot-token');

const DEFAULT_NOTIFY_ON = [
  'task-spawned',
  'task-completed',
  'task-failed',
  'pr-created',
  'ci-passed',
  'ci-failed',
  'reviews-complete',
  'ready-for-merge',
];

function parseBool(val: string): boolean {
  const v = val.trim().toLowerCase();
  return v === 'true' || v === '1' || v === 'yes';
}

function snakeCase(camel: string): string {
  return camel.replace(/([A-Z])/g, '_$1').toUpperCase();
}

function formatValue(val: unknown): string {
  if (val === undefined) return '';
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (Array.isArray(val)) return val.join(',');
  return String(val);
}

export function writeSwarmConfig(updates: Partial<SwarmConfig>): void {
  const dir = path.dirname(SWARM_CONF);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  let lines: string[] = [];
  if (fs.existsSync(SWARM_CONF)) {
    lines = fs.readFileSync(SWARM_CONF, 'utf-8').split('\n');
  }

  const remaining = new Map(Object.entries(updates));

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    for (const [camelKey, val] of remaining) {
      const keyPattern = new RegExp(`^${snakeCase(camelKey)}\\s*=`);
      if (keyPattern.test(trimmed)) {
        lines[i] = `${snakeCase(camelKey)}=${formatValue(val)}`;
        remaining.delete(camelKey);
        break;
      }
    }
  }

  for (const [camelKey, val] of remaining) {
    lines.push(`${snakeCase(camelKey)}=${formatValue(val)}`);
  }

  const content = lines.join('\n');
  const tmpPath = `${SWARM_CONF}.tmp`;
  fs.writeFileSync(tmpPath, content, { encoding: 'utf-8' });
  fs.renameSync(tmpPath, SWARM_CONF);
}

export function readSwarmConfig(): SwarmConfig {
  const defaults: SwarmConfig = {
    maxConcurrentAgents: 3,
    maxRuntimeMinutes: 60,
    maxRetries: 3,
    zoePort: 3001,
    notifyOn: DEFAULT_NOTIFY_ON,
    minReviews: 1,
    strictMode: false,
    smartRouting: false,
  };

  if (!fs.existsSync(SWARM_CONF)) {
    if (fs.existsSync(TELEGRAM_SECRET)) {
      defaults.telegramBotToken = fs.readFileSync(TELEGRAM_SECRET, 'utf-8').trim();
    }
    return defaults;
  }

  const content = fs.readFileSync(SWARM_CONF, 'utf-8');
  const lines = content.split('\n');

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [key, ...rest] = trimmed.split('=');
    if (!key) continue;
    const value = rest.join('=').trim();
    if (!value) continue;

    switch (key.trim()) {
      case 'MAX_CONCURRENT_AGENTS':
        defaults.maxConcurrentAgents = parseInt(value, 10) || defaults.maxConcurrentAgents;
        break;
      case 'MAX_RUNTIME_MINUTES':
        defaults.maxRuntimeMinutes = parseInt(value, 10) || defaults.maxRuntimeMinutes;
        break;
      case 'MAX_RETRIES':
        defaults.maxRetries = parseInt(value, 10) || defaults.maxRetries;
        break;
      case 'ZOE_PORT':
        defaults.zoePort = parseInt(value, 10) || defaults.zoePort;
        break;
      case 'SENTRY_AUTO_FIX_REPO':
        defaults.sentryAutoFixRepo = value;
        break;
      case 'NOTIFY_ON':
        defaults.notifyOn = value.split(',').map((s) => s.trim()).filter(Boolean);
        break;
      case 'MIN_REVIEWS':
        defaults.minReviews = parseInt(value, 10) || defaults.minReviews;
        break;
      case 'SMART_ROUTING':
        defaults.smartRouting = parseBool(value);
        break;
      case 'SWARM_STRICT_MODE':
        defaults.strictMode = parseBool(value);
        break;
      case 'TELEGRAM_BOT_TOKEN':
        defaults.telegramBotToken = value;
        break;
      case 'TELEGRAM_CHAT_ID':
        defaults.telegramChatId = value;
        break;
      case 'CODEX_MODEL':
        defaults.codexModel = value;
        break;
      case 'CODEX_REASONING_EFFORT':
        defaults.codexReasoningEffort = value;
        break;
      case 'CODEX_BYPASS_APPROVALS':
        defaults.codexBypassApprovals = parseBool(value);
        break;
      case 'CLAUDE_MODEL':
        defaults.claudeModel = value;
        break;
      case 'CLAUDE_SKIP_PERMISSIONS':
        defaults.claudeSkipPermissions = parseBool(value);
        break;
      case 'SKIP_DEPENDENCY_INSTALL':
        defaults.skipDependencyInstall = parseBool(value);
        break;
    }
  }

  if (!defaults.telegramBotToken && fs.existsSync(TELEGRAM_SECRET)) {
    defaults.telegramBotToken = fs.readFileSync(TELEGRAM_SECRET, 'utf-8').trim();
  }

  return defaults;
}
