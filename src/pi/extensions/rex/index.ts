import path from 'node:path';
import type {ExtensionAPI} from '@earendil-works/pi-coding-agent';
import {labelText} from '@joshrwolf/pi-kit/ui';

/**
 * Rex's agent setup gives Claude Code and Codex a session-start hook that adds
 * Rex's own orientation to the agent's context. Pi has no command hooks, so
 * this asks the same command at session start. Rex owns the text, which
 * changes with each Rex release. Program status belongs to the status
 * extension.
 */

/** The Rex CLI: Rex puts its own bin directory in each terminal's environment. */
export function rexBinary(env: NodeJS.ProcessEnv): string {
  return env.REX_BIN_DIR ? path.join(env.REX_BIN_DIR, 'rex') : 'rex';
}

/** Runs a Rex action on the server that owns this terminal; rejects when Rex reports a failure. */
export async function rexDo(
  pi: Pick<ExtensionAPI, 'exec'>,
  action: string,
  args: Readonly<Record<string, unknown>> = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const result = await pi.exec(
    rexBinary(env),
    [
      '--timeout',
      '30s',
      'do',
      action,
      '--json',
      '--args',
      JSON.stringify(args),
    ],
    {timeout: 35_000},
  );
  if (result.killed || result.code !== 0)
    throw new Error(
      labelText(result.stderr.trim() || `rex do ${action} failed`).slice(
        0,
        256,
      ),
    );
}

/** Runs a program and resolves with its stdout; the test seam for the Rex invocation. */
export type Run = (file: string, args: readonly string[]) => Promise<string>;

/** The host's process runner owns the deadline, output cap and kill escalation. */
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

/** Open the shared Goals view without changing session follows or coordination. */
export async function openRexGoals(
  pi: Pick<ExtensionAPI, 'exec'>,
  goal: {project: string; id: string} | undefined,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  if (!env.REX_BLOCK || env.DOTS_WORKER_ID)
    throw new Error(
      'This view needs an interactive Rex terminal. Use dots task goal show for text inspection.',
    );
  await rexDo(
    pi,
    'goals',
    goal ? {project: goal.project, goal: goal.id} : {},
    env,
  );
}

/**
 * Strips Rex's manual first-turn session-rename prompt; the session-namer
 * extension owns Rex tab and single-tab session naming automatically.
 */
export function stripAutoRenameInstruction(text: string): string {
  return text
    .split(/\n{2,}/)
    .filter(
      para =>
        !/\brex session rename\b/.test(para) ||
        !/^Name the session\b/i.test(para.trim()),
    )
    .join('\n\n')
    .trim();
}

/** Rex's orientation for this terminal, or undefined outside Rex or on any failure. */
export async function rexContext(
  env: NodeJS.ProcessEnv,
  run: Run,
): Promise<string | undefined> {
  // A worker is not the session's owner; the orientation is for the agent the
  // user talks to.
  if (!env.REX_BLOCK || env.DOTS_WORKER_ID) return undefined;
  try {
    const raw = await run(rexBinary(env), [
      '__internal',
      'session-start',
      '--agent',
      'pi',
    ]);
    const text = stripAutoRenameInstruction(raw);
    return text || undefined;
  } catch {
    // Matches Rex's own hook, which never blocks a session it cannot describe.
    return undefined;
  }
}

export default function (
  pi: ExtensionAPI,
  env: NodeJS.ProcessEnv = process.env,
  run: Run = hostRun(pi),
) {
  let context: string | undefined;
  pi.on('session_start', async () => {
    context = await rexContext(env, run);
  });
  pi.on('session_shutdown', () => {
    context = undefined;
  });
  pi.on('before_agent_start', event => {
    const sections = event.systemPromptOptions.sections;
    if (context) sections.dots_rex = context;
    else delete sections.dots_rex;
  });
}
