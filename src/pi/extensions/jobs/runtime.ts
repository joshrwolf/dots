import {fork, type ChildProcess} from 'node:child_process';
import {mkdirSync, readdirSync, rmSync, statSync} from 'node:fs';
import {constants as osConstants} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {
  DEFAULT_TIMEOUT_MS,
  MAX_JOBS,
  MAX_RETAINED,
  MAX_TIMEOUT_MS,
  TAIL_BYTES,
  emptyFacts,
  live,
  snapshot,
  type Job,
  type OwnerMessage,
  type SupervisorMessage,
} from './protocol.ts';

export class PromotedError extends Error {
  readonly job: Job;
  readonly reason: 'user' | 'timeout';
  readonly output: string;
  readonly truncated: boolean;
  readonly timeoutSeconds: number | undefined;
  readonly wallTimeSeconds: number;

  constructor(
    job: Job,
    reason: 'user' | 'timeout',
    output: string,
    truncated: boolean,
    timeoutSeconds: number | undefined,
    wallTimeSeconds: number,
  ) {
    super(`Promoted to background job ${job.id}`);
    this.name = 'PromotedError';
    this.job = job;
    this.reason = reason;
    this.output = output;
    this.truncated = truncated;
    this.timeoutSeconds = timeoutSeconds;
    this.wallTimeSeconds = wallTimeSeconds;
  }
}

export interface ForegroundOptions {
  command: string;
  cwd: string;
  onData: (data: Buffer) => void;
  signal?: AbortSignal | undefined;
  timeout?: number | undefined;
  env?: NodeJS.ProcessEnv | undefined;
}

/** Other runtimes' job output is kept this long after their last job started; a job runs at most a day. */
export const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Removes the job directories of runtimes whose last job started before the
 * retention period, so their jobs have long ended. A missing root has nothing to prune.
 */
export function pruneRuntimes(root: string, now = Date.now()): void {
  let entries;
  try {
    entries = readdirSync(root, {withFileTypes: true});
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const directory = join(root, entry.name);
    if (now - statSync(directory).mtimeMs >= RETENTION_MS)
      rmSync(directory, {recursive: true, force: true});
  }
}

interface Handle {
  child: ChildProcess;
  exited: Promise<void>;
  recorded: boolean;
  lastReport: number;
}
interface ForegroundRun {
  readonly id: string;
  readonly job: Job;
  readonly handle: Handle;
  readonly startedPerf: number;
  readonly timeoutSeconds: number | undefined;
  state: 'running' | 'promoted' | 'aborted' | 'timed-out' | 'exited';
  tail: Buffer;
  totalBytes: number;
  cleanup: () => void;
  reject: (error: Error) => void;
}
export interface RuntimeOptions {
  root: string;
  persist: (job: Job) => void;
  terminal: (job: Job) => void;
  error: (message: string) => void;
}

/** One session runtime. Historical records never acquire handles or deletion authority. */
export class JobsRuntime {
  private readonly jobs = new Map<string, Job>();
  private readonly handles = new Map<string, Handle>();
  private readonly foreground = new Map<string, ForegroundRun>();
  private readonly owned = new Set<string>();
  private readonly finalized = new Set<string>();
  private readonly directory: string;
  private readonly options: RuntimeOptions;
  private closed = false;
  private watchdog: ReturnType<typeof setInterval> | undefined;

  constructor(options: RuntimeOptions, restored: readonly Job[] = []) {
    this.options = options;
    this.directory = join(options.root, randomUUID());
    for (const job of restored.slice(-MAX_RETAINED)) this.jobs.set(job.id, job);
  }
  /** Tree navigation changes visible history, not the runtime's storage budget.
   * Off-branch artifacts remain reserved; we conservatively do not evict them.
   */
  replaceHistory(restored: readonly Job[]): void {
    if (this.handles.size)
      throw new Error('Cannot replace job history with live jobs');
    this.jobs.clear();
    for (const job of restored.slice(-MAX_RETAINED)) this.jobs.set(job.id, job);
  }
  list(): Job[] {
    return [...this.jobs.values()].map(snapshot);
  }
  get(id: string): Job {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`Unknown job: ${id}`);
    return snapshot(job);
  }
  hasLive(): boolean {
    return this.handles.size > 0;
  }
  hasForeground(): boolean {
    for (const run of this.foreground.values())
      if (run.state === 'running') return true;
    return false;
  }
  private ensureWatchdog(): void {
    if (this.watchdog) return;
    this.watchdog = setInterval(() => {
      for (const [jobId, h] of this.handles) {
        const j = this.jobs.get(jobId);
        if (j && !h.recorded && Date.now() - h.lastReport > 15_000) {
          j.state = 'unknown';
          j.observationLoss =
            'Supervisor stopped reporting; cleanup cannot be established (no numeric PID fallback)';
          this.changed(j, true);
        }
      }
    }, 5000);
  }
  private ensureArtifactBudget(): void {
    // Never scan old runtime directories, or use age as evidence of safety.
    if (this.owned.size < MAX_RETAINED) return;
    const evict = [...this.jobs.values()].find(
      j =>
        this.owned.has(j.id) &&
        this.finalized.has(j.id) &&
        j.state === 'finished' &&
        !this.handles.has(j.id) &&
        !j.observationLoss,
    );
    if (!evict)
      throw new Error(
        'Job artifact budget exhausted (16 retained/reserved directories); uncertain jobs cannot be evicted',
      );
    // Deletion authority comes from generated runtime paths, never restored data.
    rmSync(join(this.directory, evict.id), {recursive: true, force: true});
    evict.artifactsEvicted = true;
    this.save(evict);
    this.owned.delete(evict.id);
    this.finalized.delete(evict.id);
    this.jobs.delete(evict.id);
  }
  private finishManagedExit(
    id: string,
    job: Job,
    code: number | null,
    exitSignal: NodeJS.Signals | null,
  ): void {
    job.supervisorExit = {code, signal: exitSignal};
    job.finishedAt = Date.now();
    const expected = job.facts.killIntent && exitSignal === 'SIGKILL';
    job.state = expected ? 'finished' : 'unknown';
    if (!expected)
      job.observationLoss ??=
        'Supervisor exited without observed group-KILL intent; descendants may survive';
    else if (!job.observationLoss) this.finalized.add(id);
    this.changed(job, true);
    this.handles.delete(id);
    if (!this.handles.size) {
      clearInterval(this.watchdog);
      this.watchdog = undefined;
    }
  }
  private save(job: Job): void {
    try {
      this.options.persist(snapshot(job));
    } catch (error) {
      this.options.error(
        `Job state could not be persisted: ${String(error).slice(0, 256)}`,
      );
    }
  }
  private changed(job: Job, terminal = false): void {
    if (this.closed) return;
    this.save(job);
    const handle = this.handles.get(job.id);
    if (terminal && !handle?.recorded) {
      if (handle) handle.recorded = true;
      try {
        this.options.terminal(snapshot(job));
      } catch (error) {
        this.options.error(
          `Job notification failed (not retried): ${String(error).slice(0, 256)}`,
        );
      }
    }
  }

  start(
    command: string,
    cwd: string,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    signal?: AbortSignal,
    env?: NodeJS.ProcessEnv,
  ): Job {
    if (this.closed) throw new Error('Jobs runtime is closed');
    if (!['darwin', 'linux'].includes(process.platform))
      throw new Error('Jobs require macOS or Linux');
    if (!command.trim() || command.length > 8192)
      throw new Error('Command must contain 1–8192 characters');
    if (
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > MAX_TIMEOUT_MS
    )
      throw new Error('timeoutMs must be 1–86400000');
    cwd = resolve(cwd);
    if (cwd.length > 4096 || !statSync(cwd).isDirectory())
      throw new Error('cwd must be an existing directory');
    if (signal?.aborted) throw new Error('Job admission aborted');
    if (this.handles.size >= MAX_JOBS)
      throw new Error('At most four jobs may be active');
    this.ensureArtifactBudget();
    const id = `j-${randomUUID()}`;
    const directory = join(this.directory, id);
    mkdirSync(directory, {recursive: true, mode: 0o700});
    const job: Job = {
      version: 1,
      id,
      command,
      cwd,
      directory,
      timeoutMs,
      startedAt: Date.now(),
      finishedAt: null,
      state: 'accepted',
      stopIntent: null,
      facts: emptyFacts(),
      supervisorExit: null,
      observationLoss: null,
      artifactsEvicted: false,
    };
    this.jobs.set(id, job);
    this.owned.add(id);
    // Admission is synchronous: reserve and persist before dispatch. An aborted
    // caller after this point does not own this job's lifetime.
    try {
      this.options.persist(snapshot(job));
    } catch (error) {
      this.jobs.delete(id);
      this.owned.delete(id);
      rmSync(directory, {recursive: true, force: true});
      throw error;
    }
    const receipt = snapshot(job);
    try {
      // Node strips the supervisor's types itself; the host's own execArgv is not the supervisor's.
      const child = fork(
        fileURLToPath(new URL('./supervisor.ts', import.meta.url)),
        [],
        {
          detached: true,
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
          execArgv: [],
          ...(env ? {env} : {}),
        },
      );
      let exited!: () => void;
      const handle: Handle = {
        child,
        exited: new Promise<void>(resolve => {
          exited = resolve;
        }),
        recorded: false,
        lastReport: Date.now(),
      };
      this.handles.set(id, handle);
      child.on('error', error => {
        job.observationLoss = `Supervisor IPC/spawn error: ${error.message.slice(0, 512)}`;
        this.send(job, handle, {type: 'stop', reason: 'owner-shutdown'});
      });
      child.on('message', (raw: unknown) => {
        if (!raw || typeof raw !== 'object' || !('type' in raw)) return;
        const message = raw as SupervisorMessage;
        handle.lastReport = Date.now();
        if (message.type === 'ready') {
          if (this.closed) {
            this.send(job, handle, {type: 'stop', reason: 'owner-shutdown'});
            return;
          }
          if (job.stopIntent) {
            this.send(job, handle, {type: 'stop', reason: job.stopIntent});
            return;
          }
          this.send(job, handle, {
            type: 'start',
            command,
            cwd,
            directory,
            timeoutMs,
          });
          job.state = 'running';
          this.changed(job);
        } else if (message.type === 'facts') {
          job.facts = message.facts;
          if (job.facts.reason && live(job)) job.state = 'stopping';
          // Periodic snapshots are ephemeral. Persist transitions, not one entry/second.
        }
      });
      child.on('exit', (code, exitSignal) => {
        this.finishManagedExit(id, job, code, exitSignal);
        exited();
      });
      this.ensureWatchdog();
    } catch (error) {
      job.state = 'unknown';
      job.observationLoss = `Supervisor dispatch failed: ${String(error).slice(0, 512)}`;
      this.changed(job, true);
    }
    return receipt;
  }

  runForeground(
    options: ForegroundOptions,
  ): Promise<{exitCode: number | null}> {
    const {command, onData, signal, timeout, env} = options;
    if (this.closed) return Promise.reject(new Error('Jobs runtime is closed'));
    if (!['darwin', 'linux'].includes(process.platform))
      return Promise.reject(new Error('Jobs require macOS or Linux'));
    if (signal?.aborted) return Promise.reject(new Error('aborted'));
    if (command.length > 8192)
      return Promise.reject(
        new Error('Command must contain 1–8192 characters'),
      );
    let timeoutMs: number | undefined;
    if (timeout !== undefined) {
      if (!Number.isFinite(timeout) || timeout <= 0)
        return Promise.reject(
          new Error('Invalid timeout: must be a finite number of seconds'),
        );
      timeoutMs = Math.round(timeout * 1000);
      if (timeoutMs > MAX_TIMEOUT_MS)
        return Promise.reject(
          new Error(
            `Invalid timeout: maximum is ${MAX_TIMEOUT_MS / 1000} seconds`,
          ),
        );
    }
    const cwd = resolve(options.cwd);
    try {
      if (cwd.length > 4096 || !statSync(cwd).isDirectory())
        return Promise.reject(
          new Error(
            `Working directory does not exist: ${cwd}\nCannot execute bash commands.`,
          ),
        );
    } catch {
      return Promise.reject(
        new Error(
          `Working directory does not exist: ${cwd}\nCannot execute bash commands.`,
        ),
      );
    }
    const id = `j-${randomUUID()}`;
    const directory = join(this.directory, id);
    mkdirSync(directory, {recursive: true, mode: 0o700});
    const startedPerf = performance.now();
    const job: Job = {
      version: 1,
      id,
      command,
      cwd,
      directory,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      startedAt: Date.now(),
      finishedAt: null,
      state: 'running',
      stopIntent: null,
      facts: emptyFacts(),
      supervisorExit: null,
      observationLoss: null,
      artifactsEvicted: false,
    };
    return new Promise((resolvePromise, rejectPromise) => {
      let child: ChildProcess;
      try {
        child = fork(
          fileURLToPath(new URL('./supervisor.ts', import.meta.url)),
          [],
          {
            detached: true,
            stdio: ['ignore', 'pipe', 'ignore', 'ipc'],
            execArgv: [],
            ...(env ? {env} : {}),
          },
        );
      } catch (error) {
        rmSync(directory, {recursive: true, force: true});
        rejectPromise(
          error instanceof Error ? error : new Error(String(error)),
        );
        return;
      }
      let exited!: () => void;
      const handle: Handle = {
        child,
        exited: new Promise<void>(resolve => {
          exited = resolve;
        }),
        recorded: false,
        lastReport: Date.now(),
      };
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      const onAbort = () => {
        if (run.state !== 'running') return;
        run.state = 'aborted';
        run.cleanup();
        this.send(job, handle, {type: 'stop', reason: 'stop'});
      };
      const run: ForegroundRun = {
        id,
        job,
        handle,
        startedPerf,
        timeoutSeconds: timeout,
        state: 'running',
        tail: Buffer.alloc(0),
        totalBytes: 0,
        cleanup: () => {
          if (timeoutHandle) {
            clearTimeout(timeoutHandle);
            timeoutHandle = undefined;
          }
          if (signal) signal.removeEventListener('abort', onAbort);
        },
        reject: rejectPromise,
      };
      this.foreground.set(id, run);
      if (signal) {
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, {once: true});
      }
      if (timeoutMs !== undefined) {
        timeoutHandle = setTimeout(() => {
          if (run.state !== 'running') return;
          try {
            this.promoteRun(run, 'timeout');
          } catch {
            // Slots or budget full: fall back to stock timeout kill.
            run.state = 'timed-out';
            run.cleanup();
            this.send(job, handle, {type: 'stop', reason: 'timeout'});
          }
        }, timeoutMs);
      }
      child.stdout?.on('data', (chunk: Buffer) => {
        if (run.state !== 'running') return;
        run.totalBytes += chunk.length;
        run.tail =
          chunk.length >= TAIL_BYTES
            ? Buffer.from(chunk.subarray(-TAIL_BYTES))
            : Buffer.concat([
                run.tail.subarray(
                  Math.max(0, run.tail.length + chunk.length - TAIL_BYTES),
                ),
                chunk,
              ]);
        onData(chunk);
      });
      child.on('error', error => {
        if (run.state === 'promoted') {
          job.observationLoss = `Supervisor IPC/spawn error: ${error.message.slice(0, 512)}`;
          this.send(job, handle, {type: 'stop', reason: 'owner-shutdown'});
        } else if (run.state === 'running') {
          run.state = 'exited';
          run.cleanup();
          this.foreground.delete(id);
          rmSync(directory, {recursive: true, force: true});
          rejectPromise(error);
        }
      });
      child.on('message', (raw: unknown) => {
        if (!raw || typeof raw !== 'object' || !('type' in raw)) return;
        const message = raw as SupervisorMessage;
        handle.lastReport = Date.now();
        if (message.type === 'ready') {
          if (this.closed) {
            this.send(job, handle, {type: 'stop', reason: 'owner-shutdown'});
            return;
          }
          if (run.state === 'aborted' || run.state === 'timed-out') {
            this.send(job, handle, {
              type: 'stop',
              reason: run.state === 'aborted' ? 'stop' : 'timeout',
            });
            return;
          }
          if (job.stopIntent) {
            this.send(job, handle, {type: 'stop', reason: job.stopIntent});
            return;
          }
          const isPromoted = run.state === 'promoted';
          this.send(job, handle, {
            type: 'start',
            command,
            cwd,
            directory,
            timeoutMs: isPromoted ? DEFAULT_TIMEOUT_MS : MAX_TIMEOUT_MS,
            stream: !isPromoted,
          });
          job.state = 'running';
          if (isPromoted) this.changed(job);
        } else if (message.type === 'facts') {
          job.facts = message.facts;
          if (run.state === 'promoted' && job.facts.reason && live(job))
            job.state = 'stopping';
        }
      });
      child.on('exit', (code, exitSignal) => {
        run.cleanup();
        this.foreground.delete(id);
        if (run.state === 'promoted') {
          this.finishManagedExit(id, job, code, exitSignal);
          exited();
          return;
        }
        rmSync(directory, {recursive: true, force: true});
        exited();
        if (run.state === 'aborted') {
          rejectPromise(new Error('aborted'));
          return;
        }
        if (run.state === 'timed-out') {
          rejectPromise(new Error(`timeout:${timeout}`));
          return;
        }
        if (run.state !== 'running') return;
        run.state = 'exited';
        const root = job.facts.root;
        if (root?.error) {
          rejectPromise(new Error(root.error));
          return;
        }
        const resolvedExitCode =
          root?.code ??
          (root?.signal
            ? 128 +
              ((osConstants.signals as Record<string, number>)[root.signal] ??
                0)
            : null);
        resolvePromise({exitCode: resolvedExitCode});
      });
    });
  }

  private promoteRun(run: ForegroundRun, reason: 'user' | 'timeout'): Job {
    if (this.closed) throw new Error('Jobs runtime is closed');
    if (run.state !== 'running') throw new Error('Command already settled');
    if (this.handles.size >= MAX_JOBS)
      throw new Error('At most four jobs may be active');
    this.ensureArtifactBudget();
    run.job.timeoutMs = DEFAULT_TIMEOUT_MS;
    this.jobs.set(run.id, run.job);
    this.owned.add(run.id);
    try {
      this.options.persist(snapshot(run.job));
    } catch (error) {
      this.jobs.delete(run.id);
      this.owned.delete(run.id);
      throw error;
    }
    run.state = 'promoted';
    run.cleanup();
    run.handle.child.stdout?.destroy();
    this.foreground.delete(run.id);
    this.handles.set(run.id, run.handle);
    this.ensureWatchdog();
    this.send(run.job, run.handle, {
      type: 'promote',
      timeoutMs: DEFAULT_TIMEOUT_MS,
    });
    const wallTimeSeconds =
      Math.round((performance.now() - run.startedPerf) / 100) / 10;
    const output = run.tail.toString('utf8');
    const truncated = run.totalBytes > run.tail.length;
    const receipt = snapshot(run.job);
    run.reject(
      new PromotedError(
        receipt,
        reason,
        output,
        truncated,
        run.timeoutSeconds,
        wallTimeSeconds,
      ),
    );
    return receipt;
  }

  promoteForeground(reason: 'user' | 'timeout' = 'user'): {
    promoted: Job[];
    errors: string[];
  } {
    const promoted: Job[] = [];
    const errors: string[] = [];
    for (const run of [...this.foreground.values()]) {
      if (run.state !== 'running') continue;
      try {
        promoted.push(this.promoteRun(run, reason));
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    return {promoted, errors};
  }

  private send(job: Job, handle: Handle, message: OwnerMessage): void {
    const failed = () => {
      job.observationLoss ??=
        'Owner IPC failed; supervisor disconnect cleanup requested, not confirmed';
      // Closing IPC is safe even after exit; numeric group signalling is not.
      if (handle.child.connected) {
        try {
          handle.child.disconnect();
        } catch {
          /* already disconnected */
        }
      }
    };
    try {
      if (!handle.child.connected) {
        failed();
        return;
      }
      handle.child.send(message, error => {
        if (error) failed();
      });
    } catch {
      failed();
    }
  }
  stop(id: string): Job {
    if (this.closed) throw new Error('Jobs runtime is closed');
    const job = this.jobs.get(id);
    if (!job) throw new Error(`Unknown job: ${id}`);
    const handle = this.handles.get(id);
    if (handle && !job.stopIntent && !job.facts.reason) {
      job.stopIntent = 'stop';
      job.state = 'stopping';
      this.save(job);
      this.send(job, handle, {type: 'stop', reason: 'stop'});
    }
    return snapshot(job);
  }
  async shutdown(): Promise<void> {
    if (this.closed) return;
    this.closed = true; // Suppress terminal records and guard every late callback.
    clearInterval(this.watchdog);
    const handles = [...this.handles.entries()];
    const foregrounds = [...this.foreground.values()];
    for (const run of foregrounds) {
      run.state = 'aborted';
      run.cleanup();
      this.send(run.job, run.handle, {type: 'stop', reason: 'owner-shutdown'});
    }
    for (const [id, handle] of handles) {
      const job = this.jobs.get(id);
      if (!job) continue;
      job.stopIntent ??= 'owner-shutdown';
      job.state = 'stopping';
      this.save(job);
      this.send(job, handle, {type: 'stop', reason: 'owner-shutdown'});
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all([
        ...handles.map(([, h]) => h.exited),
        ...foregrounds.map(r => r.handle.exited),
      ]),
      new Promise<void>(resolve => {
        timer = setTimeout(resolve, 4000);
      }),
    ]);
    clearTimeout(timer);
    for (const [id, h] of handles) {
      const job = this.jobs.get(id);
      if (!job) continue;
      if (this.handles.has(id)) {
        job.state = 'unknown';
        job.observationLoss =
          'Shutdown observation deadline expired; cleanup unconfirmed';
        if (h.child.connected) {
          try {
            h.child.disconnect();
          } catch {
            /* already disconnected */
          }
        }
        h.child.unref();
      }
      this.save(job);
    }
  }
}
