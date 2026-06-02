import { enrichPromptWithObsidian } from '../../src/zoe/obsidian-context';
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';

jest.mock('child_process');
jest.mock('fs');

describe('enrichPromptWithObsidian', () => {
  const mockVaultPath = '/fake/vault';

  beforeEach(() => {
    jest.clearAllMocks();
    (execSync as jest.Mock).mockImplementation((cmd: string) => {
      if (cmd.includes('obsidian-cli print-default')) {
        return `Default vault path: ${mockVaultPath}\n`;
      }
      return '';
    });
  });

  it('returns original task when vault not found', () => {
    (execSync as jest.Mock).mockImplementation(() => {
      throw new Error('not found');
    });
    (fs.existsSync as jest.Mock).mockReturnValue(false);
    const result = enrichPromptWithObsidian('Fix auth bug');
    expect(result).toBe('Fix auth bug');
  });

  it('returns original task when no recent notes match', () => {
    (fs.existsSync as jest.Mock).mockImplementation((p: string) => {
      if (p === mockVaultPath) return true;
      return false;
    });
    (fs.readdirSync as jest.Mock).mockReturnValue([
      { name: 'old.md', isFile: () => true, isDirectory: () => false },
    ]);
    (fs.statSync as jest.Mock).mockReturnValue({ mtimeMs: Date.now() - 14 * 24 * 3600 * 1000 });

    const result = enrichPromptWithObsidian('Fix auth bug');
    expect(result).toBe('Fix auth bug');
  });

  it('appends matching note snippets when keywords match', () => {
    (fs.existsSync as jest.Mock).mockImplementation((p: string) => {
      if (p === mockVaultPath) return true;
      if (p === path.join(mockVaultPath, 'notes')) return true;
      return false;
    });
    (fs.readdirSync as jest.Mock).mockImplementation((dir: string) => {
      if (dir === mockVaultPath) {
        return [{ name: 'notes', isFile: () => false, isDirectory: () => true }];
      }
      if (dir === path.join(mockVaultPath, 'notes')) {
        return [{ name: 'auth.md', isFile: () => true, isDirectory: () => false }];
      }
      return [];
    });
    (fs.statSync as jest.Mock).mockReturnValue({ mtimeMs: Date.now() });
    (fs.readFileSync as jest.Mock).mockReturnValue(
      '# Authentication Notes\n\nUse bcrypt for password hashing.\nNever store plaintext tokens.'
    );

    const result = enrichPromptWithObsidian('Fix auth bug');
    expect(result).toContain('Fix auth bug');
    expect(result).toContain('[OBSIDIAN CONTEXT]');
    expect(result).toContain('Authentication Notes');
    expect(result).toContain('bcrypt');
  });

  it('returns original task for generic input with no meaningful keywords', () => {
    (fs.existsSync as jest.Mock).mockReturnValue(true);
    (fs.readdirSync as jest.Mock).mockReturnValue([]);

    const result = enrichPromptWithObsidian('Do it');
    expect(result).toBe('Do it');
  });
});
