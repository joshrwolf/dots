import {randomUUID} from 'node:crypto';
import path from 'node:path';
import type {
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import {publishSessionSummary} from '../../src/host/session-summary.ts';
import {rexBinary, type Run} from '../rex/index.ts';
import {
  NAMING_SYSTEM_PROMPT,
  SingleFlight,
  buildNamingPrompt,
  extractRecentTurns,
  isTrivialPrompt,
  parseNamingResponse,
  rankModels,
  shouldRenameSession,
  shouldRenameWindow,
  type BranchEntryLike,
} from './model.ts';

/**
 * Automatically keeps the Pi session name, Rex tab (window) label, single-tab
 * Rex session label, and `dots:session-summary` metadata current as a session
 * evolves, using a cheap background completion through Pi's configured auth.
 *
 * Manual overrides are respected: if the user renames Pi (`/name`), the Rex
 * tab, or the Rex session away from what this extension last wrote, it backs
 * off for that target.
 */

const hostRun =
  (pi: ExtensionAPI): Run =>
  async (file, args) => {
    const result = await pi.exec(file, [...args], {
      timeout: 5000,
      maxBuffer: 256 * 1024,
    });
    if (result.killed || result.code !== 0)
      throw new Error(result.stderr.trim() || `${file} failed`);
    return result.stdout;
  };

export interface RepoInfo {
  readonly repo?: string;
  readonly branch?: string;
}

/** Resolves repository basename and branch/worktree ref from `cwd`; empty outside git. */
export async function resolveRepoInfo(
  cwd: string,
  run: Run,
): Promise<RepoInfo> {
  try {
    const [topRaw, branchRaw] = await Promise.all([
      run('git', ['-C', cwd, 'rev-parse', '--show-toplevel']),
      run('git', ['-C', cwd, 'rev-parse', '--abbrev-ref', 'HEAD']).catch(
        () => '',
      ),
    ]);
    const top = topRaw.trim();
    const repo = top ? path.basename(top) : undefined;
    const rawBranch = branchRaw.trim();
    const branch = rawBranch && rawBranch !== 'HEAD' ? rawBranch : undefined;
    return {
      ...(repo === undefined ? {} : {repo}),
      ...(branch === undefined ? {} : {branch}),
    };
  } catch {
    return {};
  }
}

interface RexWhoami {
  readonly session_id?: string;
  readonly window_id?: string;
}

interface RexWindowLs {
  readonly session_id?: string;
  readonly label?: string;
  readonly windows?: readonly {
    readonly window_id?: string;
    readonly label?: string;
  }[];
}

function parseJson<T>(raw: string): T | undefined {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

/** Extracts plain text from a completion response's content blocks. */
function responseText(
  content: readonly {type: string; text?: string}[],
): string {
  return content
    .filter(
      (block): block is {type: 'text'; text: string} =>
        block.type === 'text' && typeof block.text === 'string',
    )
    .map(block => block.text)
    .join('')
    .trim();
}

export default function sessionNamer(
  pi: ExtensionAPI,
  env: NodeJS.ProcessEnv = process.env,
  run: Run = hostRun(pi),
  now: () => string = () => new Date().toISOString(),
): void {
  const flight = new SingleFlight();

  let activeCtx: ExtensionContext | undefined;
  let currentTitle: string | undefined;
  let currentSummary: string | undefined;
  let repoInfo: RepoInfo = {};
  let sawUserTurn = false;
  let lastUserPrompt: string | undefined;

  // Models that errored in this session (e.g. 404/inaccessible catalog entries).
  const failedModels = new Set<string>();

  // Manual-override tracking per target.
  let lastWrittenPiName: string | undefined;
  let piManualOverride = false;
  let rexWhoami: RexWhoami | undefined;
  let lastWrittenWindowLabel: string | undefined;
  let windowManualOverride = false;
  let lastWrittenSessionLabel: string | undefined;
  let sessionManualOverride = false;

  const isInteractive = (ctx: ExtensionContext): boolean =>
    ctx.mode === 'tui' && !env.DOTS_WORKER_ID;

  const reset = () => {
    flight.reset();
    activeCtx = undefined;
    currentTitle = undefined;
    currentSummary = undefined;
    repoInfo = {};
    sawUserTurn = false;
    lastUserPrompt = undefined;
    lastWrittenPiName = undefined;
    piManualOverride = false;
    rexWhoami = undefined;
    lastWrittenWindowLabel = undefined;
    windowManualOverride = false;
    lastWrittenSessionLabel = undefined;
    sessionManualOverride = false;
  };

  const publish = () => {
    publishSessionSummary(pi.events, {
      ...(currentTitle === undefined ? {} : {sessionName: currentTitle}),
      ...(currentSummary === undefined ? {} : {summary: currentSummary}),
      ...(repoInfo.repo === undefined ? {} : {repo: repoInfo.repo}),
      ...(repoInfo.branch === undefined ? {} : {branch: repoInfo.branch}),
      updatedAt: now(),
    });
  };

  const syncRexNames = async (title: string): Promise<void> => {
    if (!env.REX_BLOCK) return;
    if (windowManualOverride && sessionManualOverride) return;
    const rex = rexBinary(env);
    try {
      if (!rexWhoami) {
        const whoamiRaw = await run(rex, ['whoami', '--json']);
        rexWhoami = parseJson<RexWhoami>(whoamiRaw);
      }
      const windowId = rexWhoami?.window_id;
      if (!windowId) return;
      const lsRaw = await run(rex, ['window', 'ls', '--json']);
      const ls = parseJson<RexWindowLs>(lsRaw);
      if (!ls || !Array.isArray(ls.windows)) return;
      const {windows} = ls;

      if (!windowManualOverride) {
        const win = windows.find(w => w.window_id === windowId);
        if (win) {
          if (shouldRenameWindow(win.label, lastWrittenWindowLabel)) {
            if (win.label !== title) {
              await run(rex, ['window', 'rename', windowId, title]);
            }
            lastWrittenWindowLabel = title;
          } else {
            windowManualOverride = true;
          }
        }
      }

      if (!sessionManualOverride && windows.length === 1) {
        if (
          shouldRenameSession(windows.length, ls.label, lastWrittenSessionLabel)
        ) {
          if (ls.label !== title) {
            await run(rex, ['session', 'rename', title]);
          }
          lastWrittenSessionLabel = title;
        } else {
          sessionManualOverride = true;
        }
      }
    } catch {
      // Rex may be temporarily unavailable; skip without disturbing the session.
    }
  };

  const runNaming = async (
    generation: number,
    pendingPrompt?: string,
  ): Promise<void> => {
    const ctx = activeCtx;
    if (!ctx || generation !== flight.generation) return;

    const branch = ctx.sessionManager.getBranch() as readonly BranchEntryLike[];
    const recentTurns = extractRecentTurns(branch, pendingPrompt);
    if (recentTurns.length === 0) return;

    const scoped = (ctx.scopedModels ?? []).map(entry => entry.model);
    const candidates = rankModels(
      ctx.modelRegistry.getAvailable(),
      scoped,
      failedModels,
    );
    if (candidates.length === 0) return;

    // Refresh git branch cheaply in case the user switched branches mid-session.
    const latestRepo = await resolveRepoInfo(ctx.sessionManager.getCwd(), run);
    if (generation !== flight.generation) return;
    repoInfo = latestRepo;

    const promptText = buildNamingPrompt({
      repo: repoInfo.repo,
      branch: repoInfo.branch,
      currentTitle,
      currentSummary,
      recentTurns,
    });

    let parsed: ReturnType<typeof parseNamingResponse>;
    for (const model of candidates.slice(0, 3)) {
      if (generation !== flight.generation) return;
      const key = `${model.provider}/${model.id}`;
      try {
        const response = await ctx.modelRegistry.complete(
          model,
          {
            systemPrompt: NAMING_SYSTEM_PROMPT,
            messages: [
              {
                role: 'user',
                content: [{type: 'text', text: promptText}],
                timestamp: Date.now(),
              },
            ],
          },
          {
            cacheRetention: 'none',
            maxTokens: 150,
            sessionId: randomUUID(),
          },
        );
        if (generation !== flight.generation) return;
        if (
          response.usage &&
          (response.usage.totalTokens > 0 || response.usage.cost.total > 0)
        ) {
          pi.appendUsage({
            kind: 'session-namer',
            provider: response.provider,
            model: response.model,
            usage: response.usage,
          });
        }
        if (response.stopReason === 'error') {
          failedModels.add(key);
          continue;
        }
        parsed = parseNamingResponse(responseText(response.content));
        if (parsed) break;
      } catch {
        failedModels.add(key);
      }
    }
    if (!parsed) return;

    const titleChanged =
      currentTitle === undefined ||
      (parsed.changed && parsed.title !== currentTitle);
    const nextTitle = titleChanged
      ? parsed.title
      : (currentTitle ?? parsed.title);
    currentTitle = nextTitle;
    currentSummary = parsed.summary;

    if (titleChanged && !piManualOverride) {
      const existingPiName = pi.getSessionName();
      if (
        existingPiName === undefined ||
        existingPiName === lastWrittenPiName
      ) {
        pi.setSessionName(nextTitle);
        lastWrittenPiName = nextTitle;
      } else {
        piManualOverride = true;
      }
    }

    publish();

    if (titleChanged) {
      await syncRexNames(nextTitle);
    }
  };

  pi.on('session_start', async (_event, ctx) => {
    reset();
    if (!isInteractive(ctx)) return;
    activeCtx = ctx;
    const existingName = pi.getSessionName();
    if (existingName) {
      currentTitle = existingName;
      lastWrittenPiName = existingName;
    }
    const gen = flight.generation;
    repoInfo = await resolveRepoInfo(ctx.sessionManager.getCwd(), run);
    if (gen !== flight.generation) return;
    if (repoInfo.repo || repoInfo.branch || currentTitle) publish();
  });

  pi.on('before_agent_start', (event, ctx) => {
    if (!isInteractive(ctx)) return;
    activeCtx = ctx;
    if (event.messageType !== 'user') return;
    sawUserTurn = true;
    lastUserPrompt = event.prompt;
    // Name a brand-new unnamed session immediately without waiting for the turn to finish.
    if (currentTitle === undefined && event.prompt.trim()) {
      const prompt = event.prompt;
      flight.trigger(gen => runNaming(gen, prompt));
    }
  });

  pi.on('agent_end', (_event, ctx) => {
    if (!isInteractive(ctx)) return;
    activeCtx = ctx;
    if (!sawUserTurn) return;
    const prompt = lastUserPrompt ?? '';
    sawUserTurn = false;
    if (currentTitle !== undefined && isTrivialPrompt(prompt)) return;
    flight.trigger(gen => runNaming(gen));
  });

  pi.on('session_shutdown', reset);
}
