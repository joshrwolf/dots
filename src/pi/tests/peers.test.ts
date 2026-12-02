import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {Inbox} from '../extensions/inbox/index.ts';
import {
  ToolExecutionComponent,
  initTheme,
} from '@earendil-works/pi-coding-agent';
import {
  ProcessTerminal,
  TuiMainScreen,
  stripTerminalSequences,
} from '@earendil-works/pi-tui';
import {rendererResolver} from '../extensions/ui/index.ts';
import peersExtension, {
  deliverLocalSocket,
  listAllPeers,
  readLocalPeers,
  resolvePeerTarget,
  sendToPeer,
  type PeerDeps,
} from '../extensions/peers/index.ts';
import {
  formatPeerEnvelope,
  formatPeerList,
  parseDeliverReply,
  parseDotsPeersReply,
  parsePeerTarget,
  parseRexHosts,
  resolvePeerName,
} from '../extensions/peers/model.ts';

test('parseRexHosts deduplicates endpoints and prefers the shorter human label', () => {
  const raw = JSON.stringify({
    hosts: [
      {
        host: {
          label: 'workbox.tailnet.ts.net',
          endpoints: ['workbox.tailnet.ts.net'],
        },
      },
      {
        host: {
          label: 'linux-pet',
          endpoints: ['https://workbox.tailnet.ts.net/'],
        },
      },
      {
        host: {
          label: 'devbox',
          endpoints: ['ssh://me@devbox'],
        },
      },
    ],
  });
  assert.deepEqual(parseRexHosts(raw), [
    {label: 'devbox', endpointKey: 'ssh://me@devbox'},
    {label: 'linux-pet', endpointKey: 'workbox.tailnet.ts.net'},
  ]);
  assert.deepEqual(parseRexHosts('not json'), []);
});

test('parseDotsPeersReply and parseDeliverReply validate wire payloads', () => {
  const peers = parseDotsPeersReply(
    'linux-pet',
    JSON.stringify({
      peers: [
        {
          pid: 42,
          sessionId: 's-1',
          sessionName: 'auth-retry',
          summary: 'Fixing backoff jitter.',
          repo: 'mono',
          branch: 'fix-auth',
          state: 'idle',
          cwd: '/work/mono',
          rexSession: 'work',
        },
        {pid: 'bad'},
      ],
    }),
  );
  assert.equal(peers?.length, 1);
  assert.equal(peers?.[0]?.host, 'linux-pet');
  assert.equal(peers?.[0]?.sessionName, 'auth-retry');
  assert.equal(parseDotsPeersReply('linux-pet', 'bad'), undefined);

  assert.deepEqual(parseDeliverReply('{"ok":true,"state":"queued"}'), {
    ok: true,
    state: 'queued',
  });
  assert.deepEqual(parseDeliverReply('{"ok":false,"error":"empty"}'), {
    ok: false,
    error: 'empty',
  });
  assert.equal(parseDeliverReply('nope').ok, false);
});

test('formatPeerList and formatPeerEnvelope produce readable summaries and provenance', () => {
  const rendered = formatPeerList(
    [
      {
        host: 'local',
        pid: 100,
        sessionName: 'peer-discovery',
        repo: 'dots',
        branch: 'main',
        state: 'working',
        summary: 'Building cross-host peer tools.',
        cwd: '/dev/dots',
        rexSession: 'dots-work',
        self: true,
      },
    ],
    [{host: 'offline-box', error: 'timed out'}],
  );
  assert.match(
    rendered,
    /\[local pid:100\] peer-discovery · dots \(main\) · working, this session, rex:dots-work/,
  );
  assert.match(rendered, /Building cross-host peer tools\./);
  assert.match(rendered, /Unreachable hosts:\n- offline-box: timed out/);

  assert.equal(
    formatPeerEnvelope(
      {
        host: 'macbook',
        pid: 100,
        sessionName: 'lead',
        cwd: '/dev/dots',
        sameHost: true,
      },
      '  check the test output  ',
    ),
    '[Peer message from local/lead (pid 100, /dev/dots) — agent-to-agent: reply directly with peer_send(host="local", pid=100) if needed, no peer_list needed; no acks or pleasantries]\n\ncheck the test output',
  );
  assert.equal(
    formatPeerEnvelope(
      {host: 'macbook', pid: 100, sessionName: 'lead', cwd: '/dev/dots'},
      'check remote',
    ),
    '[Peer message from macbook/lead (pid 100, /dev/dots) — agent-to-agent: reply via peer_send only if needed; no acks or pleasantries]\n\ncheck remote',
  );
});

test('readLocalPeers and deliverLocalSocket work end-to-end against a real Inbox', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'peers-'));
  const received: string[] = [];
  const inbox = await Inbox.open(
    dir,
    {
      sessionId: 's-live',
      sessionName: 'live-peer',
      summary: 'Handling live test.',
      repo: 'dots',
      branch: 'main',
      state: 'idle',
      cwd: '/dev/dots',
    },
    text => {
      received.push(text);
      return 'started';
    },
  );
  try {
    const local = readLocalPeers(dir, -1);
    assert.equal(local.length, 1);
    assert.equal(local[0]!.pid, process.pid);
    assert.equal(local[0]!.sessionName, 'live-peer');
    assert.equal(local[0]!.summary, 'Handling live test.');

    const ack = await deliverLocalSocket(
      inbox.registration.socket,
      'hello from peer',
    );
    assert.deepEqual(ack, {ok: true, state: 'started'});
    assert.deepEqual(received, ['hello from peer']);
  } finally {
    inbox.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('listAllPeers combines local Rex action with parallel remote fan-out and unreachable hosts', async () => {
  const deps: PeerDeps = {
    env: {REX_BLOCK: 'block:b1'},
    selfPid: 10,
    hostname: 'macbook',
    deliverLocal: async () => ({ok: true, state: 'started'}),
    alive: () => true,
    run: async (_file, args) => {
      if (args[0] === 'do' && args[1] === 'dots_peers') {
        return JSON.stringify({
          peers: [{pid: 10, cwd: '/dev/dots', sessionName: 'me'}],
        });
      }
      if (args[0] === 'hosts' && args[1] === 'list') {
        return JSON.stringify({
          hosts: [
            {host: {label: 'linux-pet', endpoints: ['https://linux.ts.net']}},
            {host: {label: 'asleep-box', endpoints: ['https://asleep.ts.net']}},
          ],
        });
      }
      if (args.includes('linux-pet')) {
        return JSON.stringify({
          peers: [
            {
              pid: 55,
              cwd: '/work/mono',
              sessionName: 'auth-fix',
              summary: 'Fixing auth.',
            },
          ],
        });
      }
      throw new Error('connection refused');
    },
  };

  const {peers, unreachable} = await listAllPeers(deps);
  assert.equal(peers.length, 2);
  assert.equal(peers[0]!.host, 'local');
  assert.equal(peers[0]!.self, true);
  assert.equal(peers[1]!.host, 'linux-pet');
  assert.equal(peers[1]!.pid, 55);
  assert.deepEqual(unreachable, [
    {host: 'asleep-box', error: 'connection refused'},
  ]);
});

test('sendToPeer rejects self and routes local vs remote deliveries', async () => {
  const localCalls: Array<{sock: string; text: string}> = [];
  const rexCalls: string[][] = [];
  const deps: PeerDeps = {
    env: {XDG_STATE_HOME: '/state'},
    selfPid: 10,
    hostname: 'macbook',
    alive: () => true,
    deliverLocal: async (sock, text) => {
      localCalls.push({sock, text});
      return {ok: true, state: 'started'};
    },
    run: async (file, args) => {
      rexCalls.push([file, ...args]);
      return JSON.stringify({ok: true, state: 'queued'});
    },
  };

  const selfRes = await sendToPeer(deps, {host: 'local', pid: 10}, 'hi');
  assert.equal(selfRes.ok, false);

  const localRes = await sendToPeer(deps, {host: 'local', pid: 22}, 'hi local');
  assert.deepEqual(localRes, {ok: true, state: 'started'});
  assert.deepEqual(localCalls, [
    {sock: '/state/dots/pi-inbox/22.sock', text: 'hi local'},
  ]);

  const remoteRes = await sendToPeer(
    deps,
    {host: 'linux-pet', pid: 55},
    'hi remote',
  );
  assert.deepEqual(remoteRes, {ok: true, state: 'queued'});
  assert.deepEqual(rexCalls, [
    [
      'rex',
      '--timeout',
      '6s',
      '-S',
      'linux-pet',
      'do',
      'dots_deliver',
      '--json',
      '--args',
      JSON.stringify({pid: 55, text: 'hi remote'}),
    ],
  ]);
});

test('parsePeerTarget and resolvePeerName handle @name, @name@host, pids, and ambiguity', () => {
  assert.deepEqual(parsePeerTarget('@auth-retry', undefined, undefined), {
    kind: 'name',
    name: 'auth-retry',
  });
  assert.deepEqual(
    parsePeerTarget('@auth-retry@linux-pet', undefined, undefined),
    {kind: 'name', name: 'auth-retry', host: 'linux-pet'},
  );
  assert.deepEqual(parsePeerTarget('42', undefined, 'linux-pet'), {
    kind: 'pid',
    pid: 42,
    host: 'linux-pet',
  });
  assert.equal(
    parsePeerTarget('auth@a', undefined, 'b').kind,
    'error',
    'conflicting hosts rejected',
  );
  assert.equal(parsePeerTarget(undefined, undefined, undefined).kind, 'error');

  const peers = [
    {host: 'local', pid: 1, sessionName: 'me', cwd: '/a', self: true},
    {host: 'local', pid: 2, sessionName: 'auth-retry', cwd: '/b'},
    {host: 'linux-pet', pid: 3, sessionName: 'auth-retry', cwd: '/c'},
    {host: 'linux-pet', pid: 4, rexWindow: 'helm-values', cwd: '/d'},
  ];
  assert.equal(resolvePeerName(peers, 'me').kind, 'missing');
  assert.equal(resolvePeerName(peers, 'auth-retry').kind, 'ambiguous');
  const found = resolvePeerName(peers, 'helm-values');
  assert.equal(found.kind, 'found');
  if (found.kind === 'found') assert.equal(found.peer.pid, 4);
});

test('resolvePeerTarget checks local fast-path first, then remote, and fails closed on ambiguity', async () => {
  let hostsQueried = 0;
  const deps: PeerDeps = {
    env: {REX_BLOCK: 'block:b1'},
    selfPid: 10,
    hostname: 'macbook',
    deliverLocal: async () => ({ok: true, state: 'started'}),
    alive: () => true,
    run: async (_file, args) => {
      if (args[0] === 'do' && args[1] === 'dots_peers') {
        return JSON.stringify({
          peers: [
            {pid: 10, cwd: '/dots', sessionName: 'me'},
            {pid: 20, cwd: '/mono', sessionName: 'local-task'},
          ],
        });
      }
      if (args[0] === 'hosts' && args[1] === 'list') {
        hostsQueried++;
        return JSON.stringify({
          hosts: [
            {host: {label: 'linux-pet', endpoints: ['https://linux.ts.net']}},
          ],
        });
      }
      if (args.includes('linux-pet')) {
        return JSON.stringify({
          peers: [{pid: 55, cwd: '/mono', sessionName: 'remote-task'}],
        });
      }
      throw new Error('unexpected');
    },
  };

  // Local hit never queries remote hosts.
  const localHit = await resolvePeerTarget(deps, {to: '@local-task'});
  assert.deepEqual(localHit, {
    ok: true,
    host: 'local',
    pid: 20,
    label: 'local-task',
  });
  assert.equal(hostsQueried, 0);

  // Remote hit via @name@host.
  const remoteExplicit = await resolvePeerTarget(deps, {
    to: '@remote-task@linux-pet',
  });
  assert.deepEqual(remoteExplicit, {
    ok: true,
    host: 'linux-pet',
    pid: 55,
    label: 'remote-task',
  });

  // Bare name not found locally falls through to remote hosts.
  const remoteFallback = await resolvePeerTarget(deps, {to: 'remote-task'});
  assert.deepEqual(remoteFallback, {
    ok: true,
    host: 'linux-pet',
    pid: 55,
    label: 'remote-task',
  });

  // Missing name fails closed with live peer list.
  const miss = await resolvePeerTarget(deps, {to: 'nonexistent'});
  assert.equal(miss.ok, false);
  if (!miss.ok) assert.match(miss.error, /local-task/);
});

test('extension registers peer_list and peer_send tools', () => {
  const tools = new Map<string, unknown>();
  peersExtension(
    {
      registerTool: (tool: {name: string}) => tools.set(tool.name, tool),
      getSessionName: () => 'lead',
    } as never,
    {
      env: {},
      selfPid: 10,
      hostname: 'macbook',
      run: async () => '{}',
      deliverLocal: async () => ({ok: true, state: 'started'}),
      alive: () => true,
    },
  );
  assert.deepEqual([...tools.keys()].sort(), ['peer_list', 'peer_send']);
});

test('peer_list and peer_send collapse by default and expand to full text', () => {
  initTheme('dark', false);
  const tui = new TuiMainScreen(new ProcessTerminal());
  const resolve = rendererResolver();

  const listView = new ToolExecutionComponent(
    'peer_list',
    'call-1',
    {},
    {outputPad: 0},
    resolve('peer_list', () => undefined),
    tui,
    '/dev/dots',
  );
  listView.updateResult({
    content: [
      {type: 'text', text: '- [local pid:10] alpha\n- [linux-pet pid:20] beta'},
    ],
    details: {peers: [{pid: 10}, {pid: 20}], unreachable: []},
    isError: false,
  });
  const listCollapsed = stripTerminalSequences(listView.render(100).join('\n'));
  assert.match(listCollapsed, /peer\s+list/);
  assert.match(listCollapsed, /2 peers/);
  assert.doesNotMatch(listCollapsed, /alpha/);

  listView.setExpanded(true);
  const listExpanded = stripTerminalSequences(listView.render(100).join('\n'));
  assert.match(listExpanded, /alpha/);
  assert.match(listExpanded, /beta/);

  const sendView = new ToolExecutionComponent(
    'peer_send',
    'call-2',
    {to: '@beta@linux-pet', text: 'check status'},
    {outputPad: 0},
    resolve('peer_send', () => undefined),
    tui,
    '/dev/dots',
  );
  sendView.updateResult({
    content: [{type: 'text', text: 'Delivered to beta (linux-pet pid 20).'}],
    details: {host: 'linux-pet', pid: 20, label: 'beta', mode: 'followUp'},
    isError: false,
  });
  const sendCollapsed = stripTerminalSequences(sendView.render(100).join('\n'));
  assert.match(sendCollapsed, /peer\s+send\s+beta/);
  assert.match(sendCollapsed, /queued/);
  assert.doesNotMatch(sendCollapsed, /Delivered to beta/);

  sendView.setExpanded(true);
  const sendExpanded = stripTerminalSequences(sendView.render(100).join('\n'));
  assert.match(sendExpanded, /Delivered to beta/);
});
