import { runAgentDaemon } from '../../src/zoe/agent-daemon';
import { getMemoryDb } from '../../src/zoe/db';
import type { SwarmConfig } from '../../src/zoe/types';

jest.mock('../../src/zoe/server', () => ({
  runDaemon: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/zoe/telegram-bot', () => ({
  TelegramBot: jest.fn().mockImplementation(() => ({
    startPolling: jest.fn().mockResolvedValue(undefined),
    stop: jest.fn(),
  })),
}));
jest.mock('../../src/zoe/heartbeat', () => ({
  runHeartbeat: jest.fn().mockResolvedValue(undefined),
}));

describe('agent-daemon', () => {
  let db: ReturnType<typeof getMemoryDb>;
  const config: SwarmConfig = {
    maxConcurrentAgents: 3,
    maxRuntimeMinutes: 60,
    maxRetries: 3,
    zoePort: 3001,
  };

  beforeEach(() => {
    db = getMemoryDb();
    jest.clearAllMocks();
  });

  afterEach(() => {
    db.close();
  });

  it('starts and stops without error', async () => {
    const daemon = await runAgentDaemon(db, config);
    expect(daemon).toBeDefined();
    expect(typeof daemon.stop).toBe('function');
    daemon.stop();
  });
});
