import assert from "node:assert/strict";
import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { DAILY_JOBS } from "../scripts/health/start-missed-jobs.mjs";

// Keeps the guide for coding agents true: files that it names exist, each
// scheduled job is in it, each eval runs, and no unused module is left to mislead.
const read = (file: string) => readFileSync(file, "utf8");
const posix = (file: string) => file.split(path.sep).join("/");
const files = (pattern: string) => globSync(pattern).map(posix).sort();
const roots = ["app", "lib", "scripts", "evals", "e2e", "docs", "db", "drizzle", "worker", "build", "data"];

test("the agent guides name only files that exist", () => {
  for (const guide of ["AGENTS.md", "docs/agent-map.md", "docs/architecture.md", ...files("docs/wiki/*.md")]) {
    const named = [...read(guide).matchAll(/`([^`\s]+)`/g)].map((match) => match[1])
      .filter((name) => roots.includes(name.split("/")[0]) && name.includes("/") && !/[*<]/.test(name));
    if (!guide.startsWith("docs/wiki/")) assert.ok(named.length > 0, `${guide} names no files`);
    for (const name of named) assert.ok(existsSync(name), `${guide} names ${name}, which does not exist`);
  }
});

test("the wiki links to files that exist and names the MCP tools that exist", () => {
  for (const page of files("docs/wiki/*.md")) {
    for (const [, link] of read(page).matchAll(/\]\(([^)#]+)[^)]*\)/g)) {
      if (!/^https?:/.test(link)) assert.ok(existsSync(path.join(path.dirname(page), link)), `${page} links to ${link}, which does not exist`);
    }
  }
  const real = [...read("lib/radar/mcp.ts").matchAll(/^\s+name: "([a-z_]+)",$/gm)].map((match) => match[1]);
  const named = [...read("docs/wiki/use-the-data.md").matchAll(/^\| `([a-z_]+)` \|/gm)].map((match) => match[1]);
  assert.deepEqual(named.sort(), real.sort());
});

test("each scheduled workflow is in the agent map, and the map has no others", () => {
  const scheduled = files(".github/workflows/*.yml")
    .filter((file) => /^\s*- cron:/m.test(read(file)) || DAILY_JOBS.some((job) => job.file === path.basename(file))).map((file) => path.basename(file));
  const mapped = [...read("docs/agent-map.md").matchAll(/^\| `([a-z-]+\.yml)` \|/gm)].map((match) => match[1]);
  assert.deepEqual([...mapped].sort(), scheduled.sort());
});

test("each eval file runs with the suite", () => {
  const suite = read("evals/run.ts");
  // live-api reads the live site; `pnpm eval:live` runs it.
  for (const file of files("evals/*.test.ts").map((name) => path.basename(name, ".ts")).filter((name) => name !== "live-api.test")) {
    assert.ok(suite.includes(`"./${file}"`), `import "./${file}" in evals/run.ts, or it never runs`);
  }
});

test("no page component or library module is unused", () => {
  const sources = ["app", "lib", "worker", "scripts", "db"].flatMap((root) => files(`${root}/**/*.{ts,tsx,mjs}`));
  const known = new Set(sources);
  const used = new Set<string>();
  for (const file of sources) {
    for (const [, name] of read(file).matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
      const target = name.startsWith("@/") ? name.slice(2)
        : name.startsWith(".") ? path.posix.join(path.posix.dirname(file), name) : null;
      if (!target) continue;
      for (const end of ["", ".ts", ".tsx", ".mjs", "/index.ts", "/index.tsx"]) {
        if (known.has(target + end)) used.add(target + end);
      }
    }
  }
  // Next.js loads these by name.
  const entry = /(^|\/)(page|route|layout|not-found)\.tsx?$/;
  const unused = sources.filter((file) => /^(app|lib)\//.test(file) && !entry.test(file) && !used.has(file));
  assert.deepEqual(unused, [], "delete unused modules, or use them");
});
