// Turn-requesting custom messages (wake fires) through the pinned Pi host: an
// explicit cancellation never starts another run or delivers twice, and
// compaction is never overlapped by a new run.
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import test from 'node:test';
import type {AssistantMessage} from '@earendil-works/pi-ai';
import type {AgentSession, ExtensionAPI} from '@earendil-works/pi-coding-agent';
import wake, {type Clock} from '../../extensions/wake/index.ts';
import {hostModule} from '../fixtures/host.ts';

const host: typeof import('@earendil-works/pi-coding-agent') = await import(
  hostModule('pi-coding-agent')
);
const ai: typeof import('@earendil-works/pi-ai') = await import(
  hostModule('pi-ai')
);

/** Timers fire only when the test advances time. */
function manualClock(): Clock & {advance(ms: number): Promise<void>} {
  let now = Date.UTC(2026, 0, 1);
  let sequence = 0;
  const timers = new Map<number, {at: number; fn: () => void}>();
  return {
    now: () => now,
    setTimeout: (fn, ms) => {
      timers.set(++sequence, {at: now + ms, fn});
      return sequence;
    },
    clearTimeout: handle => {
      if (typeof handle === 'number') timers.delete(handle);
    },
    async advance(ms) {
      const target = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= target)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        now = due[1].at;
        timers.delete(due[0]);
        due[1].fn();
        await sleep(20);
      }
      now = target;
    },
  };
}

interface Fixture {
  session: AgentSession;
  /** Model requests so far. */
  requests(): number;
  /** Custom messages of `customType` on the branch. */
  receipts(customType: string): number;
  clock: ReturnType<typeof manualClock>;
  /** Resolves once compaction or a summarized /tree waits on `release()`. */
  held(): Promise<void>;
  release(): void;
  setCheckOutput(output: string): void;
  failNext(count: number): void;
  close(): Promise<void>;
}

/**
 * A native session with the wake extension. Prompt `hold` streams until
 * aborted; `set-wake` sets a recurring wake; `set-check-wake` sets an
 * on-change check wake; everything else answers at once with enough text to
 * compact.
 * Compaction and summarized tree navigation wait until `release()`.
 */
async function fixture(): Promise<Fixture> {
  const dir = mkdtempSync(join(tmpdir(), 'dots-turn-delivery-'));
  const clock = manualClock();
  let checkOutput = 'initial';
  let failuresLeft = 0;
  let release = () => {};
  let entered: () => void = () => {};
  const held = new Promise<void>(resolve => {
    entered = resolve;
  });
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  let requests = 0;
  const settings = host.SettingsManager.inMemory({
    compaction: {enabled: false, keepRecentTokens: 10, reserveTokens: 50},
    retry: {enabled: false},
    cacheWarming: 'off',
  });
  const loader = new host.DefaultResourceLoader({
    cwd: dir,
    agentDir: dir,
    settingsManager: settings,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    extensionFactories: [
      (api: ExtensionAPI) => {
        wake(api, {
          clock,
          run: async () => ({stdout: checkOutput, stderr: '', code: 0}),
        });
        api.on('session_before_compact', async event => {
          entered();
          await gate;
          return {
            compaction: {
              summary: 'Fixture summary',
              firstKeptEntryId: event.preparation.firstKeptEntryId,
              tokensBefore: event.preparation.tokensBefore,
            },
          };
        });
        api.on('session_before_tree', async () => {
          entered();
          await gate;
          return {summary: {summary: 'Fixture tree summary'}};
        });
      },
    ],
  });
  await loader.reload();
  const runtime = await host.ModelRuntime.create({
    authPath: join(dir, 'auth.json'),
    modelsPath: null,
    modelsStorePath: join(dir, 'models-store.json'),
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  runtime.registerProvider('turn-delivery-fixture', {
    api: 'turn-delivery-fixture',
    apiKey: 'fixture',
    baseUrl: 'https://example.invalid',
    models: [
      {
        id: 'fixture',
        name: 'Fixture',
        reasoning: false,
        input: ['text'],
        contextWindow: 100_000,
        maxTokens: 1000,
        cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0},
      },
    ],
    streamSimple(model, context, options) {
      requests++;
      const stream = ai.createAssistantMessageEventStream();
      const last = context.messages.at(-1);
      const prompt =
        last?.role === 'user'
          ? typeof last.content === 'string'
            ? last.content
            : JSON.stringify(last.content)
          : '';
      const callCheck = prompt.includes('set-check-wake');
      const call = callCheck || prompt.includes('set-wake');
      const message = (
        stopReason: AssistantMessage['stopReason'],
      ): AssistantMessage => ({
        role: 'assistant',
        content: call
          ? [
              {
                type: 'toolCall',
                id: 'call-wake',
                name: 'wake',
                arguments: callCheck
                  ? {
                      text: 'tick',
                      every: '1m',
                      limit: 5,
                      check: 'poll',
                      on: 'change',
                    }
                  : {text: 'tick', every: '1m', limit: 5},
              },
            ]
          : [{type: 'text', text: 'Fixture response. '.repeat(100)}],
        api: model.api,
        provider: model.provider,
        model: model.id,
        timestamp: Date.now(),
        stopReason,
        usage: {
          input: 1,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 2,
          cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0},
        },
      });
      if (prompt.includes('hold')) {
        options?.signal?.addEventListener(
          'abort',
          () => {
            stream.push({
              type: 'error',
              reason: 'aborted',
              error: message('aborted'),
            });
            stream.end();
          },
          {once: true},
        );
        return stream;
      }
      if (failuresLeft > 0) {
        failuresLeft--;
        queueMicrotask(() => {
          stream.push({
            type: 'error',
            reason: 'error',
            error: {
              ...message('error'),
              content: [],
              errorMessage: 'transient 429',
            },
          });
          stream.end();
        });
        return stream;
      }
      queueMicrotask(() => {
        const reason = call ? ('toolUse' as const) : ('stop' as const);
        const done = message(reason);
        stream.push({type: 'start', partial: done});
        stream.push({type: 'done', reason, message: done});
        stream.end();
      });
      return stream;
    },
  });
  const model = runtime.getModel('turn-delivery-fixture', 'fixture');
  assert.ok(model);
  const {session} = await host.createAgentSession({
    cwd: dir,
    agentDir: dir,
    modelRuntime: runtime,
    model,
    settingsManager: settings,
    sessionManager: host.SessionManager.inMemory(dir),
    resourceLoader: loader,
    noTools: 'builtin',
  });
  const errors: unknown[] = [];
  await session.bindExtensions({mode: 'rpc', onError: e => errors.push(e)});
  await sleep(50);
  return {
    session,
    clock,
    requests: () => requests,
    receipts: customType =>
      session.sessionManager
        .getBranch()
        .filter(
          entry =>
            entry.type === 'custom_message' && entry.customType === customType,
        ).length,
    held: () => held,
    release: () => release(),
    setCheckOutput: output => {
      checkOutput = output;
    },
    failNext: count => {
      failuresLeft = count;
    },
    async close() {
      // A failed assertion can leave compaction held; abort waits for it.
      release();
      await session.abort();
      await session.extensionRunner.emit({
        type: 'session_shutdown',
        reason: 'quit',
      });
      session.dispose();
      rmSync(dir, {recursive: true, force: true});
      assert.deepEqual(errors, []);
    },
  };
}

/**
 * Starts a run whose model request streams until aborted, and returns it once
 * that request is in flight. Wrapped so awaiting this does not await the run.
 */
async function holding(f: Fixture): Promise<{run: Promise<void>}> {
  const before = f.requests();
  const run = f.session.prompt('hold');
  while (f.requests() === before) await sleep(5);
  return {run};
}

test(
  'a wake fire during manual compaction or a cancelled run never overlaps or restarts work',
  {timeout: 20_000},
  async () => {
    const f = await fixture();
    try {
      await f.session.prompt('set-wake');
      await f.session.prompt('seed '.repeat(100));
      const compact = f.session.compact();
      await f.held();
      const before = f.requests();
      await f.clock.advance(60_000);
      await sleep(400);
      assert.equal(f.requests(), before, 'no run overlaps compaction');
      assert.equal(f.receipts('dots.wake'), 0);
      f.release();
      await compact;
      await sleep(600);
      assert.equal(f.receipts('dots.wake'), 1);
      assert.equal(f.requests(), before + 1);

      const {run} = await holding(f);
      await f.clock.advance(60_000);
      await sleep(100);
      await f.session.abort();
      await run;
      await sleep(400);
      assert.equal(f.requests(), before + 2, 'the cancellation stands');
      assert.equal(
        f.receipts('dots.wake'),
        2,
        'the fire held during the aborted run is recorded without starting a turn',
      );
      await f.clock.advance(60_000);
      await sleep(400);
      assert.equal(f.receipts('dots.wake'), 3, 'the next fire is not skipped');
      assert.equal(
        f.requests(),
        before + 3,
        'a later fire after idle still starts a turn',
      );
    } finally {
      await f.close();
    }
  },
);

test(
  'a wake fire held through /tree is labelled for the branch it lands on',
  {timeout: 20_000},
  async () => {
    const f = await fixture();
    try {
      await f.session.prompt('seed');
      const target = f.session.sessionManager
        .getBranch()
        .find(
          entry =>
            entry.type === 'message' && entry.message.role === 'assistant',
        );
      assert.ok(target);
      await f.session.prompt('set-wake');
      const navigation = f.session.navigateTree(target.id, {summarize: true});
      await f.held();
      await f.clock.advance(60_000);
      await sleep(100);
      assert.equal(f.receipts('dots.wake'), 0, 'held while summarizing');
      f.release();
      await navigation;
      await sleep(200);
      const branch = f.session.sessionManager.getBranch();
      assert.equal(
        branch.some(
          entry => entry.type === 'custom' && entry.customType === 'dots.wake',
        ),
        false,
        'the wake was set on the branch left behind',
      );
      const receipt = branch.find(
        entry =>
          entry.type === 'custom_message' && entry.customType === 'dots.wake',
      );
      assert.ok(receipt?.type === 'custom_message');
      assert.equal((receipt.details as {elsewhere?: boolean}).elsewhere, true);
      assert.match(
        typeof receipt.content === 'string' ? receipt.content : '',
        / · set on another branch of this session\n/,
      );
    } finally {
      await f.close();
    }
  },
);

test(
  'on-change wake retries on the next tick when the pinned host ends its turn in error',
  {timeout: 20_000},
  async () => {
    const f = await fixture();
    try {
      await f.session.prompt('set-check-wake');
      const before = f.requests();
      // First tick commits 'initial'.
      await f.clock.advance(60_000);
      await sleep(200);
      assert.equal(f.receipts('dots.wake'), 1);
      assert.equal(f.requests(), before + 1);

      // Output changes, but the model request fails with a transient error.
      f.setCheckOutput('final-state');
      f.failNext(1);
      await f.clock.advance(60_000);
      await sleep(200);
      assert.equal(f.receipts('dots.wake'), 2);
      assert.equal(f.requests(), before + 2);

      // Next tick retries with the same output, succeeds, and commits it.
      await f.clock.advance(60_000);
      await sleep(200);
      assert.equal(f.receipts('dots.wake'), 3);
      assert.equal(f.requests(), before + 3);

      // Subsequent tick with the same output is now gated.
      await f.clock.advance(60_000);
      await sleep(200);
      assert.equal(f.receipts('dots.wake'), 3);
      assert.equal(f.requests(), before + 3);
    } finally {
      await f.close();
    }
  },
);
