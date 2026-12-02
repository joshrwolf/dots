#!/usr/bin/env node
/**
 * Blind randomized A/B judge over a 2-provider Promptfoo ablation result JSON.
 *
 * Usage:
 *   node evals/skills/blind-judge.mjs <promptfoo-results.json>
 */
import crypto from "node:crypto";
import fs from "node:fs";
import PiProvider from "./pi-provider.mjs";

const inputPath = process.argv[2];
if (!inputPath || !fs.existsSync(inputPath)) {
  console.error("Usage: node evals/skills/blind-judge.mjs <results.json>");
  process.exit(2);
}

const data = JSON.parse(fs.readFileSync(inputPath, "utf8"));
const byTest = new Map();
for (const r of data.results?.results || []) {
  const key = r.testCase?.description || String(r.testIdx);
  if (!byTest.has(key)) byTest.set(key, []);
  byTest.get(key).push(r);
}

const judge = new PiProvider({
  id: "pi-blind-judge",
  config: {
    model: "anthropic/claude-opus-5-5",
    thinking: "medium",
    noTools: true,
    timeoutSec: 120,
  },
});

function formatFiles(files) {
  return Object.entries(files || {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, src]) => `--- ${name} ---\n${src}`)
    .join("\n\n");
}

const outcomes = [];
for (const [testName, pair] of byTest.entries()) {
  if (pair.length !== 2) continue;
  const swap = crypto.randomInt(2) === 1;
  const [first, second] = swap ? [pair[1], pair[0]] : [pair[0], pair[1]];
  const outA = JSON.parse(first.response.output);
  const outB = JSON.parse(second.response.output);

  const prompt = `You are a blind Go code reviewer comparing two independent implementations (Candidate A and Candidate B) for the same task.

Task:
${first.vars?.task || testName}

Judge ONLY on:
1. Correctness, concurrency safety, edge-case handling, and contract fidelity.
2. Idiomatic Go design (cohesion, minimal surface, clear ownership, error identity).
3. Test quality (determinism, race/failure-path coverage, clarity — no flaky sleeps or brittle assertions).

Allow "tie" when both are genuinely strong with no material engineering difference.
Return ONLY valid JSON (no markdown fences):
{
  "winner": "A" | "B" | "tie",
  "reason": "2-3 concise, concrete sentences citing specific code differences"
}

=== CANDIDATE A (vet=${outA.checks?.vetOk}, test=${outA.checks?.testOk}) ===
${formatFiles(outA.files)}

=== CANDIDATE B (vet=${outB.checks?.vetOk}, test=${outB.checks?.testOk}) ===
${formatFiles(outB.files)}
`;

  const res = await judge.callApi(prompt);
  const cleaned = (res.output || "")
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/, "");
  const verdict = JSON.parse(cleaned);
  const realWinner =
    verdict.winner === "tie"
      ? "tie"
      : verdict.winner === "A"
        ? first.provider.label
        : second.provider.label;

  const byLabel = Object.fromEntries(
    pair.map((p) => [p.provider.label, JSON.parse(p.response.output)]),
  );
  outcomes.push({
    testName,
    winner: realWinner,
    reason: verdict.reason,
    byLabel,
  });
}

const tally = {};
for (const o of outcomes) {
  tally[o.winner] = (tally[o.winner] || 0) + 1;
  console.log(`\n=== ${o.testName} ===`);
  console.log(`  Blind verdict: ${o.winner}`);
  console.log(`  Reason: ${o.reason}`);
  for (const [label, out] of Object.entries(o.byLabel)) {
    const t = out.trajectory;
    console.log(
      `  [${label}] vet=${out.checks?.vetOk} test=${out.checks?.testOk} turns=${t.turns} tools=${t.toolCallCount} errs=${t.toolErrors} time=${(t.elapsedMs / 1000).toFixed(1)}s cost=$${t.costUsd}`,
    );
  }
}
console.log("\n=== Tally ===", tally);
