import fs from 'fs';
import path from 'path';
import os from 'os';

describe('workspace-tools', () => {
  let tmpDir: string;
  let workspaceTools: typeof import('../../src/zoe/workspace-tools');

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zoe-workspace-test-'));
    jest.isolateModules(() => {
      jest.doMock('os', () => ({
        ...jest.requireActual('os'),
        homedir: () => tmpDir,
      }));
      workspaceTools = jest.requireActual('../../src/zoe/workspace-tools');
    });
  });

  afterEach(() => {
    jest.dontMock('os');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('readWorkspaceFile', () => {
    it('reads an existing workspace file', () => {
      const workspaceDir = path.join(tmpDir, '.openclaw', 'workspace');
      fs.mkdirSync(workspaceDir, { recursive: true });
      fs.writeFileSync(path.join(workspaceDir, 'SOUL.md'), 'I am Zoe', 'utf-8');

      const content = workspaceTools.readWorkspaceFile('SOUL.md');
      expect(content).toBe('I am Zoe');
    });

    it('throws when file does not exist', () => {
      expect(() => workspaceTools.readWorkspaceFile('NONEXISTENT.md')).toThrow(
        'Workspace file not found: NONEXISTENT.md'
      );
    });
  });

  describe('listWorkspaceFiles', () => {
    it('returns sorted markdown filenames', () => {
      const workspaceDir = path.join(tmpDir, '.openclaw', 'workspace');
      fs.mkdirSync(workspaceDir, { recursive: true });
      fs.writeFileSync(path.join(workspaceDir, 'Z.md'), 'z', 'utf-8');
      fs.writeFileSync(path.join(workspaceDir, 'A.md'), 'a', 'utf-8');
      fs.writeFileSync(path.join(workspaceDir, 'B.txt'), 'not md', 'utf-8');

      const files = workspaceTools.listWorkspaceFiles();
      expect(files).toEqual(['A.md', 'Z.md']);
    });

    it('returns empty array when workspace dir does not exist', () => {
      const files = workspaceTools.listWorkspaceFiles();
      expect(files).toEqual([]);
    });
  });

  describe('writeMemory', () => {
    it('appends an entry to MEMORY.md with timestamp', () => {
      const result = workspaceTools.writeMemory('Learned something new');
      expect(result).toMatch(/Appended memory entry at/);

      const workspaceDir = path.join(tmpDir, '.openclaw', 'workspace');
      const memoryPath = path.join(workspaceDir, 'MEMORY.md');
      const content = fs.readFileSync(memoryPath, 'utf-8');
      expect(content).toContain('Learned something new');
      expect(content).toMatch(/## \d{4}-\d{2}-\d{2}T/);
    });

    it('appends multiple entries', () => {
      workspaceTools.writeMemory('First');
      workspaceTools.writeMemory('Second');

      const workspaceDir = path.join(tmpDir, '.openclaw', 'workspace');
      const memoryPath = path.join(workspaceDir, 'MEMORY.md');
      const content = fs.readFileSync(memoryPath, 'utf-8');
      expect(content).toContain('First');
      expect(content).toContain('Second');
    });
  });

  describe('writeWorkspaceFile', () => {
    it('writes a new workspace file', () => {
      const result = workspaceTools.writeWorkspaceFile('IDENTITY.md', 'Zoe is an orchestrator');
      expect(result).toContain('Wrote IDENTITY.md');
      expect(result).toContain('22 chars');

      const workspaceDir = path.join(tmpDir, '.openclaw', 'workspace');
      const content = fs.readFileSync(path.join(workspaceDir, 'IDENTITY.md'), 'utf-8');
      expect(content).toBe('Zoe is an orchestrator');
    });

    it('overwrites an existing file', () => {
      const workspaceDir = path.join(tmpDir, '.openclaw', 'workspace');
      fs.mkdirSync(workspaceDir, { recursive: true });
      fs.writeFileSync(path.join(workspaceDir, 'TEST.md'), 'old', 'utf-8');

      workspaceTools.writeWorkspaceFile('TEST.md', 'new');
      const content = fs.readFileSync(path.join(workspaceDir, 'TEST.md'), 'utf-8');
      expect(content).toBe('new');
    });
  });
});
