import {readFileSync, readdirSync} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {ExtensionAPI} from '@earendil-works/pi-coding-agent';
import {Type} from 'typebox';
import {inboxDir, type Registration} from '../inbox/index.ts';
import {rexBinary, type Run} from '../rex/index.ts';
import {
  formatPeerEnvelope,
  formatPeerList,
  parseDeliverReply,
  parseDotsPeersReply,
  parsePeerTarget,
  parseRexHosts,
  resolvePeerName,
  type PeerInfo,
  type UnreachableHost,
} from './model.ts';

/**
 * Cross-host discovery and messaging for live interactive Pi sessions.
 * Local peers come from `pi-inbox` directly; remote peers are queried and
 * messaged in one round-trip per host through Rex's `dots_peers` and
 * `dots_deliver` actions.
 */

const REMOTE_TIMEOUT_MS = 5000;
const SOCKET_TIMEOUT_MS = 4000;

const hostRun =
  (pi: ExtensionAPI): Run =>
  async (file, args) => {
    const result = await pi.exec(file, [...args], {
      timeout: REMOTE_TIMEOUT_MS,
      maxBuffer: 512 * 1024,
    });
    if (result.killed || result.code !== 0) {
      throw new Error(result.stderr.trim() || `${file} failed`);
    }
    return result.stdout;
  };

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Reads live local Pi inbox registrations directly from disk. */
export function readLocalPeers(
  dir: string,
  selfPid: number = process.pid,
  alive: (pid: number) => boolean = isPidAlive,
): PeerInfo[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const peers: PeerInfo[] = [];
  for (const name of names) {
    const match = /^(\d+)\.json$/.exec(name);
    if (!match) continue;
    const pid = Number(match[1]);
    if (!alive(pid)) continue;
    try {
      const reg = JSON.parse(
        readFileSync(path.join(dir, name), 'utf8'),
      ) as Partial<Registration>;
      if (typeof reg.pid !== 'number' || typeof reg.cwd !== 'string') continue;
      peers.push({
        host: 'local',
        pid: reg.pid,
        sessionId: reg.sessionId,
        sessionName: reg.sessionName,
        summary: reg.summary,
        repo: reg.repo,
        branch: reg.branch,
        state: reg.state,
        updatedAt: reg.updatedAt,
        cwd: reg.cwd,
        rexBlock: reg.rexBlock,
        self: reg.pid === selfPid,
      });
    } catch {
      // Skip corrupt or mid-cleanup registration files.
    }
  }
  return peers.sort((a, b) => a.pid - b.pid);
}

/** Sends a message directly to a local `pi-inbox/<pid>.sock`. */
export function deliverLocalSocket(
  socketPath: string,
  text: string,
): Promise<{ok: true; state: string} | {ok: false; error: string}> {
  return new Promise(resolve => {
    const conn = net.connect(socketPath);
    let reply = '';
    let settled = false;
    const finish = (
      result: {ok: true; state: string} | {ok: false; error: string},
    ) => {
      if (settled) return;
      settled = true;
      conn.destroy();
      resolve(result);
    };
    conn.setEncoding('utf8');
    conn.setTimeout(SOCKET_TIMEOUT_MS, () =>
      finish({ok: false, error: 'timed out waiting for peer inbox'}),
    );
    conn.on('connect', () => {
      conn.write(`${JSON.stringify({type: 'deliver', text})}\n`);
    });
    conn.on('data', (chunk: string) => {
      reply += chunk;
    });
    conn.on('end', () => finish(parseDeliverReply(reply.trim())));
    conn.on('error', err => finish({ok: false, error: err.message}));
  });
}

export interface PeerDeps {
  readonly env: NodeJS.ProcessEnv;
  readonly run: Run;
  readonly selfPid: number;
  readonly hostname: string;
  readonly deliverLocal: typeof deliverLocalSocket;
  readonly alive: (pid: number) => boolean;
}

/** Lists live peers on local and all reachable remote Rex hosts. */
export async function listAllPeers(
  deps: PeerDeps,
  hostFilter?: string,
): Promise<{peers: PeerInfo[]; unreachable: UnreachableHost[]}> {
  const rex = rexBinary(deps.env);
  const peers: PeerInfo[] = [];
  const unreachable: UnreachableHost[] = [];

  const includeLocal = !hostFilter || hostFilter === 'local';
  if (includeLocal) {
    // Try Rex `dots_peers` locally for Rex session/window labels, falling back to direct disk read.
    let localPeers: PeerInfo[] | undefined;
    if (deps.env.REX_BLOCK) {
      try {
        const raw = await deps.run(rex, ['do', 'dots_peers', '--json']);
        const parsed = parseDotsPeersReply('local', raw);
        if (parsed) {
          localPeers = parsed.map(p => ({
            ...p,
            self: p.pid === deps.selfPid,
          }));
        }
      } catch {
        // Fall back to direct inbox read if Rex action isn't reloaded yet.
      }
    }
    peers.push(
      ...(localPeers ??
        readLocalPeers(inboxDir(deps.env), deps.selfPid, deps.alive)),
    );
  }

  if (hostFilter === 'local') {
    return {peers, unreachable};
  }

  let remoteLabels: string[] = [];
  if (hostFilter) {
    remoteLabels = [hostFilter];
  } else {
    try {
      const hostsRaw = await deps.run(rex, ['hosts', 'list', '--json']);
      remoteLabels = parseRexHosts(hostsRaw).map(h => h.label);
    } catch {
      remoteLabels = [];
    }
  }

  const remoteResults = await Promise.all(
    remoteLabels.map(async label => {
      try {
        const raw = await deps.run(rex, [
          '--timeout',
          '4s',
          '-S',
          label,
          'do',
          'dots_peers',
          '--json',
        ]);
        const parsed = parseDotsPeersReply(label, raw);
        if (!parsed) {
          return {
            ok: false as const,
            host: label,
            error: 'unexpected response from dots_peers',
          };
        }
        return {ok: true as const, peers: parsed};
      } catch (e) {
        return {
          ok: false as const,
          host: label,
          error: e instanceof Error ? e.message : String(e),
        };
      }
    }),
  );

  for (const res of remoteResults) {
    if (res.ok) peers.push(...res.peers);
    else unreachable.push({host: res.host, error: res.error});
  }

  return {peers, unreachable};
}

/**
 * Resolves a peer target (`to` name/slug or `pid`) into an exact `{ host, pid }`.
 * When `host` is omitted for a name, checks local peers first for instant
 * resolution before fanning out to remote Rex hosts.
 */
export async function resolvePeerTarget(
  deps: PeerDeps,
  args: {
    readonly to?: string | undefined;
    readonly pid?: number | undefined;
    readonly host?: string | undefined;
  },
): Promise<
  | {ok: true; host: string; pid: number; label?: string | undefined}
  | {ok: false; error: string}
> {
  const parsed = parsePeerTarget(args.to, args.pid, args.host);
  if (parsed.kind === 'error') return {ok: false, error: parsed.error};
  if (parsed.kind === 'pid') {
    return {ok: true, host: parsed.host, pid: parsed.pid};
  }

  // Fast path: check local first when no remote host was specified.
  if (!parsed.host || parsed.host === 'local') {
    const local = await listAllPeers(deps, 'local');
    const localRes = resolvePeerName(local.peers, parsed.name);
    if (localRes.kind === 'found') {
      return {
        ok: true,
        host: localRes.peer.host,
        pid: localRes.peer.pid,
        label: localRes.peer.sessionName ?? localRes.peer.rexWindow,
      };
    }
    if (localRes.kind === 'ambiguous') {
      return {
        ok: false,
        error: `Multiple local peers match "${parsed.name}". Specify host and pid:\n${formatPeerList(localRes.matches, [])}`,
      };
    }
    if (parsed.host === 'local') {
      return {
        ok: false,
        error: `No local peer named "${parsed.name}". Live local peers:\n${formatPeerList(local.peers, [])}`,
      };
    }
  }

  // Query target remote host, or all hosts when host was omitted and not found locally.
  const all = await listAllPeers(deps, parsed.host);
  const res = resolvePeerName(all.peers, parsed.name);
  if (res.kind === 'found') {
    return {
      ok: true,
      host: res.peer.host,
      pid: res.peer.pid,
      label: res.peer.sessionName ?? res.peer.rexWindow,
    };
  }
  if (res.kind === 'ambiguous') {
    return {
      ok: false,
      error: `Multiple peers match "${parsed.name}". Specify host and pid (or name@host):\n${formatPeerList(res.matches, all.unreachable)}`,
    };
  }
  return {
    ok: false,
    error: `No peer named "${parsed.name}"${parsed.host ? ` on ${parsed.host}` : ''}. Live peers:\n${formatPeerList(all.peers, all.unreachable)}`,
  };
}

/** Delivers a message to a local or remote peer session. */
export async function sendToPeer(
  deps: PeerDeps,
  target: {readonly host: string; readonly pid: number},
  envelope: string,
): Promise<{ok: true; state: string} | {ok: false; error: string}> {
  if (target.host === 'local') {
    if (target.pid === deps.selfPid) {
      return {ok: false, error: 'cannot send a peer message to this session'};
    }
    const sock = path.join(inboxDir(deps.env), `${target.pid}.sock`);
    return deps.deliverLocal(sock, envelope);
  }
  const rex = rexBinary(deps.env);
  try {
    const raw = await deps.run(rex, [
      '--timeout',
      '6s',
      '-S',
      target.host,
      'do',
      'dots_deliver',
      '--json',
      '--args',
      JSON.stringify({pid: target.pid, text: envelope}),
    ]);
    return parseDeliverReply(raw);
  } catch (e) {
    return {ok: false, error: e instanceof Error ? e.message : String(e)};
  }
}

export default function peersExtension(
  pi: ExtensionAPI,
  overrides: Partial<PeerDeps> = {},
): void {
  const deps: PeerDeps = {
    env: overrides.env ?? process.env,
    run: overrides.run ?? hostRun(pi),
    selfPid: overrides.selfPid ?? process.pid,
    hostname: overrides.hostname ?? os.hostname(),
    deliverLocal: overrides.deliverLocal ?? deliverLocalSocket,
    alive: overrides.alive ?? isPidAlive,
  };

  pi.registerTool({
    name: 'peer_list',
    label: 'List Peers',
    description:
      'List live interactive Pi sessions across this machine and all reachable Rex hosts, with their live session name, repo/branch, status, and summary. Use this instead of crawling Rex sessions/blocks to find another agent.',
    parameters: Type.Object({
      host: Type.Optional(
        Type.String({
          description:
            'Optional host filter: "local" or a Rex host label. Omit to query local and all configured Rex hosts.',
        }),
      ),
    }),
    async execute(_toolCallId, params) {
      const {peers, unreachable} = await listAllPeers(deps, params.host);
      return {
        content: [{type: 'text', text: formatPeerList(peers, unreachable)}],
        details: {peers, unreachable},
      };
    },
  });

  pi.registerTool({
    name: 'peer_send',
    label: 'Send Peer Message',
    description:
      'Send an agent-to-agent message to another live interactive Pi session (local or on a remote Rex host) by its auto-generated name ("auth-retry-fix", "@auth-retry-fix", "auth-retry-fix@linux-pet") or by host and pid from peer_list. Starts a turn if idle or queues as a follow-up if busy. Write terse, high-signal technical messages: state facts, questions, or requests directly; omit greetings, pleasantries, and ack-only replies.',
    parameters: Type.Object({
      to: Type.Optional(
        Type.String({
          description:
            'Target peer name/slug (e.g. "auth-retry-fix", "@auth-retry-fix", or "auth-retry-fix@linux-pet") or numeric PID.',
        }),
      ),
      host: Type.Optional(
        Type.String({
          description:
            'Optional target host ("local" or a Rex host label). Overrides default local scope when using pid or bare name.',
        }),
      ),
      pid: Type.Optional(
        Type.Integer({
          minimum: 1,
          description:
            'Exact target peer PID from peer_list (alternative to "to", or to disambiguate).',
        }),
      ),
      text: Type.String({
        minLength: 1,
        description: 'Message text to deliver to the peer session.',
      }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const target = await resolvePeerTarget(deps, {
        to: params.to,
        pid: params.pid,
        host: params.host,
      });
      if (!target.ok) {
        throw new Error(target.error);
      }
      const envelope = formatPeerEnvelope(
        {
          host: deps.hostname,
          pid: deps.selfPid,
          sessionName: pi.getSessionName(),
          cwd: ctx.sessionManager.getCwd(),
          sameHost: target.host === 'local',
        },
        params.text,
      );
      const result = await sendToPeer(
        deps,
        {host: target.host, pid: target.pid},
        envelope,
      );
      if (!result.ok) {
        throw new Error(
          `Failed to deliver to ${target.host} pid:${target.pid}: ${result.error}`,
        );
      }
      const display = target.label
        ? `${target.label} (${target.host} pid:${target.pid})`
        : `${target.host} pid:${target.pid}`;
      return {
        content: [
          {
            type: 'text',
            text: `Delivered to ${display} (${result.state}).`,
          },
        ],
        details: {
          host: target.host,
          pid: target.pid,
          label: target.label,
          state: result.state,
        },
      };
    },
  });
}
