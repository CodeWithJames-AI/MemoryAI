import { execSync } from 'child_process';
import fs from 'fs';
import { setupCron } from '../../src/zoe/cron';

jest.mock('child_process');
jest.mock('fs', () => ({
  ...jest.requireActual('fs'),
  openSync: jest.fn(),
  writeSync: jest.fn(),
  closeSync: jest.fn(),
  writeFileSync: jest.fn(),
  unlinkSync: jest.fn(),
}));

const mockedExecSync = execSync as jest.MockedFunction<typeof execSync>;
const mockedFs = fs as jest.Mocked<typeof fs>;

describe('setupCron', () => {
  const originalArgv1 = process.argv[1];
  const originalExecPath = process.execPath;
  let consoleLogSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    process.argv[1] = '/test/zoe/cli.js';
    Object.defineProperty(process, 'execPath', { value: '/usr/local/bin/node', writable: true });
    consoleLogSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    process.argv[1] = originalArgv1;
    Object.defineProperty(process, 'execPath', { value: originalExecPath, writable: true });
    consoleLogSpy.mockRestore();
  });

  function mockEmptyCrontab() {
    mockedExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes('crontab -l')) {
        const err = new Error('no crontab') as Error & { status?: number };
        err.status = 1;
        throw err;
      }
      if (cmd.includes('crontab -')) {
        return '';
      }
      return '';
    });
  }

  function mockCrontabWith(content: string) {
    mockedExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes('crontab -l')) {
        return content;
      }
      if (cmd.includes('crontab -')) {
        return '';
      }
      return '';
    });
  }

  it('should add exactly 6 entries', async () => {
    mockEmptyCrontab();
    mockedFs.openSync.mockReturnValue(99);
    mockedFs.writeSync.mockReturnValue(0);
    mockedFs.closeSync.mockReturnValue(undefined);
    mockedFs.writeFileSync.mockReturnValue(undefined);
    mockedFs.unlinkSync.mockReturnValue(undefined);

    const result = await setupCron();
    expect(result.added).toBe(6);
    expect(result.entries).toHaveLength(6);
  });

  it('should use process.execPath and process.argv[1] in entries', async () => {
    mockEmptyCrontab();
    mockedFs.openSync.mockReturnValue(99);
    mockedFs.writeSync.mockReturnValue(0);
    mockedFs.closeSync.mockReturnValue(undefined);
    mockedFs.writeFileSync.mockReturnValue(undefined);
    mockedFs.unlinkSync.mockReturnValue(undefined);

    const result = await setupCron();
    for (const entry of result.entries) {
      expect(entry).toContain('/usr/local/bin/node');
      expect(entry).toContain('/test/zoe/cli.js');
    }
  });

  it('should include NVM loader in each entry', async () => {
    mockEmptyCrontab();
    mockedFs.openSync.mockReturnValue(99);
    mockedFs.writeSync.mockReturnValue(0);
    mockedFs.closeSync.mockReturnValue(undefined);
    mockedFs.writeFileSync.mockReturnValue(undefined);
    mockedFs.unlinkSync.mockReturnValue(undefined);

    const result = await setupCron();
    for (const entry of result.entries) {
      expect(entry).toContain('[ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh"');
    }
  });

  it('should be idempotent: running twice produces same result', async () => {
    mockEmptyCrontab();
    mockedFs.openSync.mockReturnValue(99);
    mockedFs.writeSync.mockReturnValue(0);
    mockedFs.closeSync.mockReturnValue(undefined);
    mockedFs.writeFileSync.mockReturnValue(undefined);
    mockedFs.unlinkSync.mockReturnValue(undefined);

    const result1 = await setupCron();
    const result2 = await setupCron();
    expect(result1.added).toBe(result2.added);
    expect(result1.entries).toEqual(result2.entries);
  });

  it('should only remove lines containing # zoe-orchestrator, preserving others', async () => {
    const existing = [
      '0 5 * * * /usr/bin/backup >> /var/log/backup.log 2>&1',
      '*/10 * * * * /usr/local/bin/node /test/zoe/cli.js check >> /logs/health-check.log 2>&1 # zoe-orchestrator',
      '0 6 * * * /usr/bin/update',
    ].join('\n');
    mockCrontabWith(existing);
    mockedFs.openSync.mockReturnValue(99);
    mockedFs.writeSync.mockReturnValue(0);
    mockedFs.closeSync.mockReturnValue(undefined);
    mockedFs.writeFileSync.mockReturnValue(undefined);
    mockedFs.unlinkSync.mockReturnValue(undefined);

    const result = await setupCron();
    expect(result.removed).toBe(1);

    const writeCalls = mockedExecSync.mock.calls.filter((c) => typeof c[0] === 'string' && c[0].includes('crontab -') && !c[0].includes('crontab -l'));
    expect(writeCalls.length).toBeGreaterThanOrEqual(1);
    const written = (writeCalls[0][1] as { input?: string }).input ?? '';
    expect(written).toContain('/usr/bin/backup');
    expect(written).toContain('/usr/bin/update');
    // Old zoe line should be removed; new zoe entries will have the marker
    expect(written).not.toContain('check >> /logs/health-check.log');
  });

  it('preserves lines with "zoe" but no # zoe-orchestrator marker', async () => {
    const existing = [
      '0 5 * * * /usr/bin/backup >> /var/log/backup.log 2>&1',
      '0 6 * * * /usr/local/bin/zoe-tool >> /logs/zoe.log 2>&1',
    ].join('\n');
    mockCrontabWith(existing);
    mockedFs.openSync.mockReturnValue(99);
    mockedFs.writeSync.mockReturnValue(0);
    mockedFs.closeSync.mockReturnValue(undefined);
    mockedFs.writeFileSync.mockReturnValue(undefined);
    mockedFs.unlinkSync.mockReturnValue(undefined);

    const result = await setupCron();
    expect(result.removed).toBe(0);

    const writeCalls = mockedExecSync.mock.calls.filter((c) => typeof c[0] === 'string' && c[0].includes('crontab -') && !c[0].includes('crontab -l'));
    const written = (writeCalls[0][1] as { input?: string }).input ?? '';
    expect(written).toContain('/usr/local/bin/zoe-tool');
  });

  it('should use provided binaryPath when passed', async () => {
    mockEmptyCrontab();
    mockedFs.openSync.mockReturnValue(99);
    mockedFs.writeSync.mockReturnValue(0);
    mockedFs.closeSync.mockReturnValue(undefined);
    mockedFs.writeFileSync.mockReturnValue(undefined);
    mockedFs.unlinkSync.mockReturnValue(undefined);

    const result = await setupCron('/custom/zoe.js');
    for (const entry of result.entries) {
      expect(entry).toContain('/custom/zoe.js');
    }
  });

  it('should prevent concurrent runs via lockfile', async () => {
    mockedFs.openSync.mockImplementation(() => {
      const err = new Error('EEXIST: file already exists');
      (err as Error & { code?: string }).code = 'EEXIST';
      throw err;
    });

    await expect(setupCron()).rejects.toThrow('Cron lockfile exists');
  });

  it('should create backup and restore on crontab write failure', async () => {
    const existing = '0 5 * * * /usr/bin/backup >> /var/log/backup.log 2>&1';
    mockCrontabWith(existing);

    mockedFs.openSync.mockReturnValue(99);
    mockedFs.writeSync.mockReturnValue(0);
    mockedFs.closeSync.mockReturnValue(undefined);
    mockedFs.writeFileSync.mockReturnValue(undefined);
    mockedFs.unlinkSync.mockReturnValue(undefined);

    mockedExecSync.mockImplementation((cmd: string) => {
      if (cmd.includes('crontab -l')) {
        return existing;
      }
      if (cmd === 'crontab -') {
        throw new Error('crontab write failed');
      }
      if (cmd.includes('crontab <')) {
        return '';
      }
      return '';
    });

    await expect(setupCron()).rejects.toThrow('restored from backup');
    expect(mockedFs.writeFileSync).toHaveBeenCalled();
    const backupCall = mockedFs.writeFileSync.mock.calls.find((c) => typeof c[0] === 'string' && c[0].includes('crontab-backup-'));
    expect(backupCall).toBeDefined();
  });
});
