import type {
  ExtensionAPI,
  ExtensionContext,
  MessageRenderer,
  ToolRenderers,
  ToolRendererResolver,
} from '@earendil-works/pi-coding-agent';
import {createToolRenderers} from '../../src/host/tools.ts';
import {renderJobMessage} from '../jobs/transcript.ts';
import {RECORD_TYPE as JOB_RECORD} from '../jobs/protocol.ts';
import {renderWake} from '../wake/present.ts';
import {renderEvent} from '../workers/present.ts';
import {codemodePresentation} from '../../src/features/tools/codemode.ts';
import {bashPresentation} from '../../src/features/tools/bash.ts';
import {
  createReadPresentation,
  readPresentation,
} from '../../src/features/tools/read.ts';
import {ReadGrouper} from '../../src/features/tools/read-group.ts';
import {record, string} from '../../src/features/tools/records.ts';
import {editPresentation} from '../../src/features/tools/edit.ts';
import {writePresentation} from '../../src/features/tools/write.ts';
import {activityPresentation} from '../../src/features/tools/activity.ts';
import {installEditor} from '../../src/features/editor.ts';
import {createFooter} from '../../src/features/footer.ts';
import {
  hiddenThinkingLabel,
  thinkingMarkdown,
} from '../../src/features/thinking.ts';

export function toolRenderers(
  readGrouper?: ReadGrouper,
): ReadonlyMap<string, ToolRenderers> {
  return new Map<string, ToolRenderers>([
    ['codemode', createToolRenderers(codemodePresentation)],
    ['bash', createToolRenderers(bashPresentation)],
    [
      'read',
      createToolRenderers(
        readGrouper ? createReadPresentation(readGrouper) : readPresentation,
      ),
    ],
    ['edit', createToolRenderers(editPresentation)],
    ['write', createToolRenderers(writePresentation)],
  ]);
}

/** The companion's custom message renderers, by custom type. */
export function messageRenderers(): ReadonlyMap<string, MessageRenderer> {
  return new Map<string, MessageRenderer>([
    ['dots.worker.event', renderEvent as MessageRenderer],
    ['dots.wake', renderWake as MessageRenderer],
    [JOB_RECORD, renderJobMessage],
    ['dots-jobs-inspection', renderJobMessage],
  ]);
}

const webTools = [
  'fetch_content',
  'web_search',
  'get_search_content',
  'source_check',
];

/** The workbench and live registration share this exact resolution path. */
export function rendererResolver(
  readGrouper?: ReadGrouper,
): ToolRendererResolver {
  const owned = toolRenderers(readGrouper);
  const other = new Map<string, ToolRenderers>();
  return (name, next) => {
    const selected = owned.get(name);
    if (selected) return selected;
    const downstream = next();
    // Web renderers already supply their own headings and diagnostics. Remove
    // only the host fill; keep their content, expansion and lifecycle intact.
    if (
      webTools.includes(name) &&
      downstream?.renderCall &&
      downstream.renderResult &&
      downstream.renderShell !== 'self'
    )
      return {...downstream, renderShell: 'self'};
    // Third-party custom renderers retain ownership. Only otherwise-unstyled
    // tools get the shared transcript shell.
    if (
      downstream?.renderShell === 'self' ||
      downstream?.renderCall ||
      downstream?.renderResult
    )
      return downstream;
    let renderer = other.get(name);
    if (!renderer) {
      renderer = createToolRenderers(activityPresentation(name));
      other.set(name, renderer);
    }
    return renderer;
  };
}

export default function register(pi: ExtensionAPI): void {
  const readGrouper = new ReadGrouper();
  pi.registerToolRenderer(rendererResolver(readGrouper));
  for (const [type, renderer] of messageRenderers())
    pi.registerMessageRenderer(type, renderer);
  pi.registerMarkdownTransformer(thinkingMarkdown, {
    messageTypes: ['assistant-thinking'],
  });
  let releaseEditor = () => {};
  const replayReads = (ctx: ExtensionContext) => {
    const entries = ctx.sessionManager?.getBranch?.();
    if (entries) readGrouper.replayBranch(entries, ctx.cwd);
    else readGrouper.reset();
  };
  pi.on('session_shutdown', () => {
    releaseEditor();
    readGrouper.reset();
  });
  pi.on('session_tree', (_event, ctx) => {
    replayReads(ctx);
  });
  pi.on('session_compact', (_event, ctx) => {
    replayReads(ctx);
  });
  pi.on('message_start', event => {
    const message = event.message;
    if (message.role === 'user') readGrouper.seeOther();
  });
  pi.on('message_end', event => {
    const message = event.message;
    if (message.role === 'user') {
      readGrouper.seeOther();
      return;
    }
    if (message.role !== 'assistant') return;
    const messageId = String(message.timestamp);
    for (const part of message.content) {
      if (part.type === 'text' && part.text.trim().length > 0)
        readGrouper.seeText(messageId);
      else if (part.type === 'toolCall' && part.name === 'read') {
        const args = record(part.arguments);
        readGrouper.seeRead(
          {
            id: part.id,
            path: string(args?.path) ?? string(args?.file_path) ?? '…',
          },
          messageId,
        );
      } else if (part.type === 'toolCall') readGrouper.seeOther();
    }
  });
  pi.on('tool_execution_start', (event, ctx) => {
    if (event.toolName === 'read') {
      const args = record(event.args);
      readGrouper.seeRead({
        id: event.toolCallId,
        path: string(args?.path) ?? string(args?.file_path) ?? '…',
        cwd: ctx.cwd,
        running: true,
      });
    } else {
      readGrouper.seeOther();
    }
  });
  pi.on('tool_execution_end', event => {
    if (event.toolName === 'read') {
      readGrouper.updateRead(event.toolCallId, {
        running: false,
        error: event.isError,
      });
    }
  });
  pi.on('session_start', (_event, ctx) => {
    releaseEditor();
    replayReads(ctx);
    releaseEditor = installEditor(ctx);
    if (ctx.mode !== 'tui') return;
    ctx.ui.setHiddenThinkingLabel(hiddenThinkingLabel);
    ctx.ui.setFooter((tui, theme, data) =>
      createFooter(
        ctx,
        theme,
        data,
        () => tui.requestRender(),
        () => pi.getSettings(),
      ),
    );
  });
}
