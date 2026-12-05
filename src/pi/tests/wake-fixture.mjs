// Shared wake test fixtures: a manual clock and a session harness around the extension.
import register from '../extensions/wake/index.ts';

// A fake clock: timers fire only when the test advances time, in order.
export function fakeClock(start = Date.UTC(2026, 0, 1)) {
  let now = start;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = ++seq;
      timers.set(id, {at: now + ms, fn});
      return id;
    },
    clearTimeout: id => timers.delete(id),
    pending: () => timers.size,
    async advance(ms) {
      const target = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.at <= target)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        now = due[1].at;
        timers.delete(due[0]);
        due[1].fn();
        await new Promise(resolve => setImmediate(resolve)); // let async fire() settle
        await new Promise(resolve => setImmediate(resolve));
      }
      now = target;
    },
  };
}

// A session file: entries in file order with ids; `branch` is the current leaf's path (all of it unless a test moves it).
// Runs finish at once unless a test calls `busy()`; `turn()` then settles that run.
/**
 * @param {import('../src/host/clock.ts').Clock} clock
 * @param {import('../extensions/wake/index.ts').WakeHost['run']} run
 * @param {{session?: string, mode?: string, tasks?: import('../extensions/wake/index.ts').TaskSource, env?: NodeJS.ProcessEnv}} [options]
 */
export function harness(
  clock,
  run,
  {session = 'session-a', mode = 'rpc', tasks, env = {}} = {},
) {
  const listeners = {};
  /** @type {Record<string, any>} */
  const handlers = {};
  let idle = true;
  const tools = new Map();
  const messages = [];
  const widgets = new Map();
  const entries = [];
  /** What the model would see: delivered messages until `compact()`. */
  let projected = [];
  let branch;
  let next = 0;
  let outcome = 'completed';
  const pi = {
    on: (name, fn) => {
      (listeners[name] ??= []).push(fn);
      handlers[name] = (event, context) => {
        let result;
        for (const listener of listeners[name])
          result = listener(event, context);
        return result;
      };
    },
    registerTool: tool => tools.set(tool.name, tool),
    registerCommand: () => {},
    registerMessageRenderer: () => {},
    sendMessage: (message, options) => {
      messages.push({message, options});
      projected.push({role: 'custom', ...message});
      if (options?.triggerTurn) {
        const current = outcome;
        handlers.before_agent_start?.(
          {type: 'before_agent_start', messageType: 'custom'},
          ctx,
        );
        handlers.agent_before_settle?.(
          {type: 'agent_before_settle', outcome: current},
          ctx,
        );
        handlers.agent_settled?.(
          {type: 'agent_settled', aborted: current === 'aborted'},
          ctx,
        );
      }
    },
    appendEntry: (customType, data) => {
      const entry = {type: 'custom', id: `e${++next}`, customType, data};
      entries.push(entry);
      branch?.push(entry);
    },
    exec: async () => {
      throw new Error('exec should be stubbed');
    },
  };
  register(pi, {
    clock,
    run,
    env,
    ...(tasks ? {tasks} : {}),
  });
  const notices = [];
  const ctx = {
    cwd: '/project',
    hasUI: true,
    mode,
    isIdle: () => idle,
    ui: {
      notify: (message, level) => notices.push({message, level}),
      setWidget: (key, factory) =>
        factory ? widgets.set(key, factory) : widgets.delete(key),
    },
    sessionManager: {
      getSessionId: () => session,
      getEntries: () => entries,
      getBranch: () => branch ?? entries,
      buildSessionProjection: () => ({messages: projected}),
    },
  };
  /** Compaction summarizes every delivered message away. */
  const compact = () => {
    projected = [];
  };
  /** Moves the leaf, as /tree does: the new branch shares none of the entries so far. */
  const navigate = () => {
    branch = [];
    handlers.session_tree?.({type: 'session_tree'}, ctx);
  };
  const call = async (name, params) =>
    (await tools.get(name).execute('c', params, undefined, undefined, ctx))
      .details;
  const text = async (name, params) =>
    (await tools.get(name).execute('c', params, undefined, undefined, ctx))
      .content[0].text;
  /** A run is in progress until `turn()`. */
  const busy = () => {
    idle = false;
  };
  /** The run settles; held messages are delivered on the next macrotask. */
  const turn = async ({aborted = false, outcome: settledOutcome} = {}) => {
    idle = true;
    const current = settledOutcome ?? (aborted ? 'aborted' : 'completed');
    handlers.agent_before_settle?.(
      {type: 'agent_before_settle', outcome: current},
      ctx,
    );
    handlers.agent_settled?.(
      {type: 'agent_settled', aborted: current === 'aborted'},
      ctx,
    );
    await new Promise(resolve => setTimeout(resolve, 5));
  };
  /** Set the outcome for subsequent triggered turns in this fixture. */
  const setOutcome = nextOutcome => {
    outcome = nextOutcome;
  };
  /** The user prompts, which ends a cancellation. */
  const prompt = () =>
    handlers.before_agent_start?.({messageType: 'user', prompt: 'go on'}, ctx);
  return {
    handlers,
    tools,
    messages,
    widgets,
    entries,
    notices,
    ctx,
    call,
    text,
    busy,
    turn,
    setOutcome,
    prompt,
    navigate,
    compact,
  };
}
