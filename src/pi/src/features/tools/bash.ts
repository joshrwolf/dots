import {displayLimits} from '@joshrwolf/pi-kit/ui';
import type {Theme} from '@earendil-works/pi-coding-agent';
import {Spacer, VStack, type Component} from '@earendil-works/pi-tui';
import type {
  PresentationOptions,
  PresentationView,
  ToolObservation,
  ToolPresentation,
} from '../../host/tools.ts';
import {
  activityHeader,
  OutputView,
  ActivityCard,
  type Notice,
} from '../../ui/card.ts';
import {SourceView} from '../../ui/previews/view.ts';
import {
  activityState,
  duration,
  outcome,
  record,
  segment,
  string,
  type Outcome,
} from './records.ts';

interface BashModel {
  readonly command: string;
  readonly truncated: boolean;
  readonly fullOutput: string;
  readonly fullOutputError: string;
  readonly status: string;
  readonly background: boolean;
  readonly promotedBy: string;
  readonly jobId: string;
  readonly outcome: Outcome;
}
export function projectBash(frame: ToolObservation): BashModel {
  const state = outcome(frame);
  const details = frame.slot === 'result' ? record(frame.details) : undefined;
  const background =
    details?.background === true || record(frame.args)?.background === true;
  const promotedBy = string(details?.promotedBy) ?? '';
  const jobId = string(record(details?.job)?.id) ?? '';
  const fullOutputError = string(details?.fullOutputError) ?? '';
  let truncated =
    record(details?.truncation)?.truncated === true ||
    fullOutputError.length > 0;
  let fullOutput = string(details?.fullOutputPath) ?? '';
  let status =
    state.kind === 'call'
      ? state.started
        ? 'running'
        : state.argsComplete
          ? 'queued'
          : 'receiving'
      : '';
  if (state.kind === 'result') {
    if (state.partial) status = 'running';
    else if (!state.error) status = '';
    else {
      const errorLines = state.text.trimEnd().split('\n');
      const last = errorLines.at(-1) || 'failed';
      const exit = /^Command exited with code (\d+)$/.exec(last);
      status = exit
        ? `exit ${exit[1]}`
        : last === 'Cannot execute bash commands.' && errorLines.length > 1
          ? errorLines.at(-2)!
          : last;
      const notice =
        /\n\n\[Showing (?:lines|last) [^\n]* Full output: ([^\n]+)\](?:\n\nCommand (?:exited with code \d+|aborted|timed out after [^\n]+|terminated without an exit code))?$/.exec(
          state.text,
        );
      if (!fullOutput && notice?.[1]) {
        fullOutput = notice[1];
        truncated = true;
      }
    }
  }
  return {
    command: string(record(frame.args)?.command) ?? '…',
    truncated,
    fullOutput,
    fullOutputError,
    status,
    background,
    promotedBy,
    jobId,
    outcome: state,
  };
}
class BashView implements PresentationView<BashModel> {
  private readonly card = new ActivityCard();
  private command = '';
  private preview: SourceView | undefined;
  private text = '';
  private output: OutputView | undefined;
  update(
    model: BashModel,
    theme: Theme,
    {expanded}: PresentationOptions,
  ): void {
    const segments = [];
    const notices: Notice[] = [];
    const state = model.outcome;
    let body: Component | undefined;
    if (model.command !== this.command) {
      this.command = model.command;
      this.preview = undefined;
    }
    if (
      expanded &&
      (state.kind === 'result' || state.argsComplete || state.started)
    ) {
      this.preview ??= new SourceView({
        source: model.command.slice(0, displayLimits.sourceCodeUnits),
        path: 'command.sh',
        theme,
      });
      this.preview.setTheme(theme);
      body = this.preview;
    }
    if (state.kind === 'result') {
      if (model.background) {
        segments.push(
          segment(
            model.promotedBy === 'timeout'
              ? 'background (timeout)'
              : 'background',
            'accent',
            100,
          ),
        );
      } else if (!state.partial && state.error) {
        if (/^exit \d+$/.test(model.status))
          segments.push(segment(model.status, 'error', 100));
        else notices.push({text: model.status, severity: 'error'});
      }
      segments.push(...duration(state, expanded));
      if (model.truncated) segments.push(segment('truncated', 'warning', 100));
      if (model.fullOutput)
        notices.push({
          text: `Full output: ${model.fullOutput}`,
          severity: 'warning',
        });
      else if (model.fullOutputError)
        notices.push({
          text: `Could not save the full output: ${model.fullOutputError}`,
          severity: 'warning',
        });
      if (
        state.text.length > displayLimits.sourceCodeUnits ||
        model.command.length > displayLimits.sourceCodeUnits
      )
        notices.push({
          text: 'Display limited; recorded call/result retains complete content.',
          severity: 'warning',
        });
      if (state.text !== this.text) {
        this.text = state.text;
        this.output = undefined;
      }
      if (body && state.text) {
        this.output ??= new OutputView(state.text);
        body = new VStack([body, new Spacer(1), this.output]);
      }
    }
    const secondary = model.jobId
      ? [
          segment(model.jobId.slice(0, 12), 'dim', 10),
          segment('/jobs', 'dim', 5),
        ]
      : undefined;
    this.card.update(
      {
        expanded,
        state: activityState(state),
        header: activityHeader(
          'bash',
          model.command,
          segments,
          'end',
          secondary,
        ),
        notices,
        body,
        caption: 'command / output',
      },
      theme,
    );
  }
  invalidate(): void {
    this.card.invalidate();
  }
  render(width: number): readonly string[] {
    return this.card.render(width);
  }
}
export const bashPresentation: ToolPresentation<BashModel> = {
  shell: 'self',
  project: projectBash,
  create: () => new BashView(),
};
