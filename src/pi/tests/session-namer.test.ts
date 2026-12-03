import assert from 'node:assert/strict';
import test from 'node:test';
import sessionNamer from '../extensions/session-namer/index.ts';
import {
  SingleFlight,
  extractRecentTurns,
  isDefaultWindowLabel,
  isTrivialPrompt,
  normalizeSlug,
  parseNamingResponse,
  rankModels,
  selectModel,
  shouldRenameSession,
  shouldRenameWindow,
} from '../extensions/session-namer/model.ts';
import {
  SESSION_SUMMARY_EVENT,
  type SessionSummarySnapshot,
} from '../src/host/session-summary.ts';

test('selectModel and rankModels prefer scoped models cheapest-first and skip excluded ones', () => {
  const models = [
    {provider: 'anthropic', id: 'opus', cost: {input: 4, output: 20}},
    {provider: 'anthropic', id: 'haiku', cost: {input: 0.1, output: 0.5}},
    {provider: 'google', id: 'flash-lite', cost: {input: 0.1, output: 0.4}},
  ];
  assert.equal(selectModel(models)?.id, 'flash-lite');
  // Scoped models take precedence over cheaper unscoped catalog entries.
  assert.deepEqual(
    rankModels(models, [models[0]!, models[1]!]).map(m => m.id),
    ['haiku', 'opus', 'flash-lite'],
  );
  // Excluded (previously failed) models are skipped.
  assert.equal(
    selectModel(models, [], new Set(['google/flash-lite']))?.id,
    'haiku',
  );
  assert.equal(selectModel([{provider: 'local', id: 'qwen'}])?.id, 'qwen');
  assert.equal(selectModel([]), undefined);
});

test('normalizeSlug produces bounded lowercase kebab-case', () => {
  assert.equal(normalizeSlug('  Auth Retry Backoff! '), 'auth-retry-backoff');
  assert.equal(normalizeSlug('Fix---API_v2'), 'fix-api-v2');
  assert.equal(normalizeSlug('   ---   '), undefined);
  const long = normalizeSlug(
    'namedrop-session-referencing-study-investigation',
  );
  assert.ok(long && long.length <= 32, `expected <= 32 chars, got ${long}`);
  assert.equal(long, 'namedrop-session-referencing');
});

test('isTrivialPrompt skips short follow-ups without skipping real tasks', () => {
  for (const trivial of [
    'yes',
    'ok.',
    'continue',
    'LGTM!',
    'ship it',
    '1. yes',
  ]) {
    assert.equal(isTrivialPrompt(trivial), true, trivial);
  }
  for (const real of [
    'fix src/auth.ts',
    'check https://github.com/ericbust/namedrop',
    'actually pause that and investigate the systemd restart',
  ]) {
    assert.equal(isTrivialPrompt(real), false, real);
  }
});

test('Rex window and session rename guards respect manual overrides and multi-tab sessions', () => {
  assert.equal(isDefaultWindowLabel('Window 0163c2b8'), true);
  assert.equal(isDefaultWindowLabel(''), true);
  assert.equal(isDefaultWindowLabel('my-custom-tab'), false);

  assert.equal(shouldRenameWindow('Window 0163c2b8', undefined), true);
  assert.equal(shouldRenameWindow('my-custom-tab', undefined), false);
  assert.equal(shouldRenameWindow('auto-name', 'auto-name'), true);
  assert.equal(shouldRenameWindow('manual-name', 'auto-name'), false);

  assert.equal(shouldRenameSession(1, 'still-summit', undefined), true);
  assert.equal(shouldRenameSession(2, 'still-summit', undefined), false);
  assert.equal(shouldRenameSession(1, 'auto-name', 'auto-name'), true);
  assert.equal(shouldRenameSession(1, 'manual-name', 'auto-name'), false);
});

test('parseNamingResponse validates JSON and strips accidental fences', () => {
  assert.deepEqual(
    parseNamingResponse(
      '```json\n{"title":"Auth Retry","summary":"Fixing retry backoff in token refresh.","changed":true}\n```',
    ),
    {
      title: 'auth-retry',
      summary: 'Fixing retry backoff in token refresh.',
      changed: true,
    },
  );
  assert.equal(parseNamingResponse('not json'), undefined);
  assert.equal(parseNamingResponse('{"title":"x"}'), undefined);
  assert.equal(
    parseNamingResponse('{"title":"---","summary":"hi","changed":true}'),
    undefined,
  );
});

test('extractRecentTurns caps to recent user turns and deduplicates pending prompt', () => {
  const branch = [
    {type: 'message', message: {role: 'user', content: 'turn 1'}},
    {type: 'message', message: {role: 'assistant', content: 'reply 1'}},
    {type: 'message', message: {role: 'user', content: 'turn 2'}},
    {type: 'message', message: {role: 'user', content: 'turn 3'}},
    {type: 'message', message: {role: 'user', content: 'turn 4'}},
  ];
  assert.deepEqual(extractRecentTurns(branch, 'turn 4'), [
    {role: 'user', text: 'turn 2'},
    {role: 'user', text: 'turn 3'},
    {role: 'user', text: 'turn 4'},
  ]);
  assert.deepEqual(extractRecentTurns([], 'first prompt'), [
    {role: 'user', text: 'first prompt'},
  ]);
});

test('SingleFlight coalesces concurrent triggers and cancels on reset', async () => {
  const flight = new SingleFlight();
  let releaseFirst: (() => void) | undefined;
  const started: number[] = [];
  let calls = 0;

  const work = async (gen: number) => {
    started.push(gen);
    calls++;
    if (calls === 1) {
      await new Promise<void>(resolve => {
        releaseFirst = resolve;
      });
    }
  };

  flight.trigger(work);
  flight.trigger(work);
  flight.trigger(work);
  await Promise.resolve();
  assert.equal(calls, 1);
  releaseFirst?.();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(calls, 2, 'multiple triggers while in flight coalesce into one');

  // Reset prevents pending follow-up from running.
  calls = 0;
  flight.trigger(work);
  flight.trigger(work);
  await Promise.resolve();
  flight.reset();
  releaseFirst?.();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(calls, 1);
});

/** Builds a minimal fake Pi + ExtensionContext harness for wiring tests. */
function makeHarness(options: {
  mode?: 'tui' | 'print';
  env?: NodeJS.ProcessEnv;
  initialPiName?: string;
  rexWindows?: Array<{window_id: string; label: string}>;
  rexSessionLabel?: string;
  responses?: Array<{title: string; summary: string; changed: boolean}>;
}) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const emitted: SessionSummarySnapshot[] = [];
  const rexCalls: string[][] = [];
  let piName = options.initialPiName;
  const rexWindows = options.rexWindows ?? [
    {window_id: 'window:w1', label: 'Window 0163c2b8'},
  ];
  let rexSessionLabel = options.rexSessionLabel ?? 'still-summit';
  const branch: Array<{
    type: string;
    message: {role: string; content: string};
  }> = [];
  const queue = [...(options.responses ?? [])];
  let completeCount = 0;

  const pi = {
    on: (name: string, fn: (...args: unknown[]) => unknown) => {
      handlers.set(name, fn);
    },
    events: {
      emit: (channel: string, data: unknown) => {
        if (channel === SESSION_SUMMARY_EVENT) {
          emitted.push(data as SessionSummarySnapshot);
        }
      },
    },
    getSessionName: () => piName,
    setSessionName: (name: string) => {
      piName = name;
    },
    appendUsage: (record: unknown) => {
      usageEntries.push(record);
    },
  };
  const usageEntries: unknown[] = [];

  const run = async (file: string, args: readonly string[]) => {
    if (file === 'git') {
      if (args.includes('--show-toplevel')) return '/dev/dots\n';
      if (args.includes('--abbrev-ref')) return 'main\n';
      return '';
    }
    rexCalls.push([file, ...args]);
    if (args[0] === 'whoami') {
      return JSON.stringify({
        session_id: 'session:s1',
        window_id: 'window:w1',
        block_id: 'block:b1',
      });
    }
    if (args[0] === 'window' && args[1] === 'ls') {
      return JSON.stringify({
        session_id: 'session:s1',
        label: rexSessionLabel,
        windows: rexWindows,
      });
    }
    if (args[0] === 'window' && args[1] === 'rename') {
      const target = rexWindows.find(w => w.window_id === args[2]);
      if (target) target.label = args[3]!;
      return '';
    }
    if (args[0] === 'session' && args[1] === 'rename') {
      rexSessionLabel = args[2]!;
      return '';
    }
    return '';
  };

  const ctx = {
    mode: options.mode ?? 'tui',
    sessionManager: {
      getCwd: () => '/dev/dots',
      getBranch: () => branch,
    },
    modelRegistry: {
      getAvailable: () => [
        {
          provider: 'anthropic',
          id: 'claude-haiku-5-5',
          cost: {input: 0.1, output: 0.5},
        },
      ],
      complete: async (
        _model: {provider: string; id: string},
      ): Promise<{
        stopReason: string;
        provider?: string;
        model?: string;
        usage?: {
          input: number;
          output: number;
          cacheRead: number;
          cacheWrite: number;
          totalTokens: number;
          cost: {
            input: number;
            output: number;
            cacheRead: number;
            cacheWrite: number;
            total: number;
          };
        };
        content: {type: string; text: string}[];
      }> => {
        completeCount++;
        const next = queue.shift() ?? {
          title: 'default-slug',
          summary: 'Working on default task.',
          changed: true,
        };
        return {
          stopReason: 'stop',
          provider: _model.provider,
          model: _model.id,
          usage: {
            input: 120,
            output: 30,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 150,
            cost: {
              input: 0.000012,
              output: 0.000015,
              cacheRead: 0,
              cacheWrite: 0,
              total: 0.000027,
            },
          },
          content: [{type: 'text', text: JSON.stringify(next)}],
        };
      },
    },
  };

  sessionNamer(
    pi as never,
    options.env ?? {REX_BLOCK: 'block:b1'},
    run,
    () => '2026-12-02T12:00:00.000Z',
  );

  return {
    handlers,
    emitted,
    usageEntries,
    rexCalls,
    branch,
    ctx,
    getPiName: () => piName,
    setPiName: (name: string) => {
      piName = name;
    },
    getRexWindows: () => rexWindows,
    getRexSessionLabel: () => rexSessionLabel,
    setRexSessionLabel: (label: string) => {
      rexSessionLabel = label;
    },
    getCompleteCount: () => completeCount,
  };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 20));

test('names immediately on first user prompt, renames single-tab Rex window + session, and emits summary', async () => {
  const h = makeHarness({
    responses: [
      {
        title: 'auth-retry-fix',
        summary: 'Debugging retry backoff in auth token refresh.',
        changed: true,
      },
    ],
  });

  await h.handlers.get('session_start')!({type: 'session_start'}, h.ctx);
  h.handlers.get('before_agent_start')!(
    {
      type: 'before_agent_start',
      messageType: 'user',
      prompt: 'Fix the auth retry backoff flake in mono',
    },
    h.ctx,
  );
  await flush();

  assert.equal(h.getPiName(), 'auth-retry-fix');
  assert.equal(h.getRexWindows()[0]!.label, 'auth-retry-fix');
  assert.equal(h.getRexSessionLabel(), 'auth-retry-fix');
  assert.equal(h.usageEntries.length, 1);
  assert.equal(
    (h.usageEntries[0] as {kind: string}).kind,
    'session-namer',
  );
  assert.deepEqual(h.emitted[h.emitted.length - 1], {
    sessionName: 'auth-retry-fix',
    summary: 'Debugging retry backoff in auth token refresh.',
    repo: 'dots',
    branch: 'main',
    updatedAt: '2026-12-02T12:00:00.000Z',
  });
});

test('multi-tab Rex session renames only its own window, never the session', async () => {
  const h = makeHarness({
    rexSessionLabel: 'my-workspace',
    rexWindows: [
      {window_id: 'window:w1', label: 'Window 0163c2b8'},
      {window_id: 'window:w2', label: 'other-tab'},
    ],
    responses: [
      {
        title: 'namedrop-study',
        summary: 'Exploring Namedrop discovery patterns.',
        changed: true,
      },
    ],
  });

  await h.handlers.get('session_start')!({type: 'session_start'}, h.ctx);
  h.handlers.get('before_agent_start')!(
    {
      type: 'before_agent_start',
      messageType: 'user',
      prompt: 'Inspect namedrop discovery patterns',
    },
    h.ctx,
  );
  await flush();

  assert.equal(h.getRexWindows()[0]!.label, 'namedrop-study');
  assert.equal(h.getRexSessionLabel(), 'my-workspace');
});

test('backs off when user manually renames Pi session, Rex tab, or Rex session', async () => {
  const h = makeHarness({
    responses: [
      {title: 'first-task', summary: 'First task.', changed: true},
      {title: 'second-task', summary: 'Second task.', changed: true},
    ],
  });

  await h.handlers.get('session_start')!({type: 'session_start'}, h.ctx);
  h.branch.push({
    type: 'message',
    message: {role: 'user', content: 'Do first task'},
  });
  h.handlers.get('before_agent_start')!(
    {type: 'before_agent_start', messageType: 'user', prompt: 'Do first task'},
    h.ctx,
  );
  await flush();
  assert.equal(h.getPiName(), 'first-task');

  // User manually renames all three targets.
  h.setPiName('hand-picked-pi');
  h.getRexWindows()[0]!.label = 'hand-picked-tab';
  h.setRexSessionLabel('hand-picked-session');

  // Pivot to a new topic on a subsequent turn.
  h.branch.push({
    type: 'message',
    message: {
      role: 'user',
      content: 'Now pivot to investigating systemd restarts',
    },
  });
  h.handlers.get('before_agent_start')!(
    {
      type: 'before_agent_start',
      messageType: 'user',
      prompt: 'Now pivot to investigating systemd restarts',
    },
    h.ctx,
  );
  h.handlers.get('agent_end')!({type: 'agent_end', messages: []}, h.ctx);
  await flush();

  assert.equal(h.getPiName(), 'hand-picked-pi');
  assert.equal(h.getRexWindows()[0]!.label, 'hand-picked-tab');
  assert.equal(h.getRexSessionLabel(), 'hand-picked-session');
});

test('falls back to the next candidate model when the first returns stopReason error', async () => {
  const h = makeHarness({});
  const tried: string[] = [];
  h.ctx.modelRegistry.getAvailable = () => [
    {
      provider: 'google-vertex',
      id: 'broken-404',
      cost: {input: 0.1, output: 0.4},
    },
    {
      provider: 'anthropic',
      id: 'claude-haiku-5-5',
      cost: {input: 0.1, output: 0.5},
    },
  ];
  h.ctx.modelRegistry.complete = async (model: {
    provider: string;
    id: string;
  }) => {
    tried.push(`${model.provider}/${model.id}`);
    if (model.id === 'broken-404') {
      return {stopReason: 'error', content: []};
    }
    return {
      stopReason: 'stop',
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            title: 'fallback-works',
            summary: 'Verified automatic model fallback.',
            changed: true,
          }),
        },
      ],
    };
  };

  await h.handlers.get('session_start')!({type: 'session_start'}, h.ctx);
  h.handlers.get('before_agent_start')!(
    {type: 'before_agent_start', messageType: 'user', prompt: 'Test fallback'},
    h.ctx,
  );
  await flush();

  assert.deepEqual(tried, [
    'google-vertex/broken-404',
    'anthropic/claude-haiku-5-5',
  ]);
  assert.equal(h.getPiName(), 'fallback-works');
});

test('skips workers, non-user turns, and trivial follow-ups once named', async () => {
  const worker = makeHarness({
    env: {REX_BLOCK: 'block:b1', DOTS_WORKER_ID: 'w-1'},
  });
  await worker.handlers.get('session_start')!(
    {type: 'session_start'},
    worker.ctx,
  );
  worker.handlers.get('before_agent_start')!(
    {type: 'before_agent_start', messageType: 'user', prompt: 'Worker brief'},
    worker.ctx,
  );
  await flush();
  assert.equal(worker.getCompleteCount(), 0);

  const h = makeHarness({initialPiName: 'existing-task'});
  await h.handlers.get('session_start')!({type: 'session_start'}, h.ctx);
  // Non-user turn (e.g. worker event).
  h.handlers.get('before_agent_start')!(
    {type: 'before_agent_start', messageType: 'custom'},
    h.ctx,
  );
  h.handlers.get('agent_end')!({type: 'agent_end', messages: []}, h.ctx);
  // Trivial user follow-up.
  h.handlers.get('before_agent_start')!(
    {type: 'before_agent_start', messageType: 'user', prompt: 'yes'},
    h.ctx,
  );
  h.handlers.get('agent_end')!({type: 'agent_end', messages: []}, h.ctx);
  await flush();
  assert.equal(h.getCompleteCount(), 0);
});
