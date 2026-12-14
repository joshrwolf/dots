import type {
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import {
  applyNativePersistentPayload,
  DEFAULT_CONFIG,
  ENTRY,
  isNativePersistentModel,
  NUDGE_CUSTOM_TYPE,
  parseCommandArgs,
  persistentPrompt,
  readBranchState,
  SECTION_ID,
  settlementNudge,
  STATUS_KEY,
  statusBadge,
  type NudgeReason,
  type PersistentConfig,
  type PersistentEntryData,
} from './state.ts';

function formatStatus(
  config: PersistentConfig,
  ctx: Pick<ExtensionContext, 'model'>,
): string {
  const tier = isNativePersistentModel(ctx.model)
    ? 'native (GPT-6.3 Astra effort=disabled)'
    : `harness (up to ${config.maxContinuations} verification pass${config.maxContinuations === 1 ? '' : 'es'} per run)`;
  return `Persistent mode: ${config.enabled ? 'on' : 'off'} · ${tier}`;
}

export default function (
  pi: ExtensionAPI,
  env: NodeJS.ProcessEnv = process.env,
) {
  // Spawned workers are bounded children and never enable persistent mode.
  if (env.DOTS_WORKER_ID) return;

  let config: PersistentConfig = DEFAULT_CONFIG;
  let continuations = 0;
  let unverifiedEdit = false;
  let lastToolFailed = false;
  let wakeScheduledInRun = false;

  const resetRunCounters = () => {
    continuations = 0;
    unverifiedEdit = false;
    lastToolFailed = false;
    wakeScheduledInRun = false;
  };

  const syncStatus = (ctx: Pick<ExtensionContext, 'ui' | 'hasUI'>) => {
    if (!ctx.hasUI) return;
    ctx.ui.setStatus(STATUS_KEY, statusBadge(config));
    ctx.ui.setWorkingMessage(
      config.enabled ? 'Working (persistent)...' : undefined,
    );
  };

  const syncFromBranch = (
    ctx: Pick<ExtensionContext, 'sessionManager' | 'ui' | 'hasUI'>,
  ) => {
    config = readBranchState(ctx.sessionManager.getBranch());
    resetRunCounters();
    syncStatus(ctx);
  };

  pi.on('session_start', (_event, ctx) => {
    syncFromBranch(ctx);
  });

  pi.on('session_tree', (_event, ctx) => {
    syncFromBranch(ctx);
  });

  pi.on('session_shutdown', (_event, ctx) => {
    config = DEFAULT_CONFIG;
    resetRunCounters();
    if (ctx.hasUI) {
      ctx.ui.setStatus(STATUS_KEY, undefined);
      ctx.ui.setWorkingMessage(undefined);
    }
  });

  pi.on('before_agent_start', (event, ctx) => {
    resetRunCounters();
    const sections = event.systemPromptOptions.sections;
    if (config.enabled) {
      sections[SECTION_ID] = persistentPrompt(
        isNativePersistentModel(ctx.model),
      );
    } else {
      delete sections[SECTION_ID];
    }
  });

  pi.on('tool_result', event => {
    if (!config.enabled) return;
    lastToolFailed = Boolean(event.isError);
    if (!event.isError) {
      if (event.toolName === 'write' || event.toolName === 'edit') {
        unverifiedEdit = true;
      } else if (event.toolName === 'bash' || event.toolName === 'codemode') {
        unverifiedEdit = false;
      } else if (event.toolName === 'wake') {
        wakeScheduledInRun = true;
      }
    }
  });

  pi.on('before_provider_request', (event, ctx) => {
    if (!config.enabled || !isNativePersistentModel(ctx.model))
      return undefined;
    return applyNativePersistentPayload(event.payload);
  });

  pi.on('agent_before_settle', (event, ctx) => {
    if (!config.enabled) return undefined;
    if (isNativePersistentModel(ctx.model)) return undefined;
    if (event.continue || event.outcome !== 'completed') return undefined;
    if (wakeScheduledInRun) return undefined;
    if (!unverifiedEdit && !lastToolFailed) return undefined;
    if (continuations >= config.maxContinuations) return undefined;

    const reason: NudgeReason =
      unverifiedEdit && lastToolFailed
        ? 'both'
        : lastToolFailed
          ? 'failed_tool'
          : 'unverified_edit';
    continuations += 1;
    unverifiedEdit = false;
    lastToolFailed = false;
    return {
      continue: true,
      entries: [
        ...event.entries,
        {
          type: 'custom_message',
          customType: NUDGE_CUSTOM_TYPE,
          display: false,
          content: settlementNudge(reason),
        },
      ],
    };
  });

  pi.registerCommand('persistent', {
    description: 'Toggle persistent mode for long-running verified work',
    handler: async (args, ctx) => {
      const action = parseCommandArgs(args, config);
      if (action.kind === 'error') {
        if (ctx.hasUI) ctx.ui.notify(action.message, 'error');
        return;
      }
      if (action.kind === 'status') {
        if (ctx.hasUI) ctx.ui.notify(formatStatus(config, ctx), 'info');
        return;
      }
      config = action.next;
      resetRunCounters();
      const entry: PersistentEntryData = {
        version: 1,
        enabled: config.enabled,
        maxContinuations: config.maxContinuations,
      };
      pi.appendEntry(ENTRY, entry);
      syncStatus(ctx);
      if (ctx.hasUI) ctx.ui.notify(formatStatus(config, ctx), 'info');
    },
  });
}
