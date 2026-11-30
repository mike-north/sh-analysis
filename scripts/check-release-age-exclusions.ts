/** Find version-pinned pnpm exclusions that have outlived the configured release age. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { valid } from "semver";
import { isScalar, isSeq, LineCounter, parseDocument } from "yaml";

const workspaceFile = "pnpm-workspace.yaml";
const defaultAgeMinutes = 1440;
const millisecondsPerMinute = 60_000;
const packagePin = /^((?:@[\w.-]+\/)?[\w.-]+)@(.+)$/;

/** Registry requests always address a package metadata URL. */
type RegistryFetch = (url: URL, init: RequestInit) => Promise<Response>;

/** Registry and time inputs can be supplied without network access or a system clock. */
interface ICheckOptions {
  readonly now?: number;
  readonly registry?: string;
  readonly fetchRegistry?: RegistryFetch;
  readonly githubActions?: boolean;
  readonly report?: (message: string) => void;
}

/** A package-level 404 means nothing is published, while other HTTP failures are errors. */
async function registryTimes(
  name: string,
  registry: string,
  fetchRegistry: RegistryFetch,
): Promise<Record<string, unknown>> {
  const encodedName = encodeURIComponent(name).replace(/^%40/, "@");
  const url = new URL(
    encodedName,
    registry.endsWith("/") ? registry : `${registry}/`,
  );
  const response = await fetchRegistry(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 404) return {};
  if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);

  const metadata: unknown = await response.json();
  if (
    typeof metadata !== "object" ||
    metadata === null ||
    !("time" in metadata)
  ) {
    throw new Error("Package metadata is missing publish times");
  }
  const times = metadata.time;
  if (typeof times !== "object" || times === null || Array.isArray(times)) {
    throw new Error("Invalid package publish times");
  }
  return { ...times };
}

/** Escape workflow command data so diagnostics stay on one annotation line. */
function annotationText(message: string): string {
  return message
    .replaceAll("%", "%25")
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A");
}

/** Return an exit status after reporting expired pins and registry lookup failures. */
export async function checkReleaseAgeExclusions(
  source: string,
  {
    now = Date.now(),
    registry = process.env.npm_config_registry ?? "https://registry.npmjs.org/",
    fetchRegistry = fetch,
    githubActions = process.env.GITHUB_ACTIONS === "true",
    report = console.log,
  }: ICheckOptions = {},
): Promise<number> {
  const lineCounter = new LineCounter();
  const workspace = parseDocument(source, { lineCounter });
  if (workspace.errors.length) throw workspace.errors[0];
  const ageMinutes: unknown =
    workspace.get("minimumReleaseAge") ?? defaultAgeMinutes;
  if (
    typeof ageMinutes !== "number" ||
    !Number.isFinite(ageMinutes) ||
    ageMinutes < 0
  ) {
    throw new Error(
      "minimumReleaseAge must be a finite, non-negative number of minutes",
    );
  }
  const entries = workspace.get("minimumReleaseAgeExclude", true);
  if (entries === undefined) return 0;
  if (!isSeq(entries))
    throw new Error("minimumReleaseAgeExclude must be a list of strings");

  let status = 0;
  /** Attach the source line for each exclusion that causes the check to fail. */
  function fail(line: string, message: string): void {
    status = 1;
    report(
      githubActions
        ? `::error file=${workspaceFile},line=${line}::${annotationText(message)}`
        : `${workspaceFile}:${line}: ${message}`,
    );
  }

  for (const entry of entries.items) {
    if (!isScalar(entry) || typeof entry.value !== "string" || !entry.range) {
      throw new Error("minimumReleaseAgeExclude must be a list of strings");
    }
    const line = String(lineCounter.linePos(entry.range[0]).line);
    const pin = packagePin.exec(entry.value);
    const versions =
      pin?.[2].split("||").map((version) => valid(version.trim())) ?? [];
    if (!pin || !versions.every((version) => version !== null)) {
      report(
        `${workspaceFile}:${line}: ${JSON.stringify(entry.value)} has no exact version pins to expire.`,
      );
      continue;
    }

    const name = pin[1];
    try {
      const times = await registryTimes(name, registry, fetchRegistry);
      const expired = versions.flatMap((version) => {
        const published = times[version];
        if (published === undefined) return [];
        const timestamp =
          typeof published === "string" ? Date.parse(published) : NaN;
        if (Number.isNaN(timestamp))
          throw new Error(`Invalid publish time for ${name}@${version}`);
        return now - timestamp >= ageMinutes * millisecondsPerMinute
          ? [{ version, published: new Date(timestamp).toISOString() }]
          : [];
      });
      for (const { version, published } of expired) {
        const hint =
          expired.length < versions.length
            ? "Remove this version from the entry."
            : entries.flow
              ? "Remove this entry."
              : "Remove this line.";
        fail(
          line,
          `${name}@${version} exclusion expired (published ${published}). ${hint}`,
        );
      }
    } catch (error) {
      fail(
        line,
        `Registry lookup for ${name} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return status;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    process.exitCode = await checkReleaseAgeExclusions(
      readFileSync(workspaceFile, "utf8"),
    );
  } catch (error) {
    console.error(
      `${workspaceFile}: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
