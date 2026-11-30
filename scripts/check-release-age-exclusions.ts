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
const publishTimePattern =
  /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/;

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

/** JSON indexes must be objects for absent keys to mean absent versions. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Only an HTTP 200 packument with both indexes can establish publication status. */
async function registryPackument(
  name: string,
  registry: string,
  fetchRegistry: RegistryFetch,
): Promise<{
  time: Record<string, unknown>;
  versions: Record<string, unknown>;
}> {
  const encodedName = encodeURIComponent(name).replace(/^%40/, "@");
  const url = new URL(
    encodedName,
    registry.endsWith("/") ? registry : `${registry}/`,
  );
  const response = await fetchRegistry(url, {
    headers: { Accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status !== 200)
    throw new Error(`HTTP ${String(response.status)}`);

  const metadata: unknown = await response.json();
  if (!isRecord(metadata) || !isRecord(metadata.time)) {
    throw new Error(
      "Package metadata is missing publish times or has an invalid time index",
    );
  }
  if (!isRecord(metadata.versions)) {
    throw new Error("Package metadata is missing a valid versions index");
  }
  return { time: metadata.time, versions: metadata.versions };
}

/** Require an explicit zone and round-trip the calendar date before applying its offset. */
function parsePublishTime(value: unknown): number {
  if (typeof value !== "string") return NaN;
  const match = publishTimePattern.exec(value);
  if (match?.[0] !== value) return NaN;
  const day = new Date(match[1]);
  if (
    Number.isNaN(day.getTime()) ||
    day.toISOString().slice(0, 10) !== match[1]
  ) {
    return NaN;
  }
  return Date.parse(value);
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
  const ageSetting: unknown =
    workspace.get("minimumReleaseAge") ?? defaultAgeMinutes;
  const ageMinutes =
    typeof ageSetting === "string" && ageSetting.trim() !== ""
      ? Number(ageSetting)
      : ageSetting;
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
      const selector = JSON.stringify(entry.value);
      // Skip the scope marker when looking for a version separator.
      if (entry.value.replace(/^!?@/, "").includes("@")) {
        fail(
          line,
          `Unrecognized minimumReleaseAgeExclude pin ${selector}. Use an exact version.`,
        );
      } else {
        report(
          `${workspaceFile}:${line}: ${selector} has no exact version pins to expire.`,
        );
      }
      continue;
    }

    const name = pin[1];
    try {
      const packument = await registryPackument(name, registry, fetchRegistry);
      const expired = versions.flatMap((version) => {
        if (!Object.hasOwn(packument.time, version)) {
          if (Object.hasOwn(packument.versions, version)) {
            throw new Error(`Missing publish time for ${name}@${version}`);
          }
          return [];
        }
        const timestamp = parsePublishTime(packument.time[version]);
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
