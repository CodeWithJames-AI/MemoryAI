import type Database from 'better-sqlite3';
import type { SwarmConfig } from './types';
import { runDaemon } from './server';
import { TelegramBot } from './telegram-bot';
import { runHeartbeat } from './heartbeat';
import { startAgentMonitor } from './monitor';

const HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const SCAN_TYPES: Array<'sentry' | 'git' | 'obsidian'> = ['sentry', 'git', 'obsidian'];

interface AgentDaemon {
  stop: () => void;
}

export async function runAgentDaemon(
  db: Database.Database,
  config: SwarmConfig
): Promise<AgentDaemon> {
  let stopped = false;
  const timers: NodeJS.Timeout[] = [];

  // 1. Start HTTP server (runs in foreground, but we don't await it)
  runDaemon(db, config, config.zoePort).catch((err) => {
    if (!stopped) {
      console.error('HTTP server error:', err);
    }
  });

  // 2. Start Telegram bot polling (if configured)
  let telegramBot: TelegramBot | null = null;
  if (config.telegramBotToken) {
    try {
      telegramBot = new TelegramBot(db, config);
      // Start polling in background — fire-and-forget
      telegramBot.startPolling().catch((err) => {
        if (!stopped) {
          console.error('Telegram bot error:', err);
        }
      });
    } catch (err) {
      console.error('Failed to start Telegram bot:', (err as Error).message);
    }
  }

  // 3. Schedule periodic heartbeats
  for (const type of SCAN_TYPES) {
    // Run immediately, then on interval
    runHeartbeat(db, config, type).catch((err) => {
      if (!stopped) {
        console.error(`Heartbeat ${type} error:`, err);
      }
    });
    const timer = setInterval(() => {
      if (stopped) return;
      runHeartbeat(db, config, type).catch((err) => {
        console.error(`Heartbeat ${type} error:`, err);
      });
    }, HEARTBEAT_INTERVAL_MS);
    timers.push(timer);
  }

  // 4. Start proactive agent monitor
  const monitorTimer = startAgentMonitor(db, config);
  timers.push(monitorTimer);

  console.log('Zoe agent daemon started.');
  console.log(`  HTTP: http://127.0.0.1:${config.zoePort}`);
  console.log(`  Telegram: ${telegramBot ? 'enabled' : 'disabled'}`);
  console.log(`  Heartbeat: ${SCAN_TYPES.join(', ')} every ${HEARTBEAT_INTERVAL_MS / 1000}s`);
  console.log(`  Agent monitor: every 30s`);

  return {
    stop: () => {
      stopped = true;
      for (const timer of timers) {
        clearInterval(timer);
      }
      telegramBot?.stop();
      console.log('Zoe agent daemon stopping...');
    },
  };
}
