#!/usr/bin/env node
/**
 * Layer 2 semantic skill linter powered by Promptfoo + Pi.
 *
 * Usage:
 *   node evals/skills/lint-all.mjs [dir ...]
 * Defaults to `skills/` and (if present) `private/skills/`.
 * Results are written to `~/.local/state/dots/skill-evals/lint-latest.json`.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PROMPTFOO_PKG = "promptfoo@0.126.0";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");

const WORKFLOW_SKILLS = new Set([
  "dots-diff",
  "goals",
  "handoff",
  "memory",
  "perf-experiments",
  "review",
  "rex-upgrade",
  "ship-it",
  "skill-evaluation",
  "standup",
  "workstation",
]);

const inputDirs = process.argv.slice(2);
const dirs = inputDirs.length
  ? inputDirs.map((d) => path.resolve(d))
  : [
      path.join(REPO_ROOT, "skills"),
      path.join(REPO_ROOT, "private/skills"),
    ].filter((d) => fs.existsSync(d));

const skills = [];
for (const dir of dirs) {
  if (fs.existsSync(path.join(dir, "SKILL.md"))) {
    skills.push({ name: path.basename(dir), file: path.join(dir, "SKILL.md") });
    continue;
  }
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith(".") || !ent.isDirectory()) continue;
    const f = path.join(dir, ent.name, "SKILL.md");
    if (fs.existsSync(f)) {
      skills.push({ name: ent.name, file: f });
    }
  }
}
skills.sort((a, b) => a.name.localeCompare(b.name));

if (skills.length === 0) {
  console.error("No skills found.");
  process.exit(2);
}

const outDir = path.join(os.homedir(), ".local", "state", "dots", "skill-evals");
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, "lint-latest.json");
const cfgFile = path.join(outDir, "lint-config.json");

const config = {
  description: "Layer 2 semantic skill linter (Uber code-smell rubric)",
  providers: [
    {
      id: `file://${path.join(HERE, "pi-provider.mjs")}`,
      label: "pi-sonnet-linter",
      config: {
        model: "anthropic/claude-sonnet-5-5",
        thinking: "low",
        noTools: true,
        timeoutSec: 90,
      },
    },
  ],
  prompts: [
    `You are a strict Agent Skill code-smell linter modeled on Uber's skill quality checks.
Evaluate the following SKILL.md (kind: {{kind}}).

Return ONLY valid JSON (no markdown fences) with this exact shape:
{
  "skill": "{{name}}",
  "checks": {
    "trigger_clarity": { "pass": true, "reason": "1 concise sentence" },
    "concrete_verification": { "pass": true, "reason": "1 concise sentence" },
    "error_recovery": { "pass": true, "reason": "1 concise sentence" },
    "no_bloat": { "pass": true, "reason": "1 concise sentence" }
  },
  "top_fix": "single highest-leverage concrete edit, or 'none'"
}

Criteria:
- trigger_clarity: Does the description state unambiguously WHEN to load this skill and what it excludes?
- concrete_verification: For workflow skills, do state-changing steps name concrete commands and verify results before proceeding? (For policy/reference skills, pass if guidance is concrete and testable.)
- error_recovery: For workflow skills, is there an explicit failure -> concrete fix/stop recovery table or section ('try again' fails)? (For policy/reference skills, pass if failure/stop boundaries or anti-patterns are clear.)
- no_bloat: Avoids restating tool schemas, generic model knowledge, or redundant prose that modern frontier models already know.

SKILL.md:
{{skill_content}}`,
  ],
  tests: skills.map((s) => ({
    description: `${s.name} (${WORKFLOW_SKILLS.has(s.name) ? "workflow" : "policy/ref"})`,
    vars: {
      name: s.name,
      kind: WORKFLOW_SKILLS.has(s.name) ? "workflow" : "policy/reference",
      skill_content: `file://${s.file}`,
    },
    assert: [
      { type: "is-json" },
      {
        type: "javascript",
        value: `
          const r = JSON.parse(output);
          const fails = Object.entries(r.checks).filter(([, v]) => !v.pass).map(([k, v]) => k + ": " + v.reason);
          return { pass: fails.length === 0, score: (4 - fails.length) / 4, reason: fails.length ? fails.join(" | ") : "All 4 checks passed" };
        `,
      },
    ],
  })),
};

fs.writeFileSync(cfgFile, JSON.stringify(config, null, 2));

const run = spawnSync(
  "pnpm",
  ["dlx", PROMPTFOO_PKG, "eval", "-c", cfgFile, "--no-cache", "-j", "6", "-o", outFile],
  { stdio: "inherit" },
);

if (!fs.existsSync(outFile)) {
  process.exit(run.status || 1);
}

const data = JSON.parse(fs.readFileSync(outFile, "utf8"));
const rows = [];
let totalCost = 0;
for (const r of data.results?.results || []) {
  totalCost += r.cost || 0;
  try {
    const cleaned = r.response.output
      .trim()
      .replace(/^```json\s*/i, "")
      .replace(/^```\s*/i, "")
      .replace(/\s*```$/, "");
    const parsed = JSON.parse(cleaned);
    const checks = parsed.checks || {};
    const passCount = Object.values(checks).filter((c) => c.pass).length;
    rows.push({
      skill: parsed.skill,
      kind: r.vars?.kind,
      passCount,
      checks,
      topFix: parsed.top_fix,
      cost: r.cost || 0,
    });
  } catch (err) {
    rows.push({
      skill: r.vars?.name || "?",
      kind: r.vars?.kind,
      passCount: -1,
      checks: {},
      topFix: `parse error: ${err.message}`,
      cost: r.cost || 0,
    });
  }
}

rows.sort((a, b) => a.passCount - b.passCount || a.skill.localeCompare(b.skill));

console.log(`\n=== Layer 2 Semantic Lint Summary (${rows.length} skills, total cost $${totalCost.toFixed(3)}) ===`);
console.log(`Full JSON: ${outFile}\n`);
for (const row of rows) {
  const mark = (k) => (row.checks[k]?.pass ? "✓" : "✗");
  const flags =
    row.passCount >= 0
      ? `trig:${mark("trigger_clarity")} ver:${mark("concrete_verification")} err:${mark("error_recovery")} bloat:${mark("no_bloat")}`
      : "PARSE_ERR";
  console.log(`${row.passCount}/4  ${row.skill.padEnd(32)} [${row.kind.padEnd(16)}]  ${flags}`);
  if (row.passCount < 4) {
    console.log(`      top fix: ${row.topFix}`);
  }
}
