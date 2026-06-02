import fs from 'fs';
import { writeSwarmConfig, readSwarmConfig } from '../../src/zoe/config';

jest.mock('fs');

const mockedFs = fs as jest.Mocked<typeof fs>;

describe('writeSwarmConfig', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('creates new file with keys when none exists', () => {
    mockedFs.existsSync.mockReturnValue(false);
    mockedFs.writeFileSync.mockReturnValue(undefined);
    mockedFs.renameSync.mockReturnValue(undefined);
    mockedFs.mkdirSync.mockReturnValue(undefined);

    writeSwarmConfig({ maxConcurrentAgents: 5, smartRouting: true });

    expect(mockedFs.mkdirSync).toHaveBeenCalled();
    const writeCall = mockedFs.writeFileSync.mock.calls.find((c) =>
      typeof c[0] === 'string' && c[0].endsWith('.tmp')
    );
    expect(writeCall).toBeDefined();
    const content = writeCall![1] as string;
    expect(content).toContain('MAX_CONCURRENT_AGENTS=5');
    expect(content).toContain('SMART_ROUTING=true');
    expect(mockedFs.renameSync).toHaveBeenCalled();
  });

  it('replaces existing keys and preserves comments/blank lines', () => {
    const existing = [
      '# Swarm configuration',
      '',
      'MAX_CONCURRENT_AGENTS=3',
      'MAX_RUNTIME_MINUTES=60',
      '',
      '# Notifications',
      'NOTIFY_ON=task-spawned,task-completed',
    ].join('\n');

    mockedFs.existsSync.mockImplementation((p: fs.PathLike) => {
      return String(p).includes('swarm.conf');
    });
    mockedFs.readFileSync.mockReturnValue(existing);
    mockedFs.writeFileSync.mockReturnValue(undefined);
    mockedFs.renameSync.mockReturnValue(undefined);

    writeSwarmConfig({ maxConcurrentAgents: 5, notifyOn: ['pr-created'] });

    const writeCall = mockedFs.writeFileSync.mock.calls.find((c) =>
      typeof c[0] === 'string' && c[0].endsWith('.tmp')
    );
    const content = writeCall![1] as string;
    const lines = content.split('\n');

    expect(lines[0]).toBe('# Swarm configuration');
    expect(lines[1]).toBe('');
    expect(lines).toContain('MAX_CONCURRENT_AGENTS=5');
    expect(lines).toContain('MAX_RUNTIME_MINUTES=60');
    expect(lines).toContain('# Notifications');
    expect(lines).toContain('NOTIFY_ON=pr-created');
  });

  it('appends new keys at end', () => {
    const existing = 'MAX_CONCURRENT_AGENTS=3';

    mockedFs.existsSync.mockImplementation((p: fs.PathLike) => {
      return String(p).includes('swarm.conf');
    });
    mockedFs.readFileSync.mockReturnValue(existing);
    mockedFs.writeFileSync.mockReturnValue(undefined);
    mockedFs.renameSync.mockReturnValue(undefined);

    writeSwarmConfig({ smartRouting: true });

    const writeCall = mockedFs.writeFileSync.mock.calls.find((c) =>
      typeof c[0] === 'string' && c[0].endsWith('.tmp')
    );
    const content = writeCall![1] as string;
    expect(content).toContain('MAX_CONCURRENT_AGENTS=3');
    expect(content).toContain('SMART_ROUTING=true');
  });

  it('uses snake_case for camelCase keys', () => {
    mockedFs.existsSync.mockReturnValue(false);
    mockedFs.writeFileSync.mockReturnValue(undefined);
    mockedFs.renameSync.mockReturnValue(undefined);
    mockedFs.mkdirSync.mockReturnValue(undefined);

    writeSwarmConfig({ maxRuntimeMinutes: 120, zoePort: 8080 });

    const writeCall = mockedFs.writeFileSync.mock.calls.find((c) =>
      typeof c[0] === 'string' && c[0].endsWith('.tmp')
    );
    const content = writeCall![1] as string;
    expect(content).toContain('MAX_RUNTIME_MINUTES=120');
    expect(content).toContain('ZOE_PORT=8080');
  });
});

describe('readSwarmConfig', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('parses SMART_ROUTING as boolean (default false)', () => {
    mockedFs.existsSync.mockImplementation((p: fs.PathLike) => {
      return String(p).includes('swarm.conf');
    });
    mockedFs.readFileSync.mockReturnValue('SMART_ROUTING=true');

    const config = readSwarmConfig();
    expect(config.smartRouting).toBe(true);
  });

  it('defaults smartRouting to false when absent', () => {
    mockedFs.existsSync.mockImplementation((p: fs.PathLike) => {
      return String(p).includes('swarm.conf');
    });
    mockedFs.readFileSync.mockReturnValue('');

    const config = readSwarmConfig();
    expect(config.smartRouting).toBe(false);
  });

  it('parses new backend flag keys', () => {
    mockedFs.existsSync.mockImplementation((p: fs.PathLike) => {
      return String(p).includes('swarm.conf');
    });
    mockedFs.readFileSync.mockReturnValue([
      'CODEX_MODEL=gpt-5.3-codex',
      'CODEX_REASONING_EFFORT=high',
      'CODEX_BYPASS_APPROVALS=true',
      'CLAUDE_MODEL=claude-opus-4.5',
      'CLAUDE_SKIP_PERMISSIONS=true',
      'SKIP_DEPENDENCY_INSTALL=true',
    ].join('\n'));

    const config = readSwarmConfig();
    expect(config.codexModel).toBe('gpt-5.3-codex');
    expect(config.codexReasoningEffort).toBe('high');
    expect(config.codexBypassApprovals).toBe(true);
    expect(config.claudeModel).toBe('claude-opus-4.5');
    expect(config.claudeSkipPermissions).toBe(true);
    expect(config.skipDependencyInstall).toBe(true);
  });
});
