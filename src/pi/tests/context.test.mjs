import assert from 'node:assert/strict';
import test from 'node:test';
import {formatSkillsForPrompt} from '@earendil-works/pi-coding-agent';
import register, {contextReport} from '../extensions/context/index.ts';

const skill = {
  name: 'example',
  description: 'Example & guidance',
  filePath: '/skills/example/SKILL.md',
  baseDir: '/skills/example',
  source: 'user',
  disableModelInvocation: false,
};
function fixture(overrides = {}) {
  const pi = {
    getSettings: () => ({}),
    getActiveTools: () => ['read'],
    getAllTools: () => [
      {name: 'read', description: 'Read files', parameters: {type: 'object'}},
      {name: 'inactive-tool', description: 'Not loaded', parameters: {}},
    ],
  };
  const ctx = {
    getContextUsage: () => ({tokens: 10000, contextWindow: 200000, percent: 5}),
    getSystemPrompt: () =>
      `Base\nFile guidance\n${formatSkillsForPrompt([skill])}`,
    getSystemPromptOptions: () => ({
      cwd: '/project',
      skills: [skill],
      contextFiles: [{path: '/project/AGENTS.md', content: 'File guidance'}],
    }),
    isIdle: () => true,
    sessionManager: {
      buildSessionProjection: () => ({
        messages: [
          {role: 'user', content: 'Private prompt content', timestamp: 0},
          {
            role: 'toolResult',
            toolName: 'read',
            toolCallId: 'one',
            content: [{type: 'text', text: 'Private file content'}],
            isError: false,
            timestamp: 0,
          },
        ],
      }),
    },
    ...overrides,
  };
  return {pi, ctx};
}

test('reports effective native compaction trigger and headroom alongside physical capacity', () => {
  const {pi, ctx} = fixture({
    model: {provider: 'anthropic', id: 'fixture', contextWindow: 1_000_000},
    getContextUsage: () => ({
      tokens: 250_000,
      contextWindow: 1_000_000,
      percent: 25,
    }),
  });
  pi.getSettings = () => ({
    compaction: {
      modelOverrides: {'anthropic/fixture': {reserveTokens: 700_000}},
    },
  });
  assert.match(contextReport(pi, ctx), /250,000 \/ 1,000,000/);
  assert.match(
    contextReport(pi, ctx),
    /above 300,000 tokens; ~50,000 remaining/,
  );
  ctx.getContextUsage = () => ({
    tokens: 310_000,
    contextWindow: 1_000_000,
    percent: 31,
  });
  assert.match(contextReport(pi, ctx), /~10,000 over trigger/);
  ctx.getContextUsage = () => ({
    tokens: null,
    contextWindow: 1_000_000,
    percent: null,
  });
  assert.match(
    contextReport(pi, ctx),
    /above 300,000 tokens; remaining unknown/,
  );
  pi.getSettings = () => ({compaction: {enabled: false}});
  assert.match(contextReport(pi, ctx), /Automatic compaction: disabled/);
});

test('shows loaded source labels and active tools without content or scaled estimates', () => {
  const {pi, ctx} = fixture();
  const report = contextReport(pi, ctx);
  assert.match(report, /10,000 \/ 200,000/);
  assert.match(report, /Instruction files \(1\)/);
  assert.match(report, /Skill catalog entries \(1\)/);
  assert.match(report, /AGENTS\.md/);
  assert.match(report, /example/);
  assert.match(report, /Tool results: read/);
  assert.doesNotMatch(report, /Private|File guidance|Example &|inactive-tool/);
  assert.match(report, /~\s+4\s+0\.00%\s+└─ \/project\/AGENTS.md/);
  assert.match(report, /tokens \(5\.00%\)/);
});

test('codemode omits misleading raw schema estimates in on and only modes', () => {
  for (const active of [['codemode', 'read'], ['codemode']]) {
    const {pi, ctx} = fixture();
    pi.getActiveTools = () => active;
    pi.getAllTools = () => {
      throw new Error('Raw schemas are not the request loadout');
    };
    const report = contextReport(pi, ctx);
    assert.match(
      report,
      /Estimate unavailable: codemode rewrites tool declarations/,
    );
    assert.doesNotMatch(report, /Registered tool schemas/);
    assert.match(report, /Projected conversation/);
  }
});

test('inactive codemode does not suppress ordinary schema estimates', () => {
  const {pi, ctx} = fixture();
  pi.getAllTools = () => [
    {name: 'read', description: 'Read files', parameters: {}},
    {name: 'codemode', description: 'Inactive', parameters: {}},
  ];
  const report = contextReport(pi, ctx);
  assert.match(report, /Registered tool schemas \(1\)/);
  assert.doesNotMatch(report, /Estimate unavailable|Inactive/);
});

test('percentages use model capacity, including when total usage is unknown', () => {
  const {pi, ctx} = fixture({
    getContextUsage: () => undefined,
    model: {contextWindow: 1000},
    getSystemPrompt: () => 'x'.repeat(400),
  });
  assert.match(contextReport(pi, ctx), /~\s+100\s+10\.00%  System prompt/);
  ctx.model = undefined;
  assert.match(contextReport(pi, ctx), /~\s+100\s+n\/a  System prompt/);
});

test('unknown usage is not zero; absent resources in forced prompts are not attributed', () => {
  const {pi, ctx} = fixture({
    getContextUsage: () => ({
      tokens: null,
      contextWindow: 200000,
      percent: null,
    }),
    getSystemPrompt: () => 'Replacement',
    isIdle: () => false,
  });
  const report = contextReport(pi, ctx);
  assert.match(report, /usage: unknown/);
  assert.match(report, /Agent is active/);
  assert.match(report, /Instruction files \(0\)/);
  assert.match(report, /Skill catalog entries \(0\)/);
});

test('hidden skills, absent files, and duplicate contents are not counted twice', () => {
  const {pi, ctx} = fixture({
    getSystemPromptOptions: () => ({
      cwd: '/project',
      skills: [{...skill, disableModelInvocation: true}],
      contextFiles: [
        {path: 'first', content: 'File guidance'},
        {path: 'second', content: 'File guidance'},
        {path: 'absent', content: 'Not in prompt'},
      ],
    }),
  });
  const report = contextReport(pi, ctx);
  assert.match(report, /Instruction files \(1\)/);
  assert.match(report, /Skill catalog entries \(0\)/);
  assert.doesNotMatch(report, /second|absent/);
});

test('uses projected messages including historical system messages without exposing bodies', () => {
  const {pi, ctx} = fixture({
    sessionManager: {
      buildSessionProjection: () => ({
        messages: [
          {role: 'system', content: 'Old system', timestamp: 0},
          {role: 'user', content: 'Kept', timestamp: 0},
        ],
      }),
    },
  });
  const report = contextReport(pi, ctx);
  assert.match(report, /user/);
  assert.match(report, /System checkpoint/);
  assert.match(report, /overlap; do not add/);
  assert.doesNotMatch(report, /Old system|Tool results:/);
});

test('attributes effective companion sections from the transcript, not base host options', () => {
  const {pi, ctx} = fixture({
    getSystemPrompt: () => 'Base prompt omits companion context',
    getSystemPromptOptions: () => ({
      cwd: '/project',
      sections: {},
      contextFiles: [{path: '/project/AGENTS.md', content: 'File guidance'}],
    }),
    sessionManager: {
      buildSessionProjection: () => ({
        messages: [
          {
            role: 'system',
            content: '',
            sections: {
              project_context: 'File guidance',
              dots_memory_global:
                '<dots_memory_global>\nPrivate memory body\n</dots_memory_global>',
            },
            timestamp: 0,
          },
        ],
      }),
    },
  });
  const report = contextReport(pi, ctx);
  assert.match(report, /Companion sections \(1\)/);
  assert.match(report, /System prompt \(recorded effective\)/);
  assert.match(report, /dots_memory_global/);
  assert.doesNotMatch(report, /Private memory body|Base prompt omits/);
});

test('attributes dynamic host sections like codemode and model separately from companion sections', () => {
  const {pi, ctx} = fixture({
    sessionManager: {
      buildSessionProjection: () => ({
        messages: [
          {
            role: 'system',
            content: '',
            sections: {
              preamble: 'Static preamble',
              model: '<model>You are powered by Fixture.</model>',
              codemode: '<codemode>PRIVATE_CODEMODE_LISTING</codemode>',
              dots_rex: '<dots_rex>PRIVATE_REX_STATE</dots_rex>',
            },
            timestamp: 0,
          },
        ],
      }),
    },
  });
  const report = contextReport(pi, ctx);
  assert.match(report, /Companion sections \(1\)/);
  assert.match(report, /dots_rex/);
  assert.match(report, /Host sections \(2\)/);
  assert.match(report, /codemode/);
  assert.match(report, /model/);
  assert.doesNotMatch(report, /PRIVATE_CODEMODE_LISTING|PRIVATE_REX_STATE/);
});

test('recorded effective inventory is explicit about forced request-local overrides', () => {
  const {pi, ctx} = fixture({
    getSystemPrompt: () => 'PRIVATE_FORCED_OVERRIDE',
    sessionManager: {
      buildSessionProjection: () => ({
        messages: [
          {
            role: 'system',
            content: '',
            sections: {
              dots_memory_global:
                '<dots_memory_global>Recorded knowledge</dots_memory_global>',
            },
            timestamp: 0,
          },
        ],
      }),
    },
  });
  const report = contextReport(pi, ctx);
  assert.match(report, /System prompt \(recorded effective\)/);
  assert.match(report, /Companion sections \(1\)/);
  assert.match(
    report,
    /Recorded prompt state excludes forced\/request-local overrides/,
  );
  assert.doesNotMatch(report, /PRIVATE_FORCED_OVERRIDE|Recorded knowledge/);
});

test('counts accumulated section patches, removals and event types in the canonical projection', () => {
  const {pi, ctx} = fixture({
    sessionManager: {
      buildSessionProjection: () => ({
        messages: [
          {
            role: 'system',
            content: '',
            sections: {project_context: 'PRIVATE_BASE'},
            timestamp: 0,
          },
          {
            role: 'system',
            content: '',
            sections: {dots_memory_project: 'PRIVATE_UPDATE'.repeat(100)},
            timestamp: 1,
          },
          {
            role: 'system',
            content: '',
            sections: {dots_memory_project: null},
            timestamp: 2,
          },
          {
            role: 'custom',
            customType: 'dots.worker.event',
            content: 'PRIVATE_EVENT',
            display: false,
            timestamp: 3,
          },
        ],
      }),
    },
  });
  const report = contextReport(pi, ctx);
  assert.match(report, /System checkpoint/);
  assert.match(
    report,
    /System updates \(2; subset of projected conversation\)/,
  );
  assert.match(report, /dots_memory_project/);
  assert.match(report, /Events: dots.worker.event/);
  assert.match(report, /Companion sections \(0\)/);
  assert.match(report, /overlap; do not add/);
  assert.doesNotMatch(report, /PRIVATE_/);
});

test('caps contributors and sanitizes labels', () => {
  const {pi, ctx} = fixture();
  pi.getActiveTools = () => Array.from({length: 8}, (_, n) => `tool\n${n}`);
  pi.getAllTools = () =>
    pi.getActiveTools().map(name => ({name, description: '', parameters: {}}));
  const report = contextReport(pi, ctx);
  assert.match(report, /… 3 more/);
  assert.doesNotMatch(report, /tool\n/);
});

test('theme styling preserves the plain report and usage bar stays bounded', () => {
  const {pi, ctx} = fixture();
  const theme = {
    fg: (_color, text) => `\x1b[36m${text}\x1b[0m`,
    bold: text => `\x1b[1m${text}\x1b[0m`,
  };
  const styled = contextReport(pi, ctx, theme);
  assert.equal(styled.replace(/\x1b\[[0-9;]*m/g, ''), contextReport(pi, ctx));
  assert.match(styled, /\x1b\[36m/);
  assert.match(contextReport(pi, ctx), new RegExp(`━${'─'.repeat(19)}`));
  ctx.getContextUsage = () => ({tokens: 300000, contextWindow: 200000});
  assert.match(
    contextReport(pi, ctx),
    new RegExp(`${'━'.repeat(20)}  300,000`),
  );
  ctx.getContextUsage = () => ({tokens: 0, contextWindow: 200000});
  assert.match(contextReport(pi, ctx), new RegExp(`${'─'.repeat(20)}  0`));
});

test('command only notifies; no transcript persistence or model call', async () => {
  const {pi, ctx} = fixture();
  let command;
  register({
    ...pi,
    registerCommand: (name, spec) => {
      assert.equal(name, 'context');
      command = spec;
    },
  });
  let notifications = 0;
  ctx.ui = {
    notify: text => {
      assert.match(text, /Context ·/);
      notifications++;
    },
  };
  ctx.hasUI = true;
  await command.handler('', ctx);
  assert.equal(notifications, 1);
  ctx.hasUI = false;
  await command.handler('', ctx);
  assert.equal(notifications, 1);
});
