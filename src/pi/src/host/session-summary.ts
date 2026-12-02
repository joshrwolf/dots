/**
 * Live session identity and summary published by the session-namer extension
 * on Pi's event bus so other extensions (such as the review/peer inbox) stay
 * current without duplicating LLM calls or git lookups.
 */

export const SESSION_SUMMARY_EVENT = 'dots:session-summary';

export interface SessionSummarySnapshot {
  readonly sessionName?: string;
  readonly summary?: string;
  readonly repo?: string;
  readonly branch?: string;
  readonly updatedAt: string;
}

interface EventBus {
  emit(channel: string, data: unknown): void;
}

export function publishSessionSummary(
  events: EventBus,
  snapshot: SessionSummarySnapshot,
): void {
  events.emit(SESSION_SUMMARY_EVENT, snapshot);
}
