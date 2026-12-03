import type {JobSnapshot} from './results.ts';

// Wire facts, not inferred success. No process IDs are persisted or used for control.
// The record shape comes from results.ts's schema; this module stays free of
// runtime dependencies because the Node-run supervisor imports it.
export const PREFIX_BYTES = 8 * 1024 * 1024;
export const TAIL_BYTES = 64 * 1024;
export const TAIL_PREVIEW_LINES = 20;
export const TAIL_PREVIEW_BYTES = 4 * 1024;
export const PENDING_BYTES = 256 * 1024;
export const CHUNK_BYTES = 64 * 1024;
export const GRACE_MS = 3000;
export const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;
export const MAX_TIMEOUT_MS = 24 * 60 * 60 * 1000;
export const MAX_JOBS = 4;
export const MAX_RETAINED = 16;
export const ENTRY_TYPE = 'dots-job-state';
export const RECORD_TYPE = 'dots-job-result';
export const WAKE_TYPE = 'dots-job-wake';

/** A job record exactly as its schema validates and persists it. */
export type Job = JobSnapshot;
export type SupervisorFacts = Job['facts'];
export type CaptureFacts = SupervisorFacts['capture'];
export type RootOutcome = NonNullable<SupervisorFacts['root']>;
export type StopReason = NonNullable<SupervisorFacts['reason']>;
export type SupervisorMessage =
  {type: 'ready'} | {type: 'facts'; facts: SupervisorFacts};
export type OwnerMessage =
  | {
      type: 'start';
      command: string;
      cwd: string;
      directory: string;
      timeoutMs: number;
      stream?: boolean;
    }
  | {type: 'promote'; timeoutMs: number}
  | {type: 'stop'; reason: 'stop' | 'timeout' | 'owner-shutdown'};
export function emptyCapture(): CaptureFacts {
  return {
    bytesSeen: 0,
    prefixBytes: 0,
    tailBytes: 0,
    pendingBytes: 0,
    peakPendingBytes: 0,
    droppedBytes: 0,
    capped: false,
    streamsEnded: false,
    prefixFlushed: false,
    tailFlushed: false,
    flushExpired: false,
    error: null,
  };
}
export function emptyFacts(): SupervisorFacts {
  return {
    root: null,
    reason: null,
    termSent: false,
    killIntent: false,
    capture: emptyCapture(),
  };
}
export function live(job: Job): boolean {
  return (
    job.state === 'accepted' ||
    job.state === 'running' ||
    job.state === 'stopping'
  );
}
export function snapshot(job: Job): Job {
  return structuredClone(job);
}

export function unexpectedSupervisorExit(job: Job): boolean {
  if (!job.supervisorExit) return false;
  return !(job.facts.killIntent && job.supervisorExit.signal === 'SIGKILL');
}

export function formatElapsed(
  startedAt: number,
  finishedAt: number | null,
  now = Date.now(),
): string {
  const ms = Math.max(0, (finishedAt ?? now) - startedAt);
  const seconds = Math.round(ms / 1000);
  if (seconds < 1) return '<1s';
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remSeconds = seconds % 60;
  if (minutes < 60)
    return remSeconds ? `${minutes}m ${remSeconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

export function summary(job: Job, tail?: string): string {
  const root = job.facts.root;
  const outcome = root
    ? (root.error ??
      (root.signal ? `signal ${root.signal}` : `exit ${root.code}`))
    : live(job)
      ? undefined
      : 'root outcome unobserved';
  const elapsed =
    job.finishedAt !== null
      ? ` in ${formatElapsed(job.startedAt, job.finishedAt)}`
      : '';
  const headerParts = [`${job.id}: ${job.state}${elapsed}`];
  if (outcome) headerParts.push(outcome);
  if (job.stopIntent) headerParts.push(`stop intent ${job.stopIntent}`);
  if (job.facts.reason && job.facts.reason !== 'root-exit')
    headerParts.push(`cleanup reason ${job.facts.reason}`);
  const lines = [
    headerParts.join('; '),
    `Command: ${job.command.slice(0, 256)}${job.command.length > 256 ? '… (command preview limited)' : ''}`,
  ];
  const abnormalCleanup =
    unexpectedSupervisorExit(job) ||
    job.state === 'unknown' ||
    Boolean(job.observationLoss) ||
    (job.facts.reason !== null &&
      job.facts.reason !== 'root-exit' &&
      job.facts.reason !== 'stop' &&
      job.facts.reason !== 'owner-shutdown');
  if (abnormalCleanup) {
    lines.push(
      `Cleanup evidence: TERM ${job.facts.termSent ? 'sent' : 'unobserved'}, group KILL ${job.facts.killIntent ? 'intent recorded' : 'unobserved'}, supervisor ${job.supervisorExit?.signal ?? job.supervisorExit?.code ?? 'not observed exiting'}.`,
    );
  }
  const c = job.facts.capture;
  const abnormalCapture =
    c.capped ||
    c.droppedBytes > 0 ||
    c.flushExpired ||
    Boolean(c.error) ||
    (!live(job) && (!c.streamsEnded || !c.prefixFlushed || !c.tailFlushed));
  if (abnormalCapture) {
    lines.push(
      `Capture: ${c.bytesSeen} bytes seen, ${c.prefixBytes} prefix bytes written; capped=${c.capped}, dropped=${c.droppedBytes}, streamsEnded=${c.streamsEnded}, prefixFlushed=${c.prefixFlushed}, tailFlushed=${c.tailFlushed}, flushExpired=${c.flushExpired}${c.error ? `; ${c.error}` : ''}.`,
    );
  }
  if (job.observationLoss)
    lines.push(`Observation lost: ${job.observationLoss}`);
  if (job.artifactsEvicted) {
    lines.push('Output artifacts evicted.');
  } else {
    lines.push(`Output: ${job.directory}/output.log`);
    if (c.capped) lines.push(`Recent tail: ${job.directory}/tail.log`);
  }
  if (tail) lines.push(`Output tail:\n${tail}`);
  return lines.join('\n');
}
