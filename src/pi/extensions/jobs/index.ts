import {existsSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {Type} from 'typebox';
import {
  createBashToolDefinition,
  getAgentDir,
  type BashOperations,
  type ExtensionAPI,
  type ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import {
  CompletionDelivery,
  formatTailPreview,
  readTailPreview,
  registerDeliveryHooks,
} from './delivery.ts';
import {JobsRuntime, PromotedError, pruneRuntimes} from './runtime.ts';
import {JobsPresentation} from './ui.ts';
import {JobSchema, JobsSchema, restore} from './results.ts';
import {
  DEFAULT_TIMEOUT_MS,
  ENTRY_TYPE,
  MAX_RETAINED,
  MAX_TIMEOUT_MS,
  RECORD_TYPE,
  live,
  summary,
  type Job,
} from './protocol.ts';
import {publishActivity, recordId} from '../../src/host/activity.ts';

const BashOutputSchema = Type.Object({
  output: Type.String({
    description: 'Combined stdout and stderr, possibly truncated',
  }),
  truncated: Type.Boolean(),
  full_output_path: Type.Optional(
    Type.String({description: 'Full output, when truncated or backgrounded'}),
  ),
  full_output_error: Type.Optional(
    Type.String({
      description:
        'Why the full output could not be saved, when truncated and saving failed',
    }),
  ),
  exit_code: Type.Optional(
    Type.Number({description: 'Exit code (absent when running in background)'}),
  ),
  wall_time_seconds: Type.Number(),
  job_id: Type.Optional(
    Type.String({
      description: 'Background job ID when started or promoted to background',
    }),
  ),
});

function sessionEnv(ctx: ExtensionContext): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {...process.env};
  delete env.PI_SESSION_ID;
  delete env.PI_SESSION_FILE;
  delete env.PI_PROVIDER;
  delete env.PI_MODEL;
  delete env.PI_REASONING_LEVEL;
  env.PI_SESSION_ID = ctx.sessionManager.getSessionId();
  const sessionFile = ctx.sessionManager.getSessionFile();
  if (sessionFile) env.PI_SESSION_FILE = sessionFile;
  if (ctx.model) {
    env.PI_PROVIDER = ctx.model.provider;
    env.PI_MODEL = ctx.model.id;
  }
  return env;
}

export default function jobs(pi: ExtensionAPI): void {
  let runtime: JobsRuntime | undefined;
  let context: ExtensionContext | undefined;
  let delivery: CompletionDelivery | undefined;
  let presentation: JobsPresentation | undefined;
  const humanStops = new Set<string>();
  /** Redraws the job rows and tells the status owner which jobs still run. */
  const refresh = (): void => {
    presentation?.refresh();
    const items = (runtime?.list() ?? []).filter(live).map(job => ({
      id: recordId('job', job.id),
      title: job.command.split('\n', 1)[0]!,
    }));
    publishActivity(pi.events, 'jobs', items);
  };
  const current = (ctx: ExtensionContext): JobsRuntime => {
    if (ctx.mode !== 'tui' && ctx.mode !== 'rpc')
      throw new Error(
        'Jobs require a kept-alive TUI or RPC session; print/JSON one-shot modes are unsupported',
      );
    if (!runtime) throw new Error('Jobs session is not active');
    return runtime;
  };
  const initialize = (ctx: ExtensionContext): void => {
    presentation?.dispose();
    humanStops.clear();
    context = ctx;
    delivery = new CompletionDelivery(pi, () => context);
    const root = join(getAgentDir(), 'dots', 'jobs');
    if (!runtime)
      try {
        pruneRuntimes(root);
      } catch (error) {
        if (ctx.hasUI)
          ctx.ui.notify(
            `Old job output could not be pruned: ${String(error).slice(0, 256)}`,
            'warning',
          );
      }
    const restored = new Map<string, Job>();
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== 'custom' || entry.customType !== ENTRY_TYPE) continue;
      const job = restore(entry.data);
      if (job) {
        if (!existsSync(job.directory)) job.artifactsEvicted = true;
        restored.set(job.id, job);
        if (restored.size > MAX_RETAINED) {
          const oldest = restored.keys().next().value;
          if (oldest) restored.delete(oldest);
        }
      }
    }
    if (runtime) runtime.replaceHistory([...restored.values()]);
    else
      runtime = new JobsRuntime(
        {
          root,
          persist: job => pi.appendEntry(ENTRY_TYPE, job),
          terminal: job => {
            // A human stop records its eventual outcome without buying a model turn.
            if (humanStops.delete(job.id))
              pi.sendMessage(
                {
                  customType: RECORD_TYPE,
                  content: `${summary(job, readTailPreview(job))}\n`,
                  display: true,
                  details: {id: job.id, state: job.state, job: job},
                },
                {triggerTurn: false},
              );
            else delivery?.record(job);
            refresh();
          },
          error: message => {
            if (context?.hasUI) context.ui.notify(message, 'error');
          },
        },
        [...restored.values()],
      );
    const owned = runtime;
    presentation = new JobsPresentation(ctx, {
      list: () => owned.list(),
      get: id => owned.get(id),
      hasLive: () => owned.hasLive(),
      stop: id => {
        humanStops.add(id);
        try {
          return owned.stop(id);
        } catch (error) {
          humanStops.delete(id);
          throw error;
        }
      },
    });
    refresh();
  };
  pi.on('session_start', (_event, ctx) => initialize(ctx));
  pi.on('session_shutdown', async () => {
    presentation?.dispose(false);
    presentation = undefined;
    humanStops.clear();
    delivery?.close();
    await runtime?.shutdown();
    runtime = undefined;
    publishActivity(pi.events, 'jobs', []);
    context = undefined;
  });
  pi.on('session_before_tree', (_event, ctx) => {
    if (!runtime?.hasLive()) return undefined;
    if (ctx.hasUI)
      ctx.ui.notify(
        'Stop live jobs before navigating the session tree.',
        'warning',
      );
    return {cancel: true};
  });
  pi.on('session_tree', (_event, ctx) => {
    delivery?.close();
    initialize(ctx);
  });
  registerDeliveryHooks(pi, () => delivery);

  const promoteActive = (ctx: ExtensionContext, quietIfEmpty: boolean) => {
    if (!runtime?.hasForeground()) {
      if (!quietIfEmpty && ctx.hasUI)
        ctx.ui.notify('No foreground bash command is running.', 'info');
      return;
    }
    const {promoted, errors} = runtime.promoteForeground('user');
    refresh();
    if (ctx.hasUI) {
      if (promoted.length)
        ctx.ui.notify(
          `Moved ${promoted.length} command${promoted.length > 1 ? 's' : ''} to background (/jobs).`,
          'info',
        );
      if (errors.length)
        ctx.ui.notify(
          `Could not move to background: ${errors.join('; ')}`,
          'warning',
        );
    }
  };

  pi.registerShortcut('ctrl+shift+b', {
    description: 'Move running foreground bash command to background',
    handler: ctx => promoteActive(ctx, true),
  });
  pi.registerCommand('bg', {
    description: 'Move running foreground bash command to background',
    handler: async (_args, ctx) => promoteActive(ctx, false),
  });

  pi.registerTool({
    name: 'bash',
    label: 'bash',
    description:
      'Execute a bash command in the current working directory. Foreground by default: returns stdout and stderr (truncated to last 2000 lines or 50KB). If a foreground timeout expires, the command moves to the background (up to 4 active slots) instead of being killed so you can let it finish or call job_stop. Set background: true only for long-running commands (builds, test suites, rex wait) you want to run asynchronously; completions arrive automatically as events (do not poll job_status). Exiting or reloading the session stops background jobs.',
    promptSnippet:
      'Execute bash commands (foreground by default; background: true for long-running async jobs)',
    promptGuidelines: [
      'You can inspect PI_* environment variables for current model and session details.',
    ],
    parameters: Type.Object({
      command: Type.String({description: 'Shell command to execute'}),
      timeout: Type.Optional(
        Type.Number({
          description:
            'Timeout in seconds. Foreground: moves to background on expiry instead of killing (unless all 4 job slots are full). Background: hard kill limit (default 1800s, max 86400s).',
        }),
      ),
      background: Type.Optional(
        Type.Boolean({
          description:
            'Run asynchronously as a session-owned job without waiting (default false). Use only for long-running commands; use foreground bash for ordinary commands.',
        }),
      ),
      cwd: Type.Optional(
        Type.String({
          description: 'Working directory (optional; defaults to session cwd)',
        }),
      ),
    }),
    outputSchema: BashOutputSchema,
    async execute(id, args, signal, onUpdate, ctx) {
      const resolvedCwd = resolve(ctx.cwd, args.cwd ?? '.');
      if (args.background) {
        let timeoutMs = DEFAULT_TIMEOUT_MS;
        if (args.timeout !== undefined) {
          if (!Number.isFinite(args.timeout) || args.timeout <= 0)
            throw new Error(
              'Invalid timeout: must be a finite number of seconds',
            );
          timeoutMs = Math.round(args.timeout * 1000);
          if (timeoutMs > MAX_TIMEOUT_MS)
            throw new Error(
              `Invalid timeout: maximum is ${MAX_TIMEOUT_MS / 1000} seconds`,
            );
        }
        const job = current(ctx).start(
          args.command,
          resolvedCwd,
          timeoutMs,
          signal,
          sessionEnv(ctx),
        );
        refresh();
        return {
          content: [
            {
              type: 'text',
              text: `${summary(job)}\nRunning in background. Completion arrives as an event; end your turn if nothing else is left, or use job_stop to terminate.`,
            },
          ],
          details: {background: true, job},
          structuredContent: {
            output: '',
            truncated: false,
            full_output_path: `${job.directory}/output.log`,
            wall_time_seconds: 0,
            job_id: job.id,
          },
        };
      }
      const owned =
        (ctx.mode === 'tui' || ctx.mode === 'rpc') &&
        ['darwin', 'linux'].includes(process.platform)
          ? runtime
          : undefined;
      const bashArgs =
        args.timeout !== undefined
          ? {command: args.command, timeout: args.timeout}
          : {command: args.command};
      const spawnHook = (sc: {
        command: string;
        cwd: string;
        env: NodeJS.ProcessEnv;
      }) => ({...sc, cwd: resolvedCwd});
      if (!owned) {
        const stock = createBashToolDefinition(resolvedCwd, {spawnHook});
        return stock.execute(id, bashArgs, signal, onUpdate, ctx);
      }
      const operations: BashOperations = {
        exec: (command, cwd, opts) =>
          owned.runForeground({
            command,
            cwd,
            onData: opts.onData,
            signal: opts.signal,
            timeout: opts.timeout,
            env: opts.env,
          }),
      };
      const foreground = createBashToolDefinition(resolvedCwd, {
        operations,
        spawnHook,
      });
      try {
        return await foreground.execute(id, bashArgs, signal, onUpdate, ctx);
      } catch (error) {
        if (!(error instanceof PromotedError)) throw error;
        refresh();
        const preview = formatTailPreview(
          error.output,
          Buffer.byteLength(error.output),
          `${error.job.directory}/output.log`,
        );
        const why =
          error.reason === 'timeout'
            ? `still running after ${error.timeoutSeconds}s`
            : 'promoted by user';
        const notice = `Moved to background as ${error.job.id} (${why}). Output: ${error.job.directory}/output.log.\nCompletion arrives as an event; use job_stop to terminate or job_status to inspect.`;
        return {
          content: [
            {type: 'text', text: preview ? `${preview}\n\n${notice}` : notice},
          ],
          details: {
            background: true,
            promotedBy: error.reason,
            job: error.job,
          },
          structuredContent: {
            output: error.output,
            truncated: error.truncated,
            full_output_path: `${error.job.directory}/output.log`,
            wall_time_seconds: error.wallTimeSeconds,
            job_id: error.job.id,
          },
        };
      }
    },
  });
  pi.registerTool({
    name: 'job_status',
    label: 'Job status',
    description:
      'Inspect a session-owned background job, or list retained jobs. Completions arrive as events; use this to look inside, not to poll. Unknown historical jobs are never resumed.',
    parameters: Type.Object({id: Type.Optional(Type.String())}),
    outputSchema: JobsSchema,
    async execute(_id, args, _signal, _update, ctx) {
      const r = current(ctx);
      const jobs = args.id ? [r.get(args.id)] : r.list();
      const data = {jobs: jobs};
      return {
        content: [
          {
            type: 'text',
            text:
              jobs.map(job => summary(job)).join('\n\n') || 'No retained jobs.',
          },
        ],
        details: data,
        structuredContent: data,
      };
    },
  });
  pi.registerTool({
    name: 'job_stop',
    label: 'Job stop',
    description:
      'Stop a running background job (idempotent TERM then 3-second group KILL). Returns stopping until exit is observed; cannot control historical jobs.',
    parameters: Type.Object({id: Type.String()}),
    outputSchema: JobSchema,
    async execute(_id, args, _signal, _update, ctx) {
      const job = current(ctx).stop(args.id);
      refresh();
      const data = job;
      return {
        content: [{type: 'text', text: summary(job)}],
        details: data,
        structuredContent: data,
      };
    },
  });
  pi.registerCommand('jobs', {
    description:
      'Inspect or stop jobs in the TUI: /jobs [id]; text inspection in RPC/headless modes',
    handler: async (args, ctx) => {
      if (!runtime) throw new Error('Jobs session is not active');
      if (ctx.mode === 'tui' && ctx.hasUI) {
        await presentation?.open(args.trim() || undefined);
        return;
      }
      const jobs = args.trim() ? [runtime.get(args.trim())] : runtime.list();
      // Headless/RPC inspection remains a bounded, non-waking transcript record.
      pi.sendMessage(
        {
          customType: 'dots-jobs-inspection',
          content:
            jobs.map(job => summary(job)).join('\n\n') || 'No retained jobs.',
          display: true,
          details: {jobs: jobs},
        },
        {triggerTurn: false},
      );
    },
  });
}
