import type {SessionEntry} from '@earendil-works/pi-coding-agent';

export const ENTRY = 'dots:persistent';
export const NUDGE_CUSTOM_TYPE = 'dots:persistent-nudge';
export const SECTION_ID = 'dots_persistent';
export const STATUS_KEY = 'persistent';
export const DEFAULT_MAX_CONTINUATIONS = 3;
export const MAX_CONTINUATIONS_LIMIT = 10;

export interface PersistentConfig {
  readonly enabled: boolean;
  readonly maxContinuations: number;
}

export interface PersistentEntryData {
  readonly version: 1;
  readonly enabled: boolean;
  readonly maxContinuations: number;
}

export interface ModelIdentity {
  readonly provider?: string;
  readonly api?: string;
  readonly id?: string;
}

export const DEFAULT_CONFIG: PersistentConfig = {
  enabled: false,
  maxContinuations: DEFAULT_MAX_CONTINUATIONS,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validCap(value: unknown): number | undefined {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > MAX_CONTINUATIONS_LIMIT
  )
    return undefined;
  return value;
}

export function decodePersistentEntry(
  value: unknown,
): PersistentConfig | undefined {
  if (!isRecord(value)) return undefined;
  if (value.version !== 1 || typeof value.enabled !== 'boolean')
    return undefined;
  const maxContinuations =
    value.maxContinuations === undefined
      ? DEFAULT_MAX_CONTINUATIONS
      : validCap(value.maxContinuations);
  if (maxContinuations === undefined) return undefined;
  return {enabled: value.enabled, maxContinuations};
}

export function readBranchState(
  entries: readonly SessionEntry[],
): PersistentConfig {
  let state: PersistentConfig = DEFAULT_CONFIG;
  for (const entry of entries) {
    if (entry.type !== 'custom' || entry.customType !== ENTRY) continue;
    const decoded = decodePersistentEntry(entry.data);
    if (decoded) state = decoded;
  }
  return state;
}

export type CommandAction =
  | {readonly kind: 'status'}
  | {readonly kind: 'update'; readonly next: PersistentConfig}
  | {readonly kind: 'error'; readonly message: string};

export function parseCommandArgs(
  raw: string,
  current: PersistentConfig,
): CommandAction {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return {
      kind: 'update',
      next: {...current, enabled: !current.enabled},
    };
  }
  const [verb, arg, ...rest] = parts;
  if (rest.length > 0) {
    return {
      kind: 'error',
      message: `Usage: /persistent [on [1-${MAX_CONTINUATIONS_LIMIT}] | off | status]`,
    };
  }
  switch (verb) {
    case 'status':
      if (arg !== undefined) {
        return {
          kind: 'error',
          message: `Usage: /persistent [on [1-${MAX_CONTINUATIONS_LIMIT}] | off | status]`,
        };
      }
      return {kind: 'status'};
    case 'off':
      if (arg !== undefined) {
        return {
          kind: 'error',
          message: `Usage: /persistent [on [1-${MAX_CONTINUATIONS_LIMIT}] | off | status]`,
        };
      }
      return {kind: 'update', next: {...current, enabled: false}};
    case 'on': {
      if (arg === undefined) {
        return {kind: 'update', next: {...current, enabled: true}};
      }
      if (!/^\d+$/.test(arg)) {
        return {
          kind: 'error',
          message: `Continuation cap must be an integer from 1 to ${MAX_CONTINUATIONS_LIMIT}.`,
        };
      }
      const cap = validCap(Number(arg));
      if (cap === undefined) {
        return {
          kind: 'error',
          message: `Continuation cap must be an integer from 1 to ${MAX_CONTINUATIONS_LIMIT}.`,
        };
      }
      return {
        kind: 'update',
        next: {enabled: true, maxContinuations: cap},
      };
    }
    default:
      return {
        kind: 'error',
        message: `Unknown option "${verb}". Usage: /persistent [on [1-${MAX_CONTINUATIONS_LIMIT}] | off | status]`,
      };
  }
}

/** Native persistent wire mode is verified for GPT-6.3 Astra on the Codex backend. */
export function isNativePersistentModel(
  model: ModelIdentity | undefined,
): boolean {
  return (
    model?.provider === 'openai-codex' &&
    model?.api === 'openai-codex-responses' &&
    model?.id === 'gpt-6.3-astra'
  );
}

/**
 * Applies Codex persistent effort (`"disabled"`) without mutating historical
 * `input` items. If Pi emitted a prior `configuration_update` with another
 * effort, appends a new `configuration_update` right before the trailing user
 * message so persistent mode still wins.
 */
export function applyNativePersistentPayload(payload: unknown): unknown {
  if (!isRecord(payload)) return payload;
  const existingReasoning = isRecord(payload.reasoning)
    ? payload.reasoning
    : {};
  const next: Record<string, unknown> = {
    ...payload,
    reasoning: {
      ...existingReasoning,
      effort: 'disabled',
    },
  };

  if (!Array.isArray(payload.input)) return next;

  let lastConfigEffort: unknown;
  let hasConfigUpdate = false;
  for (const item of payload.input) {
    if (!isRecord(item) || item.type !== 'configuration_update') continue;
    hasConfigUpdate = true;
    lastConfigEffort = isRecord(item.reasoning)
      ? item.reasoning.effort
      : undefined;
  }

  if (hasConfigUpdate && lastConfigEffort !== 'disabled') {
    const update = {
      type: 'configuration_update',
      reasoning: {effort: 'disabled'},
    };
    const input = [...payload.input];
    const last = input[input.length - 1];
    if (isRecord(last) && last.role === 'user') {
      input.splice(input.length - 1, 0, update);
    } else {
      input.push(update);
    }
    next.input = input;
  }

  return next;
}

export function persistentPrompt(native: boolean): string {
  const modeNote = native
    ? 'Native persistent reasoning is active on this model.'
    : 'Harness-assisted persistent mode is active on this session.';
  return [
    'Persistent mode is active for this session until turned off.',
    modeNote,
    '',
    '- Carry the user’s authorized objective through to a verified result rather than stopping at an intermediate milestone or after a single item in a larger batch.',
    '- Before finishing, verify your changes against the real local or remote checks and close in-scope open loops (failing checks, unverified edits, awaited results). When blocked, try another in-scope approach before stopping.',
    '- For external waits (CI, builds, remote jobs, task events), schedule a `wake` instead of busy-polling.',
    '- Persistence never broadens authorization: ask before making unrequested external state changes or expanding scope.',
    '- Never invent busywork or unrelated changes. Finish cleanly once the outcome is verified or when progress genuinely requires user input.',
  ].join('\n');
}

export type NudgeReason = 'failed_tool' | 'unverified_edit' | 'both';

export function settlementNudge(reason: NudgeReason): string {
  const lead =
    reason === 'both'
      ? 'Persistent mode check: files were modified without a subsequent passing check, and the last tool call failed.'
      : reason === 'failed_tool'
        ? 'Persistent mode check: the last tool call failed.'
        : 'Persistent mode check: files were modified without a subsequent passing verification command.';
  return [
    lead,
    'If this is recoverable or verification is still needed within authorized scope, continue now; if waiting on an external event, schedule a `wake`; if genuinely blocked on user input or no check applies, explain briefly and finish without extra tool calls.',
  ].join(' ');
}

export function statusBadge(config: PersistentConfig): string | undefined {
  return config.enabled ? '∞ persistent' : undefined;
}
