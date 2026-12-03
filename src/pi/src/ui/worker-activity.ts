import type {TaskAssignment} from '../../extensions/workers/assignment.ts';

/** Session-local worker observations; absence of a matching assignment is not activity. */
export const WORKER_ACTIVITY_EVENT = 'dots:worker-activity';
export const WORKER_FRAME_MS = 120;
const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
export const workerFrame = (frame: number): string =>
  FRAMES[frame % FRAMES.length]!;

export interface WorkerActivity {
  readonly assignment: TaskAssignment;
  readonly state: 'running' | 'asking' | 'quiet';
  readonly label: string;
  /** Its current phase, headline or tool call, as the worker widget shows it. */
  readonly doing?: string | undefined;
}
export interface WorkerActivitySnapshot {
  readonly workers: readonly WorkerActivity[];
  readonly frame: number;
}

interface WorkerRow {
  readonly assignment?: TaskAssignment;
  readonly label: string;
  readonly state: string;
  readonly detail?: string | undefined;
  readonly headline?: string | undefined;
  readonly phase?: string | undefined;
  readonly idleMs: number;
  readonly failed?: string | undefined;
  readonly finished?: boolean | undefined;
}

/** Project the same live rows the worker widget uses, without reading a registry in goal UI. */
export function projectWorkerActivity(
  rows: readonly WorkerRow[],
  frame: number,
  quietAfterMs: number,
): WorkerActivitySnapshot {
  return {
    frame,
    workers: rows.flatMap(row => {
      if (
        !row.assignment ||
        row.finished ||
        (row.state !== 'running' && row.state !== 'asking')
      )
        return [];
      const doing = row.phase ?? row.headline ?? row.detail;
      return [
        {
          assignment: row.assignment,
          label: row.label,
          ...(doing ? {doing} : {}),
          state:
            row.state === 'asking'
              ? ('asking' as const)
              : row.failed || row.idleMs >= quietAfterMs
                ? ('quiet' as const)
                : ('running' as const),
        },
      ];
    }),
  };
}

function isWorkerActivity(value: unknown): value is WorkerActivity {
  if (!value || typeof value !== 'object') return false;
  if (!('state' in value) || !('label' in value) || !('assignment' in value))
    return false;
  const {state, label, assignment} = value;
  const doing = 'doing' in value ? value.doing : undefined;
  return (
    (state === 'running' || state === 'asking' || state === 'quiet') &&
    typeof label === 'string' &&
    (doing === undefined || typeof doing === 'string') &&
    typeof assignment === 'object' &&
    assignment !== null &&
    'project' in assignment &&
    'id' in assignment &&
    typeof assignment.project === 'string' &&
    typeof assignment.id === 'string'
  );
}

/** Treat other extensions' event payloads as external values, even on a local bus. */
export function workerActivitySnapshot(
  data: unknown,
): WorkerActivitySnapshot | undefined {
  if (!data || typeof data !== 'object') return undefined;
  if (!('frame' in data) || !('workers' in data)) return undefined;
  const {frame, workers} = data;
  if (typeof frame !== 'number' || !Number.isSafeInteger(frame))
    return undefined;
  if (!Array.isArray(workers) || !workers.every(isWorkerActivity))
    return undefined;
  return {workers, frame};
}
