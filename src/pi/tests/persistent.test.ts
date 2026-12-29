import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  ExtensionAPI,
  ExtensionContext,
  SessionEntry,
} from '@earendil-works/pi-coding-agent';
import persistentExtension from '../extensions/persistent/index.ts';
import {
  applyNativePersistentPayload,
  DEFAULT_MAX_CONTINUATIONS,
  ENTRY,
  isNativePersistentModel,
  NUDGE_CUSTOM_TYPE,
  parseCommandArgs,
  readBranchState,
  SECTION_ID,
  STATUS_KEY,
} from '../extensions/persistent/state.ts';

type Handler = (event: any, ctx: any) => any;

function createHarness(env: NodeJS.ProcessEnv = {}) {
  const handlers = new Map<string, Handler[]>();
  const commands = new Map<
    string,
    {handler: (args: string, ctx: any) => Promise<void>}
  >();
  const appended: Array<{customType: string; data: unknown}> = [];
  const statuses: Array<{key: string; value: string | undefined}> = [];
  const workingMessages: Array<string | undefined> = [];
  const notices: Array<{text: string; level: string}> = [];

  const pi = {
    on(event: string, handler: Handler) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    registerCommand(
      name: string,
      spec: {handler: (args: string, ctx: any) => Promise<void>},
    ) {
      commands.set(name, spec);
    },
    appendEntry(customType: string, data?: unknown) {
      appended.push({customType, data});
    },
  } as unknown as ExtensionAPI;

  persistentExtension(pi, env);

  let branch: SessionEntry[] = [];
  let model: {provider: string; api: string; id: string} = {
    provider: 'google-vertex',
    api: 'google-vertex',
    id: 'gemini-4-neon',
  };

  const ctx = {
    hasUI: true,
    get model() {
      return model;
    },
    sessionManager: {
      getBranch: () => branch,
    },
    ui: {
      setStatus(key: string, value: string | undefined) {
        statuses.push({key, value});
      },
      setWorkingMessage(message?: string) {
        workingMessages.push(message);
      },
      notify(text: string, level: string) {
        notices.push({text, level});
      },
    },
  } as unknown as ExtensionContext;

  const emit = (event: string, payload: any) => {
    const list = handlers.get(event) ?? [];
    let result: any;
    for (const h of list) result = h(payload, ctx);
    return result;
  };

  return {
    handlers,
    commands,
    appended,
    statuses,
    workingMessages,
    notices,
    ctx,
    emit,
    setBranch(next: SessionEntry[]) {
      branch = next;
    },
    setModel(next: {provider: string; api: string; id: string}) {
      model = next;
    },
    async runCommand(args: string) {
      const cmd = commands.get('persistent');
      assert.ok(cmd, 'persistent command should be registered');
      await cmd.handler(args, ctx);
    },
  };
}

function customEntry(customType: string, data: unknown): SessionEntry {
  return {
    type: 'custom',
    id: 'e1',
    parentId: null,
    timestamp: '2026-12-14T00:00:00Z',
    customType,
    data,
  } as unknown as SessionEntry;
}

test('readBranchState reconstructs the latest valid entry and ignores corrupt ones', () => {
  assert.deepEqual(readBranchState([]), {
    enabled: false,
    maxContinuations: DEFAULT_MAX_CONTINUATIONS,
  });

  const entries: SessionEntry[] = [
    customEntry(ENTRY, {version: 1, enabled: true, maxContinuations: 5}),
    customEntry(ENTRY, {version: 2, enabled: false}),
    customEntry(ENTRY, {version: 1, enabled: false, maxContinuations: 999}),
    customEntry('other', {version: 1, enabled: false}),
  ];
  assert.deepEqual(readBranchState(entries), {
    enabled: true,
    maxContinuations: 5,
  });

  entries.push(customEntry(ENTRY, {version: 1, enabled: false}));
  assert.deepEqual(readBranchState(entries), {
    enabled: false,
    maxContinuations: DEFAULT_MAX_CONTINUATIONS,
  });
});

test('parseCommandArgs handles toggle, on/off, cap bounds, status, and errors', () => {
  const base = {enabled: false, maxContinuations: 3};
  assert.deepEqual(parseCommandArgs('', base), {
    kind: 'update',
    next: {enabled: true, maxContinuations: 3},
  });
  assert.deepEqual(parseCommandArgs('on 6', base), {
    kind: 'update',
    next: {enabled: true, maxContinuations: 6},
  });
  assert.deepEqual(
    parseCommandArgs('off', {enabled: true, maxContinuations: 6}),
    {
      kind: 'update',
      next: {enabled: false, maxContinuations: 6},
    },
  );
  assert.deepEqual(parseCommandArgs('status', base), {kind: 'status'});
  assert.equal(parseCommandArgs('on 0', base).kind, 'error');
  assert.equal(parseCommandArgs('on 11', base).kind, 'error');
  assert.equal(parseCommandArgs('on nope', base).kind, 'error');
  assert.equal(parseCommandArgs('bogus', base).kind, 'error');
});

test('isNativePersistentModel requires exact provider, api, and model id', () => {
  assert.equal(
    isNativePersistentModel({
      provider: 'openai-codex',
      api: 'openai-codex-responses',
      id: 'gpt-6.3-astra',
    }),
    true,
  );
  assert.equal(
    isNativePersistentModel({
      provider: 'openai',
      api: 'openai-responses',
      id: 'gpt-6.3-astra',
    }),
    false,
  );
  assert.equal(
    isNativePersistentModel({
      provider: 'openai-codex',
      api: 'openai-codex-responses',
      id: 'gpt-6.2-sol',
    }),
    false,
  );
});

test('applyNativePersistentPayload pins disabled effort and overrides prior configuration_update without mutating history', () => {
  const fresh = {
    model: 'gpt-6.3-astra',
    reasoning: {effort: 'medium', summary: 'auto'},
    input: [
      {role: 'developer', content: 'sys'},
      {role: 'user', content: 'hi'},
    ],
  };
  const freshOut = applyNativePersistentPayload(fresh) as typeof fresh;
  assert.deepEqual(freshOut.reasoning, {effort: 'disabled', summary: 'auto'});
  assert.deepEqual(freshOut.input, fresh.input);
  assert.equal(fresh.reasoning.effort, 'medium');

  const midConvo = {
    model: 'gpt-6.3-astra',
    reasoning: {effort: 'medium', summary: 'auto'},
    input: [
      {role: 'developer', content: 'sys'},
      {role: 'user', content: 'first'},
      {type: 'configuration_update', reasoning: {effort: 'high'}},
      {role: 'user', content: 'second'},
    ],
  };
  const midOut = applyNativePersistentPayload(midConvo) as {
    reasoning: {effort: string; summary: string};
    input: Array<Record<string, unknown>>;
  };
  assert.deepEqual(midOut.reasoning, {effort: 'disabled', summary: 'auto'});
  assert.deepEqual(midOut.input, [
    {role: 'developer', content: 'sys'},
    {role: 'user', content: 'first'},
    {type: 'configuration_update', reasoning: {effort: 'high'}},
    {type: 'configuration_update', reasoning: {effort: 'disabled'}},
    {role: 'user', content: 'second'},
  ]);
  // Historical input array is not mutated in place.
  assert.equal(midConvo.input.length, 4);

  // Idempotent when last configuration_update is already disabled.
  const alreadyDisabled = applyNativePersistentPayload(midOut) as typeof midOut;
  assert.deepEqual(alreadyDisabled.input, midOut.input);
});

test('spawned workers do not register persistent hooks or commands', () => {
  const h = createHarness({DOTS_WORKER_ID: 'w-123'});
  assert.equal(h.handlers.size, 0);
  assert.equal(h.commands.size, 0);
});

test('command, branch reconstruction, and deterministic system prompt section work together', async () => {
  const h = createHarness();
  await h.runCommand('on 2');
  assert.deepEqual(h.appended, [
    {customType: ENTRY, data: {version: 1, enabled: true, maxContinuations: 2}},
  ]);
  assert.deepEqual(h.statuses.at(-1), {key: STATUS_KEY, value: '∞ persistent'});
  assert.equal(h.workingMessages.at(-1), 'Working (persistent)...');

  const sections: Record<string, string> = {};
  h.emit('before_agent_start', {systemPromptOptions: {sections}});
  assert.ok(sections[SECTION_ID]?.includes('Persistent mode is active'));

  // Navigating to a branch without persistent mode clears state and section.
  h.setBranch([]);
  h.emit('session_tree', {});
  assert.deepEqual(h.statuses.at(-1), {key: STATUS_KEY, value: undefined});
  assert.equal(h.workingMessages.at(-1), undefined);
  h.emit('before_agent_start', {systemPromptOptions: {sections}});
  assert.equal(sections[SECTION_ID], undefined);
});

test('native Astra uses before_provider_request and stands down in agent_before_settle', async () => {
  const h = createHarness();
  h.setModel({
    provider: 'openai-codex',
    api: 'openai-codex-responses',
    id: 'gpt-6.3-astra',
  });
  await h.runCommand('on');

  const payload = {
    model: 'gpt-6.3-astra',
    reasoning: {effort: 'high', summary: 'auto'},
    input: [{role: 'user', content: 'go'}],
  };
  const rewritten = h.emit('before_provider_request', {payload});
  assert.equal(rewritten.reasoning.effort, 'disabled');

  h.emit('before_agent_start', {systemPromptOptions: {sections: {}}});
  h.emit('tool_result', {toolName: 'bash', isError: false});
  const settle = h.emit('agent_before_settle', {
    continue: false,
    outcome: 'completed',
    entries: [],
  });
  assert.equal(settle, undefined);
});

test('Tier 2 settlement guard skips verified runs and plain Q&A, nudges unverified edits and tool failures up to cap, and stands down for wake/outbox/abort', async () => {
  const h = createHarness();
  await h.runCommand('on 2');

  // Non-Astra does not rewrite provider payloads.
  assert.equal(
    h.emit('before_provider_request', {payload: {reasoning: {effort: 'high'}}}),
    undefined,
  );

  // 1. Plain Q&A (no tool calls) settles immediately with zero nudges.
  h.emit('before_agent_start', {systemPromptOptions: {sections: {}}});
  assert.equal(
    h.emit('agent_before_settle', {
      continue: false,
      outcome: 'completed',
      entries: [],
    }),
    undefined,
  );

  // 2. Verified edit (write/edit followed by passing bash check) settles cleanly with zero nudges.
  h.emit('before_agent_start', {systemPromptOptions: {sections: {}}});
  h.emit('tool_result', {toolName: 'edit', isError: false});
  h.emit('tool_result', {toolName: 'bash', isError: false});
  assert.equal(
    h.emit('agent_before_settle', {
      continue: false,
      outcome: 'completed',
      entries: [],
    }),
    undefined,
  );

  // 3. Unverified edit nudges once; text-only confirmation settles immediately.
  h.emit('before_agent_start', {systemPromptOptions: {sections: {}}});
  h.emit('tool_result', {toolName: 'edit', isError: false});
  const editNudge = h.emit('agent_before_settle', {
    continue: false,
    outcome: 'completed',
    entries: [{type: 'custom', customType: 'prior'}],
  });
  assert.equal(editNudge.continue, true);
  assert.equal(editNudge.entries.length, 2);
  assert.equal(editNudge.entries[0].customType, 'prior');
  assert.equal(editNudge.entries[1].customType, NUDGE_CUSTOM_TYPE);
  assert.equal(editNudge.entries[1].display, false);
  assert.match(
    editNudge.entries[1].content,
    /without a subsequent passing verification/,
  );

  // Model confirms without extra tool calls -> settles cleanly.
  assert.equal(
    h.emit('agent_before_settle', {
      continue: false,
      outcome: 'completed',
      entries: [],
    }),
    undefined,
  );

  // 4. Failing tool call (and combined unverified edit + failed check) nudges up to cap (2) and then settles.
  h.emit('before_agent_start', {systemPromptOptions: {sections: {}}});
  h.emit('tool_result', {toolName: 'edit', isError: false});
  h.emit('tool_result', {toolName: 'bash', isError: true});
  const bothNudge = h.emit('agent_before_settle', {
    continue: false,
    outcome: 'completed',
    entries: [],
  });
  assert.equal(bothNudge?.continue, true);
  assert.match(bothNudge.entries[0].content, /last tool call failed/);
  assert.match(
    bothNudge.entries[0].content,
    /without a subsequent passing check/,
  );

  h.emit('tool_result', {toolName: 'bash', isError: true});
  const failNudge = h.emit('agent_before_settle', {
    continue: false,
    outcome: 'completed',
    entries: [],
  });
  assert.equal(failNudge?.continue, true);
  assert.match(failNudge.entries[0].content, /last tool call failed/);

  // Third failure hits cap (2) -> settles cleanly.
  h.emit('tool_result', {toolName: 'bash', isError: true});
  assert.equal(
    h.emit('agent_before_settle', {
      continue: false,
      outcome: 'completed',
      entries: [],
    }),
    undefined,
  );

  // 5. Successful wake stands down; failed wake nudges.
  h.emit('before_agent_start', {systemPromptOptions: {sections: {}}});
  h.emit('tool_result', {toolName: 'wake', isError: true});
  assert.equal(
    h.emit('agent_before_settle', {
      continue: false,
      outcome: 'completed',
      entries: [],
    })?.continue,
    true,
  );
  h.emit('before_agent_start', {systemPromptOptions: {sections: {}}});
  h.emit('tool_result', {toolName: 'edit', isError: false});
  h.emit('tool_result', {toolName: 'wake', isError: false});
  assert.equal(
    h.emit('agent_before_settle', {
      continue: false,
      outcome: 'completed',
      entries: [],
    }),
    undefined,
  );

  // 6. Existing continuation (e.g. workers/outbox) or aborted/error outcome stands down.
  h.emit('before_agent_start', {systemPromptOptions: {sections: {}}});
  h.emit('tool_result', {toolName: 'edit', isError: false});
  assert.equal(
    h.emit('agent_before_settle', {
      continue: true,
      outcome: 'completed',
      entries: [],
    }),
    undefined,
  );
  assert.equal(
    h.emit('agent_before_settle', {
      continue: false,
      outcome: 'aborted',
      entries: [],
    }),
    undefined,
  );
  assert.equal(
    h.emit('agent_before_settle', {
      continue: false,
      outcome: 'error',
      entries: [],
    }),
    undefined,
  );
});
