import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agyValidate,
  detectLiveModel,
  main,
  runFastProbes,
  runLiveProbes,
} from "../plugins/antigravity-meta-plugin-kit/scripts/probe.mjs";

const AGY_SHELL = process.platform === "win32";
const HAS_AGY =
  spawnSync("agy", ["--version"], {
    encoding: "utf8",
    timeout: 10000,
    shell: AGY_SHELL,
  }).status === 0;

const tempRoots = [];
const freshDir = () => {
  const d = mkdtempSync(join(tmpdir(), "meta-kit-probe-test-"));
  tempRoots.push(d);
  return d;
};

test.after(() => {
  for (const d of tempRoots) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {}
  }
});

test("probe.mjs exports its API cleanly without auto-executing on import", () => {
  assert.equal(typeof agyValidate, "function");
  assert.equal(typeof runFastProbes, "function");
  assert.equal(typeof detectLiveModel, "function");
  assert.equal(typeof runLiveProbes, "function");
  assert.equal(typeof main, "function");
  assert.equal(main(["--help"]), 0);
});

test("agyValidate returns parsed strict JSON report on a minimal plugin", (t) => {
  if (!HAS_AGY) return t.skip("agy not on PATH");
  const root = freshDir();
  mkdirSync(join(root, "assets"), { recursive: true });
  writeFileSync(
    join(root, "assets", "logo.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64"/></svg>\n',
  );
  writeFileSync(
    join(root, "plugin.json"),
    JSON.stringify({ name: "probe-unit", version: "1.0.0", logo: "assets/logo.svg" }),
  );
  const res = agyValidate(root, true);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.deepEqual(res.parsed?.findings ?? [], []);
});

test("runFastProbes confirms all 13 agy 1.6.4 contracts with 0 drift", (t) => {
  if (!HAS_AGY) return t.skip("agy not on PATH");
  const root = freshDir();
  const probes = runFastProbes(root);
  assert.equal(probes.length, 13, `expected 13 fast probes, got ${probes.length}`);
  const drifted = probes.filter((p) => p.status !== "CONFIRMED");
  assert.deepEqual(drifted, [], JSON.stringify(drifted, null, 2));

  const ids = new Set(probes.map((p) => p.id));
  assert.ok(ids.has("auth_json_validates_and_companion_blind_spot"));
  assert.ok(ids.has("context_providers_validate"));
});
