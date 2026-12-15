/** Locates initial command words in utilities that assemble their own invocations. */
import { deepFreeze } from "./deep-freeze.js";
import {
  PACKAGE_RUNNER_LAUNCHERS,
  PACKAGE_RUNNER_GRAMMARS,
  scanPackageRunner,
} from "./package-runners.js";
import {
  matchShortFlagCluster,
  prepareArgv0Resolution,
} from "./resolve-argv0.js";
import type {
  Argv0Resolution,
  ArgvOptionMatch,
  ResolveArgv0Options,
} from "./resolve-argv0.js";
import type { CommandSite } from "./enumerate-commands.js";

/**
 * Describes where an argument launcher takes its command words from.
 * Names match exact resolved text first, then the basename of an absolute path.
 * @public
 */
export type CommandLauncherSpec = {
  readonly names: readonly string[];
  /** Literal subcommand words in order. Package runners may read options before these words. */
  readonly subcommands?: readonly string[];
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
  | {
      /** Package-runner options and command operand semantics. */
      readonly kind: "package-runner";
      /** Documented runner grammar, shared by equivalent executable and subcommand forms. */
      readonly grammar:
        | "npx"
        | "npm-exec"
        | "pnpm-exec"
        | "pnpm-dlx"
        | "yarn-exec"
        | "yarn-dlx"
        | "bunx"
        | "uv-tool-run";
    }
);

/**
 * Frozen launcher grammars for POSIX, GNU findutils and common BSD `xargs`
 * option spellings, GNU/POSIX `find` execution primaries, and JavaScript and
 * Python package runners. The `pnpm exec` grammar follows pnpm 12, which reads
 * pnpm options before or after `exec` up to the utility word. Some pnpm 11
 * releases treat `-r` after `exec` as the utility. The `yarn exec` grammar
 * follows Yarn Berry, which forwards a `--` after the command as an argument.
 * Yarn Classic strips it. The npm grammar retains npm 11's option
 * abbreviations, which npm 12 rejects.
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
        "--max-args",
        "--max-procs",
        "--process-slot-var",
        "--max-chars",
      ],
      // GNU --max-lines takes an optional attached value. The -L spelling requires a value.
      optionalArgFlags: ["-e", "-i", "-l", "--eof", "--max-lines", "--replace"],
      stopFlags: ["--help", "--version"],
      defaultCommand: "echo",
    },
    {
      kind: "find",
      names: ["find"],
      execActions: ["-ok", "-okdir"],
      batchActions: ["-exec", "-execdir"],
    },
    ...PACKAGE_RUNNER_LAUNCHERS,
  ]);

/** Options for locating launches and following wrappers in their initial words. @public */
export interface ResolveCommandLaunchesOptions extends ResolveArgv0Options {
  /** Replacement launcher table. An empty array disables launcher recognition. */
  readonly commandLaunchers?: readonly CommandLauncherSpec[];
}

/** Why the observed words could not establish a launch boundary or utility. @public */
export type CommandLaunchUnknownReason =
  | "dynamic-word"
  | "unknown-option"
  | "missing-operand"
  | "missing-command"
  | "missing-terminator"
  | "multiple-placeholders"
  | "replacement-string"
  | "package-bin"
  | "embedded-command";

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
  /**
   * Source indices of package-runner command words, in invocation order, when
   * their positions are known. The first index may refer to a package or versioned
   * command operand. See `initialArgv0` for the resolved command name when located.
   */
  readonly argvIndices?: readonly number[];
} & (
  | {
      readonly state: "located";
      /** First initial command word, before following any wrappers. */
      readonly commandIndex: number;
      /** Exclusive end of the initial words. If present, this is the terminator's index. */
      readonly endIndex?: number;
      /**
       * External wrapper and interpreter resolution over the initial words. Chain indices refer to the
       * original site. `assignmentsSkipped` is zero because the launch starts inside
       * argv. An `xargs` replacement string can make a word needed by the wrapper
       * chain non-static. The observation does not resolve substituted text or
       * appended arguments.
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
      /** Word that prevents locating the launch, such as an input-dependent utility. */
      readonly atIndex: number;
    }
);

/** A launcher scan uses filtered argv indices until it attaches source provenance. @internal */
export type LaunchBoundary =
  | {
      readonly state: "located";
      readonly commandIndex: number;
      readonly endIndex?: number;
      /** First word after the utility known to contain the input replacement string. */
      readonly replacementIndex?: number;
      readonly argvIndices?: readonly number[];
      readonly commandText?: string;
    }
  | { readonly state: "default"; readonly command: string }
  | {
      readonly state: "unknown";
      readonly reason: CommandLaunchUnknownReason;
      readonly atIndex: number;
      readonly argvIndices?: readonly number[];
    };

type PreparedArgv = ReturnType<typeof prepareArgv0Resolution>;
type OptionsLauncher = Extract<CommandLauncherSpec, { kind: "options" }>;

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
  spec: OptionsLauncher,
): ArgvOptionMatch | undefined {
  if (spec.noArgFlags?.includes(text) === true) return { flag: text, words: 1 };
  if (spec.argFlags?.includes(text) === true) return { flag: text, words: 2 };
  if (!text.startsWith("--"))
    return matchShortFlagCluster(text, spec, spec.optionalArgFlags);
  return spec.optionalArgFlags?.includes(text) === true
    ? { flag: text, words: 1 }
    : matchAttachedLongOption(text, spec);
}

/** A literal option name and equals sign fix the operand boundary even when its value varies. */
function matchAttachedLongOption(
  text: string,
  spec: OptionsLauncher,
): ArgvOptionMatch | undefined {
  if (!text.startsWith("--")) return undefined;
  const equals = text.indexOf("=");
  if (equals === -1) return undefined;
  const flag = text.slice(0, equals);
  return spec.argFlags?.includes(flag) === true ||
    spec.optionalArgFlags?.includes(flag) === true
    ? { flag, words: 1, attached: text.slice(equals + 1) }
    : undefined;
}

/** A replacement selector supplies either a known marker or its unresolved source index. */
type ReplacementString =
  { readonly text: string } | { readonly atIndex: number };

/** Replacement applies to the utility template and to words the wrapper resolver may inspect. */
function locateOptionsCommand(
  args: PreparedArgv,
  commandIndex: number,
  replacement: ReplacementString | undefined,
): LaunchBoundary {
  if (!args.isSingleField(commandIndex))
    return unknown("dynamic-word", commandIndex);
  if (replacement === undefined) return { state: "located", commandIndex };
  if ("atIndex" in replacement)
    return unknown("replacement-string", replacement.atIndex);

  for (let index = commandIndex; index < args.argv.length; index++) {
    const word = args.argv[index];
    const facts = args.factsAt(index);
    const containsReplacement = word.static
      ? word.text.includes(replacement.text)
      : facts?.knownPrefix.includes(replacement.text) === true ||
        facts?.knownSuffix.includes(replacement.text) === true;
    if (containsReplacement) {
      return index === commandIndex
        ? unknown("replacement-string", index)
        : { state: "located", commandIndex, replacementIndex: index };
    }
  }
  return { state: "located", commandIndex };
}

/** getopt processing ends at the first utility operand or at `--`. */
function scanOptions(
  args: PreparedArgv,
  start: number,
  spec: OptionsLauncher,
): LaunchBoundary[] {
  let index = start;
  let replacement: ReplacementString | undefined;
  const tracksReplacement = spec.names.includes("xargs");
  while (index < args.argv.length) {
    const word = args.argv[index];
    let match: ArgvOptionMatch | undefined;
    if (word.static) {
      const { text } = word;
      if (text === "--") {
        index++;
        break;
      }
      if (text.length < 2 || !text.startsWith("-")) break;
      if (spec.stopFlags?.includes(text) === true) return [];
      match = matchOption(text, spec);
    } else if (args.isSingleField(index)) {
      match = matchAttachedLongOption(
        args.factsAt(index)?.knownPrefix ?? "",
        spec,
      );
    }
    if (match === undefined)
      return [unknown(word.static ? "unknown-option" : "dynamic-word", index)];
    if (match.words === 2) {
      const boundary = operandBoundary(args, index, 1);
      if (boundary !== undefined) return [boundary];
    }
    if (
      tracksReplacement &&
      (match.flag === "-I" || match.flag === "-i" || match.flag === "--replace")
    ) {
      const atIndex = index + match.words - 1;
      const operand = args.argv[atIndex];
      replacement = operand.static
        ? { text: match.words === 2 ? operand.text : (match.attached ?? "{}") }
        : { atIndex };
    }
    index += match.words;
  }
  if (index < args.argv.length) {
    return [locateOptionsCommand(args, index, replacement)];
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

/** Literal edges can rule out an exact match when an argv word has uncertain text. */
function couldEqual(args: PreparedArgv, index: number, text: string): boolean {
  const word = args.argv[index];
  if (word.static) return word.text === text;
  const facts = args.factsAt(index);
  return (
    text.startsWith(facts?.knownPrefix ?? "") &&
    text.endsWith(facts?.knownSuffix ?? "")
  );
}

/** A semicolon always ends the action. A batch plus requires exactly one placeholder. */
function findActionBoundary(
  args: PreparedArgv,
  actionIndex: number,
  batch: boolean,
): LaunchBoundary {
  const { argv } = args;
  const commandIndex = actionIndex + 1;
  let sawPlaceholder = false;
  let duplicatePlaceholder: number | undefined;
  let dynamicPlaceholder: number | undefined;
  for (let index = commandIndex; index < argv.length; index++) {
    const word = argv[index];
    if (
      !word.static &&
      (!args.isSingleField(index) || couldEqual(args, index, ";"))
    ) {
      return unknown("dynamic-word", index);
    }
    if (word.static && word.text === ";") {
      return index === commandIndex
        ? unknown("missing-command", actionIndex)
        : { state: "located", commandIndex, endIndex: index };
    }
    if (!batch) continue;
    if (
      index > commandIndex &&
      couldEqual(args, index, "+") &&
      couldEqual(args, index - 1, "{}")
    ) {
      if (!argv[index - 1].static) return unknown("dynamic-word", index - 1);
      if (!word.static) return unknown("dynamic-word", index);
      if (duplicatePlaceholder !== undefined)
        return unknown("multiple-placeholders", duplicatePlaceholder);
      if (dynamicPlaceholder !== undefined)
        return unknown("dynamic-word", dynamicPlaceholder);
      return { state: "located", commandIndex, endIndex: index };
    }
    // GNU counts placeholders embedded in arguments too. A dynamic word can
    // contain one even when its literal edges rule out a standalone {} field.
    if (!word.static) {
      dynamicPlaceholder ??= index;
    } else if (word.text.includes("{}")) {
      if (sawPlaceholder) duplicatePlaceholder ??= index;
      sawPlaceholder = true;
    }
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
        const debugFlags = argv[index + 1];
        if (!debugFlags.static) return [unknown("dynamic-word", index + 1)];
        if (debugFlags.text.split(",").includes("help")) return [];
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
      const boundary = findActionBoundary(args, index, batch);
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
      (entry.kind !== "options" &&
        entry.kind !== "find" &&
        entry.kind !== "package-runner")
    ) {
      throw new TypeError(`${context} must declare a launcher kind`);
    }
    const fields =
      entry.kind === "options"
        ? [
            "names",
            "subcommands",
            "noArgFlags",
            "argFlags",
            "optionalArgFlags",
            "stopFlags",
          ]
        : entry.kind === "find"
          ? ["names", "subcommands", "execActions", "batchActions"]
          : ["names", "subcommands"];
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
    if (entry.kind === "package-runner") {
      const grammar: unknown = Reflect.get(entry, "grammar");
      if (
        typeof grammar !== "string" ||
        !Object.hasOwn(PACKAGE_RUNNER_GRAMMARS, grammar)
      )
        throw new TypeError(
          `${context}.grammar must name a package-runner grammar`,
        );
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

/** Tries a named grammar after any literal subcommands that select it. */
function scanLauncher(
  args: PreparedArgv,
  start: number,
  spec: CommandLauncherSpec,
): ReturnType<typeof scanPackageRunner> {
  if (spec.kind === "package-runner")
    return scanPackageRunner(args, start, spec);
  for (const selector of spec.subcommands ?? []) {
    const word = args.argv.at(start);
    if (word === undefined || !couldEqual(args, start, selector))
      return undefined;
    if (!word.static) return [unknown("dynamic-word", start)];
    start++;
  }
  return spec.kind === "options"
    ? scanOptions(args, start, spec)
    : scanFind(args, start, spec);
}

/**
 * Observes the command templates of a site's effective argument launcher, in
 * source order. Uses {@link resolveArgv0} assumptions for both the outer site and
 * the initial words of each launch. Launch templates model executable lookup,
 * which excludes shell builtin wrappers. A site with no recognized effective launcher
 * or no launch action yields an empty list. An undecidable launcher option or
 * clause boundary yields an unknown observation after any earlier located actions.
 *
 * The default option grammar covers full GNU long option names, short clusters
 * and BSD operand-taking extensions. The find grammar covers GNU/POSIX primary
 * arities. Analysis describes argv boundaries without validating option values,
 * modeling launcher input, or predicting which expression branches execute.
 * The `xargs` model treats a utility word containing a replacement string as
 * input-dependent, since implementations such as BusyBox apply replacement to
 * that word as well as to arguments. It retains possible replacement when
 * batching options have implementation-dependent precedence.
 * Package-runner projections retain source indices even when runner options
 * are interspersed with command arguments. Package metadata and embedded
 * command strings can leave the selected binary unknown. For a package runner
 * selected by a subcommand, leading option uncertainty requires literal
 * evidence of the launch subcommand.
 *
 * @throws TypeError for a malformed launcher table or a site with empty argv.
 * @throws `ShAnalyzeInvalidWrapperSpecError` for a malformed
 * `transparentWrappers` or `embeddedCommandInterpreters` table.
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
  const launcherIndex = outer.chainIndices[outer.chainIndices.length - 1];
  const start =
    args.argv.findIndex(
      (_, index) => args.originalIndex(index) === launcherIndex,
    ) + 1;
  const exact = specs.filter(({ names }) => names.includes(launcher));
  const candidates =
    exact.length > 0 || !launcher.startsWith("/")
      ? exact
      : specs.filter(({ names }) =>
          names.includes(launcher.slice(launcher.lastIndexOf("/") + 1)),
        );
  let leadingUncertainty: LaunchBoundary | undefined;
  for (const spec of candidates) {
    const launches = scanLauncher(args, start, spec);
    if (launches === undefined) continue;
    if ("state" in launches) {
      leadingUncertainty ??= launches;
      continue;
    }
    return attachProvenance(args, launcher, launcherIndex, launches);
  }
  return leadingUncertainty === undefined
    ? []
    : attachProvenance(args, launcher, launcherIndex, [leadingUncertainty]);
}

/** Converts filtered launch positions back to the coordinates of the original site. */
function attachProvenance(
  args: PreparedArgv,
  launcher: string,
  launcherIndex: number,
  launches: readonly LaunchBoundary[],
): readonly CommandLaunch[] {
  return launches.map((launch) => {
    const base = { launcher, launcherIndex };
    if (launch.state === "default") return { ...base, ...launch };
    const argvIndices = launch.argvIndices?.map(args.originalIndex);
    if (launch.state === "unknown")
      return {
        ...base,
        state: "unknown",
        reason: launch.reason,
        atIndex: args.originalIndex(launch.atIndex),
        ...(argvIndices === undefined ? {} : { argvIndices }),
      };
    return {
      ...base,
      state: "located",
      commandIndex: args.originalIndex(launch.commandIndex),
      ...(launch.endIndex === undefined
        ? {}
        : { endIndex: args.originalIndex(launch.endIndex) }),
      ...(argvIndices === undefined ? {} : { argvIndices }),
      initialArgv0:
        launch.argvIndices === undefined
          ? args.resolve(
              launch.commandIndex,
              launch.endIndex,
              launch.replacementIndex,
            )
          : args.resolveProjection(launch.argvIndices, launch.commandText),
    };
  });
}
