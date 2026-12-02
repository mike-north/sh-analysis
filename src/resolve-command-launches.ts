/** Locates initial command words in utilities that assemble their own invocations. */
import { deepFreeze } from "./deep-freeze.js";
import {
  matchShortFlagCluster,
  prepareArgv0Resolution,
} from "./resolve-argv0.js";
import type { Argv0Resolution, ResolveArgv0Options } from "./resolve-argv0.js";
import type { CommandSite } from "./enumerate-commands.js";
import type { WordResolution } from "./resolve-word.js";

/**
 * Describes where an argument launcher takes its command words from.
 * Names match exact resolved text first, then the basename of an absolute path.
 * @public
 */
export type CommandLauncherSpec = {
  readonly names: readonly string[];
} & (
  | {
      /** getopt-style options followed by a utility and its initial arguments. */
      readonly kind: "options";
      /** Options with no operand. */
      readonly noArgFlags?: readonly string[];
      /** Options that consume an attached operand or the next word. */
      readonly argFlags?: readonly string[];
      /** Options with an optional operand, accepted only when attached. */
      readonly optionalArgFlags?: readonly string[];
      /** Whole options that exit without launching, such as `--version`. */
      readonly stopFlags?: readonly string[];
      /** Utility selected when no utility operand is present, if the grammar has one. */
      readonly defaultCommand?: string;
    }
  | {
      /** GNU and POSIX find expression grammar with configurable launch primaries. */
      readonly kind: "find";
      /** Primaries terminated by `;`. */
      readonly execActions: readonly string[];
      /** Primaries terminated by `;` or a `+` immediately following the `{}` argument. */
      readonly batchActions?: readonly string[];
    }
);

/**
 * Frozen launcher grammars for POSIX, GNU findutils and common BSD `xargs`
 * option spellings, and GNU/POSIX `find` execution primaries.
 * @public
 */
export const DEFAULT_COMMAND_LAUNCHERS: readonly CommandLauncherSpec[] =
  deepFreeze([
    {
      kind: "options",
      names: ["xargs"],
      noArgFlags: [
        "-0",
        "-o",
        "-p",
        "-r",
        "-t",
        "-x",
        "--null",
        "--open-tty",
        "--interactive",
        "--no-run-if-empty",
        "--show-limits",
        "--verbose",
        "--exit",
      ],
      argFlags: [
        "-a",
        "-d",
        "-E",
        "-I",
        "-J",
        "-L",
        "-n",
        "-P",
        "-R",
        "-s",
        "-S",
        "--arg-file",
        "--delimiter",
        "--max-lines",
        "--max-args",
        "--max-procs",
        "--process-slot-var",
        "--max-chars",
      ],
      optionalArgFlags: ["-e", "-i", "-l", "--eof", "--replace"],
      stopFlags: ["--help", "--version"],
      defaultCommand: "echo",
    },
    {
      kind: "find",
      names: ["find"],
      execActions: ["-ok", "-okdir"],
      batchActions: ["-exec", "-execdir"],
    },
  ]);

/** Options for locating launches and following wrappers in their initial words. @public */
export interface ResolveCommandLaunchesOptions extends ResolveArgv0Options {
  /** Replacement launcher table. An empty array disables launcher recognition. */
  readonly commandLaunchers?: readonly CommandLauncherSpec[];
}

/** Why a launcher boundary could not be determined from the observed words. @public */
export type CommandLaunchUnknownReason =
  | "dynamic-word"
  | "unknown-option"
  | "missing-operand"
  | "missing-command"
  | "missing-terminator";

/**
 * A command template selected by a launcher, a default utility, or an uncertain boundary.
 * Every index is zero-based in the original {@link CommandSite.argv}.
 * @public
 */
export type CommandLaunch = {
  /** Resolved launcher word, including any path. */
  readonly launcher: string;
  /** Position of the launcher word, after any outer wrappers. */
  readonly launcherIndex: number;
} & (
  | {
      readonly state: "located";
      /** First initial command word, before following any wrappers. */
      readonly commandIndex: number;
      /** Exclusive end of the initial words. If present, this is the terminator's index. */
      readonly endIndex?: number;
      /**
       * Wrapper/interpreter resolution over the initial words. Chain indices refer to the
       * original site. `assignmentsSkipped` is zero because the launch starts inside
       * argv. Input-driven appended arguments and placeholder substitution are outside
       * this observation, so a template word can differ from the runtime word.
       */
      readonly initialArgv0: Argv0Resolution;
    }
  | {
      readonly state: "default";
      /** Utility supplied by the launcher without a corresponding source word. */
      readonly command: string;
    }
  | {
      readonly state: "unknown";
      readonly reason: CommandLaunchUnknownReason;
      /** Dynamic word, unmodeled option, or token that opened an incomplete construct. */
      readonly atIndex: number;
    }
);

/** A launcher scan uses filtered argv indices until it attaches source provenance. */
type LaunchBoundary =
  | {
      readonly state: "located";
      readonly commandIndex: number;
      readonly endIndex?: number;
    }
  | { readonly state: "default"; readonly command: string }
  | {
      readonly state: "unknown";
      readonly reason: CommandLaunchUnknownReason;
      readonly atIndex: number;
    };

type PreparedArgv = ReturnType<typeof prepareArgv0Resolution>;

/** Identifies a word where the scanner could no longer establish the launch grammar. */
function unknown(
  reason: CommandLaunchUnknownReason,
  atIndex: number,
): LaunchBoundary {
  return { state: "unknown", reason, atIndex };
}

/** Required operands may be skipped only when each is known to occupy one argv field. */
function operandBoundary(
  args: PreparedArgv,
  index: number,
  count: number,
): LaunchBoundary | undefined {
  for (let offset = 1; offset <= count; offset++) {
    const operand = index + offset;
    if (operand >= args.argv.length) return unknown("missing-operand", index);
    if (!args.isSingleField(operand)) return unknown("dynamic-word", operand);
  }
  return undefined;
}

/** Classifies a getopt token after `--` and non-options have been handled. */
function matchOption(
  text: string,
  spec: Extract<CommandLauncherSpec, { kind: "options" }>,
): "one" | "two" | "no-match" {
  if (spec.noArgFlags?.includes(text) === true) return "one";
  if (spec.argFlags?.includes(text) === true) return "two";
  if (!text.startsWith("--"))
    return matchShortFlagCluster(text, spec, spec.optionalArgFlags);
  const equals = text.indexOf("=");
  const name = equals === -1 ? text : text.slice(0, equals);
  if (spec.optionalArgFlags?.includes(name) === true) return "one";
  return equals !== -1 && spec.argFlags?.includes(name) === true
    ? "one"
    : "no-match";
}

/** getopt processing ends at the first utility operand or at `--`. */
function scanOptions(
  args: PreparedArgv,
  start: number,
  spec: Extract<CommandLauncherSpec, { kind: "options" }>,
): LaunchBoundary[] {
  let index = start;
  while (index < args.argv.length) {
    const word = args.argv[index];
    if (!word.static) return [unknown("dynamic-word", index)];
    const { text } = word;
    if (text === "--") {
      index++;
      break;
    }
    if (text.length < 2 || !text.startsWith("-")) break;
    if (spec.stopFlags?.includes(text) === true) return [];
    const match = matchOption(text, spec);
    if (match === "no-match") return [unknown("unknown-option", index)];
    if (match === "two") {
      const boundary = operandBoundary(args, index, 1);
      if (boundary !== undefined) return [boundary];
      index++;
    }
    index++;
  }
  const command = args.argv.at(index);
  if (command !== undefined) {
    return [
      command.static
        ? { state: "located", commandIndex: index }
        : unknown("dynamic-word", index),
    ];
  }
  return spec.defaultCommand === undefined
    ? []
    : [{ state: "default", command: spec.defaultCommand }];
}

/** Primary arities keep action-shaped operands from being interpreted as actions. */
const findPrimaryOperands = new Set([
  "-amin",
  "-anewer",
  "-atime",
  "-cmin",
  "-cnewer",
  "-context",
  "-ctime",
  "-files0-from",
  "-fls",
  "-fprint",
  "-fprint0",
  "-fstype",
  "-gid",
  "-group",
  "-ilname",
  "-iname",
  "-inum",
  "-ipath",
  "-iregex",
  "-iwholename",
  "-links",
  "-lname",
  "-maxdepth",
  "-mindepth",
  "-mmin",
  "-mtime",
  "-name",
  "-newer",
  "-path",
  "-perm",
  "-printf",
  "-regex",
  "-regextype",
  "-samefile",
  "-size",
  "-type",
  "-uid",
  "-used",
  "-user",
  "-wholename",
  "-xtype",
]);

/** Expression words whose next argv field is outside the primary or operator. */
const findBarePrimariesAndOperators = new Set([
  "!",
  "(",
  ")",
  ",",
  "-a",
  "-and",
  "-d",
  "-daystart",
  "-delete",
  "-depth",
  "-empty",
  "-executable",
  "-false",
  "-follow",
  "-ignore_readdir_race",
  "-ls",
  "-mount",
  "-nogroup",
  "-noignore_readdir_race",
  "-noleaf",
  "-not",
  "-nouser",
  "-nowarn",
  "-o",
  "-or",
  "-print",
  "-print0",
  "-prune",
  "-quit",
  "-readable",
  "-true",
  "-warn",
  "-writable",
  "-xdev",
]);

/** Inside an exec primary, only its terminator has a structural role. */
function findActionBoundary(
  argv: readonly WordResolution[],
  actionIndex: number,
  batch: boolean,
): LaunchBoundary {
  const commandIndex = actionIndex + 1;
  let followsPlaceholder = false;
  for (let index = commandIndex; index < argv.length; index++) {
    const word = argv[index];
    if (!word.static) return unknown("dynamic-word", index);
    if (
      word.text === ";" ||
      (batch && word.text === "+" && followsPlaceholder)
    ) {
      return index === commandIndex
        ? unknown("missing-command", actionIndex)
        : { state: "located", commandIndex, endIndex: index };
    }
    followsPlaceholder = index > commandIndex && word.text === "{}";
  }
  return unknown(
    commandIndex === argv.length ? "missing-command" : "missing-terminator",
    actionIndex,
  );
}

/**
 * Walks GNU/POSIX find argv in order. The leading options, paths and expression
 * use distinct grammars. An uncertain boundary precludes locating later actions.
 */
function scanFind(
  args: PreparedArgv,
  start: number,
  spec: Extract<CommandLauncherSpec, { kind: "find" }>,
): LaunchBoundary[] {
  const { argv } = args;
  const launches: LaunchBoundary[] = [];
  let phase: "options" | "paths" | "expression" = "options";
  for (let index = start; index < argv.length; index++) {
    const word = argv[index];
    if (!word.static) return [...launches, unknown("dynamic-word", index)];
    const { text } = word;
    if (phase === "options") {
      if (
        text === "-H" ||
        text === "-L" ||
        text === "-P" ||
        /^-O\d+$/.test(text)
      )
        continue;
      if (text === "-D") {
        const boundary = operandBoundary(args, index, 1);
        if (boundary !== undefined) return [boundary];
        index++;
        continue;
      }
      phase = "paths";
      if (text === "--") continue;
    }
    if (phase === "paths") {
      if (
        (text.length < 2 || !text.startsWith("-")) &&
        text !== "!" &&
        text !== "("
      )
        continue;
      phase = "expression";
    }
    const batch = spec.batchActions?.includes(text) === true;
    if (batch || spec.execActions.includes(text)) {
      const boundary = findActionBoundary(argv, index, batch);
      launches.push(boundary);
      if (boundary.state !== "located" || boundary.endIndex === undefined)
        break;
      index = boundary.endIndex;
      continue;
    }
    if (findBarePrimariesAndOperators.has(text)) continue;
    if (
      text === "-help" ||
      text === "--help" ||
      text === "-version" ||
      text === "--version"
    )
      return [];
    const operands =
      text === "-fprintf"
        ? 2
        : findPrimaryOperands.has(text) || /^-newer[acmBt][acmBt]$/.test(text)
          ? 1
          : 0;
    if (operands === 0) return [...launches, unknown("unknown-option", index)];
    const boundary = operandBoundary(args, index, operands);
    if (boundary !== undefined) return [...launches, boundary];
    index += operands;
  }
  return launches;
}

/** Supplied launcher grammars either have complete declarative fields or fail at the API boundary. */
function validateLaunchers(table: unknown): void {
  if (!Array.isArray(table))
    throw new TypeError("commandLaunchers must be an array");
  const entries: readonly unknown[] = table;
  for (const [index, entry] of entries.entries()) {
    const context = `commandLaunchers[${String(index)}]`;
    if (
      entry === null ||
      typeof entry !== "object" ||
      !("kind" in entry) ||
      (entry.kind !== "options" && entry.kind !== "find")
    ) {
      throw new TypeError(`${context} must declare an options or find grammar`);
    }
    const fields =
      entry.kind === "options"
        ? ["names", "noArgFlags", "argFlags", "optionalArgFlags", "stopFlags"]
        : ["names", "execActions", "batchActions"];
    for (const field of fields) {
      const value: unknown = Reflect.get(entry, field);
      if (value === undefined && field !== "names" && field !== "execActions")
        continue;
      if (
        !Array.isArray(value) ||
        (field === "names" && value.length === 0) ||
        Array.from<unknown>(value).some(
          (entry) => typeof entry !== "string" || entry.length === 0,
        )
      ) {
        throw new TypeError(
          `${context}.${field} must contain nonempty strings`,
        );
      }
    }
    const defaultCommand: unknown = Reflect.get(entry, "defaultCommand");
    if (
      entry.kind === "options" &&
      defaultCommand !== undefined &&
      (typeof defaultCommand !== "string" || defaultCommand.length === 0)
    ) {
      throw new TypeError(
        `${context}.defaultCommand must be a nonempty string`,
      );
    }
  }
}

/**
 * Observes the command templates of a site's effective argument launcher, in
 * source order. Uses {@link resolveArgv0} assumptions for both the outer site and
 * the initial words of each launch. A site with no recognized effective launcher
 * or no launch action yields an empty list. An undecidable launcher option or
 * clause boundary yields an unknown observation after any earlier located actions.
 *
 * The default option grammar covers full GNU long option names, short clusters
 * and BSD operand-taking extensions. The find grammar covers GNU/POSIX primary
 * arities. Analysis describes argv boundaries without validating option values,
 * modeling launcher input, or predicting which expression branches execute.
 *
 * @throws TypeError for a malformed launcher table or a site with empty argv.
 * @public
 */
export function resolveCommandLaunches(
  site: CommandSite,
  options?: ResolveCommandLaunchesOptions,
): readonly CommandLaunch[] {
  const supplied = options?.commandLaunchers;
  if (supplied !== undefined) validateLaunchers(supplied);
  const specs = supplied ?? DEFAULT_COMMAND_LAUNCHERS;
  const args = prepareArgv0Resolution(site, options);
  const outer = args.resolve();
  if (!outer.effective.static) return [];
  const launcher = outer.effective.text;
  const spec =
    specs.find(({ names }) => names.includes(launcher)) ??
    (launcher.startsWith("/")
      ? specs.find(({ names }) =>
          names.includes(launcher.slice(launcher.lastIndexOf("/") + 1)),
        )
      : undefined);
  if (spec === undefined) return [];
  const launcherIndex = outer.chainIndices[outer.chainIndices.length - 1];
  const start =
    args.argv.findIndex(
      (_, index) => args.originalIndex(index) === launcherIndex,
    ) + 1;
  const launches =
    spec.kind === "options"
      ? scanOptions(args, start, spec)
      : scanFind(args, start, spec);
  return launches.map((launch) => {
    const base = { launcher, launcherIndex };
    if (launch.state === "default") return { ...base, ...launch };
    if (launch.state === "unknown")
      return {
        ...base,
        ...launch,
        atIndex: args.originalIndex(launch.atIndex),
      };
    return {
      ...base,
      state: "located",
      commandIndex: args.originalIndex(launch.commandIndex),
      ...(launch.endIndex === undefined
        ? {}
        : { endIndex: args.originalIndex(launch.endIndex) }),
      initialArgv0: args.resolve(launch.commandIndex, launch.endIndex),
    };
  });
}
