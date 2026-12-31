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

test("each AI step in the code is in the wiki, and the wiki has no others", () => {
  const page = read("docs/wiki/what-ai-does.md");
  const code = files("{lib,scripts}/**/*.ts").filter((file) => !file.endsWith("-test.ts") && !read(file).includes("TEST ONLY"));
  // The version at the end of a name changes with the words of the question; the wiki leaves it out.
  const steps = new Set(code.flatMap((file) => read(file).split("\n").filter((line) => /\btask:/.test(line))
    .flatMap((line) => [...line.matchAll(/"([a-z_]+)_v\d+"/g)].map((match) => match[1]))));
  steps.delete("x_classify"); // no job asks it: only the model comparison (scripts/radar/llm-bench.ts)
  const rows = page.split("\n").filter((line) => line.startsWith("| ") && line.includes("`"));
  const named = rows.flatMap((line) => [...line.matchAll(/`([^`]+)`/g)].map((match) => match[1]));
  assert.ok(steps.size > 10, "the search for AI steps finds nothing");
  assert.deepEqual(named.filter((name) => !name.includes("/")).sort(), [...steps].sort());
  for (const file of code.filter((name) => /await decide\(/.test(read(name)) || /\.run\(\w+_MODEL\b/.test(read(name)))) {
    assert.ok(named.includes(file), `${file} asks an AI model: add a row to docs/wiki/what-ai-does.md`);
  }
});

test("each graph in the wiki is small, has no own colours, and has words for a screen reader", () => {
  for (const page of files("docs/wiki/*.md")) {
    for (const [, graph] of read(page).matchAll(/```mermaid\n([\s\S]*?)```/g)) {
      assert.match(graph, /accTitle: \S/, `${page}: a graph has no accTitle`);
      assert.match(graph, /accDescr: \S/, `${page}: a graph has no accDescr`);
      assert.doesNotMatch(graph, /classDef|style |%%\{|linkStyle/, `${page}: own colours can be unreadable in dark mode`);
      assert.doesNotMatch(graph, /\b\w+(?:\[|\{|\()[^"[({]/, `${page}: put the words of each box in quotes`);
      const boxes = new Set([...graph.matchAll(/\b(\w+)(?:\["|\{"|\("|\[\()/g)].map((match) => match[1]));
      assert.ok(boxes.size <= 8, `${page}: a graph has ${boxes.size} boxes; make two graphs`);
    }
  }
});

test("each scheduled workflow is in the agent map, and the map has no others", () => {
  const scheduled = files(".github/workflows/*.yml")
    .filter((file) => /^\s*- cron:/m.test(read(file)) || DAILY_JOBS.some((job) => job.file === path.basename(file))).map((file) => path.basename(file));
  const mapped = [...read("docs/agent-map.md").matchAll(/^\| `([a-z-]+\.yml)` \|/gm)].map((match) => match[1]);
  assert.deepEqual([...mapped].sort(), scheduled.sort());
});

test("the wiki names each job and time of the clock, and no others", () => {
  const rows = [...read("docs/wiki/daily-jobs.md").matchAll(/^\| ([^|]+) \|.*\| `([a-z-]+\.yml)` \|$/gm)];
  const named = rows.flatMap(([, when, file]) => [...when.matchAll(/\d\d:\d\d/g)].map(([slot]) => `${file} ${slot}`));
  // sources.yml runs on its own GitHub cron.
  assert.deepEqual(named.sort(), [...DAILY_JOBS.map((job) => `${job.file} ${job.slot}`), "sources.yml 06:17"].sort());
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
