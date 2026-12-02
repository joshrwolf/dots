import {summaryLine} from '../../src/host/summary.ts';

/**
 * Pure naming, summarization, gating, and single-flight logic for the
 * session-namer extension. Kept free of I/O so it can be unit-tested directly.
 */

export const NAMING_SYSTEM_PROMPT = `You name and summarize an active coding-agent terminal session.
Return ONLY valid JSON with no markdown fences:
{"title":"kebab-case-slug","summary":"One concise present-tense sentence (<= 110 chars).","changed":true}

Rules:
- title: 2 to 3 lowercase words joined by hyphens (a-z, 0-9, -), at most 28 characters. Specific to the current task, never generic ("coding-help", "chat", "general").
- Keep the existing title unchanged (set changed: false) if the new messages continue the same topic or are minor follow-ups ("yes", "continue", "looks good").
- Change the title (set changed: true) only on the first real task or when the user clearly pivots to a different task or topic.
- summary: Describe what the session is actively working on right now, concrete enough for another agent to identify this session.`;

export const MAX_SLUG_CHARS = 32;
const MAX_SUMMARY_CHARS = 160;
const MAX_USER_TURNS = 3;
const MAX_USER_TURN_CHARS = 400;
const MAX_ASSISTANT_TURN_CHARS = 300;

export interface CandidateModel {
  readonly provider: string;
  readonly id: string;
  readonly cost?: {readonly input?: number; readonly output?: number};
}

function modelKey(model: CandidateModel): string {
  return `${model.provider}/${model.id}`;
}

function modelCostScore(model: CandidateModel): number {
  const input = model.cost?.input;
  const output = model.cost?.output;
  if (
    typeof input === 'number' &&
    Number.isFinite(input) &&
    typeof output === 'number' &&
    Number.isFinite(output)
  ) {
    return input * 4 + output;
  }
  return Number.POSITIVE_INFINITY;
}

/**
 * Ranks candidate models cheapest-first by weighted token cost (naming calls
 * are roughly 4:1 input to output). Scoped models (the user's configured
 * working set) come before the wider catalog so inaccessible catalog entries
 * are not tried first.
 */
export function rankModels<T extends CandidateModel>(
  available: readonly T[],
  scoped: readonly T[] = [],
  excluded: ReadonlySet<string> = new Set(),
): T[] {
  const seen = new Set<string>();
  const sortCheapest = (list: readonly T[]): T[] => {
    const unique: T[] = [];
    for (const model of list) {
      const key = modelKey(model);
      if (excluded.has(key) || seen.has(key)) continue;
      seen.add(key);
      unique.push(model);
    }
    return unique.sort((a, b) => modelCostScore(a) - modelCostScore(b));
  };
  return [...sortCheapest(scoped), ...sortCheapest(available)];
}

/** Picks the best single candidate model, or undefined if none are available. */
export function selectModel<T extends CandidateModel>(
  available: readonly T[],
  scoped: readonly T[] = [],
  excluded: ReadonlySet<string> = new Set(),
): T | undefined {
  return rankModels(available, scoped, excluded)[0];
}

/** Normalizes a raw title into a lowercase kebab-case slug, or undefined if empty. */
export function normalizeSlug(raw: string): string | undefined {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned) return undefined;
  if (cleaned.length <= MAX_SLUG_CHARS) return cleaned;
  const cut = cleaned.slice(0, MAX_SLUG_CHARS);
  const lastHyphen = cut.lastIndexOf('-');
  const bounded =
    lastHyphen >= Math.floor(MAX_SLUG_CHARS / 2)
      ? cut.slice(0, lastHyphen)
      : cut;
  return bounded.replace(/-+$/g, '') || undefined;
}

const TRIVIAL_REPLIES = new Set([
  'y',
  'yes',
  'yeah',
  'yep',
  'yup',
  'n',
  'no',
  'nope',
  'ok',
  'okay',
  'k',
  'kk',
  'sure',
  'continue',
  'go',
  'go ahead',
  'do it',
  'proceed',
  'lgtm',
  'looks good',
  'sounds good',
  'ship it',
  'thanks',
  'thank you',
  'ty',
  'nice',
  'great',
  'cool',
  'awesome',
  'perfect',
  'agreed',
  'sgtm',
]);

/**
 * Whether a follow-up prompt is too trivial to warrant re-evaluating an
 * already-named session. Never used before the session has a title.
 */
export function isTrivialPrompt(text: string): boolean {
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/g, '')
    .replace(/\s+/g, ' ');
  if (!normalized) return true;
  if (TRIVIAL_REPLIES.has(normalized)) return true;
  // Short numeric/yes-no choice lists like "1. yes" without paths, URLs, or file extensions.
  if (
    normalized.length <= 16 &&
    !/[/\\:]|\.[a-z]/.test(normalized) &&
    normalized.split(' ').length <= 2
  ) {
    return true;
  }
  return false;
}

const DEFAULT_WINDOW_LABEL = /^Window [0-9a-f]{8}$/i;

/** Whether a Rex window label is Rex's auto-generated default. */
export function isDefaultWindowLabel(label: string | undefined): boolean {
  const trimmed = (label ?? '').trim();
  return !trimmed || DEFAULT_WINDOW_LABEL.test(trimmed);
}

/**
 * Whether we may rename a Rex window without overwriting a manual user name.
 * Allowed when the label is still Rex's default or matches what we last wrote.
 */
export function shouldRenameWindow(
  currentLabel: string | undefined,
  lastWritten: string | undefined,
): boolean {
  if (isDefaultWindowLabel(currentLabel)) return true;
  return lastWritten !== undefined && currentLabel === lastWritten;
}

/**
 * Whether we may rename a Rex session. Only single-window sessions are
 * auto-renamed, and only while the session label still matches what we last
 * wrote (or before our first write).
 */
export function shouldRenameSession(
  windowCount: number,
  currentLabel: string | undefined,
  lastWritten: string | undefined,
): boolean {
  if (windowCount !== 1) return false;
  return lastWritten === undefined || currentLabel === lastWritten;
}

export interface TurnSnippet {
  readonly role: 'user' | 'assistant';
  readonly text: string;
}

export interface NamingInput {
  readonly repo?: string | undefined;
  readonly branch?: string | undefined;
  readonly currentTitle?: string | undefined;
  readonly currentSummary?: string | undefined;
  readonly recentTurns: readonly TurnSnippet[];
}

export interface NamingResult {
  readonly title: string;
  readonly summary: string;
  readonly changed: boolean;
}

/** Builds the compact JSON payload sent as the user message to the naming model. */
export function buildNamingPrompt(input: NamingInput): string {
  return JSON.stringify({
    repo: input.repo ?? null,
    branch: input.branch ?? null,
    currentTitle: input.currentTitle ?? null,
    currentSummary: input.currentSummary ?? null,
    recentTurns: input.recentTurns,
  });
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1]!.trim() : trimmed;
}

function normalizeSummary(raw: string): string | undefined {
  const single = raw.replace(/\s+/g, ' ').trim();
  if (!single) return undefined;
  if (single.length <= MAX_SUMMARY_CHARS) return single;
  const cut = single.slice(0, MAX_SUMMARY_CHARS);
  const lastSpace = cut.lastIndexOf(' ');
  return `${cut.slice(0, lastSpace > MAX_SUMMARY_CHARS / 2 ? lastSpace : MAX_SUMMARY_CHARS - 1)}\u2026`;
}

/** Parses and validates the naming model's JSON response; undefined on any invalid shape. */
export function parseNamingResponse(raw: string): NamingResult | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonFences(raw));
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const record = parsed as Record<string, unknown>;
  if (
    typeof record.title !== 'string' ||
    typeof record.summary !== 'string' ||
    typeof record.changed !== 'boolean'
  ) {
    return undefined;
  }
  const title = normalizeSlug(record.title);
  const summary = normalizeSummary(record.summary);
  if (!title || !summary) return undefined;
  return {title, summary, changed: record.changed};
}

export interface BranchEntryLike {
  readonly type: string;
  readonly message?: {readonly role?: string; readonly content?: unknown};
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map(part =>
      part && typeof part === 'object' && 'text' in part
        ? String((part as {text: unknown}).text)
        : '',
    )
    .join('\n');
}

function clip(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1)}\u2026`;
}

/**
 * Extracts the last few user turns and the latest assistant summary from a
 * session branch. When called on `before_agent_start`, pass `pendingUserPrompt`
 * because the new prompt may not be appended to the branch yet.
 */
export function extractRecentTurns(
  branch: readonly BranchEntryLike[],
  pendingUserPrompt?: string,
): TurnSnippet[] {
  const turns: TurnSnippet[] = [];
  for (const entry of branch) {
    if (entry.type !== 'message') continue;
    const role = entry.message?.role;
    if (role === 'user') {
      const text = clip(
        contentText(entry.message?.content),
        MAX_USER_TURN_CHARS,
      );
      if (text) turns.push({role: 'user', text});
    } else if (role === 'assistant') {
      const raw = contentText(entry.message?.content);
      const summary = summaryLine(raw) ?? clip(raw, MAX_ASSISTANT_TURN_CHARS);
      if (summary) {
        turns.push({
          role: 'assistant',
          text: clip(summary, MAX_ASSISTANT_TURN_CHARS),
        });
      }
    }
  }
  if (pendingUserPrompt) {
    const clipped = clip(pendingUserPrompt, MAX_USER_TURN_CHARS);
    const last = turns[turns.length - 1];
    if (clipped && !(last?.role === 'user' && last.text === clipped)) {
      turns.push({role: 'user', text: clipped});
    }
  }
  // Keep at most the last MAX_USER_TURNS user messages and any assistant reply between/after them.
  let userCount = 0;
  let startIndex = turns.length;
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i]!.role === 'user') userCount++;
    startIndex = i;
    if (userCount >= MAX_USER_TURNS) break;
  }
  return turns.slice(startIndex);
}

/**
 * Single-flight coalescer: runs at most one async job at a time. Triggers
 * arriving while a job is in flight collapse into a single follow-up run once
 * the active job settles. `reset()` invalidates any in-flight run.
 */
export class SingleFlight {
  private running = false;
  private pending = false;
  private gen = 0;

  get generation(): number {
    return this.gen;
  }

  trigger(work: (generation: number) => Promise<void>): void {
    if (this.running) {
      this.pending = true;
      return;
    }
    this.start(work);
  }

  reset(): void {
    this.gen++;
    this.pending = false;
  }

  private start(work: (generation: number) => Promise<void>): void {
    this.running = true;
    const runGen = this.gen;
    void Promise.resolve()
      .then(() => work(runGen))
      .catch(() => {
        // Naming is best-effort; failures never interrupt the session.
      })
      .finally(() => {
        this.running = false;
        if (this.pending && this.gen === runGen) {
          this.pending = false;
          this.start(work);
        }
      });
  }
}
