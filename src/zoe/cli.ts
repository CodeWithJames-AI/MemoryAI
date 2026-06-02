import { spawnAgent } from './spawn';
import { killAgent } from './kill';
import { cleanupAgents } from './cleanup';
import { runRalph } from './ralph';
import { runHeartbeat } from './heartbeat';
import { runDaemon } from './server';
import { getDb, getAllAgents } from './db';
import { readSwarmConfig } from './config';
import { reviewPR } from './review';
import { sendNotification } from './notify';
import { extractPatterns } from './patterns';
import { scanGitLog } from './scan-git';
import { runHealthChecks, checkDone } from './check';
import { setupCron } from './cron';
import { redirectAgent } from './redirect';
import { ZoeHarness } from './harness';
import { TelegramBot } from './telegram-bot';
import { runAgentDaemon } from './agent-daemon';
import readline from 'readline';

function printUsage(): void {
  console.log(`
Usage: zoe <command> [options]

Commands:
  spawn --task "..." [--backend codex|claude|gemini] [--repo path]   Spawn a new agent
  status                                                        List active agents
  kill --id <agent-id>                                          Kill an agent
  redirect --id <agent-id> --message "..." [--enter]             Send keys to a running agent
  cleanup                                                       Remove orphans and stale agents
  heartbeat --type <sentry|git|obsidian>                          Run a heartbeat scan
  ralph --task "..." [--repo path]                              Run Ralph Loop V2
  metrics                                                       Show success/failure rates
  review --pr N --repo PATH                                      Review a PR with Codex + Claude
  notify --event TYPE --agent-id ID                              Send notification for agent event
  patterns --task "..." [--count N]                              Extract success patterns
  scan-git [--repo PATH] [--dry-run]                             Scan today's merged PRs
  check                                                          Health-check running agents
  check-done --pr N --repo PATH                                  Check PR definition-of-done
  setup-cron                                                     Register Zoe cron jobs
  chat                                                          Start interactive chat with Zoe
  telegram                                                      Start Telegram bot polling
  agent                                                         Start full agent daemon (HTTP + Telegram + heartbeats)
  --daemon [--port N]                                           Start HTTP server only

Examples:
  zoe chat
  zoe telegram
  zoe agent
  zoe spawn --backend codex --task "Fix auth bug"
  zoe status
  zoe kill --id zoe-1714672800-a3f9
  zoe cleanup
  zoe ralph --task "Refactor utils" --repo /Users/alaxise/repo/MemoryAI
  zoe review --pr 42 --repo /Users/alaxise/repo/MemoryAI
  zoe patterns --task "fix auth bug" --count 3
  zoe scan-git --dry-run
  zoe check
  zoe setup-cron
  zoe --daemon --port 3001
`);
}

export async function runCli(argv: string[]): Promise<void> {
  const args = argv.slice(2);
  if (args.length === 0) {
    printUsage();
    process.exit(0);
  }

  const command = args[0];
  const flags: Record<string, string | boolean> = {};

  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    }
  }

  const db = getDb();
  const config = readSwarmConfig();

  switch (command) {
    case 'spawn': {
      const backend = flags.backend as string | undefined;
      const task = flags.task as string | undefined;
      const repo = flags.repo as string | undefined;
      if (!task) {
        console.error('Error: --task is required');
        process.exit(1);
      }
      if (!backend && !config.smartRouting) {
        console.error('Error: --backend is required when smartRouting is disabled');
        process.exit(1);
      }
      const resolvedBackend = (backend || 'codex') as 'codex' | 'claude' | 'gemini';
      if (backend && resolvedBackend !== 'codex' && resolvedBackend !== 'claude' && resolvedBackend !== 'gemini') {
        console.error('Error: --backend must be codex, claude, or gemini');
        process.exit(1);
      }
      const agent = await spawnAgent(db, config, resolvedBackend, task, repo);
      console.log(`Spawned agent: ${agent.id}`);
      break;
    }

    case 'status': {
      const agents = getAllAgents(db);
      const running = agents.filter((a) => a.status === 'running');
      console.log(`Zoe agents: ${running.length} running / ${agents.length} total`);
      for (const agent of agents.slice(0, 20)) {
        const runtime = agent.spawned_at
          ? Math.floor((Date.now() - agent.spawned_at) / 1000)
          : 0;
        console.log(
          `  [${agent.status}] ${agent.id} | ${agent.backend} | ${runtime}s | ${agent.task.slice(0, 50)}`
        );
      }
      break;
    }

    case 'kill': {
      const id = flags.id as string | undefined;
      if (!id) {
        console.error('Error: --id is required');
        process.exit(1);
      }
      await killAgent(db, id);
      console.log(`Killed agent: ${id}`);
      break;
    }

    case 'redirect': {
      const id = flags.id as string | undefined;
      const message = flags.message as string | undefined;
      const enter = flags.enter === true;
      if (!id || !message) {
        console.error('Error: --id and --message are required');
        process.exit(1);
      }
      await redirectAgent(db, id, message, enter);
      console.log(`Redirected to agent: ${id}`);
      break;
    }

    case 'cleanup': {
      const result = await cleanupAgents(db, config);
      console.log(`Cleanup complete: ${result.removed} removed, ${result.markedFailed} marked failed`);
      break;
    }

    case 'heartbeat': {
      const type = flags.type as string | undefined;
      if (!type || !['sentry', 'git', 'obsidian'].includes(type)) {
        console.error('Error: --type must be sentry, git, or obsidian');
        process.exit(1);
      }
      await runHeartbeat(db, config, type as 'sentry' | 'git' | 'obsidian');
      break;
    }

    case 'ralph': {
      const task = flags.task as string | undefined;
      const repo = flags.repo as string | undefined;
      if (!task) {
        console.error('Error: --task is required');
        process.exit(1);
      }
      const result = await runRalph(db, config, task, repo);
      console.log(`Ralph result: ${result.status} after ${result.attempts} attempt(s)`);
      break;
    }

    case 'metrics': {
      const agents = getAllAgents(db);
      const completed = agents.filter((a) => a.status === 'completed');
      const failed = agents.filter((a) => a.status === 'failed');
      const totalRuntime = completed.reduce((sum, a) => {
        if (a.spawned_at && a.completed_at) {
          return sum + (a.completed_at - a.spawned_at);
        }
        return sum;
      }, 0);
      const avgRuntime = completed.length > 0 ? Math.floor(totalRuntime / completed.length / 1000) : 0;

      console.log(`Zoe Metrics`);
      console.log(`  Total agents: ${agents.length}`);
      console.log(`  Completed: ${completed.length}`);
      console.log(`  Failed: ${failed.length}`);
      console.log(`  Success rate: ${completed.length + failed.length > 0 ? Math.round((completed.length / (completed.length + failed.length)) * 100) : 0}%`);
      console.log(`  Avg runtime: ${avgRuntime}s`);
      break;
    }

    case 'review': {
      const pr = flags.pr ? parseInt(flags.pr as string, 10) : NaN;
      const repo = flags.repo as string | undefined;
      if (!pr || isNaN(pr)) {
        console.error('Error: --pr is required');
        process.exit(1);
      }
      const results = await reviewPR(db, config, pr, repo);
      console.log(`Reviews: ${results.map((r) => `${r.reviewer} ${r.posted ? 'posted' : 'skipped'}`).join(', ')}`);
      break;
    }

    case 'notify': {
      const event = flags.event as string | undefined;
      const agentId = flags['agent-id'] as string | undefined;
      if (!event || !agentId) {
        console.error('Error: --event and --agent-id are required');
        process.exit(1);
      }
      const result = await sendNotification(config, event, agentId);
      console.log(`Notification sent: ${result.sent} (${result.method || 'none'})`);
      break;
    }

    case 'patterns': {
      const task = flags.task as string | undefined;
      const count = flags.count ? parseInt(flags.count as string, 10) : 3;
      if (!task) {
        console.error('Error: --task is required');
        process.exit(1);
      }
      const output = extractPatterns(task, count);
      if (output) {
        console.log(output);
      }
      break;
    }

    case 'scan-git': {
      const repo = flags.repo as string | undefined;
      const dryRun = flags['dry-run'] === true;
      const result = await scanGitLog(db, config, repo, dryRun);
      console.log(`Scan complete: ${result.prs.length} PRs, ${result.spawned} agent(s) spawned`);
      break;
    }

    case 'check': {
      await runHealthChecks(db, config);
      break;
    }

    case 'check-done': {
      const pr = flags.pr ? parseInt(flags.pr as string, 10) : NaN;
      const repo = flags.repo as string | undefined;
      if (!pr || isNaN(pr)) {
        console.error('Error: --pr is required');
        process.exit(1);
      }
      const result = await checkDone(db, config, pr, repo);
      console.log(`Check done: ${result.passed ? 'PASSED' : 'FAILED'} (exit ${result.exitCode})`);
      if (result.failures.length > 0) {
        for (const failure of result.failures) {
          console.log(`  - ${failure}`);
        }
      }
      process.exit(result.exitCode);
      break;
    }

    case 'setup-cron': {
      const binaryPath = flags['binary-path'] as string | undefined;
      const result = await setupCron(binaryPath);
      console.log(`Cron setup complete: ${result.added} added, ${result.removed} removed`);
      for (const entry of result.entries) {
        console.log(`  ${entry}`);
      }
      break;
    }

    case 'chat': {
      const harness = new ZoeHarness(db, config, undefined, true, 'cli');
      const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
        prompt: '\u001b[36mZoe\u003e \u001b[0m',
      });

      console.log('Zoe: Hello! I\'m Zoe, your swarm orchestrator. Type a message or "/exit" to quit.');
      console.log('Commands: /status, /reset, /help');
      rl.prompt();

      let processing = false;
      rl.on('line', async (line) => {
        if (processing) return;
        processing = true;
        const text = line.trim();
        if (!text) {
          rl.prompt();
          processing = false;
          return;
        }
        if (text.toLowerCase() === '/exit' || text.toLowerCase() === '/quit') {
          console.log('Zoe: Goodbye!');
          rl.close();
          process.exit(0);
        }
        if (text.toLowerCase() === '/help') {
          console.log('Commands:');
          console.log('  /status  - List active agents');
          console.log('  /reset   - Clear conversation history');
          console.log('  /exit    - Quit');
          rl.prompt();
          processing = false;
          return;
        }
        if (text.toLowerCase() === '/status') {
          const agents = getAllAgents(db);
          const running = agents.filter((a) => a.status === 'running');
          console.log(`Agents: ${running.length} running / ${agents.length} total`);
          for (const agent of agents.slice(0, 10)) {
            console.log(`  [${agent.status}] ${agent.id} | ${agent.backend} | ${agent.task.slice(0, 40)}`);
          }
          rl.prompt();
          processing = false;
          return;
        }
        if (text.toLowerCase() === '/reset') {
          harness.reset(true);
          console.log('Zoe: Conversation history cleared.');
          rl.prompt();
          processing = false;
          return;
        }
        try {
          const reply = await harness.processMessage(text);
          console.log(`\u001b[32mZoe:\u001b[0m ${reply}`);
        } catch (err) {
          console.error('\u001b[31mError:\u001b[0m', (err as Error).message);
        }
        rl.prompt();
        processing = false;
      });

      await new Promise(() => {});
      break;
    }

    case 'telegram': {
      const bot = new TelegramBot(db, config);
      await bot.startPolling();
      break;
    }

    case 'agent': {
      const daemon = await runAgentDaemon(db, config);
      process.on('SIGINT', () => daemon.stop());
      process.on('SIGTERM', () => daemon.stop());
      await new Promise(() => {});
      break;
    }

    case '--daemon':
    case 'daemon': {
      const port = flags.port ? parseInt(flags.port as string, 10) : config.zoePort;
      await runDaemon(db, config, port);
      break;
    }

    default:
      console.error(`Unknown command: ${command}`);
      printUsage();
      process.exit(1);
  }
}

if (require.main === module) {
  runCli(process.argv).catch((err) => {
    console.error('Unhandled error:', err);
    process.exit(1);
  });
}
