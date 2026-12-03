import type {SessionEntry} from '@earendil-works/pi-coding-agent';
import {record, string} from './records.ts';

export interface ReadEntry {
  readonly id: string;
  path: string;
  cwd?: string | undefined;
  start?: number | undefined;
  count?: number | undefined;
  truncated?: boolean | undefined;
  moreAvailable?: boolean | undefined;
  error?: boolean | undefined;
  image?: boolean | undefined;
  running?: boolean | undefined;
}

export interface ReadGroup {
  readonly leadId: string;
  readonly leadMessageId?: string | undefined;
  readonly items: ReadEntry[];
}

function readPathFromArgs(args: unknown): string {
  const input = record(args);
  return string(input?.path) ?? string(input?.file_path) ?? '…';
}

/**
 * Tracks consecutive `read` tool calls using only public Pi hooks.
 * The lead row renders a compact group summary; trailing plain-text reads
 * return empty lines so Pi's self-rendered tool shell collapses them cleanly.
 * Errors and images never hide.
 */
export class ReadGrouper {
  private last: ReadGroup | undefined;
  private readonly byId = new Map<string, ReadGroup>();
  private readonly entryById = new Map<string, ReadEntry>();
  private readonly invalidators = new Map<string, () => void>();

  reset(): void {
    this.last = undefined;
    this.byId.clear();
    this.entryById.clear();
    this.invalidators.clear();
  }

  seeOther(): void {
    this.last = undefined;
  }

  /** Break the streak unless this prose belongs to the message that opened it. */
  seeText(messageId?: string): void {
    if (
      this.last &&
      messageId !== undefined &&
      this.last.leadMessageId === messageId
    )
      return;
    this.last = undefined;
  }

  seeRead(entry: ReadEntry, messageId?: string): ReadGroup {
    const existing = this.byId.get(entry.id);
    if (existing) {
      this.updateRead(entry.id, entry);
      return existing;
    }
    if (this.last) {
      this.last.items.push(entry);
      this.byId.set(entry.id, this.last);
      this.entryById.set(entry.id, entry);
      this.invalidators.get(this.last.leadId)?.();
      return this.last;
    }
    const group: ReadGroup = {
      leadId: entry.id,
      leadMessageId: messageId,
      items: [entry],
    };
    this.last = group;
    this.byId.set(entry.id, group);
    this.entryById.set(entry.id, entry);
    return group;
  }

  updateRead(
    id: string,
    patch: Partial<Omit<ReadEntry, 'id'>>,
    notify = true,
  ): void {
    const entry = this.entryById.get(id);
    if (!entry) return;
    let changed = false;
    if (patch.path !== undefined && patch.path !== entry.path) {
      entry.path = patch.path;
      changed = true;
    }
    if (patch.cwd !== undefined && patch.cwd !== entry.cwd) {
      entry.cwd = patch.cwd;
      changed = true;
    }
    if (patch.start !== undefined && patch.start !== entry.start) {
      entry.start = patch.start;
      changed = true;
    }
    if (patch.count !== undefined && patch.count !== entry.count) {
      entry.count = patch.count;
      changed = true;
    }
    if (patch.truncated !== undefined && patch.truncated !== entry.truncated) {
      entry.truncated = patch.truncated;
      changed = true;
    }
    if (
      patch.moreAvailable !== undefined &&
      patch.moreAvailable !== entry.moreAvailable
    ) {
      entry.moreAvailable = patch.moreAvailable;
      changed = true;
    }
    if (patch.error !== undefined && patch.error !== entry.error) {
      entry.error = patch.error;
      changed = true;
    }
    if (patch.image !== undefined && patch.image !== entry.image) {
      entry.image = patch.image;
      changed = true;
    }
    if (patch.running !== undefined && patch.running !== entry.running) {
      entry.running = patch.running;
      changed = true;
    }
    if (changed && notify) {
      const group = this.byId.get(id);
      if (group && group.leadId !== id) this.invalidators.get(group.leadId)?.();
    }
  }

  bind(id: string, invalidate: () => void): void {
    this.invalidators.set(id, invalidate);
  }

  groupFor(id: string): ReadGroup | undefined {
    return this.byId.get(id);
  }

  /** Trailing reads hide only when they have no error or image block of their own. */
  isHidden(id: string): boolean {
    const group = this.byId.get(id);
    if (!group || group.items.length < 2 || group.leadId === id) return false;
    const entry = this.entryById.get(id);
    if (!entry || entry.error || entry.image) return false;
    return true;
  }

  /** Items represented by the lead row (the lead itself plus all hidden followers). */
  groupedItems(leadId: string): readonly ReadEntry[] {
    const group = this.byId.get(leadId);
    if (!group || group.leadId !== leadId) return [];
    return group.items.filter(
      item => item.id === leadId || this.isHidden(item.id),
    );
  }

  /** Reconstruct streaks from persisted branch entries on start, resume, or /tree. */
  replayBranch(entries: readonly SessionEntry[], cwd?: string): void {
    this.reset();
    for (const entry of entries) {
      if (entry.type !== 'message') continue;
      const message = entry.message;
      if (message.role === 'user') {
        this.seeOther();
        continue;
      }
      if (message.role === 'toolResult') {
        const hasImage = message.content.some(part => part.type === 'image');
        const details = record(message.details);
        this.updateRead(
          message.toolCallId,
          {
            running: false,
            error: message.isError,
            image: hasImage,
            truncated: record(details?.truncation)?.truncated === true,
          },
          false,
        );
        continue;
      }
      if (message.role !== 'assistant') continue;
      const messageId = String(message.timestamp);
      for (const part of message.content) {
        if (part.type === 'text' && part.text.trim().length > 0)
          this.seeText(messageId);
        else if (part.type === 'toolCall' && part.name === 'read')
          this.seeRead(
            {
              id: part.id,
              path: readPathFromArgs(part.arguments),
              cwd,
              running: false,
            },
            messageId,
          );
        else if (part.type === 'toolCall') this.seeOther();
      }
    }
  }
}
