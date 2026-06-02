import { getBackendCommand, getAgentWrapperCommand, selectBackend, routeBackend } from '../../src/zoe/backends';

describe('getBackendCommand', () => {
  it('returns codex command', () => {
    const cmd = getBackendCommand('codex', '/tmp/wt', 'fix bug');
    expect(cmd).toContain('codex -p');
    expect(cmd).toContain('/tmp/wt');
    expect(cmd).toContain('fix bug');
  });

  it('returns claude command', () => {
    const cmd = getBackendCommand('claude', '/tmp/wt', 'fix bug');
    expect(cmd).toContain('claude -p');
    expect(cmd).toContain('/tmp/wt');
    expect(cmd).toContain('fix bug');
  });

  it('returns gemini command referencing wrapper', () => {
    const cmd = getBackendCommand('gemini', '/tmp/wt', 'fix bug');
    expect(cmd).toContain('gemini-wrapper');
    expect(cmd).toContain('node');
    expect(cmd).toContain('/tmp/wt');
    expect(cmd).toContain('fix bug');
  });

  it('escapes task with JSON.stringify', () => {
    const task = 'say "hello"';
    const cmd = getBackendCommand('claude', '/tmp/wt', task);
    expect(cmd).toContain(JSON.stringify(task));
  });

  it('exports PATH for homebrew and local bins', () => {
    const cmd = getBackendCommand('claude', '/tmp/wt', 't');
    expect(cmd).toContain('/opt/homebrew/bin');
    expect(cmd).toContain('/usr/local/bin');
  });

  it('throws on unknown backend', () => {
    expect(() => getBackendCommand('unknown' as any, '/tmp/wt', 't')).toThrow('Unknown backend');
  });

  it('appends codex flags when configured', () => {
    const cmd = getBackendCommand('codex', '/tmp/wt', 'fix bug', {
      maxConcurrentAgents: 1,
      maxRuntimeMinutes: 60,
      maxRetries: 3,
      zoePort: 3001,
      codexModel: 'gpt-5.3-codex',
      codexReasoningEffort: 'high',
      codexBypassApprovals: true,
    });
    expect(cmd).toContain('--model gpt-5.3-codex');
    expect(cmd).toContain('-c "model_reasoning_effort=high"');
    expect(cmd).toContain('--dangerously-bypass-approvals-and-sandbox');
    expect(cmd).toContain('codex -p');
  });

  it('appends claude flags when configured', () => {
    const cmd = getBackendCommand('claude', '/tmp/wt', 'fix bug', {
      maxConcurrentAgents: 1,
      maxRuntimeMinutes: 60,
      maxRetries: 3,
      zoePort: 3001,
      claudeModel: 'claude-opus-4.5',
      claudeSkipPermissions: true,
    });
    expect(cmd).toContain('--model claude-opus-4.5');
    expect(cmd).toContain('--dangerously-skip-permissions');
    expect(cmd).toContain('claude -p');
  });

  it('falls back to generic commands when no flags configured', () => {
    const cmd = getBackendCommand('codex', '/tmp/wt', 'fix bug', {
      maxConcurrentAgents: 1,
      maxRuntimeMinutes: 60,
      maxRetries: 3,
      zoePort: 3001,
    });
    expect(cmd).toBe('export PATH=$PATH:/opt/homebrew/bin:/usr/local/bin && cd "/tmp/wt" && codex -p "fix bug"');
  });
});

describe('getAgentWrapperCommand', () => {
  it('passes backend command as 6th argument', () => {
    const config = {
      maxConcurrentAgents: 1,
      maxRuntimeMinutes: 60,
      maxRetries: 3,
      zoePort: 3001,
      claudeModel: 'claude-opus-4.5',
    };
    const wrapper = getAgentWrapperCommand('zoe-123', 'claude', '/repo/.claude/worktrees/zoe/zoe-123', 'task', '/repo', config);
    expect(wrapper).toContain('run-agent.sh');
    expect(wrapper).toContain('zoe-123');
    expect(wrapper).toContain('claude');
    const parts = wrapper.split(' ');
    // 6th arg (index 5 after bash) should be the JSON-stringified backend command
    expect(parts.some((p) => p.includes('--model'))).toBe(true);
    expect(parts.some((p) => p.includes('claude-opus-4.5'))).toBe(true);
  });

  it('works without config', () => {
    const wrapper = getAgentWrapperCommand('zoe-123', 'codex', '/repo/.claude/worktrees/zoe/zoe-123', 'task', '/repo');
    expect(wrapper).toContain('run-agent.sh');
    expect(wrapper).not.toContain('--model');
  });
});

describe('selectBackend', () => {
  it('cycles round-robin', () => {
    expect(selectBackend('codex')).toBe('claude');
    expect(selectBackend('claude')).toBe('gemini');
    expect(selectBackend('gemini')).toBe('codex');
  });

  it('defaults to codex when no current', () => {
    expect(selectBackend()).toBe('codex');
    expect(selectBackend(undefined)).toBe('codex');
  });
});

describe('routeBackend', () => {
  it('routes design-like tasks to gemini', () => {
    expect(routeBackend('Create a visual layout')).toBe('gemini');
    expect(routeBackend('Design the HTML spec')).toBe('gemini');
  });

  it('routes UI tasks to claude', () => {
    expect(routeBackend('Build the frontend page')).toBe('claude');
    expect(routeBackend('Style the CSS modal button')).toBe('claude');
  });

  it('routes backend tasks to codex', () => {
    expect(routeBackend('Fix API auth bug')).toBe('codex');
    expect(routeBackend('Refactor database layer')).toBe('codex');
  });

  it('falls back to codex for generic tasks', () => {
    expect(routeBackend('Do something useful')).toBe('codex');
    expect(routeBackend('Hello world')).toBe('codex');
  });

  it('prefers gemini over claude when both keywords match', () => {
    // "design" (gemini) and "ui" (claude) both present; gemini has higher priority
    expect(routeBackend('Design the UI layout')).toBe('gemini');
  });

  it('prefers claude over codex when both keywords match', () => {
    // "frontend" (claude) and "backend" (codex) both present; claude has higher priority
    expect(routeBackend('Frontend backend integration')).toBe('claude');
  });
});
