import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import {
  RECORD_TYPE,
  TAIL_PREVIEW_BYTES,
  TAIL_PREVIEW_LINES,
  WAKE_TYPE,
  summary,
  type Job,
} from './protocol.ts';

// Strip ANSI CSI/OSC/ESC sequences and C0/C1 control characters except \n and \t.
const ANSI_PATTERN =
  /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
const CONTROL_PATTERN = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

export function sanitizeOutputPreview(raw: string): string {
  return raw
    .replace(ANSI_PATTERN, '')
    .replace(/\r/g, '')
    .replace(CONTROL_PATTERN, '');
}

export function formatTailPreview(
  raw: string,
  totalBytes: number,
  outputPath: string,
): string | undefined {
  const cleaned = sanitizeOutputPreview(raw).replace(/\n+$/, '');
  if (!cleaned) return undefined;
  const allLines = cleaned.split('\n');
  let truncated = allLines.length > TAIL_PREVIEW_LINES;
  const lines = allLines.slice(-TAIL_PREVIEW_LINES);
  let text = lines.join('\n');
  if (Buffer.byteLength(text) > TAIL_PREVIEW_BYTES) {
    truncated = true;
    const buf = Buffer.from(text);
    text = buf
      .subarray(buf.length - TAIL_PREVIEW_BYTES)
      .toString('utf8')
      .replace(/^\uFFFD+/, '');
    const nl = text.indexOf('\n');
    if (nl >= 0 && nl < text.length - 1) text = text.slice(nl + 1);
  }
  if (totalBytes > Buffer.byteLength(raw)) truncated = true;
  if (!text) return undefined;
  return truncated
    ? `${text}\n[truncated; read ${outputPath} for full output]`
    : text;
}

export function readTailPreview(job: Job): string | undefined {
  if (job.artifactsEvicted) return undefined;
  const tailPath = join(job.directory, 'tail.log');
  if (!existsSync(tailPath)) return undefined;
  try {
    const raw = readFileSync(tailPath, 'utf8');
    return formatTailPreview(
      raw,
      job.facts.capture.bytesSeen,
      `${job.directory}/output.log`,
    );
  } catch {
    return undefined;
  }
}

export function registerDeliveryHooks(
  pi: ExtensionAPI,
  current: () => CompletionDelivery | undefined,
): void {
  pi.on('before_agent_start', event => {
    if (event.messageType === 'user') current()?.userStart();
  });
  pi.on('context', event => {
    current()?.observed(event.messages);
  });
  pi.on('agent_before_settle', event => current()?.beforeSettle(event.outcome));
  pi.on('agent_settled', event => current()?.settled(event.aborted));
}

/** Record and wake are deliberately separate operations. No delivery retries. */
export class CompletionDelivery {
  private readonly pi: ExtensionAPI;
  private readonly context: () => ExtensionContext | undefined;
  private readonly owed = new Set<string>();
  private suppressed = false;
  private closed = false;
  private wake: ReturnType<typeof setImmediate> | undefined;
  constructor(pi: ExtensionAPI, context: () => ExtensionContext | undefined) {
    this.pi = pi;
    this.context = context;
  }

  record(job: Job): void {
    const ctx = this.context();
    if (this.closed || !ctx) return;
    this.pi.sendMessage(
      {
        customType: RECORD_TYPE,
        content: `${summary(job, readTailPreview(job))}\n`,
        display: true,
        details: {id: job.id, state: job.state, job},
      },
      {triggerTurn: false},
    );
    if (ctx.signal?.aborted) this.suppressed = true;
    if (this.suppressed) return;
    this.owed.add(job.id);
    if (!ctx.isIdle() || this.wake) return;
    this.wake = setImmediate(() => {
      this.wake = undefined;
      const current = this.context();
      if (
        this.closed ||
        !current ||
        this.suppressed ||
        current.signal?.aborted ||
        !this.owed.size ||
        !current.isIdle()
      )
        return;
      this.owed.clear();
      this.pi.sendMessage(
        {
          customType: WAKE_TYPE,
          content:
            'Background job results are recorded above. Review them as needed.',
          display: false,
        },
        {triggerTurn: true},
      );
    });
  }
  /** Observe the actual next request context, rather than assume turn_start ordering. */
  observed(messages: readonly unknown[]): void {
    for (const message of messages) {
      if (!message || typeof message !== 'object') continue;
      const m = message as {
        role?: unknown;
        customType?: unknown;
        details?: {id?: unknown};
      };
      if (
        m.role === 'custom' &&
        m.customType === RECORD_TYPE &&
        typeof m.details?.id === 'string'
      )
        this.owed.delete(m.details.id);
    }
  }
  beforeSettle(outcome: string): {continue: true} | undefined {
    if (
      this.closed ||
      this.suppressed ||
      outcome !== 'completed' ||
      !this.owed.size ||
      this.context()?.signal?.aborted
    )
      return undefined;
    this.owed.clear();
    return {continue: true};
  }
  settled(aborted: boolean): void {
    if (aborted) {
      this.suppressed = true;
      this.owed.clear();
      clearImmediate(this.wake);
      this.wake = undefined;
    }
  }
  userStart(): void {
    this.suppressed = false;
  }
  close(): void {
    this.closed = true;
    this.owed.clear();
    clearImmediate(this.wake);
    this.wake = undefined;
  }
}
