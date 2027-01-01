import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import example from "../examples/standalone/package.json" with { type: "json" };
import manifest from "../packages/core/package.json" with { type: "json" };

function loadCatalog() {
  const entries = new Map();
  let active = false;
  for (const line of readFileSync("pnpm-workspace.yaml", "utf8").split(
    /\r?\n/,
  )) {
    if (/^catalog:\s*$/.test(line)) {
      active = true;
      continue;
    }
    if (active && /^\S/.test(line)) break;
    if (!active) continue;
    const match = line.match(/^\s+(['"]?)([^'":\s]+)\1:\s*(.+?)\s*$/);
    if (match) entries.set(match[2], match[3].replace(/^['"]|['"]$/g, ""));
  }
  return entries;
}

const { name, version } = manifest;
const published = process.argv.includes("--published");
const catalog = loadCatalog();
const cwd = mkdtempSync(join(tmpdir(), "acp-core-consumer-"));
const pnpm = process.env.npm_execpath;
const run = (...args) =>
  execFileSync(process.execPath, args, { cwd, stdio: "inherit" });
try {
  let coreTarget;
  if (published) {
    coreTarget = version;
  } else {
    execFileSync(
      process.execPath,
      [pnpm, "pack", "--out", join(cwd, "core.tgz")],
      {
        cwd: "packages/core",
        stdio: "inherit",
      },
    );
    coreTarget = "file:./core.tgz";
  }
  const dependencies = Object.fromEntries(
    Object.entries(example.dependencies).map(([pkg, spec]) => {
      if (pkg === name) return [pkg, coreTarget];
      if (spec === "catalog:") {
        const resolved = catalog.get(pkg);
        assert.ok(resolved, `Missing catalog version for ${pkg}`);
        return [pkg, resolved];
      }
      return [pkg, spec];
    }),
  );
  writeFileSync(
    join(cwd, "package.json"),
    JSON.stringify({ private: true, dependencies }),
  );
  for (const file of [
    "quickstart.mjs",
    "handoff.test.mjs",
    "agent.mjs",
    "replay-agent.mjs",
    "history-server.mjs",
  ]) {
    copyFileSync(join("examples/standalone", file), join(cwd, file));
  }
  run(
    pnpm,
    "install",
    "--ignore-scripts",
    "--no-frozen-lockfile",
    "--registry=https://registry.npmjs.org/",
  );
  const consumer = createRequire(join(cwd, "package.json"));
  const installed = consumer(`${name}/package.json`);
  const root = dirname(consumer.resolve(`${name}/package.json`));
  assert.equal(installed.name, name);
  assert.equal(installed.version, version);
  for (const [dep, spec] of Object.entries(installed.dependencies ?? {})) {
    assert.notEqual(spec, "catalog:", `Unresolved catalog spec for ${dep}`);
  }
  for (const file of [
    "LICENSE",
    "README.md",
    "dist/index.js",
    "dist/index.d.ts",
    "dist/acp.js",
    "dist/acp.d.ts",
    "dist/bridge.js",
    "dist/bridge.d.ts",
    "dist/history.js",
    "dist/history.d.ts",
    "dist/mcp.js",
    "dist/mcp.d.ts",
    "dist/relay.js",
    "dist/relay.d.ts",
    "dist/sqlite.js",
    "dist/sqlite.d.ts",
  ]) {
    assert.ok(existsSync(join(root, file)), `Missing ${file}`);
  }
  run("quickstart.mjs");
  run("--test", "handoff.test.mjs");
  console.log(
    `Verified ${published ? `${name}@${version}` : `${name} tarball`}`,
  );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
