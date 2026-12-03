import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {
  formatTailPreview,
  readTailPreview,
  sanitizeOutputPreview,
} from '../extensions/jobs/delivery.ts';
import {
  TAIL_PREVIEW_BYTES,
  TAIL_PREVIEW_LINES,
  emptyFacts,
  summary,
  type Job,
} from '../extensions/jobs/protocol.ts';
import {JobsRuntime, PromotedError} from '../extensions/jobs/runtime.ts';

const posix = {skip: !['darwin', 'linux'].includes(process.platform)};

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), 'dots-jobs-promo-'));
}

async function until(
  check: () => boolean,
  timeoutMs = 10_000,
  stepMs = 25,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, stepMs));
  }
  throw new Error('Timed out waiting for condition');
}

test('tail preview strips ANSI/control sequences and bounds lines and bytes', () => {
  const raw = '\x1b[31merror:\x1b[0m line 1\r\n\x07line 2\n\n';
  assert.equal(sanitizeOutputPreview(raw), 'error: line 1\nline 2\n\n');
  assert.equal(
    formatTailPreview(raw, Buffer.byteLength(raw), '/tmp/output.log'),
    'error: line 1\nline 2',
  );
  const many = Array.from({length: 30}, (_, i) => `row-${i + 1}`).join('\n');
  const trimmed = formatTailPreview(
    many,
    Buffer.byteLength(many),
    '/tmp/output.log',
  );
  assert.ok(trimmed);
  assert.doesNotMatch(trimmed, /row-1\n/);
  assert.match(trimmed, /row-30/);
  assert.match(
    trimmed,
    /\[truncated; read \/tmp\/output\.log for full output\]/,
  );
  assert.equal(trimmed.split('\n').length, TAIL_PREVIEW_LINES + 1);

  const huge = 'x'.repeat(TAIL_PREVIEW_BYTES * 2);
  const byteTrimmed = formatTailPreview(
    huge,
    Buffer.byteLength(huge),
    '/tmp/output.log',
  );
  assert.ok(byteTrimmed);
  assert.ok(Buffer.byteLength(byteTrimmed) <= TAIL_PREVIEW_BYTES + 128);
  assert.match(byteTrimmed, /\[truncated;/);
});

test('summary omits healthy cleanup/capture boilerplate and includes elapsed time and tail', () => {
  const healthy: Job = {
    version: 1,
    id: 'j-00000000-0000-0000-0000-000000000001',
    command: 'cargo test',
    cwd: '/tmp',
    directory: '/tmp/j-1',
    timeoutMs: 60_000,
    startedAt: 1_000,
    finishedAt: 43_000,
    state: 'finished',
    stopIntent: null,
    facts: {
      root: {code: 0, signal: null, error: null},
      reason: 'root-exit',
      termSent: true,
      killIntent: true,
      capture: {
        ...emptyFacts().capture,
        bytesSeen: 12,
        prefixBytes: 12,
        tailBytes: 12,
        streamsEnded: true,
        prefixFlushed: true,
        tailFlushed: true,
      },
    },
    supervisorExit: {code: null, signal: 'SIGKILL'},
    observationLoss: null,
    artifactsEvicted: false,
  };
  const text = summary(healthy, 'all tests ok');
  assert.match(text, /finished in 42s; exit 0/);
  assert.doesNotMatch(text, /Cleanup evidence:|Capture:/);
  assert.match(text, /Output: \/tmp\/j-1\/output\.log/);
  assert.match(text, /Output tail:\nall tests ok/);

  const abnormal: Job = {
    ...healthy,
    facts: {
      ...healthy.facts,
      killIntent: false,
      capture: {...healthy.facts.capture, droppedBytes: 8},
    },
  };
  const abnormalText = summary(abnormal);
  assert.match(abnormalText, /Cleanup evidence:/);
  assert.match(abnormalText, /dropped=8/);

  const accepted: Job = {
    ...healthy,
    state: 'accepted',
    finishedAt: null,
    facts: emptyFacts(),
    supervisorExit: null,
  };
  assert.doesNotMatch(summary(accepted), /root outcome unobserved/);

  const stopped: Job = {
    ...healthy,
    stopIntent: 'stop',
    facts: {...healthy.facts, root: null, reason: 'stop'},
  };
  assert.doesNotMatch(summary(stopped), /Cleanup evidence:/);
  assert.match(summary(stopped), /stop intent stop/);
});

test(
  'foreground run streams output, finishes quickly on clean root-exit, and removes temp dir',
  {...posix, timeout: 10_000},
  async () => {
    const root = tempRoot();
    const terminals: Job[] = [];
    const runtime = new JobsRuntime({
      root,
      persist: () => {},
      terminal: job => terminals.push(job),
      error: () => {},
    });
    try {
      let seen = '';
      const t0 = performance.now();
      const result = await runtime.runForeground({
        command: "printf 'hello-fg\\n'",
        cwd: root,
        onData: chunk => {
          seen += chunk.toString('utf8');
        },
      });
      const elapsedMs = performance.now() - t0;
      assert.equal(result.exitCode, 0);
      assert.equal(seen, 'hello-fg\n');
      assert.equal(terminals.length, 0);
      assert.equal(runtime.list().length, 0);
      assert.ok(
        elapsedMs < 2000,
        `clean foreground exit should not wait full 3s grace (took ${elapsedMs.toFixed(0)}ms)`,
      );
      const runtimeDirs = readdirSync(root);
      for (const dir of runtimeDirs)
        assert.deepEqual(readdirSync(join(root, dir)), []);
    } finally {
      await runtime.shutdown();
      rmSync(root, {recursive: true, force: true});
    }
  },
);

test(
  'user promotion moves running foreground command to background without restarting it',
  {...posix, timeout: 15_000},
  async () => {
    const root = tempRoot();
    const terminals: Job[] = [];
    const runtime = new JobsRuntime({
      root,
      persist: () => {},
      terminal: job => terminals.push(job),
      error: () => {},
    });
    try {
      let seen = '';
      const fgPromise = runtime.runForeground({
        command: "printf 'before-promo\\n'; sleep 0.6; printf 'after-promo\\n'",
        cwd: root,
        onData: chunk => {
          seen += chunk.toString('utf8');
        },
      });
      await until(() => seen.includes('before-promo'));
      const {promoted, errors} = runtime.promoteForeground('user');
      assert.deepEqual(errors, []);
      assert.equal(promoted.length, 1);
      const promotedErr = await fgPromise.then(
        () => undefined,
        err => err,
      );
      assert.ok(promotedErr instanceof PromotedError);
      assert.equal(promotedErr.reason, 'user');
      assert.equal(promotedErr.job.id, promoted[0]!.id);
      assert.match(promotedErr.output, /before-promo/);

      await until(() => terminals.length === 1);
      const finished = terminals[0]!;
      assert.equal(finished.state, 'finished');
      assert.equal(finished.facts.root?.code, 0);
      const tail = readTailPreview(finished);
      assert.ok(tail);
      assert.match(tail, /before-promo/);
      assert.match(tail, /after-promo/);
    } finally {
      await runtime.shutdown();
      rmSync(root, {recursive: true, force: true});
    }
  },
);

test(
  'foreground timeout promotes to background when a slot is free, and kills when slots are full',
  {...posix, timeout: 15_000},
  async () => {
    const root = tempRoot();
    const terminals: Job[] = [];
    const runtime = new JobsRuntime({
      root,
      persist: () => {},
      terminal: job => terminals.push(job),
      error: () => {},
    });
    try {
      const marker = join(root, 'survived-timeout');
      const promotedErr = await runtime
        .runForeground({
          command: `printf 'starting\\n'; sleep 0.5; touch '${marker}'; printf 'done-after-timeout\\n'`,
          cwd: root,
          timeout: 0.2,
          onData: () => {},
        })
        .then(
          () => undefined,
          err => err,
        );
      assert.ok(promotedErr instanceof PromotedError);
      assert.equal(promotedErr.reason, 'timeout');
      await until(() => terminals.length === 1);
      assert.equal(existsSync(marker), true);
      assert.match(readTailPreview(terminals[0]!) ?? '', /done-after-timeout/);

      // Fill all 4 background slots so a foreground timeout must fall back to killing.
      for (let i = 0; i < 4; i++) runtime.start('sleep 20', root, 10_000);
      await assert.rejects(
        () =>
          runtime.runForeground({
            command: 'sleep 20',
            cwd: root,
            timeout: 0.2,
            onData: () => {},
          }),
        /^Error: timeout:0\.2$/,
      );
    } finally {
      await runtime.shutdown();
      rmSync(root, {recursive: true, force: true});
    }
  },
);

test(
  'foreground abort kills immediately and does not promote',
  {...posix, timeout: 10_000},
  async () => {
    const root = tempRoot();
    const runtime = new JobsRuntime({
      root,
      persist: () => {},
      terminal: () => {},
      error: () => {},
    });
    try {
      const ac = new AbortController();
      const fgPromise = runtime.runForeground({
        command: 'sleep 20',
        cwd: root,
        signal: ac.signal,
        onData: () => {},
      });
      await new Promise(resolve => setTimeout(resolve, 150));
      ac.abort();
      await assert.rejects(() => fgPromise, /^Error: aborted$/);
      assert.equal(runtime.list().length, 0);
    } finally {
      await runtime.shutdown();
      rmSync(root, {recursive: true, force: true});
    }
  },
);
