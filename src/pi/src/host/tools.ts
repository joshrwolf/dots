import type {
  AgentToolResult,
  KeybindingHints,
  Theme,
  ToolRenderers,
} from '@earendil-works/pi-coding-agent';
import type {Component} from '@earendil-works/pi-tui';

type HostContext = Parameters<NonNullable<ToolRenderers['renderCall']>>[2];
type Context = Omit<HostContext, 'args' | 'state'> & {
  args: unknown;
  state: object;
};
export type ToolObservation =
  | {
      readonly slot: 'call';
      readonly toolCallId?: string;
      readonly cwd?: string;
      readonly args: unknown;
      readonly argsComplete: boolean;
      readonly executionStarted: boolean;
    }
  | {
      readonly slot: 'result';
      readonly toolCallId?: string;
      readonly cwd?: string;
      readonly args: unknown;
      readonly content: Readonly<AgentToolResult<unknown>['content']>;
      readonly details: unknown;
      readonly partial: boolean;
      readonly error: boolean;
      readonly durationMs: number | undefined;
      readonly showImages: boolean;
    };

/** A row's disclosure state and the host's keybinding formatters, as Pi passes them to renderers. */
export interface PresentationOptions extends KeybindingHints {
  readonly expanded: boolean;
}
export interface PresentationView<Model> extends Component {
  update(model: Model, theme: Theme, options: PresentationOptions): void;
}
export interface ToolPresentation<Model> {
  readonly shell: 'self' | 'default';
  readonly project: (observation: ToolObservation) => Model;
  readonly create: (invalidate: () => void) => PresentationView<Model>;
}

/** Reusable directly in a custom tool definition. No tool registration/execution. */
export function createToolRenderers<Model>(
  presentation: ToolPresentation<Model>,
): ToolRenderers {
  type Row = {
    view: PresentationView<Model>;
    resultSeen: boolean;
    padding: number;
    notify: () => void;
    call: Component;
    result: Component;
  };
  // The host's state object gives identity without extending its erased `any`
  // or retaining rows in a strong global registry. Row ownership never switches.
  const rows = new WeakMap<object, Row>();
  function get(context: Context): Row {
    const existing = rows.get(context.state);
    if (existing) {
      existing.notify = context.invalidate;
      existing.padding = context.outputPad;
      return existing;
    }
    let notify = context.invalidate;
    const view = presentation.create(() => notify());
    let cached:
      | {
          readonly room: number;
          readonly padding: number;
          readonly source: readonly string[];
          readonly lines: readonly string[];
        }
      | undefined;
    const clearCache = () => {
      cached = undefined;
    };
    const row: Row = {
      view,
      resultSeen: false,
      padding: context.outputPad,
      get notify() {
        return notify;
      },
      set notify(value) {
        notify = value;
      },
      call: {
        render: width => (row.resultSeen ? [] : render(width)),
        invalidate: () => {
          clearCache();
          view.invalidate();
        },
      },
      result: {
        render,
        invalidate: () => {
          clearCache();
          view.invalidate();
        },
      },
    };
    function render(width: number): readonly string[] {
      const padding = presentation.shell === 'self' ? row.padding : 0;
      const room = width - 2 * padding;
      if (room <= 0) return [];
      const source = view.render(room);
      if (padding === 0) return source;
      if (
        cached &&
        cached.room === room &&
        cached.padding === padding &&
        cached.source === source
      )
        return cached.lines;
      const pad = ' '.repeat(padding);
      const lines = source.map(line => pad + line);
      cached = {room, padding, source, lines};
      return lines;
    }
    rows.set(context.state, row);
    return row;
  }
  return {
    renderShell: presentation.shell,
    renderCall(args: unknown, theme, context: Context) {
      const row = get(context);
      row.view.update(
        presentation.project({
          slot: 'call',
          toolCallId: context.toolCallId,
          cwd: context.cwd,
          args,
          argsComplete: context.argsComplete,
          executionStarted: context.executionStarted,
        }),
        theme,
        {
          expanded: context.expanded,
          keyText: context.keyText,
          keyHint: context.keyHint,
        },
      );
      return row.call;
    },
    renderResult(result, options, theme, context: Context) {
      const row = get(context);
      row.resultSeen = true;
      row.view.update(
        presentation.project({
          slot: 'result',
          toolCallId: context.toolCallId,
          cwd: context.cwd,
          args: context.args,
          content: result.content,
          details: result.details,
          partial: options.isPartial,
          error: context.isError,
          durationMs: context.durationMs,
          showImages: context.showImages,
        }),
        theme,
        {
          expanded: options.expanded,
          keyText: context.keyText,
          keyHint: context.keyHint,
        },
      );
      return row.result;
    },
  };
}
