import type Database from 'better-sqlite3';
import type { SwarmConfig } from './types';
import { ZoeHarness } from './harness';
import { getAllAgents } from './db';

export async function sendTelegramMessage(token: string, chatId: number | string, text: string): Promise<void> {
  const baseUrl = `https://api.telegram.org/bot${token}`;
  const maxLen = 4096;
  let remaining = text;
  while (remaining.length > 0) {
    const chunk = remaining.slice(0, maxLen);
    remaining = remaining.slice(maxLen);
    const response = await fetch(`${baseUrl}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: chunk }),
    });
    const data = (await response.json()) as { ok: boolean; description?: string };
    if (!data.ok) {
      throw new Error(`Telegram API error: ${data.description || 'sendMessage'}`);
    }
  }
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number };
    text?: string;
    from?: { username?: string; first_name?: string };
  };
}

export class TelegramBot {
  private db: Database.Database;
  private config: SwarmConfig;
  private token: string;
  private chatId: string | null;
  private offset = 0;
  private polling = false;
  private harnesses = new Map<number, ZoeHarness>();
  private baseUrl: string;

  constructor(db: Database.Database, config: SwarmConfig) {
    this.db = db;
    this.config = config;
    if (!config.telegramBotToken) {
      throw new Error('Telegram bot token not configured. Set TELEGRAM_BOT_TOKEN in swarm config.');
    }
    this.token = config.telegramBotToken;
    this.chatId = config.telegramChatId || null;
    this.baseUrl = `https://api.telegram.org/bot${this.token}`;
  }

  private async api(method: string, body?: object): Promise<unknown> {
    const url = `${this.baseUrl}/${method}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = (await response.json()) as { ok: boolean; description?: string; result?: unknown };
    if (!data.ok) {
      throw new Error(`Telegram API error: ${data.description || method}`);
    }
    return data.result;
  }

  async sendMessage(chatId: number | string, text: string): Promise<void> {
    await sendTelegramMessage(this.token, chatId, text);
  }

  async getUpdates(): Promise<TelegramUpdate[]> {
    const result = (await this.api('getUpdates', {
      offset: this.offset,
      limit: 10,
      timeout: 30,
    })) as TelegramUpdate[];
    return result || [];
  }

  private async handleUpdate(update: TelegramUpdate): Promise<void> {
    const message = update.message;
    if (!message || !message.text) return;

    const chatId = message.chat.id;
    const text = message.text.trim();

    // Enforce chat ID allowlist
    if (this.chatId && String(chatId) !== this.chatId) {
      console.warn(`[Telegram] Ignored message from unauthorized chat ${chatId}`);
      return;
    }

    // Auto-set chatId from first incoming message if not configured
    if (!this.chatId) {
      this.chatId = String(chatId);
    }

    console.log(`[Telegram] ${message.from?.username || message.from?.first_name || 'user'}: ${text}`);

    // Handle slash commands
    if (text === '/reset') {
      const harness = this.harnesses.get(chatId);
      if (harness) {
        harness.reset(true);
        this.harnesses.delete(chatId);
      }
      await this.sendMessage(chatId, 'Zoe: Conversation history cleared.');
      return;
    }

    if (text === '/status') {
      const agents = getAllAgents(this.db);
      const lines = agents.map((a) => {
        const runtime = a.spawned_at ? Math.floor((Date.now() - a.spawned_at) / 1000) : 0;
        return `- [${a.status}] ${a.id} | ${a.backend} | ${runtime}s | ${a.task.slice(0, 60)}`;
      });
      const statusText = lines.length > 0 ? lines.join('\n') : 'No agents found.';
      await this.sendMessage(chatId, `Zoe: Agent Status\n\n${statusText}`);
      return;
    }

    // Use per-chat harness so each Telegram user gets isolated conversation history
    if (!this.harnesses.has(chatId)) {
      this.harnesses.set(chatId, new ZoeHarness(this.db, this.config, undefined, true, `tg-${chatId}`));
    }
    const harness = this.harnesses.get(chatId)!;

    try {
      const reply = await harness.processMessage(text);
      await this.sendMessage(chatId, reply);
    } catch (err) {
      console.error('Harness error:', err);
      await this.sendMessage(
        chatId,
        `Zoe encountered an error: ${(err as Error).message}`
      );
    }
  }

  async startPolling(): Promise<void> {
    this.polling = true;
    console.log('Telegram bot polling started...');

    while (this.polling) {
      try {
        const updates = await this.getUpdates();
        for (const update of updates) {
          this.offset = update.update_id + 1;
          await this.handleUpdate(update);
        }
      } catch (err) {
        console.error('Polling error:', err);
        // Backoff on errors
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    }

    console.log('Telegram bot polling stopped.');
  }

  stop(): void {
    this.polling = false;
  }

  /**
   * Send a notification message to the configured chat.
   */
  async notify(text: string): Promise<void> {
    if (!this.chatId) {
      console.warn('Telegram chat ID not set, cannot notify');
      return;
    }
    await this.sendMessage(this.chatId, text);
  }
}
