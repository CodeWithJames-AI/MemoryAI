import * as fs from 'fs';
import * as os from 'os';
import type { Agent } from '../../src/zoe/types';
import { extractPatterns, writeSuccessPattern } from '../../src/zoe/patterns';

jest.mock('fs');
jest.mock('os');

describe('extractPatterns', () => {
  const mockReaddirSync = fs.readdirSync as jest.MockedFunction<typeof fs.readdirSync>;
  const mockReadFileSync = fs.readFileSync as jest.MockedFunction<typeof fs.readFileSync>;
  const mockStatSync = fs.statSync as jest.MockedFunction<typeof fs.statSync>;
  const mockHomedir = os.homedir as jest.MockedFunction<typeof os.homedir>;

  beforeEach(() => {
    jest.clearAllMocks();
    mockHomedir.mockReturnValue('/home/testuser');
  });

  it('returns empty string when keywords do not match any files', () => {
    mockReaddirSync.mockReturnValue(['success-auth-1714672800.md'] as any);
    mockReadFileSync.mockReturnValue('Pattern Tags: auth\n## Task\nAuth fix\n## Agent Backend\nclaude\n## Prompt That Worked\nprompt1');
    expect(extractPatterns('deploy to production', 5)).toBe('');
  });

  it('matches by filename tag', () => {
    mockReaddirSync.mockReturnValue(['success-auth-1714672800.md'] as any);
    mockReadFileSync.mockReturnValue('## Task\nAuth fix\n## Agent Backend\nclaude\n## Prompt That Worked\nprompt1');
    const result = extractPatterns('fix auth issue', 5);
    expect(result).toContain('## Pattern: Auth fix');
    expect(result).toContain('- **Agent**: claude');
    expect(result).toContain('- **Prompt**: prompt1');
  });

  it('matches by Pattern Tags line in content', () => {
    mockReaddirSync.mockReturnValue(['success-general-1714672800.md'] as any);
    mockReadFileSync.mockReturnValue('Pattern Tags: authentication, backend\n## Task\nAuth flow\n## Agent Backend\ngpt-4\n## Prompt That Worked\nprompt2');
    const result = extractPatterns('backend authentication', 5);
    expect(result).toContain('## Pattern: Auth flow');
  });

  it('sorts by timestamp descending', () => {
    mockReaddirSync.mockReturnValue([
      'success-auth-1714672800.md',
      'success-auth-1714672900.md',
    ] as any);
    mockReadFileSync.mockImplementation((p: any) => {
      if (p.toString().includes('1714672900')) {
        return '## Task\nNewer\n## Agent Backend\nclaude\n## Prompt That Worked\nprompt newer';
      }
      return '## Task\nOlder\n## Agent Backend\nclaude\n## Prompt That Worked\nprompt older';
    });
    const result = extractPatterns('auth', 5);
    const firstIdx = result.indexOf('Newer');
    const secondIdx = result.indexOf('Older');
    expect(firstIdx).toBeLessThan(secondIdx);
  });

  it('caps results at 5', () => {
    const files = Array.from({ length: 7 }, (_, i) => `success-auth-${1714672800 + i}.md`);
    mockReaddirSync.mockReturnValue(files as any);
    mockReadFileSync.mockReturnValue('## Task\nT\n## Agent Backend\nclaude\n## Prompt That Worked\np');
    const result = extractPatterns('auth', 10);
    const matches = result.match(/## Pattern:/g);
    expect(matches).not.toBeNull();
    expect(matches!.length).toBe(5);
  });

  it('respects count parameter below 5', () => {
    const files = Array.from({ length: 4 }, (_, i) => `success-auth-${1714672800 + i}.md`);
    mockReaddirSync.mockReturnValue(files as any);
    mockReadFileSync.mockReturnValue('## Task\nT\n## Agent Backend\nclaude\n## Prompt That Worked\np');
    const result = extractPatterns('auth', 2);
    const matches = result.match(/## Pattern:/g);
    expect(matches).not.toBeNull();
    expect(matches!.length).toBe(2);
  });

  it('returns empty string when prompts directory does not exist', () => {
    mockReaddirSync.mockImplementation(() => {
      throw new Error('ENOENT');
    });
    expect(extractPatterns('auth', 5)).toBe('');
  });

  it('falls back to fs.statSync mtime when filename has no timestamp', () => {
    mockReaddirSync.mockReturnValue(['success-auth.md'] as any);
    mockReadFileSync.mockReturnValue('## Task\nAuth fix\n## Agent Backend\nclaude\n## Prompt That Worked\nprompt1');
    mockStatSync.mockReturnValue({ mtime: new Date('2024-05-01T00:00:00Z') } as any);
    const result = extractPatterns('auth', 5);
    expect(result).toContain('2024-05-');
  });

  it('returns empty string when task has no keywords', () => {
    expect(extractPatterns('deploy to production', 5)).toBe('');
    expect(mockReaddirSync).not.toHaveBeenCalled();
  });

  it('does not use a YAML parser', () => {
    mockReaddirSync.mockReturnValue(['success-billing-1714672800.md'] as any);
    mockReadFileSync.mockReturnValue('Pattern Tags: billing\n## Task\nBilling fix\n## Agent Backend\nclaude\n## Prompt That Worked\nprompt1');
    const result = extractPatterns('billing', 5);
    expect(result).toContain('## Pattern: Billing fix');
    expect(result).not.toContain('---');
  });
});

describe('writeSuccessPattern', () => {
  const mockHomedir = os.homedir as jest.MockedFunction<typeof os.homedir>;
  const mockMkdirSync = fs.mkdirSync as jest.MockedFunction<typeof fs.mkdirSync>;
  const mockWriteFileSync = fs.writeFileSync as jest.MockedFunction<typeof fs.writeFileSync>;
  const mockReaddirSync = fs.readdirSync as jest.MockedFunction<typeof fs.readdirSync>;
  const mockUnlinkSync = fs.unlinkSync as jest.MockedFunction<typeof fs.unlinkSync>;
  const mockStatSync = fs.statSync as jest.MockedFunction<typeof fs.statSync>;

  beforeEach(() => {
    jest.clearAllMocks();
    mockHomedir.mockReturnValue('/home/testuser');
  });

  function makeAgent(overrides?: Partial<Agent>): Agent {
    return {
      id: 'zoe-123',
      task: 'Fix auth bug',
      repo: '/tmp/repo',
      backend: 'claude',
      status: 'completed',
      tmux_session: null,
      worktree_path: null,
      branch: null,
      pr_number: null,
      spawned_at: 1714672800000,
      completed_at: 1714676400000,
      exit_code: 0,
      retries: 0,
      max_retries: 3,
      auto_respawn: 1,
      respawned_at: null,
      respawn_count: 0,
      enriched_task: 'Enriched: Fix auth bug',
      ...overrides,
    };
  }

  it('writes correct content with tag, backend, elapsed time', () => {
    const nowSec = 1714676400;
    jest.spyOn(Date, 'now').mockReturnValue(nowSec * 1000);

    const agent = makeAgent();
    writeSuccessPattern(agent);

    expect(mockMkdirSync).toHaveBeenCalledWith('/home/testuser/.openclaw/swarm/state/prompts', { recursive: true });
    expect(mockWriteFileSync).toHaveBeenCalledTimes(1);

    const [filePath, content] = mockWriteFileSync.mock.calls[0];
    expect(filePath).toBe(`/home/testuser/.openclaw/swarm/state/prompts/success-${nowSec}-backend.md`);
    expect(content).toContain('## Task\nFix auth bug');
    expect(content).toContain('## Agent Backend\nclaude');
    expect(content).toContain('## Elapsed Time\n3600 seconds');
    expect(content).toContain('## Prompt That Worked\nEnriched: Fix auth bug');
    expect(content).toContain('## Pattern Tags\nbackend');
  });

  it('uses general tag when no keywords match', () => {
    const nowSec = 1714676400;
    jest.spyOn(Date, 'now').mockReturnValue(nowSec * 1000);

    const agent = makeAgent({ task: 'Do something random' });
    writeSuccessPattern(agent);

    const [filePath] = mockWriteFileSync.mock.calls[0];
    expect(filePath).toBe(`/home/testuser/.openclaw/swarm/state/prompts/success-${nowSec}-general.md`);
  });

  it('falls back to task when enriched_task is null', () => {
    jest.spyOn(Date, 'now').mockReturnValue(1714676400000);

    const agent = makeAgent({ enriched_task: null });
    writeSuccessPattern(agent);

    const [, content] = mockWriteFileSync.mock.calls[0];
    expect(content).toContain('## Prompt That Worked\nFix auth bug');
  });

  it('enforces retention by deleting old files when over 100', () => {
    jest.spyOn(Date, 'now').mockReturnValue(1714676400000);

    const files = Array.from({ length: 101 }, (_, i) => `success-auth-${1714672800 + i}.md`);
    mockReaddirSync.mockReturnValue(files as any);
    mockStatSync.mockImplementation((p: any) => {
      const match = p.toString().match(/success-auth-(\d+)\.md/);
      if (match) {
        return { mtime: new Date(parseInt(match[1], 10) * 1000) } as any;
      }
      return { mtime: new Date(0) } as any;
    });

    const agent = makeAgent();
    writeSuccessPattern(agent);

    expect(mockUnlinkSync).toHaveBeenCalled();
  });

  it('returns the written filename', () => {
    jest.spyOn(Date, 'now').mockReturnValue(1714676400000);

    const agent = makeAgent();
    const result = writeSuccessPattern(agent);

    expect(result).toBe('/home/testuser/.openclaw/swarm/state/prompts/success-1714676400-backend.md');
  });
});
