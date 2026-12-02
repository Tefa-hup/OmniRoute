import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const actionPath = fileURLToPath(
  new URL("../../.github/actions/npm-ci-retry/action.yml", import.meta.url)
);
const action = parse(readFileSync(actionPath, "utf8"));
const actionScript = action.runs.steps.find((step) => step.shell === "bash")?.run;

assert.equal(typeof actionScript, "string", "npm-ci-retry must expose its bash run script");

function executeAction(mockNpmBody) {
  const tempDir = mkdtempSync(join(tmpdir(), "npm-ci-retry-test-"));
  const binDir = join(tempDir, "bin");
  const runnerTemp = join(tempDir, "runner-temp");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(runnerTemp, { recursive: true });

  const npmPath = join(binDir, "npm");
  const callsFile = join(tempDir, "npm-calls.txt");
  writeFileSync(
    npmPath,
    `#!/usr/bin/env bash
set -euo pipefail
${mockNpmBody}
`,
    { mode: 0o755 }
  );

  // Keep the production retry logic intact while removing its 20s/40s waits.
  const script = actionScript.replace("delay_seconds=20", "delay_seconds=0");
  const result = spawnSync("bash", ["-c", script], {
    cwd: process.cwd(),
    encoding: "utf8",
    timeout: 15000,
    env: {
      ...process.env,
      PATH: [binDir, process.env.PATH].join(delimiter),
      RUNNER_TEMP: runnerTemp,
      GITHUB_RUN_ID: "npm-ci-retry-test",
      NPM_CALLS_FILE: callsFile,
    },
  });

  const calls = Number(readFileSync(callsFile, "utf8").trim());
  return { tempDir, result, calls };
}

test("parses every modified GitHub Actions YAML file", () => {
  const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
  const files = [
    ".github/actions/npm-ci-retry/action.yml",
    ".github/workflows/build.yml",
    ".github/workflows/nightly-release-green.yml",
    ".github/workflows/nightly-compat.yml",
    ".github/workflows/nightly-property.yml",
  ];

  for (const file of files) {
    const source = readFileSync(join(repoRoot, file), "utf8");
    assert.doesNotThrow(() => parse(source), `${file} must be valid YAML`);
  }
});

test("fails immediately and preserves the npm exit code for lockfile errors", () => {
  const run = executeAction(`count="$(cat "$NPM_CALLS_FILE" 2>/dev/null || echo 0)"
count=$((count + 1))
printf '%s\\n' "$count" > "$NPM_CALLS_FILE"
echo "npm error code EUSAGE"
exit 42`);
  try {
    assert.equal(run.result.status, 42, run.result.stderr || run.result.stdout);
    assert.equal(run.calls, 1, "deterministic lockfile errors must not be retried");
  } finally {
    rmSync(run.tempDir, { recursive: true, force: true });
  }
});

test("retries transient network failures and succeeds when npm recovers", () => {
  const run = executeAction(`count="$(cat "$NPM_CALLS_FILE" 2>/dev/null || echo 0)"
count=$((count + 1))
printf '%s\\n' "$count" > "$NPM_CALLS_FILE"
if [ "$count" -lt 3 ]; then
  echo "ECONNRESET"
  exit 42
fi
echo "install succeeded"
exit 0`);
  try {
    assert.equal(run.result.status, 0, run.result.stderr || run.result.stdout);
    assert.equal(run.calls, 3, "transient errors should retry up to the successful attempt");
  } finally {
    rmSync(run.tempDir, { recursive: true, force: true });
  }
});

test("does not retry non-transient dependency-resolution failures", () => {
  const run = executeAction(`count="$(cat "$NPM_CALLS_FILE" 2>/dev/null || echo 0)"
count=$((count + 1))
printf '%s\\n' "$count" > "$NPM_CALLS_FILE"
echo "npm error code ERESOLVE"
exit 42`);
  try {
    assert.equal(run.result.status, 42, run.result.stderr || run.result.stdout);
    assert.equal(run.calls, 1, "non-transient failures must fail without retries");
  } finally {
    rmSync(run.tempDir, { recursive: true, force: true });
  }
});
