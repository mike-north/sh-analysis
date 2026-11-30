/** The CI check uses fixed publish dates and registry responses in tests. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkReleaseAgeExclusions } from "../scripts/check-release-age-exclusions.ts";

const now = Date.parse("2026-11-30T12:00:00.000Z");
const expired = "2026-11-29T12:00:00.000Z";
const fresh = "2026-11-30T11:30:00.000Z";

/** Collect the exit status, diagnostics, and requests made by one run. */
async function run(
  source: string,
  reply: () => Response = () => Response.json({ time: {} }),
  options: Partial<Parameters<typeof checkReleaseAgeExclusions>[1]> = {},
) {
  const messages: string[] = [];
  const requests: string[] = [];
  const status = await checkReleaseAgeExclusions(source, {
    now,
    registry: "https://registry.npmjs.org/",
    githubActions: false,
    ...options,
    fetchRegistry: (url) => {
      requests.push(url.href);
      return Promise.resolve().then(reply);
    },
    report: (message) => messages.push(message),
  });
  return { status, output: messages.join("\n"), requests };
}

void test("a pin expires at the default age and is annotated on its YAML line", async () => {
  const result = await run(
    "# Temporary exceptions\nminimumReleaseAgeExclude:\n  - sh-ast@1.2.3\n",
    () => Response.json({ time: { "1.2.3": expired } }),
    { githubActions: true },
  );
  assert.equal(result.status, 1);
  assert.deepEqual(result.requests, ["https://registry.npmjs.org/sh-ast"]);
  assert.match(
    result.output,
    /::error file=pnpm-workspace\.yaml,line=3::.*sh-ast@1\.2\.3.*expired.*2026-11-29T12:00:00\.000Z.*remove this line/i,
  );
});

void test("a pin younger than the default age passes", async () => {
  const result = await run(
    "minimumReleaseAgeExclude:\n  - sh-ast@1.2.3\n",
    () => Response.json({ time: { "1.2.3": fresh } }),
  );
  assert.equal(result.status, 0);
  assert.doesNotMatch(result.output, /expired/i);
});

void test("bare names, globs, and ranges are informational without registry requests", async () => {
  const result = await run(
    'minimumReleaseAgeExclude:\n  - sh-ast\n  - "@eslint-sh/*"\n  - sh-codemod@^1.2.3\n',
  );
  assert.equal(result.status, 0);
  assert.deepEqual(result.requests, []);
  for (const selector of ["sh-ast", "@eslint-sh/*", "sh-codemod@^1.2.3"]) {
    assert.ok(result.output.includes(selector));
  }
  assert.doesNotMatch(result.output, /::error/);
});

void test("an explicit minimumReleaseAge changes when a pin expires", async () => {
  const result = await run(
    "minimumReleaseAge: 30\nminimumReleaseAgeExclude: [sh-ast@1.2.3]\n",
    () => Response.json({ time: { "1.2.3": fresh } }),
  );
  assert.equal(result.status, 1);
  assert.match(result.output, /sh-ast@1\.2\.3.*expired/i);
});

void test("an unpublished version or package passes", async () => {
  const source = "minimumReleaseAgeExclude:\n  - sh-ast@1.2.3\n";
  const missingVersion = await run(source, () =>
    Response.json({ time: { "1.2.2": expired } }),
  );
  const missingPackage = await run(
    source,
    () => new Response(null, { status: 404 }),
  );
  for (const result of [missingVersion, missingPackage]) {
    assert.equal(result.status, 0);
    assert.doesNotMatch(result.output, /expired/i);
  }
});

void test("scoped pins use the configured registry and check each version in a disjunction", async () => {
  const result = await run(
    'minimumReleaseAgeExclude:\n  - "@mike-north/example@1.2.4 || 1.2.3 || 1.2.5"\n',
    () => Response.json({ time: { "1.2.3": expired, "1.2.4": fresh } }),
    { registry: "https://example.test/npm" },
  );
  assert.equal(result.status, 1);
  assert.deepEqual(result.requests, [
    "https://example.test/npm/@mike-north%2Fexample",
  ]);
  assert.match(
    result.output,
    /@mike-north\/example@1\.2\.3.*expired.*remove this version/i,
  );
  assert.doesNotMatch(result.output, /remove this line|1\.2\.[45].*expired/i);
});

void test("registry and network errors fail with package context", async () => {
  const source = "minimumReleaseAgeExclude:\n  - sh-ast@1.2.3\n";
  const serverError = await run(
    source,
    () => new Response(null, { status: 503 }),
    {
      githubActions: true,
    },
  );
  assert.equal(serverError.status, 1);
  assert.match(
    serverError.output,
    /::error file=pnpm-workspace\.yaml,line=2::.*sh-ast.*HTTP 503/i,
  );
  const networkError = await run(source, () => {
    throw new Error("connection reset");
  });
  assert.equal(networkError.status, 1);
  assert.match(networkError.output, /sh-ast.*connection reset/i);
});

void test("missing publish-time metadata fails with package context", async () => {
  const result = await run(
    "minimumReleaseAgeExclude:\n  - sh-ast@1.2.3\n",
    () => Response.json({ name: "sh-ast", versions: { "1.2.3": {} } }),
  );
  assert.equal(result.status, 1);
  assert.match(result.output, /sh-ast.*missing publish times/i);
});

void test("a workspace with no exclusions key passes without registry requests", async () => {
  const result = await run("minimumReleaseAge: 30\npackages: ['.']\n");
  assert.equal(result.status, 0);
  assert.deepEqual(result.requests, []);
});
