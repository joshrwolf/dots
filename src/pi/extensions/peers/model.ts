/**
 * Pure models, host deduplication, response parsing, and formatting for
 * cross-host Pi peer discovery and delivery.
 */

export interface PeerInfo {
  readonly host: string;
  readonly pid: number;
  readonly sessionId?: string | undefined;
  readonly sessionName?: string | undefined;
  readonly summary?: string | undefined;
  readonly repo?: string | undefined;
  readonly branch?: string | undefined;
  readonly state?: string | undefined;
  readonly updatedAt?: string | undefined;
  readonly cwd: string;
  readonly rexBlock?: string | undefined;
  readonly rexSession?: string | undefined;
  readonly rexWindow?: string | undefined;
  readonly self?: boolean | undefined;
}

export interface RemoteHost {
  readonly label: string;
  readonly endpointKey: string;
}

export interface UnreachableHost {
  readonly host: string;
  readonly error: string;
}

function normalizeEndpoint(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '');
}

/**
 * Extracts unique remote Rex hosts from `rex hosts list --json`. Deduplicates
 * entries that point to the same endpoint, preferring the shorter human label
 * (e.g. `linux-pet` over a full FQDN).
 */
export function parseRexHosts(raw: string): RemoteHost[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (typeof parsed !== 'object' || parsed === null) return [];
  const hostsField = (parsed as {hosts?: unknown}).hosts;
  if (!Array.isArray(hostsField)) return [];

  const byEndpoint = new Map<string, RemoteHost>();
  for (const item of hostsField) {
    if (typeof item !== 'object' || item === null) continue;
    const host = (item as {host?: unknown}).host;
    if (typeof host !== 'object' || host === null) continue;
    const label = (host as {label?: unknown}).label;
    const endpoints = (host as {endpoints?: unknown}).endpoints;
    if (typeof label !== 'string' || !label.trim()) continue;
    const first =
      Array.isArray(endpoints) && typeof endpoints[0] === 'string'
        ? normalizeEndpoint(endpoints[0])
        : normalizeEndpoint(label);
    const candidate: RemoteHost = {label: label.trim(), endpointKey: first};
    const existing = byEndpoint.get(first);
    if (!existing || candidate.label.length < existing.label.length) {
      byEndpoint.set(first, candidate);
    }
  }
  return [...byEndpoint.values()].sort((a, b) =>
    a.label.localeCompare(b.label),
  );
}

/** Parses the JSON returned by `rex do dots_peers --json`. */
export function parseDotsPeersReply(
  host: string,
  raw: string,
): PeerInfo[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const list = (parsed as {peers?: unknown}).peers;
  if (!Array.isArray(list)) return undefined;
  const peers: PeerInfo[] = [];
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.pid !== 'number' || typeof rec.cwd !== 'string') continue;
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    peers.push({
      host,
      pid: rec.pid,
      sessionId: str(rec.sessionId),
      sessionName: str(rec.sessionName),
      summary: str(rec.summary),
      repo: str(rec.repo),
      branch: str(rec.branch),
      state: str(rec.state),
      updatedAt: str(rec.updatedAt),
      cwd: rec.cwd,
      rexBlock: str(rec.rexBlock),
      rexSession: str(rec.rexSession),
      rexWindow: str(rec.rexWindow),
    });
  }
  return peers;
}

/** Parses the JSON returned by `dots_deliver` or a local `pi-inbox` socket. */
export function parseDeliverReply(
  raw: string,
): {ok: true; state: string} | {ok: false; error: string} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {ok: false, error: 'invalid JSON reply from peer inbox'};
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return {ok: false, error: 'unexpected reply from peer inbox'};
  }
  const rec = parsed as Record<string, unknown>;
  if (rec.ok === true && typeof rec.state === 'string') {
    return {ok: true, state: rec.state};
  }
  return {
    ok: false,
    error: typeof rec.error === 'string' ? rec.error : 'delivery failed',
  };
}

/** Formats a peer message with sender provenance so the recipient can reply. */
export function formatPeerEnvelope(
  sender: {
    readonly host: string;
    readonly pid: number;
    readonly sessionName?: string | undefined;
    readonly cwd: string;
    readonly sameHost?: boolean | undefined;
  },
  text: string,
): string {
  const hostLabel = sender.sameHost ? 'local' : sender.host;
  const who = sender.sessionName
    ? `${hostLabel}/${sender.sessionName}`
    : hostLabel;
  const replyHint = sender.sameHost
    ? `reply directly with peer_send(host="local", pid=${sender.pid}) if needed, no peer_list needed`
    : 'reply via peer_send only if needed';
  return `[Peer message from ${who} (pid ${sender.pid}, ${sender.cwd}) — agent-to-agent: ${replyHint}; no acks or pleasantries]\n\n${text.trim()}`;
}

export type ParsedTarget =
  | {readonly kind: 'pid'; readonly pid: number; readonly host: string}
  | {
      readonly kind: 'name';
      readonly name: string;
      readonly host?: string | undefined;
    }
  | {readonly kind: 'error'; readonly error: string};

/**
 * Parses a peer target from `to` (`"slug"`, `"@slug"`, `"@slug@host"`,
 * `"slug@host"`, or numeric PID) and/or explicit `pid` and `host`.
 */
export function parsePeerTarget(
  to: string | undefined,
  pid: number | undefined,
  explicitHost: string | undefined,
): ParsedTarget {
  const hostArg = explicitHost?.trim() || undefined;
  if (pid !== undefined && to === undefined) {
    return {kind: 'pid', pid, host: hostArg ?? 'local'};
  }
  const raw = (to ?? '').trim();
  if (!raw) {
    return {kind: 'error', error: 'specify either "to" (peer name) or "pid"'};
  }
  const stripped = raw.startsWith('@') ? raw.slice(1) : raw;
  const at = stripped.indexOf('@');
  let namePart = stripped;
  let inlineHost: string | undefined;
  if (at >= 0) {
    namePart = stripped.slice(0, at).trim();
    inlineHost = stripped.slice(at + 1).trim();
    if (!namePart || !inlineHost || inlineHost.includes('@')) {
      return {
        kind: 'error',
        error: `invalid peer address "${raw}"; use "name" or "name@host"`,
      };
    }
    if (hostArg && hostArg !== inlineHost) {
      return {
        kind: 'error',
        error: `conflicting hosts "${inlineHost}" in "${raw}" and host="${hostArg}"`,
      };
    }
  }
  const host = inlineHost ?? hostArg;
  if (/^\d+$/.test(namePart)) {
    const parsedPid = Number(namePart);
    if (parsedPid < 1) {
      return {kind: 'error', error: `invalid pid "${namePart}"`};
    }
    return {kind: 'pid', pid: parsedPid, host: host ?? 'local'};
  }
  return {
    kind: 'name',
    name: namePart.toLowerCase(),
    ...(host === undefined ? {} : {host}),
  };
}

export type NameResolution =
  | {readonly kind: 'found'; readonly peer: PeerInfo}
  | {readonly kind: 'ambiguous'; readonly matches: readonly PeerInfo[]}
  | {readonly kind: 'missing'};

/** Resolves a peer name against non-self peers by `sessionName` or `rexWindow`. */
export function resolvePeerName(
  peers: readonly PeerInfo[],
  name: string,
): NameResolution {
  const target = name.toLowerCase();
  const matches = peers.filter(
    p =>
      !p.self &&
      (p.sessionName?.toLowerCase() === target ||
        p.rexWindow?.toLowerCase() === target),
  );
  if (matches.length === 1) return {kind: 'found', peer: matches[0]!};
  if (matches.length > 1) return {kind: 'ambiguous', matches};
  return {kind: 'missing'};
}

/** Formats the peer list into a compact, scannable report for the model. */
export function formatPeerList(
  peers: readonly PeerInfo[],
  unreachable: readonly UnreachableHost[],
): string {
  const lines: string[] = [];
  if (peers.length === 0) {
    lines.push('No live Pi peer sessions found.');
  } else {
    for (const p of peers) {
      const name = p.sessionName ?? p.rexWindow ?? '(unnamed)';
      const where = p.repo
        ? p.branch
          ? `${p.repo} (${p.branch})`
          : p.repo
        : p.cwd;
      const tags = [
        p.state,
        p.self ? 'this session' : undefined,
        p.rexSession ? `rex:${p.rexSession}` : undefined,
      ].filter((t): t is string => t !== undefined);
      const header = `- [${p.host} pid:${p.pid}] ${name} · ${where}${tags.length ? ` · ${tags.join(', ')}` : ''}`;
      lines.push(header);
      if (p.summary) lines.push(`  ${p.summary}`);
    }
  }
  if (unreachable.length > 0) {
    lines.push('');
    lines.push('Unreachable hosts:');
    for (const u of unreachable) {
      lines.push(`- ${u.host}: ${u.error}`);
    }
  }
  return lines.join('\n');
}
