import request from 'supertest';
import { createApp } from '../src/app';

describe('Health Endpoint', () => {
  const app = createApp();

  it('should return healthy status', async () => {
    const res = await request(app).get('/health');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('healthy');
    expect(res.body.version).toBe('0.1.0');
    expect(res.body.timestamp).toBeDefined();
    expect(res.body.uptime).toBeDefined();
  });
});

describe('Root Endpoint', () => {
  const app = createApp();

  it('should return app info', async () => {
    const res = await request(app).get('/');

    expect(res.status).toBe(200);
    expect(res.body.name).toBe('MemoryAI');
    expect(res.body.version).toBe('0.1.0');
    expect(res.body.status).toBe('running');
  });
});

describe('404 Handler', () => {
  const app = createApp();

  it('should return 404 for unknown routes', async () => {
    const res = await request(app).get('/unknown-route');

    expect(res.status).toBe(404);
    expect(res.body.error).toBe('Not found');
  });
});
