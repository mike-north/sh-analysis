/** The CI check uses fixed publish dates and registry responses in tests. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkReleaseAgeExclusions } from "../scripts/check-release-age-exclusions.ts";

const now = Date.parse("2026-11-30T12:00:00.000Z");
const expired = "2026-11-29T12:00:00.000Z";
const fresh = "2026-11-30T11:30:00.000Z";
const pinnedWorkspace = "minimumReleaseAgeExclude:\n  - sh-ast@1.2.3\n";

/** A packument indexes its publish times and version manifests separately. */
function packument(
  time: Record<string, string> = {},
  published = Object.keys(time),
  status = 200,
): Response {
  const versions = Object.fromEntries(
    published.map((version) => [version, {}]),
  );
  return Response.json({ time, versions }, { status });
}

/** Collect the exit status, diagnostics, and requests made by one run. */
async function run(
  source: string,
  reply: (init: RequestInit) => Response = () => packument(),
  options: Partial<Parameters<typeof checkReleaseAgeExclusions>[1]> = {},
) {
  const messages: string[] = [];
  const requests: string[] = [];
  const status = await checkReleaseAgeExclusions(source, {
    now,
    registry: "https://registry.npmjs.org/",
    githubActions: false,
    ...options,
    fetchRegistry: (url, init) => {
      requests.push(url.href);
      return Promise.resolve().then(() => reply(init));
    },
    report: (message) => messages.push(message),
  });
  return { status, output: messages.join("\n"), requests };
}

void test("a pin expires at the default age and is annotated on its YAML line", async () => {
  const result = await run(
    "# Temporary exceptions\nminimumReleaseAgeExclude:\n  - sh-ast@1.2.3\n",
    () => packument({ "1.2.3": expired }),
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
    () => packument({ "1.2.3": fresh }),
  );
  assert.equal(result.status, 0);
  assert.doesNotMatch(result.output, /expired/i);
});

void test("bare names and globs are informational without registry requests", async () => {
  const result = await run(
    'minimumReleaseAgeExclude:\n  - sh-ast\n  - "@eslint-sh/*"\n  - "!internal-*"\n  - "@eslint-sh*"\n',
  );
  assert.equal(result.status, 0);
  assert.deepEqual(result.requests, []);
  for (const selector of [
    "sh-ast",
    "@eslint-sh/*",
    "!internal-*",
    "@eslint-sh*",
  ]) {
    assert.ok(result.output.includes(selector));
  }
  assert.doesNotMatch(result.output, /::error/);
});

void test("a v-prefixed pin is checked against the canonical registry version", async () => {
  const result = await run(
    "minimumReleaseAgeExclude:\n  - sh-ast@v1.2.3\n",
    () => packument({ "1.2.3": expired }),
  );
  assert.equal(result.status, 1);
  assert.deepEqual(result.requests, ["https://registry.npmjs.org/sh-ast"]);
  assert.match(result.output, /sh-ast@1\.2\.3.*expired/i);
});

for (const selector of [
  "sh-codemod@^1.2",
  "sh-ast@latest",
  "sh-ast@",
  "@scope/example@latest",
  "@scope/*@1.2.3",
]) {
  void test(`rejects unrecognized exclusion ${selector}`, async () => {
    const result = await run(
      `minimumReleaseAgeExclude:\n  - ${JSON.stringify(selector)}\n`,
      () => packument(),
      { githubActions: true },
    );
    assert.equal(result.status, 1);
    assert.deepEqual(result.requests, []);
    assert.match(
      result.output,
      /^::error file=pnpm-workspace\.yaml,line=2::.*unrecognized/i,
    );
    assert.ok(result.output.includes(selector));
  });
}

void test("an explicit minimumReleaseAge changes when a pin expires", async () => {
  const result = await run(
    "minimumReleaseAge: 30\nminimumReleaseAgeExclude: [sh-ast@1.2.3]\n",
    () => packument({ "1.2.3": fresh }),
  );
  assert.equal(result.status, 1);
  assert.match(result.output, /sh-ast@1\.2\.3.*expired/i);
});

void test("a quoted numeric minimumReleaseAge is applied instead of the default", async () => {
  const result = await run(
    `minimumReleaseAge: "43200"\n${pinnedWorkspace}`,
    () => packument({ "1.2.3": expired }),
  );
  assert.equal(result.status, 0);
  assert.deepEqual(result.requests, ["https://registry.npmjs.org/sh-ast"]);
  assert.doesNotMatch(result.output, /expired/i);
});

void test("a blank quoted minimumReleaseAge is invalid", async () => {
  await assert.rejects(
    run(`minimumReleaseAge: " "\n${pinnedWorkspace}`),
    /minimumReleaseAge must be a finite, non-negative number of minutes/,
  );
});

void test("a version absent from both packument indexes passes", async () => {
  const result = await run(pinnedWorkspace, () =>
    packument({ "1.2.2": expired }),
  );
  assert.equal(result.status, 0);
  assert.doesNotMatch(result.output, /expired/i);
});

void test("an HTTP 404 fails even if the registry returns an HTML page", async () => {
  const result = await run(
    pinnedWorkspace,
    () => new Response("<h1>Not found</h1>", { status: 404 }),
  );
  assert.equal(result.status, 1);
  assert.match(result.output, /sh-ast.*HTTP 404/i);
});

void test("an HTTP 206 fails even if the body looks like an unpublished version", async () => {
  const result = await run(pinnedWorkspace, () =>
    packument({ "1.2.2": expired }, ["1.2.2"], 206),
  );
  assert.equal(result.status, 1);
  assert.match(result.output, /sh-ast.*HTTP 206/i);
});

void test("a registry redirect is rejected before another response can replace it", async () => {
  const result = await run(pinnedWorkspace, (init) =>
    init.redirect === "manual"
      ? Response.redirect("https://example.test/redirected", 302)
      : packument(),
  );
  assert.equal(result.status, 1);
  assert.match(result.output, /sh-ast.*HTTP 302/i);
});

void test("a version listed in the manifest requires its own publish time", async () => {
  const result = await run(pinnedWorkspace, () =>
    packument({ "1.2.2": expired }, ["1.2.2", "1.2.3"]),
  );
  assert.equal(result.status, 1);
  assert.match(result.output, /missing publish time for sh-ast@1\.2\.3/i);
});

void test("a missing versions index cannot establish that a version is unpublished", async () => {
  const result = await run(pinnedWorkspace, () => Response.json({ time: {} }));
  assert.equal(result.status, 1);
  assert.match(result.output, /sh-ast.*missing a valid versions index/i);
});

for (const timestamp of [
  "2026-11-29T12:00:00",
  "2026-11-31T00:00:00Z",
  "2026-02-29T00:00:00+01:00",
  "2026-11-29T24:00:00Z",
]) {
  void test(`rejects malformed publish time ${timestamp}`, async () => {
    const result = await run(pinnedWorkspace, () =>
      packument({ "1.2.3": timestamp }),
    );
    assert.equal(result.status, 1);
    assert.match(result.output, /invalid publish time for sh-ast@1\.2\.3/i);
    assert.doesNotMatch(result.output, /exclusion expired/i);
  });
}

void test("an explicit offset is applied across a calendar day boundary", async () => {
  const result = await run(pinnedWorkspace, () =>
    packument({ "1.2.3": "2026-11-30T01:30:00+13:30" }),
  );
  assert.equal(result.status, 1);
  assert.match(
    result.output,
    /sh-ast@1\.2\.3.*expired.*2026-11-29T12:00:00\.000Z/i,
  );
});

for (const [layout, source, line] of [
  [
    "indented keys",
    "  minimumReleaseAge: 30\n  minimumReleaseAgeExclude:\n    - sh-ast@1.2.3\n",
    "3",
  ],
  [
    "age on the next line",
    "minimumReleaseAge:\n  30\nminimumReleaseAgeExclude:\n  - sh-ast@1.2.3\n",
    "4",
  ],
  [
    "indented flow list",
    "minimumReleaseAge: 30\nminimumReleaseAgeExclude:\n  [\n    'sh-ast@1.2.3',\n  ]\n",
    "4",
  ],
] as const) {
  void test(`checks the configured age and pin with ${layout}`, async () => {
    const result = await run(source, () => packument({ "1.2.3": fresh }), {
      githubActions: true,
    });
    assert.equal(result.status, 1);
    assert.deepEqual(result.requests, ["https://registry.npmjs.org/sh-ast"]);
    assert.ok(
      result.output.startsWith(
        `::error file=pnpm-workspace.yaml,line=${line}::sh-ast@1.2.3 exclusion expired`,
      ),
    );
  });
}

void test("scoped pins use the configured registry and check each version in a disjunction", async () => {
  const result = await run(
    'minimumReleaseAgeExclude:\n  - "@mike-north/example@1.2.4 || 1.2.3 || 1.2.5"\n',
    () => packument({ "1.2.3": expired, "1.2.4": fresh }),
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
