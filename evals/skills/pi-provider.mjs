import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PROVIDER_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(PROVIDER_DIR, "../..");

function resolveSkillPath(p) {
  if (path.isAbsolute(p)) return p;
  const fromRepo = path.resolve(REPO_ROOT, p);
  if (fs.existsSync(fromRepo)) return fromRepo;
  return path.resolve(PROVIDER_DIR, p);
}

function runAsync(cmd, args, opts) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = opts.timeout
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGTERM");
        }, opts.timeout)
      : null;

    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      resolve({ status: null, stdout, stderr, error: err, timedOut });
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({ status: code, stdout, stderr, error: null, timedOut });
    });
  });
}

function collectGoFiles(rootDir, currentDir = rootDir, out = {}) {
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectGoFiles(rootDir, full, out);
    } else if (entry.isFile() && entry.name.endsWith(".go")) {
      const rel = path.relative(rootDir, full);
      out[rel] = fs.readFileSync(full, "utf8");
    }
  }
  return out;
}

export default class PiProvider {
  constructor(options = {}) {
    this.providerId = options.id || "pi";
    this.config = options.config || {};
  }

  id() {
    return this.providerId;
  }

  async callApi(prompt) {
    const model = this.config.model || "anthropic/claude-sonnet-5-5";
    const thinking = this.config.thinking || "medium";
    const noTools = Boolean(this.config.noTools);
    const preloadSkills = this.config.preloadSkills || [];
    const skills = this.config.skills || [];
    const goWorkspace = Boolean(this.config.goWorkspace);

    let cwd = this.config.cwd || process.cwd();
    let tempDir = null;
    if (goWorkspace) {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-go-eval-"));
      fs.writeFileSync(
        path.join(tempDir, "go.mod"),
        "module example.com/evaltask\n\ngo 1.24\n",
      );
      cwd = tempDir;
    }

    const args = [
      "-p",
      "--mode",
      "json",
      "--no-session",
      "--no-extensions",
      "--no-mcp",
      "--no-skills",
      "--model",
      model,
      "--thinking",
      thinking,
    ];
    if (noTools) args.push("--no-tools");
    for (const s of skills) args.push("--skill", resolveSkillPath(s));
    for (const s of preloadSkills) {
      const content = fs.readFileSync(resolveSkillPath(s), "utf8");
      args.push("--append-system-prompt", content);
    }
    args.push("--", prompt);

    const start = Date.now();
    const res = await runAsync("pi", args, {
      cwd,
      timeout: (this.config.timeoutSec || 180) * 1000,
    });
    const elapsedMs = Date.now() - start;

    if (res.error || res.timedOut) {
      if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
      return {
        error: res.timedOut
          ? `pi timed out after ${this.config.timeoutSec || 180}s`
          : `pi spawn failed: ${res.error.message}`,
      };
    }

    let messages = [];
    for (const line of res.stdout.split("\n")) {
      if (!line.trim()) continue;
      try {
        const ev = JSON.parse(line);
        if (ev.type === "agent_end" && Array.isArray(ev.messages)) {
          messages = ev.messages;
        }
      } catch {}
    }

    let finalText = "";
    let totalCost = 0;
    let promptTokens = 0;
    let completionTokens = 0;
    let turns = 0;
    const toolCalls = [];
    let toolErrors = 0;

    for (const msg of messages) {
      if (msg.role === "assistant") {
        turns++;
        if (msg.usage) {
          totalCost += msg.usage.cost?.total || 0;
          promptTokens +=
            (msg.usage.input || 0) +
            (msg.usage.cacheRead || 0) +
            (msg.usage.cacheWrite || 0);
          completionTokens += msg.usage.output || 0;
        }
        if (Array.isArray(msg.content)) {
          const texts = [];
          for (const part of msg.content) {
            if (part.type === "text" && part.text) texts.push(part.text);
            if (part.type === "toolCall") {
              toolCalls.push({ name: part.name, args: part.arguments || {} });
            }
          }
          if (texts.length) finalText = texts.join("\n");
        }
      } else if (msg.role === "toolResult" && msg.isError) {
        toolErrors++;
      }
    }

    let checks = null;
    let generatedFiles = {};
    if (goWorkspace && tempDir) {
      const vet = await runAsync("go", ["vet", "./..."], {
        cwd: tempDir,
        timeout: 60_000,
      });
      const test = await runAsync("go", ["test", "-race", "-count=1", "./..."], {
        cwd: tempDir,
        timeout: 60_000,
      });
      generatedFiles = collectGoFiles(tempDir);
      checks = {
        vetOk: vet.status === 0,
        vetOut: (vet.stdout + vet.stderr).trim().slice(0, 500),
        testOk: test.status === 0,
        testOut: (test.stdout + test.stderr).trim().slice(0, 500),
        goFiles: Object.keys(generatedFiles).sort(),
      };
      fs.rmSync(tempDir, { recursive: true, force: true });
    }

    const output = goWorkspace
      ? JSON.stringify(
          {
            summary: finalText,
            checks,
            files: generatedFiles,
            trajectory: {
              turns,
              toolCallCount: toolCalls.length,
              toolErrors,
              elapsedMs,
              costUsd: Number(totalCost.toFixed(4)),
            },
          },
          null,
          2,
        )
      : finalText;

    return {
      output,
      tokenUsage: {
        total: promptTokens + completionTokens,
        prompt: promptTokens,
        completion: completionTokens,
      },
      cost: totalCost,
      metadata: {
        elapsedMs,
        turns,
        toolCalls,
        toolErrors,
        checks,
      },
    };
  }
}
