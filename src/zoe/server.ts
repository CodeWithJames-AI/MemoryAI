import http from 'http';
import express from 'express';
import fs from 'fs';
import path from 'path';
import os from 'os';
import type Database from 'better-sqlite3';
import type { SwarmConfig } from './types';
import { getAllAgents, getConversationMessages, clearConversationMessages } from './db';
import { killAgent } from './kill';
import { ZoeHarness } from './harness';

const PID_DIR = path.join(os.homedir(), '.openclaw/swarm/config');
const PID_FILE = path.join(PID_DIR, 'zoe.pid');

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function isPortInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const tester = http
      .createServer()
      .once('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE') {
          resolve(true);
        } else {
          resolve(false);
        }
      })
      .once('listening', () => {
        tester.close(() => resolve(false));
      })
      .listen(port, '127.0.0.1');
  });
}

function writePidFile(pid: number): void {
  ensureDir(PID_DIR);
  fs.writeFileSync(PID_FILE, String(pid), 'utf-8');
}

function removePidFile(): void {
  try {
    fs.unlinkSync(PID_FILE);
  } catch {
    // ignore
  }
}

function readPidFile(): number | null {
  try {
    const content = fs.readFileSync(PID_FILE, 'utf-8').trim();
    const pid = parseInt(content, 10);
    return isNaN(pid) ? null : pid;
  } catch {
    return null;
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export interface CreateAppResult {
  app: express.Express;
  cleanupHarnesses: () => number;
}

export function createApp(db: Database.Database, config: SwarmConfig): CreateAppResult {
  const app = express();
  app.use(express.json());

  // Session-scoped harnesses for /chat endpoint
  const HARNESS_IDLE_MS = 30 * 60 * 1000; // 30 minutes
  const harnesses = new Map<string, { harness: ZoeHarness; lastAccess: number }>();

  function getHarness(sessionId: string): ZoeHarness {
    const existing = harnesses.get(sessionId);
    if (existing) {
      existing.lastAccess = Date.now();
      return existing.harness;
    }
    const harness = new ZoeHarness(db, config, undefined, true, sessionId);
    harnesses.set(sessionId, { harness, lastAccess: Date.now() });
    return harness;
  }

  function cleanupHarnesses(): number {
    const now = Date.now();
    let cleaned = 0;
    for (const [sessionId, entry] of harnesses) {
      if (now - entry.lastAccess > HARNESS_IDLE_MS) {
        harnesses.delete(sessionId);
        cleaned++;
      }
    }
    if (cleaned > 0) {
      console.log(`Cleaned up ${cleaned} stale harness(es)`);
    }
    return cleaned;
  }

  // GET /agents — return all agents from SQLite
  app.get('/agents', (_req, res) => {
    try {
      const agents = getAllAgents(db);
      res.json({ agents });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // POST /agents/:id/kill — trigger kill logic
  app.post('/agents/:id/kill', async (req, res) => {
    try {
      await killAgent(db, req.params.id);
      res.json({ success: true, message: `Agent ${req.params.id} killed` });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // POST /chat — talk to Zoe
  app.post('/chat', async (req, res) => {
    const message = req.body?.message;
    if (!message || typeof message !== 'string') {
      res.status(400).json({ error: 'message is required' });
      return;
    }
    const sessionId =
      (req.headers['x-session-id'] as string) || `http-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      const harness = getHarness(sessionId);
      const reply = await harness.processMessage(message);
      res.json({ reply, session_id: sessionId });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // GET /sessions — list active chat sessions
  app.get('/sessions', (_req, res) => {
    try {
      const sessions = Array.from(harnesses.entries()).map(([id, entry]) => {
        const messages = getConversationMessages(db, 1000, id);
        return {
          session_id: id,
          message_count: messages.length,
          last_access: entry.lastAccess,
        };
      });
      res.json({ sessions });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // POST /sessions/:id/reset — clear a session's conversation history
  app.post('/sessions/:id/reset', (req, res) => {
    try {
      const sessionId = req.params.id;
      const entry = harnesses.get(sessionId);
      if (entry) {
        entry.harness.reset(true);
        harnesses.delete(sessionId);
      } else {
        clearConversationMessages(db, sessionId);
      }
      res.json({ success: true, message: `Session ${sessionId} reset` });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  // Health check
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', pid: process.pid });
  });

  return { app, cleanupHarnesses };
}

export async function runDaemon(db: Database.Database, config: SwarmConfig, port: number): Promise<void> {
  // Check for existing pid file
  const existingPid = readPidFile();
  if (existingPid && processExists(existingPid)) {
    console.error(`Zoe daemon already running (PID ${existingPid}). Use 'kill ${existingPid}' to stop it.`);
    process.exit(1);
  }

  // Clean up stale pid file
  if (existingPid) {
    removePidFile();
  }

  // Check port collision
  const inUse = await isPortInUse(port);
  if (inUse) {
    console.error(`Port ${port} is already in use. Choose a different port with --port or ZOE_PORT.`);
    process.exit(1);
  }

  const { app, cleanupHarnesses } = createApp(db, config);

  // Periodic cleanup of stale harnesses
  const HARNESS_IDLE_MS = 30 * 60 * 1000;
  const cleanupTimer = setInterval(cleanupHarnesses, HARNESS_IDLE_MS);

  const server = app.listen(port, '127.0.0.1', () => {
    writePidFile(process.pid);
    console.log(`Zoe daemon listening on 127.0.0.1:${port} (PID ${process.pid})`);
  });

  // Graceful shutdown
  const shutdown = (signal: string) => {
    console.log(`\n${signal} received. Shutting down gracefully...`);
    clearInterval(cleanupTimer);
    server.close(() => {
      removePidFile();
      db.close();
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
