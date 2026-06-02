import { execSync } from 'child_process';
import { isCommandAvailable, getOwnerRepo } from '../../src/zoe/exec';
import { reviewPR } from '../../src/zoe/review';
import { getMemoryDb } from '../../src/zoe/db';

jest.mock('child_process');
jest.mock('../../src/zoe/exec');

const mockedExecSync = execSync as jest.MockedFunction<typeof execSync>;
const mockedIsCommandAvailable = isCommandAvailable as jest.MockedFunction<typeof isCommandAvailable>;
const mockedGetOwnerRepo = getOwnerRepo as jest.MockedFunction<typeof getOwnerRepo>;

describe('reviewPR', () => {
  let db: ReturnType<typeof getMemoryDb>;
  const config = { maxConcurrentAgents: 2, maxRuntimeMinutes: 60, maxRetries: 3, zoePort: 3001 };
  const consoleWarnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  const consoleLogSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

  beforeEach(() => {
    db = getMemoryDb();
    jest.clearAllMocks();
    delete process.env.ANTHROPIC_API_KEY;
    mockedGetOwnerRepo.mockReturnValue('acme/corp');
  });

  afterEach(() => {
    db.close();
  });

  afterAll(() => {
    consoleWarnSpy.mockRestore();
    consoleErrorSpy.mockRestore();
    consoleLogSpy.mockRestore();
  });

  it('derives owner/repo from git remote -v origin URL (SSH)', async () => {
    mockedIsCommandAvailable.mockImplementation((cmd) => cmd === 'gh');
    mockedExecSync.mockImplementation((cmd: string) => {
      if (cmd.startsWith('gh pr diff')) return 'diff content';
      if (cmd.startsWith('gh pr review')) return '';
      return '';
    });

    const results = await reviewPR(db, config, 42);
    expect(mockedExecSync).toHaveBeenCalledWith(expect.stringContaining('gh pr diff 42 --repo acme/corp'), expect.any(Object));
    expect(results).toHaveLength(3);
  });

  it('derives owner/repo from git remote -v origin URL (HTTPS)', async () => {
    mockedIsCommandAvailable.mockImplementation((cmd) => cmd === 'gh');
    mockedExecSync.mockImplementation((cmd: string) => {
      if (cmd.startsWith('gh pr diff')) return 'diff content';
      if (cmd.startsWith('gh pr review')) return '';
      return '';
    });

    const results = await reviewPR(db, config, 42);
    expect(mockedExecSync).toHaveBeenCalledWith(expect.stringContaining('gh pr diff 42 --repo acme/corp'), expect.any(Object));
    expect(results).toHaveLength(3);
  });

  it('returns early when owner/repo cannot be derived', async () => {
    mockedGetOwnerRepo.mockReturnValue(null);

    const results = await reviewPR(db, config, 42);
    expect(results).toEqual([
      { reviewer: 'codex', posted: false, skipped: true, reason: 'Could not derive owner/repo' },
    ]);
    expect(consoleErrorSpy).toHaveBeenCalledWith('Could not derive owner/repo from git remote');
  });

  it('skips all reviewers when gh is unavailable', async () => {
    mockedIsCommandAvailable.mockReturnValue(false);

    const results = await reviewPR(db, config, 42);
    expect(results).toEqual([
      { reviewer: 'codex', posted: false, skipped: true, reason: 'gh CLI not available' },
      { reviewer: 'claude', posted: false, skipped: true, reason: 'gh CLI not available' },
      { reviewer: 'gemini', posted: false, skipped: true, reason: 'gh CLI not available' },
    ]);
    expect(consoleWarnSpy).toHaveBeenCalledWith('gh CLI not available, skipping PR reviews');
  });

  it('skips all reviewers when gh pr diff fails', async () => {
    mockedIsCommandAvailable.mockImplementation((cmd) => cmd === 'gh');
    mockedExecSync.mockImplementation((cmd: string) => {
      if (cmd.startsWith('gh pr diff')) throw new Error('gh diff error');
      return '';
    });

    const results = await reviewPR(db, config, 42);
    expect(results).toEqual([
      { reviewer: 'codex', posted: false, skipped: true, reason: 'Failed to fetch PR diff' },
      { reviewer: 'claude', posted: false, skipped: true, reason: 'Failed to fetch PR diff' },
      { reviewer: 'gemini', posted: false, skipped: true, reason: 'Failed to fetch PR diff' },
    ]);
    expect(consoleWarnSpy).toHaveBeenCalledWith('Failed to fetch PR diff: gh diff error');
  });

  it('runs Codex review when CLI available and posts comment', async () => {
    mockedIsCommandAvailable.mockImplementation((cmd) => cmd === 'gh' || cmd === 'codex');
    mockedExecSync.mockImplementation((cmd: string) => {
      if (cmd.startsWith('gh pr diff')) return 'diff content';
      if (cmd === 'codex review --base main') return 'Codex says LGTM';
      if (cmd.startsWith('gh pr review')) return '';
      return '';
    });

    const results = await reviewPR(db, config, 42);
    const codexResult = results.find((r) => r.reviewer === 'codex');
    expect(codexResult).toEqual({ reviewer: 'codex', posted: true, skipped: false });
    expect(mockedExecSync).toHaveBeenCalledWith(
      expect.stringContaining('gh pr review 42 --repo acme/corp --comment --body "## Codex Review'),
      expect.any(Object)
    );
  });

  it('skips Codex review when CLI unavailable', async () => {
    mockedIsCommandAvailable.mockImplementation((cmd) => cmd === 'gh');
    mockedExecSync.mockImplementation((cmd: string) => {
      if (cmd.startsWith('gh pr diff')) return 'diff content';
      return '';
    });

    const results = await reviewPR(db, config, 42);
    const codexResult = results.find((r) => r.reviewer === 'codex');
    expect(codexResult).toEqual({ reviewer: 'codex', posted: false, skipped: true, reason: 'Codex CLI not available' });
    expect(consoleWarnSpy).toHaveBeenCalledWith('Codex CLI not available, skipping Codex review');
  });

  it('runs Claude review when API key available and posts comment', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    mockedIsCommandAvailable.mockImplementation((cmd) => cmd === 'gh');
    mockedExecSync.mockImplementation((cmd: string) => {
      if (cmd.startsWith('gh pr diff')) return 'diff content';
      if (cmd.startsWith('gh pr review')) return '';
      return '';
    });

    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ content: [{ text: 'Claude says nice work' }] }),
    });
    global.fetch = mockFetch as unknown as typeof fetch;

    const results = await reviewPR(db, config, 42);
    const claudeResult = results.find((r) => r.reviewer === 'claude');
    expect(claudeResult).toEqual({ reviewer: 'claude', posted: true, skipped: false });
    expect(mockFetch).toHaveBeenCalledWith(
      'https://api.anthropic.com/v1/messages',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'x-api-key': 'test-key',
          'anthropic-version': '2023-06-01',
        }),
        body: expect.stringContaining('claude-3-5-sonnet-20241022'),
      })
    );
    expect(mockedExecSync).toHaveBeenCalledWith(
      expect.stringContaining('gh pr review 42 --repo acme/corp --comment --body "## Claude Review'),
      expect.any(Object)
    );
  });

  it('skips Claude review when ANTHROPIC_API_KEY not set', async () => {
    mockedIsCommandAvailable.mockImplementation((cmd) => cmd === 'gh');
    mockedExecSync.mockImplementation((cmd: string) => {
      if (cmd.startsWith('gh pr diff')) return 'diff content';
      return '';
    });

    const results = await reviewPR(db, config, 42);
    const claudeResult = results.find((r) => r.reviewer === 'claude');
    expect(claudeResult).toEqual({ reviewer: 'claude', posted: false, skipped: true, reason: 'ANTHROPIC_API_KEY not set' });
    expect(consoleWarnSpy).toHaveBeenCalledWith('ANTHROPIC_API_KEY not set, skipping Claude review');
  });

  it('runs Gemini review when API key available and posts comment', async () => {
    process.env.GEMINI_API_KEY = 'gemini-test-key';
    mockedIsCommandAvailable.mockImplementation((cmd) => cmd === 'gh');
    mockedExecSync.mockImplementation((cmd: string) => {
      if (cmd.startsWith('gh pr diff')) return 'diff content';
      if (cmd.startsWith('gh pr review')) return '';
      return '';
    });

    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: 'Gemini says nice work' }] } }] }),
    });
    global.fetch = mockFetch as unknown as typeof fetch;

    const results = await reviewPR(db, config, 42);
    const geminiResult = results.find((r) => r.reviewer === 'gemini');
    expect(geminiResult).toEqual({ reviewer: 'gemini', posted: true, skipped: false });
    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining('generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent'),
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'Content-Type': 'application/json',
        }),
      })
    );
    expect(mockedExecSync).toHaveBeenCalledWith(
      expect.stringContaining('gh pr review 42 --repo acme/corp --comment --body "## Gemini Review'),
      expect.any(Object)
    );
  });

  it('skips Gemini review when GEMINI_API_KEY not set', async () => {
    delete process.env.GEMINI_API_KEY;
    mockedIsCommandAvailable.mockImplementation((cmd) => cmd === 'gh');
    mockedExecSync.mockImplementation((cmd: string) => {
      if (cmd.startsWith('gh pr diff')) return 'diff content';
      return '';
    });

    const results = await reviewPR(db, config, 42);
    const geminiResult = results.find((r) => r.reviewer === 'gemini');
    expect(geminiResult).toEqual({ reviewer: 'gemini', posted: false, skipped: true, reason: 'GEMINI_API_KEY not set' });
    expect(consoleWarnSpy).toHaveBeenCalledWith('GEMINI_API_KEY not set, skipping Gemini review');
  });

  it('truncates diff to 80000 chars before sending to Claude API', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    const longDiff = 'a'.repeat(100000);
    mockedIsCommandAvailable.mockImplementation((cmd) => cmd === 'gh');
    mockedExecSync.mockImplementation((cmd: string) => {
      if (cmd.startsWith('gh pr diff')) return longDiff;
      if (cmd.startsWith('gh pr review')) return '';
      return '';
    });

    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ content: [{ text: 'Claude review' }] }),
    });
    global.fetch = mockFetch as unknown as typeof fetch;

    await reviewPR(db, config, 42);
    const callBody = JSON.parse(mockFetch.mock.calls[0][1].body as string);
    expect(callBody.messages[0].content.length).toBeLessThanOrEqual(80000 + 'Review this PR diff and provide structured feedback:\n\n'.length);
  });

  it('prints a summary line to stdout', async () => {
    mockedIsCommandAvailable.mockImplementation((cmd) => cmd === 'gh');
    mockedExecSync.mockImplementation((cmd: string) => {
      if (cmd.startsWith('gh pr diff')) return 'diff content';
      return '';
    });

    await reviewPR(db, config, 42);
    expect(consoleLogSpy).toHaveBeenCalledWith(expect.stringContaining('Reviews:'));
  });
});
