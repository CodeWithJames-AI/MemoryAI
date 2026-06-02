import request from 'supertest';
import type express from 'express';
import { createApp } from '../../src/zoe/server';
import { getMemoryDb, insertAgent, insertConversationMessage } from '../../src/zoe/db';
import type { SwarmConfig } from '../../src/zoe/types';

jest.mock('../../src/zoe/harness');
jest.mock('../../src/zoe/kill');

import { ZoeHarness } from '../../src/zoe/harness';
import { killAgent } from '../../src/zoe/kill';

const mockProcessMessage = jest.fn();
const mockReset = jest.fn();
(ZoeHarness as jest.MockedClass<typeof ZoeHarness>).mockImplementation(() => {
  return { processMessage: mockProcessMessage, reset: mockReset } as unknown as ZoeHarness;
});

const mockKillAgent = killAgent as jest.MockedFunction<typeof killAgent>;

const baseConfig: SwarmConfig = {
  maxConcurrentAgents: 3,
  maxRuntimeMinutes: 60,
  maxRetries: 3,
  zoePort: 3001,
};

describe('HTTP server', () => {
  let db: ReturnType<typeof getMemoryDb>;
  let app: express.Express;

  beforeEach(() => {
    db = getMemoryDb();
    app = createApp(db, baseConfig).app;
    jest.clearAllMocks();
  });

  afterEach(() => {
    db.close();
  });

  describe('createApp result', () => {
    it('returns app and cleanupHarnesses function', () => {
      const result = createApp(db, baseConfig);
      expect(result.app).toBeDefined();
      expect(typeof result.cleanupHarnesses).toBe('function');
    });
  });

  describe('GET /health', () => {
    it('returns ok status and pid', async () => {
      const res = await request(app).get('/health');
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('ok');
      expect(typeof res.body.pid).toBe('number');
    });
  });

  describe('GET /agents', () => {
    it('returns all agents from the database', async () => {
      insertAgent(db, {
        id: 'a1',
        task: 'task one',
        repo: null,
        backend: 'claude',
        status: 'running',
        tmux_session: 's1',
        worktree_path: 'w1',
        branch: null,
        pr_number: null,
        spawned_at: Date.now(),
        completed_at: null,
        exit_code: null,
        retries: 0,
        max_retries: 3,
        auto_respawn: 1,
        respawned_at: null,
        respawn_count: 0,
        enriched_task: null,
      });

      const res = await request(app).get('/agents');
      expect(res.status).toBe(200);
      expect(res.body.agents).toHaveLength(1);
      expect(res.body.agents[0].id).toBe('a1');
    });

    it('returns empty array when no agents exist', async () => {
      const res = await request(app).get('/agents');
      expect(res.status).toBe(200);
      expect(res.body.agents).toEqual([]);
    });
  });

  describe('POST /agents/:id/kill', () => {
    it('kills the agent and returns success', async () => {
      mockKillAgent.mockResolvedValue(undefined);
      const res = await request(app).post('/agents/a1/kill');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(mockKillAgent).toHaveBeenCalledWith(db, 'a1');
    });

    it('returns 500 on kill error', async () => {
      mockKillAgent.mockRejectedValue(new Error('not found'));
      const res = await request(app).post('/agents/a1/kill');
      expect(res.status).toBe(500);
      expect(res.body.error).toContain('not found');
    });
  });

  describe('POST /chat', () => {
    it('requires a message body', async () => {
      const res = await request(app).post('/chat').send({});
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('message is required');
    });

    it('processes message and returns reply with session_id', async () => {
      mockProcessMessage.mockResolvedValue('Hello from Zoe');
      const res = await request(app).post('/chat').send({ message: 'hi' });
      expect(res.status).toBe(200);
      expect(res.body.reply).toBe('Hello from Zoe');
      expect(res.body.session_id).toBeTruthy();
      expect(mockProcessMessage).toHaveBeenCalledWith('hi');
    });

    it('uses X-Session-Id header when provided', async () => {
      mockProcessMessage.mockResolvedValue('Hello again');
      const res = await request(app)
        .post('/chat')
        .set('X-Session-Id', 'session-123')
        .send({ message: 'hi' });
      expect(res.status).toBe(200);
      expect(res.body.session_id).toBe('session-123');
    });

    it('reuses harness for same session', async () => {
      mockProcessMessage.mockResolvedValue('Reply');
      await request(app)
        .post('/chat')
        .set('X-Session-Id', 'session-abc')
        .send({ message: 'first' });
      await request(app)
        .post('/chat')
        .set('X-Session-Id', 'session-abc')
        .send({ message: 'second' });
      expect(mockProcessMessage).toHaveBeenCalledTimes(2);
      expect(ZoeHarness).toHaveBeenCalledTimes(1);
    });

    it('returns 500 on harness error', async () => {
      mockProcessMessage.mockRejectedValue(new Error('model error'));
      const res = await request(app).post('/chat').send({ message: 'hi' });
      expect(res.status).toBe(500);
      expect(res.body.error).toContain('model error');
    });
  });

  describe('GET /sessions', () => {
    it('returns active sessions with message counts', async () => {
      mockProcessMessage.mockResolvedValue('Reply');
      insertConversationMessage(db, 'user', 'hello', Date.now(), 'sess-1');

      await request(app)
        .post('/chat')
        .set('X-Session-Id', 'sess-1')
        .send({ message: 'hi' });

      const res = await request(app).get('/sessions');
      expect(res.status).toBe(200);
      expect(res.body.sessions).toHaveLength(1);
      expect(res.body.sessions[0].session_id).toBe('sess-1');
      expect(res.body.sessions[0].message_count).toBeGreaterThanOrEqual(1);
    });

    it('returns empty array when no active sessions', async () => {
      const res = await request(app).get('/sessions');
      expect(res.status).toBe(200);
      expect(res.body.sessions).toEqual([]);
    });
  });

  describe('POST /sessions/:id/reset', () => {
    it('resets an active session harness and removes it', async () => {
      mockProcessMessage.mockResolvedValue('Reply');
      await request(app)
        .post('/chat')
        .set('X-Session-Id', 'sess-reset')
        .send({ message: 'hi' });

      const res = await request(app).post('/sessions/sess-reset/reset');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(mockReset).toHaveBeenCalledWith(true);

      // After reset, harness should be gone; next chat creates a new one
      jest.clearAllMocks();
      mockProcessMessage.mockResolvedValue('New reply');
      await request(app)
        .post('/chat')
        .set('X-Session-Id', 'sess-reset')
        .send({ message: 'hi again' });
      expect(ZoeHarness).toHaveBeenCalledTimes(1);
    });

    it('clears DB messages for inactive session', async () => {
      insertConversationMessage(db, 'user', 'hello', Date.now(), 'sess-inactive');
      insertConversationMessage(db, 'assistant', 'world', Date.now(), 'sess-inactive');

      const res = await request(app).post('/sessions/sess-inactive/reset');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });
  });
});
