import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { PATHS } from './paths';
import { SwarmConfig } from './types';
import { isCommandAvailable } from './exec';
import { sendTelegramMessage } from './telegram-bot';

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

export function shouldNotify(config: SwarmConfig, event: string): boolean {
  const notifyOn = config.notifyOn ?? DEFAULT_NOTIFY_ON;
  return notifyOn.includes(event);
}

export function getSentinelPath(agentId: string, event: string): string {
  return path.join(PATHS.notificationsDir, `${agentId}-${event}.sent`);
}

export function markSent(agentId: string, event: string): void {
  const sentinelPath = getSentinelPath(agentId, event);
  try {
    fs.mkdirSync(PATHS.notificationsDir, { recursive: true });
    fs.writeFileSync(sentinelPath, '1');
  } catch {
    // ignore
  }
}

export function isAlreadySent(agentId: string, event: string): boolean {
  const sentinelPath = getSentinelPath(agentId, event);
  try {
    return fs.existsSync(sentinelPath);
  } catch {
    return false;
  }
}

export async function sendNotification(
  config: SwarmConfig,
  event: string,
  agentId: string,
  message?: string
): Promise<{ sent: boolean; method: string | null }> {
  if (!shouldNotify(config, event)) {
    return { sent: false, method: null };
  }

  if (isAlreadySent(agentId, event)) {
    return { sent: false, method: null };
  }

  const formattedMessage = `Zoe [${event}] Agent ${agentId}: ${message || event}`;

  if (isCommandAvailable('openclaw')) {
    try {
      execSync(`openclaw agent --channel telegram --message "${formattedMessage}"`, {
        encoding: 'utf-8',
      });
      markSent(agentId, event);
      return { sent: true, method: 'openclaw' };
    } catch {
      // fall through to fallback
    }
  }

  if (config.telegramBotToken && config.telegramChatId) {
    try {
      await sendTelegramMessage(config.telegramBotToken, config.telegramChatId, formattedMessage);
      markSent(agentId, event);
      return { sent: true, method: 'telegram-api' };
    } catch {
      // fall through to failure log
    }
  }

  try {
    fs.mkdirSync(PATHS.logsDir, { recursive: true });
    const timestamp = new Date().toISOString();
    const logLine = `[${timestamp}] agentId=${agentId} event=${event} reason=both methods failed\n`;
    fs.appendFileSync(
      path.join(PATHS.logsDir, 'notification-failures.log'),
      logLine
    );
  } catch {
    // ignore
  }

  markSent(agentId, event);
  return { sent: false, method: null };
}

/**
 * Send a direct notification without sentinel tracking.
 * Used by the send_notification tool for proactive alerts.
 */
export async function sendDirectNotification(
  config: SwarmConfig,
  message: string
): Promise<{ sent: boolean; method: string | null }> {
  if (config.telegramBotToken && config.telegramChatId) {
    try {
      await sendTelegramMessage(config.telegramBotToken, config.telegramChatId, message);
      return { sent: true, method: 'telegram' };
    } catch {
      // fall through
    }
  }

  try {
    fs.mkdirSync(PATHS.logsDir, { recursive: true });
    const timestamp = new Date().toISOString();
    const logLine = `[${timestamp}] direct-notification: ${message}\n`;
    fs.appendFileSync(
      path.join(PATHS.logsDir, 'notification-failures.log'),
      logLine
    );
  } catch {
    // ignore
  }

  return { sent: false, method: null };
}
