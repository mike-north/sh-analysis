/**
 * Resolves command-word provenance through caller-configurable wrapper grammars.
 * Only operands with a known role may be skipped. Syntax facts never imply that
 * a command is safe, permitted, installed, or guaranteed to execute successfully.
 */
import { ShAnalyzeInvalidWrapperSpecError } from "./errors.js";
import {
  commandWordFacts,
  occupiesOneField,
  singleFieldAssignmentPrefix,
} from "./describe-word.js";
import type { WordFacts } from "./describe-word.js";
import { deepFreeze } from "./deep-freeze.js";
import { nodeArray } from "./node-helpers.js";
import { observedArrayNamerefs } from "./array-namerefs.js";
import type { Word } from "sh-ast";
import type { CommandSite } from "./enumerate-commands.js";
import type { ResolveWordOptions, WordResolution } from "./resolve-word.js";

/**
 * A data-only description of one "transparent wrapper" — a command whose
 * own argv0 is modeled as locating and re-executing another command (`env`, `sudo`, `nohup`, …).
 * {@link resolveArgv0} interprets every field here structurally (skip N
 * words, recognize this literal flag, …); adding a new `WrapperSpec` never
 * requires a code change to {@link resolveArgv0} itself — that's what makes
 * {@link DEFAULT_TRANSPARENT_WRAPPERS} data rather than a set of hardcoded
 * `if (name === 'env')` branches, and what lets a caller extend or replace
 * the table with their own project-specific wrappers (e.g. a `with-retry`
 * helper).
 *
 * Flags are matched using statically resolved text. A wrapper's assignment
 * grammar can also match a fixed scalar assignment prefix when the syntax
 * guarantees one field and only its value is uncertain.
 *
 * This shape may grow new optional fields in a **minor** release as this
 * analyzer models more wrapper flag conventions; existing fields' meaning
 * never changes.
 *
 * @public
 */
export interface WrapperSpec {
  /**
   * The command name that identifies this wrapper — e.g. `['env']`.
   * Matched only against a `static: true` word; see {@link WrapperSpec}'s
   * doc comment.
   *
   * Matching first searches the entire table for an exact name. Only when
   * no exact entry exists does it try an absolute path's final segment:
   *
   * 1. Its entire resolved text (after quote/escape removal) equals one of
   *    `names`: `env`, or a path a caller listed verbatim. An exact path
   *    entry takes precedence over a plain-name entry even if listed later.
   * 2. The spec does not declare {@link WrapperSpec.shellBuiltin | shellBuiltin: true},
   *    and the word is an **absolute path** (starts with `/`) whose final segment
   *    equals one of `names`: `/usr/bin/env`, `/usr/bin/sudo`, `/opt/x/nice`
   *    and `/usr//bin/env` resolve as `env`, `sudo` and `nice`. The chain
   *    keeps the word as written, so a consumer still sees the path.
   *
   * Relative paths and paths with a trailing slash do not use the
   * final-segment fallback. They can still match an explicitly listed name,
   * such as `./with-retry` or `/opt/with-retry/`. Custom plain names also
   * acquire absolute-path aliases unless `shellBuiltin: true`; a path-only
   * name does not acquire aliases for other paths with the same final segment.
   *
   * This is a lexical analysis assumption, not executable identity:
   * `PATH` is not consulted and the filesystem is not read. Without an
   * exact override, an unrelated executable named `/opt/mytools/env` uses
   * the `env` entry's grammar. The chain preserves the original path so
   * callers can apply their own policy. A word with an expansion
   * (`"$dir/env"`) is not `static` and is never matched.
   */
  readonly names: readonly string[];

  /**
   * Whether this wrapper represents a shell builtin rather than an external
   * utility. A path cannot reach a builtin: `/tmp/command` names an external
   * executable, so its arguments must not be interpreted as builtin operands.
   * When true, only exact entries in {@link WrapperSpec.names} match; the
   * absolute-path final-segment fallback is disabled. Explicitly listed path
   * entries still match exactly. False or omitted preserves utility matching.
   * The defaults mark `command`, `exec`, `builtin` and the Zsh precommand modifiers;
   * custom tables may mark their own builtins.
   *
   * A builtin is recognized only where the shell itself looks up the command.
   * `env command tool` runs an external program named `command`, so the chain
   * ends there. See {@link WrapperSpec.commandLookup}.
   */
  readonly shellBuiltin?: boolean;

  /**
   * How this wrapper finds the command it runs, which decides which entries
   * can match the next chain word:
   *
   * - `'shell'`: the shell's own lookup, so builtin wrappers still apply
   *   (Bash `command exec tool`).
   * - `'executable'`: an external program, so entries with
   *   {@link WrapperSpec.shellBuiltin | shellBuiltin: true} do not match
   *   (`env command tool`, Bash `exec command tool`).
   * - `'builtin'`: a shell builtin, so only entries with `shellBuiltin: true`
   *   match (Zsh `builtin command tool`).
   *
   * Omission keeps the lookup in effect for the wrapper's own name. Set
   * `'executable'` for an external utility. A shell function that runs `"$@"`
   * can omit it.
   */
  readonly commandLookup?: "shell" | "executable" | "builtin";

  /**
   * Overrides {@link WrapperSpec.commandLookup} in the listed dialects. For
   * example, `exec` finds an executable in Bash but still finds builtins in Zsh.
   */
  readonly commandLookupByDialect?: Readonly<
    Partial<
      Record<
        NonNullable<ResolveWordOptions["dialect"]>,
        "shell" | "executable" | "builtin"
      >
    >
  >;

  /**
   * Dialects in which this entry applies. Omission applies it always. Without
   * a known dialect, only entries that omit this field match.
   */
  readonly dialects?: readonly NonNullable<ResolveWordOptions["dialect"]>[];

  /**
   * Whether the name is a reserved word, recognized only when written without
   * quotes or escapes at the start of the command, or after another reserved
   * word. Shell assignments can follow it, as in `nocorrect A=1 tool`. Models Zsh `nocorrect`: in `noglob nocorrect tool` the shell looks
   * for a command named `nocorrect`. Defaults to false.
   */
  readonly reservedWord?: boolean;

  /**
   * Whether the wrapper takes no options, so that the next word is the command
   * even if it is `--` or starts with `-`. Zsh `noglob -- tool` runs a command
   * named `--`. Assignment and positional operand rules still apply. Defaults
   * to false.
   */
  readonly noOptions?: boolean;

  /**
   * Assignment-operand scanning grammar, independent of the wrapper's name.
   * Each preset defines both which words are assignments and where
   * option scanning stops; it does not model the utility's other options.
   *
   * - `'shell-identifier'`: the ASCII `NAME=value` rule before `--`;
   *   options may resume after an assignment.
   * - `'env'`: after options, consume words containing `=` (including after
   *   `--`). The first assignment ends option scanning permanently. Empty
   *   names (`=value`) produce `'ambiguous-assignment'` because GNU/glibc
   *   and BSD differ on whether they can be installed in the environment.
   * - `'sudo'`: before `--`, consume words containing `=` unless they start
   *   with `/` or `=`; option scanning may resume after each assignment.
   *
   * Active option parsing always takes precedence over utility assignments:
   * `--unset=NAME` is an option, whereas `env A=1 --unset=NAME cmd` treats
   * that same word as an assignment. Omission means no assignment-operand
   * grammar is assumed for this wrapper.
   */
  readonly assignmentOperands?: "shell-identifier" | "env" | "sudo";

  /**
   * When true, consume a lone `-` during option scanning or immediately
   * after `--`, and finish option scanning. This models GNU `env`'s legacy
   * spelling of `-i`. While options are active, any configured flag rule
   * matching `-` takes precedence. The configured assignment and positional
   * operand rules still apply to subsequent words. Defaults to false.
   */
  readonly loneDashEndsOptions?: boolean;

  /** Exact flag tokens that take no operand of their own (e.g. `-i`, `-c`). */
  readonly noArgFlags?: readonly string[];

  /**
   * A regular expression matched against a whole flag-position word for
   * flag *shapes* that aren't fixed strings — e.g. `nice`'s legacy attached
   * adjustment form (`nice -10 cmd`). Consumes no separate operand word,
   * like {@link WrapperSpec.noArgFlags}.
   */
  readonly noArgFlagPattern?: RegExp;

  /**
   * Exact flag tokens that take an operand (e.g. `-u user`, `-n 10`).
   * Recognized in every standard getopt-style form:
   *
   * - Separate word: `-u user` (both words skipped).
   * - Attached short form: `-uuser` (one word — everything after the flag
   *   character is the operand text, exactly like real getopt).
   * - Clustered with preceding no-operand short flags:
   *   `-Eu user`/`-Euuser` (`-E` from {@link WrapperSpec.noArgFlags},
   *   `-u` from here) — see {@link resolveArgv0}'s doc comment for the
   *   clustering algorithm.
   * - Attached long form (only for an entry starting with `--`):
   *   `--long-flag=value` (one word).
   *
   * An operand in its own word must supply exactly one argument. When it might
   * not (`sudo -u $user cmd`, `exec -a "$@" cmd`), the word after it could be
   * the operand, so the chain ends at the uncertain operand word.
   *
   * Any of these forms is recognized without a separate `WrapperSpec`
   * field — the shapes are derived structurally from `argFlags` and
   * `noArgFlags` together, matching how real short-option parsing works,
   * rather than needing to be spelled out per wrapper.
   */
  readonly argFlags?: readonly string[];

  /**
   * Exact flag tokens whose operand is optional and recognized only when
   * attached: `--preserve-env` and `--preserve-env=HOME`. The next word is
   * never consumed.
   */
  readonly optionalArgFlags?: readonly string[];

  /**
   * Exact {@link WrapperSpec.noArgFlags} tokens that the wrapper rejects when
   * a command follows, such as GNU `env -0`. Matched alone or in a short-flag
   * cluster. A command after one is reported as `'rejected-invocation'`.
   */
  readonly noCommandFlags?: readonly string[];

  /**
   * Exact flag tokens (and, for a `--`-prefixed entry, its attached
   * `--flag=value` form; for a short `-X` entry, its attached `-Xvalue`
   * form) that make the **whole** {@link resolveArgv0} resolution
   * unresolvable the moment they're seen, rather than being skipped like
   * {@link WrapperSpec.argFlags} or ending the chain normally like an
   * unrecognized word. For a flag whose *value itself* structurally embeds
   * the real command in a way no `WrapperSpec` field can name a fixed
   * "the wrapped command is word N" position for — e.g. `env -S string`
   * splices `string`'s own words into argv, so the real command is
   * *inside* that operand, not identifiable as a separate word at all (see
   * `env`'s table entry). Reported via
   * {@link Argv0Resolution.effective}'s `'embedded-command'` reason.
   */
  readonly unresolvableFlags?: readonly string[];

  /**
   * Exact flag tokens whose mere presence means this wrapper's own
   * invocation *is* the effective command — nothing after it is ever the
   * wrapped command, regardless of what other words follow. E.g.
   * `command -v rm` doesn't execute `rm` at all; it prints whether `rm`
   * is a recognized command name (Bash Reference Manual §4.1). Checked
   * independently of word position (not "the Nth flag"), and takes
   * precedence the moment it's seen — see `command`'s table entry.
   */
  readonly stopsChainFlags?: readonly string[];

  /**
   * The number of plain (non-flag, non-assignment-operand) words this
   * wrapper requires *before* the wrapped command word — e.g. `timeout`'s
   * mandatory `DURATION` operand (`timeout 10 rm -rf x`).
   */
  readonly positionalOperandsBeforeCommand?: number;

  /**
   * The syntax accepted for each positional operand before the command. When a
   * statically known operand does not match and a command follows, the result is
   * `'rejected-invocation'`: `timeout nope tool` fails without running `tool`.
   * Omission accepts any text.
   */
  readonly positionalOperandPattern?: RegExp;

  /**
   * Whether the first positional operand ends option parsing. Then a later
   * `--` or flag-shaped word is the command, as in `timeout 5 -- tool`, which
   * runs a command named `--`. Defaults to false.
   */
  readonly positionalOperandsEndOptions?: boolean;

  /**
   * Whether the wrapper rejects a command that no option precedes, reported as
   * `'rejected-invocation'` at the command word. GNU `stdbuf tool` fails
   * because it names no buffering mode. Defaults to false.
   */
  readonly requiresOption?: boolean;
}

/**
 * GNU timeout's DURATION: a nonnegative C `strtod` number with an optional
 * `s`, `m`, `h` or `d` suffix. `strtod` skips leading whitespace and accepts
 * hexadecimal and infinite values and negative zero. The decimal separator is
 * that of the C locale. Each digit run has one possible match, so checking a
 * long operand takes linear time.
 */
const TIMEOUT_DURATION =
  /^\s*(?:\+?(?:0[xX](?:[\da-fA-F]+(?:\.[\da-fA-F]*)?|\.[\da-fA-F]+)(?:[pP][+-]?\d+)?|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[iI][nN][fF](?:[iI][nN][iI][tT][yY])?)|-(?:0[xX](?:0+(?:\.0*)?|\.0+)(?:[pP][+-]?\d+)?|(?:0+(?:\.0*)?|\.0+)(?:[eE][+-]?\d+)?))[smhd]?$/;

/**
 * `sh-analysis`'s default {@link WrapperSpec} table — every entry's
 * flag/operand handling is hand-derived from that wrapper's own manual
 * page (or, for shell builtins, the Bash Reference Manual/POSIX Shell &
 * Utilities volume), cited per entry below, and cross-checked empirically
 * against the real utility where one was locally available (GNU coreutils
 * `env`/`nice` directly; `sudo` via `sudo -h`'s usage/option summary only
 * — never executed, per this package's "facts only" posture and basic
 * safety hygiene). This table is *data*, not policy: it names no
 * "dangerous" commands, makes no safety judgment, and a caller can freely
 * replace or extend it via {@link ResolveArgv0Options.transparentWrappers}
 * under the same explicit grammar contract.
 *
 * The GNU `env` entry enables {@link WrapperSpec.loneDashEndsOptions}.
 * It consumes one leading `-` after any options (including `--`), then
 * scans assignments followed by the utility.
 *
 * Frozen (including each entry object and its own array/regexp fields) so
 * immutability of this shared, module-scoped table is a contract, not just
 * a convention any importer happens to honor. Per-call wrapper options are
 * separate values and cannot mutate these shared defaults.
 *
 * `xargs` is deliberately **excluded**: unlike every entry here, `xargs`
 * doesn't simply re-exec a single wrapped command word it can point to
 * statically — it invokes `command [initial-arguments]` once per *batch*
 * of additional arguments assembled from its own stdin at run time
 * (batched per `-n`/`-L`/line-splitting rules, GNU xargs(1)). Treating it
 * as transparent would misrepresent what's actually invoked: the "wrapped
 * command" is only ever a syntactic *prefix* of the real, stdin-dependent
 * argv, and that prefix can itself be entirely absent (bare `xargs` reruns
 * each stdin-derived line as its own command). No `WrapperSpec` shape here
 * can honestly express that, so `xargs` is left for a caller to model
 * explicitly if their use case calls for it, rather than shipped as a
 * silently-wrong default.
 *
 * @see https://www.gnu.org/software/bash/manual/bash.html#Bourne-Shell-Builtins — `command`, `exec` (Bash Reference Manual §4.1)
 * @see https://pubs.opengroup.org/onlinepubs/9699919799/utilities/command.html — POSIX `command`
 * @see https://www.gnu.org/software/coreutils/manual/html_node/env-invocation.html — GNU coreutils `env`
 * @see https://pubs.opengroup.org/onlinepubs/9699919799/utilities/env.html — POSIX `env`
 * @see https://pubs.opengroup.org/onlinepubs/9699919799/utilities/nohup.html — POSIX `nohup`
 * @see https://www.gnu.org/software/coreutils/manual/html_node/nice-invocation.html — GNU coreutils `nice`
 * @see https://pubs.opengroup.org/onlinepubs/9699919799/utilities/nice.html — POSIX `nice`
 * @see https://pubs.opengroup.org/onlinepubs/9699919799/utilities/time.html — POSIX `time` utility (distinct from the bash `time` *reserved word*, which mvdan/sh models as a transparent `TimeClause` — see {@link WrapperSpec}'s `time` entry below)
 * @see https://www.gnu.org/software/coreutils/manual/html_node/timeout-invocation.html — GNU coreutils `timeout`
 * @see https://www.sudo.ws/docs/man/sudo.man/ — `sudo(8)`
 * @see https://www.gnu.org/software/findutils/manual/html_node/find_html/xargs-options.html — GNU `xargs` (why it's excluded, above)
 * @public
 */
export const DEFAULT_TRANSPARENT_WRAPPERS: readonly WrapperSpec[] = deepFreeze([
  // `command [-pVv] command_name [argument ...]` — Bash Reference Manual
  // §4.1 / POSIX `command`. `-p` takes no operand and doesn't change what
  // runs. `-v`/`-V`, however, make `command` itself *print* information
  // about `command_name` (its path, or a human-readable description)
  // rather than execute it at all — so `command -v rm x` never runs `rm`;
  // the effective command is `command` itself, regardless of what follows
  // (`stopsChainFlags`, not `noArgFlags` — see `WrapperSpec.stopsChainFlags`'s
  // doc comment).
  {
    names: ["command"],
    shellBuiltin: true,
    noArgFlags: ["-p"],
    stopsChainFlags: ["-v", "-V"],
    // Set explicitly so that `builtin command env tool` reaches `env` and `tool`.
    commandLookup: "shell",
    // Zsh `command noglob tool` looks for a program named `noglob`.
    commandLookupByDialect: { zsh: "executable" },
  },

  // `builtin name [arguments]` — Bash Reference Manual §4.2. It runs only
  // builtins, so `builtin env tool` fails rather than running `tool`. Whether
  // the last name is a builtin is not checked. The entry also applies in POSIX
  // mode, although dash has no `builtin`.
  { names: ["builtin"], shellBuiltin: true, commandLookup: "builtin" },

  // `exec [-cl] [-a name] [command [arguments]]` — Bash Reference Manual
  // §4.1. `-c`/`-l` take no operand; `-a name` supplies argv0 for the
  // wrapped command and takes `name` as its operand.
  {
    names: ["exec"],
    shellBuiltin: true,
    noArgFlags: ["-c", "-l"],
    argFlags: ["-a"],
    commandLookup: "executable",
    // mksh and Zsh `exec` still find builtins, unlike Bash and dash.
    commandLookupByDialect: { mksh: "shell", zsh: "shell" },
  },

  // `env [-i0v] [-u name] [-C dir] [name=value]... [utility
  // [argument...]]` — POSIX `env` (`-i`) plus GNU coreutils env(1)'s
  // commonly documented long/short forms. `VAR=val` operands preceding the
  // utility are `env`'s own environment-setting mechanism (distinct from
  // `CallExpr.Assigns`). `-S`/`--split-string` is deliberately *not* an
  // `argFlags` entry — see `unresolvableFlags` below.
  {
    names: ["env"],
    commandLookup: "executable",
    // GNU env v9.8 src/env.c and FreeBSD releng/14.3 usr.bin/env/env.c
    // scan strchr(word, '=') after getopt; options never resume afterward.
    // https://github.com/coreutils/coreutils/blob/v9.8/src/env.c#L797
    // https://github.com/freebsd/freebsd-src/blob/releng/14.3/usr.bin/env/env.c#L188
    assignmentOperands: "env",
    loneDashEndsOptions: true,
    noArgFlags: ["-i", "--ignore-environment", "-0", "--null", "-v", "--debug"],
    argFlags: ["-u", "--unset", "-C", "--chdir"],
    // GNU env exits with "cannot specify --null (-0) with command".
    noCommandFlags: ["-0", "--null"],
    // GNU env(1) `-S`/`--split-string=S`: processes and splits `S` into
    // separate arguments, splicing them into the invoked command's argv
    // (documented use: shebang lines with multiple arguments) — verified
    // empirically: `env -S 'echo hello world'` runs `echo` with args
    // `hello`, `world`, not a command literally named by the operand text.
    // The real wrapped command therefore lives *inside* `S`'s own text,
    // not at a fixed "next word" position this table can name — reporting
    // *any* word here as effective (the flag, `S`'s value, or whatever
    // word happens to follow) would be a guess, not a fact. `resolveArgv0`
    // stops here with `reason: 'embedded-command'` instead.
    unresolvableFlags: ["-S", "--split-string"],
  },

  // `nohup utility [argument...]` — POSIX `nohup`. No documented options
  // besides the utility itself; the word right after `nohup` is always
  // the wrapped command.
  { names: ["nohup"], commandLookup: "executable" },

  // `nice [-n adjustment] utility [argument...]` (GNU coreutils nice(1))
  // or the POSIX legacy attached form `nice -increment utility` (POSIX
  // `nice`, e.g. `nice -19 cmd`). `noArgFlagPattern` recognizes the
  // attached numeric form; `-n`/`--adjustment` take the adjustment as a
  // separate operand word, or attached (`-n10`, verified empirically
  // against GNU coreutils nice(1) — `nice -n10 cmd` runs `cmd`).
  {
    names: ["nice"],
    commandLookup: "executable",
    argFlags: ["-n", "--adjustment"],
    noArgFlagPattern: /^-\d+$/,
  },

  // `time [-p] utility [argument...]` — the *standalone* `time(1)` utility
  // (POSIX), not bash's `time` reserved word: mvdan/sh always parses a
  // statement-initial, unquoted `time` as a `TimeClause` node (see
  // `enumerate-commands.ts`'s doc comment — `enumerateCommands` treats it
  // as transparent and never emits a `CallExpr`/`CommandSite` for it), so
  // this entry only ever matches an argv0 word reading literally `time`
  // that reached `CallExpr.Args` some other way (quoted — `"time" cmd`
  // suppresses reserved-word recognition — or as another wrapper's
  // operand, e.g. `env time cmd`). `-p` (POSIX) and GNU time(1)'s
  // `--verbose`/`--portability` take no operand; `-o file`/`-f format`
  // (GNU) take one.
  {
    names: ["time"],
    commandLookup: "executable",
    noArgFlags: ["-p", "--verbose", "--portability"],
    argFlags: ["-o", "--output", "-f", "--format"],
  },

  // `timeout [OPTION] DURATION COMMAND [ARG]...` — GNU coreutils
  // timeout(1). `--preserve-status`/`--foreground`/`-v` take no operand;
  // `-k`/`-s` take one; `DURATION` is a single mandatory positional
  // operand before the wrapped command, regardless of how many flags
  // precede it. Its getopt string starts with `+`, so option parsing ends at
  // DURATION, and an invalid DURATION exits before running anything.
  // https://github.com/coreutils/coreutils/blob/v9.8/src/timeout.c
  {
    names: ["timeout"],
    commandLookup: "executable",
    noArgFlags: ["--preserve-status", "--foreground", "-v", "--verbose"],
    argFlags: ["-k", "--kill-after", "-s", "--signal"],
    positionalOperandsBeforeCommand: 1,
    positionalOperandPattern: TIMEOUT_DURATION,
    positionalOperandsEndOptions: true,
  },

  // `stdbuf OPTION... COMMAND` — GNU coreutils stdbuf(1). Each option takes a
  // buffering mode, and at least one is required. The mode is not checked.
  // https://www.gnu.org/software/coreutils/manual/html_node/stdbuf-invocation.html
  {
    names: ["stdbuf"],
    commandLookup: "executable",
    argFlags: ["-i", "--input", "-o", "--output", "-e", "--error"],
    requiresOption: true,
  },

  // sudo(8). Only option forms that are documented (verified against real
  // `sudo -h` usage/option output) to still be followed by a command are
  // modeled: `-A`/`-b`/`-E`/`-H`/`-k`/`-n`/`-P`/`-S` take no operand;
  // `-g group`/`-p prompt`/`-u user` take one, in any getopt-standard
  // attached/clustered form (e.g. `-ualice`, `-Eu alice`). Their documented
  // long forms are modeled too, with `--preserve-env[=list]` taking only an
  // attached list. Deliberately
  // excludes `-e`/`-i`/`-l`/`-s`/`-v`/`-K` — sudo(8) documents these as
  // changing sudo's *mode* (edit, login shell, list, shell, validate,
  // reset) such that no ordinary "wrapped command" word necessarily
  // follows at all; modeling them as transparent would risk guessing a
  // command that isn't really there. Also deliberately excludes
  // `-D`/`--chdir`, `-C`/`--close-from`, `-R`/`--chroot`,
  // `-T`/`--command-timeout`, `-h`/`--host`, `-U`/`--other-user`,
  // and every other option `sudo -h` documents
  // that this table doesn't name above — an unrecognized flag-shaped word
  // now correctly makes the whole resolution unresolvable (see
  // `resolveArgv0`'s doc comment) rather than being silently misidentified
  // as the wrapped command, so leaving these unmodeled is safe, not a gap.
  // `VAR=value` operands before the command are sudo's own
  // environment-setting mechanism, "similar to env" per sudo(8).
  {
    names: ["sudo"],
    commandLookup: "executable",
    // is_envar rejects '/' and '=' prefixes; !got_end_of_args prevents
    // assignments after --, while the enclosing loop resumes getopt.
    // https://github.com/sudo-project/sudo/blob/v1.9.17p2/src/parse_args.c#L263
    assignmentOperands: "sudo",
    noArgFlags: [
      "-A",
      "--askpass",
      "-b",
      "--background",
      "-E",
      "-H",
      "--set-home",
      "-k",
      "--reset-timestamp",
      "-n",
      "--non-interactive",
      "-P",
      "--preserve-groups",
      "-S",
      "--stdin",
    ],
    argFlags: ["-g", "--group", "-p", "--prompt", "-u", "--user"],
    optionalArgFlags: ["--preserve-env"],
  },

  // Zsh precommand modifiers, checked against zsh 5.9. `exec`, `command` and
  // `builtin` above are modifiers too. `noglob` and `-` have no options:
  // `noglob -- tool` runs `--`.
  // https://zsh.sourceforge.io/Doc/Release/Shell-Grammar.html#Precommand-Modifiers
  {
    names: ["noglob", "-"],
    dialects: ["zsh"],
    shellBuiltin: true,
    noOptions: true,
    commandLookup: "shell",
  },
  {
    names: ["nocorrect"],
    dialects: ["zsh"],
    shellBuiltin: true,
    reservedWord: true,
    noOptions: true,
    commandLookup: "shell",
  },
]);

/**
 * A data-only description of one shell interpreter whose `-c` option makes the
 * next operand a command string run by that shell (`bash -c 'rm x'`). Like
 * `env -S`, the command that runs lives *inside* an operand, so
 * {@link resolveArgv0} reports `'embedded-command'` instead of the
 * interpreter's own name as the effective command.
 * The selector `c` is reserved: exact-token fields (`noOperandLongOptions`,
 * `operandLongOptions`, `optionTerminatorWords`) cannot contain `-c`.
 *
 * Only the option grammar needed to decide *whether `-c` is an option* is
 * described: which options consume an operand word (so that `-o c` or
 * `-o pipefail -c` are not misread) and where option parsing ends. Everything
 * else about the interpreter — what its other options mean, whether a given
 * option name is valid — is irrelevant to that decision and unmodeled; an
 * invalid invocation that a real shell would reject is still reported
 * conservatively, since nothing is guessed about what it would run.
 *
 * Option parsing ends at the first statically known word that is not an
 * option, at `--`, at a lone `-`, or at a table-defined terminator; afterwards
 * a word shaped like `-c` is an ordinary script operand. A dynamic word in
 * option position leaves the question undecidable, so scanning stops and the interpreter is reported
 * exactly as before (its own static name). In that case `static: true` means
 * only that the interpreter's name is known; it does not mean the command is a
 * plain shell invocation, because `bash "$f" -c x` runs `x` when `$f` is `-x`.
 *
 * This shape may grow new optional fields in a **minor** release; existing
 * fields' meaning never changes.
 *
 * @public
 */
export interface EmbeddedCommandInterpreterSpec {
  /**
   * The interpreter's name, matched against a static command word's final
   * path segment: `bash`, `/bin/bash` and `/usr/local/bin/bash` all match
   * `['bash']`. Only the command word is reduced to its final segment;
   * entries containing `/` (such as `['/bin/bash']`) are rejected with
   * {@link ShAnalyzeInvalidWrapperSpecError}. Use `['bash']` to recognize
   * path-qualified invocations. The first entry containing the segment wins.
   *
   * Unlike {@link WrapperSpec.names}, which tries exact names first and
   * falls back to the final segment only for absolute paths, interpreter
   * matching uses only the final segment, including for relative paths
   * such as `./bash`. The question here is whether a command string is
   * embedded, not which executable would be located.
   */
  readonly names: readonly string[];

  /**
   * Single option letters (without a sign) that take a name or value operand
   * under both `-` and `+`, e.g. `['o']` for `-o pipefail` / `+o pipefail`.
   * A letter listed here never selects the command string itself, so
   * `bash -o c script` keeps `c` as an option *name*.
   * The selector `c` is reserved and cannot be listed as an operand option;
   * conflicting entries throw {@link ShAnalyzeInvalidWrapperSpecError}.
   */
  readonly operandOptions: readonly string[];

  /**
   * How an {@link EmbeddedCommandInterpreterSpec.operandOptions} letter
   * receives its operand inside a clustered word:
   *
   * - `'separate-word'` — always the next word; remaining letters in the
   *   cluster are still options (`bash -oc errexit 'cmd'` is `-o errexit -c`).
   * - `'rest-of-cluster'` — the remainder of the word if any, else the next
   *   word; later letters in the same word are part of the operand
   *   (`zsh -oc` names an option `c`).
   */
  readonly operandAttachment: "separate-word" | "rest-of-cluster";

  /**
   * Letters from {@link EmbeddedCommandInterpreterSpec.operandOptions} whose
   * separate operand may be omitted before a word beginning with `-` or `+`.
   * An attached operand still belongs to the option. For example, ksh93u+
   * treats `-o -c cmd` and `+o -c cmd` as an operand-free option listing
   * followed by `-c`; bash, dash and zsh consume `-c` as the option name.
   * A dynamic potential operand makes this distinction undecidable.
   */
  readonly optionalOperandOptions?: readonly string[];

  /**
   * No-operand letters that end option scanning after the current cluster,
   * under either sign. Remaining letters in that cluster still take effect:
   * zsh's `-b -c script` runs the file `-c`, but `-bc cmd` selects a string.
   * These letters must not include `c` or an operand-taking letter.
   */
  readonly optionTerminatorLetters?: readonly string[];

  /**
   * Additional whole words that end option scanning, like zsh's `+` and `+-`.
   * The terminator is not a command string; an already-selected `-c` needs
   * a following word. `--` and a lone `-` are always terminators.
   */
  readonly optionTerminatorWords?: readonly string[];

  /**
   * Exact long-option words that take a separate operand, recognized before
   * short-option clusters regardless of prefix: bash's `--rcfile FILE` and
   * `-rcfile FILE`, or zsh's `--emulate sh`. A dynamic operand stops scanning
   * because its expansion may produce multiple actual arguments.
   */
  readonly operandLongOptions?: readonly string[];

  /**
   * Exact long-option words with no operand, recognized before short-option
   * clusters. Bash's `-restricted` and `-noprofile` are whole long options,
   * not clusters containing `c` or `o`. Unlisted `--name` / `+-name` words
   * are also treated as operand-free; option validity is not checked.
   */
  readonly noOperandLongOptions?: readonly string[];

  /**
   * `true` if the interpreter also treats `+c` as selecting the command
   * string. Other shells do not select command mode with `+c`.
   */
  readonly plusCSelectsCommand?: boolean;
}

/**
 * Bash's operand-free single-dash long options from the 5.3.9 and Apple 3.2.57
 * help listings. Their internal letters must not select `-c` or consume an
 * option-name operand. Bash-backed `sh` needs the same spelling recognition.
 */
const BASH_SINGLE_DASH_FLAGS = [
  "-debug",
  "-debugger",
  "-dump-po-strings",
  "-dump-strings",
  "-help",
  "-login",
  "-noediting",
  "-noprofile",
  "-norc",
  "-posix",
  "-pretty-print",
  "-protected",
  "-restricted",
  "-verbose",
  "-version",
  "-wordexp",
] as const;

/**
 * `sh-analysis`'s default {@link EmbeddedCommandInterpreterSpec} table:
 * the shells whose `-c` option makes {@link resolveArgv0} report
 * `'embedded-command'`. Each entry's option grammar is hand-derived from the
 * cited manual. Basic clusters and required operands were cross-checked on
 * Linux bash 5.2.21, dash 0.5.12, zsh 5.9, ksh93u+m 1.0.8 and mksh R59.
 * Long-option, termination and omitted-operand cases were checked on macOS
 * bash 5.3.9 and 3.2.57 (also `/bin/sh`), Apple dash-16, zsh 5.9 and ksh93u+
 * AJM 2012-08-01. Omitted `-o`/`+o` operands before another signed option
 * were confirmed only on that ksh93u+ build, not ksh93u+m or mksh. Builds can
 * differ: macOS's ksh93u+ differs from the cited 93u+m for `ksh -o c "echo X"`.
 * The `sh` entry also models bash's long options because `sh` can be bash.
 * Named options that change the option grammar itself (such as zsh's
 * `shoptionletters`) are not interpreted; a custom table is needed for that
 * grammar. It is data, not policy:
 * it names no dangerous commands and a caller can replace or extend it via
 * {@link ResolveArgv0Options.embeddedCommandInterpreters}; an empty array
 * restores the behavior in which an interpreter is an ordinary effective
 * command.
 *
 * Frozen, including each entry and its arrays.
 *
 * @see https://www.gnu.org/software/bash/manual/bash.html#Invoking-Bash — bash
 * @see https://pubs.opengroup.org/onlinepubs/9699919799/utilities/sh.html — POSIX `sh`
 * @see https://man7.org/linux/man-pages/man1/dash.1.html — dash(1)
 * @see https://zsh.sourceforge.io/Doc/Release/Invocation-and-Startup.html — zsh
 * @see https://github.com/ksh93/ksh — ksh93u+m `sh(1)`
 * @see https://man.mirbsd.org/mksh.1 — mksh(1)
 * @public
 */
export const DEFAULT_EMBEDDED_COMMAND_INTERPRETERS: readonly EmbeddedCommandInterpreterSpec[] =
  deepFreeze([
    // bash(1) INVOCATION/OPTIONS: `-o option` and `-O shopt_option` each take
    // the next word, and in a cluster the operands are taken in order from
    // the following words (`-oc errexit 'cmd'` runs `cmd`). `--rcfile` and
    // `--init-file` take a file. `+c` is accepted as `-c`.
    {
      names: ["bash"],
      operandOptions: ["o", "O"],
      operandAttachment: "separate-word",
      operandLongOptions: ["--rcfile", "--init-file", "-rcfile", "-init-file"],
      noOperandLongOptions: BASH_SINGLE_DASH_FLAGS,
      plusCSelectsCommand: true,
    },
    // POSIX `sh`: `-o option` is the only portable operand option. `sh` is
    // bash, dash or another shell depending on the system, so this entry
    // models the superset: `-O` and bash's `--rcfile`/`--init-file` take an
    // operand so that a bash-backed `sh -O extglob -c` or `sh --rcfile f -c`
    // is not misread (dash rejects them, and rejecting means nothing runs).
    {
      names: ["sh"],
      operandOptions: ["o", "O"],
      operandAttachment: "separate-word",
      operandLongOptions: ["--rcfile", "--init-file", "-rcfile", "-init-file"],
      noOperandLongOptions: BASH_SINGLE_DASH_FLAGS,
      plusCSelectsCommand: true,
    },
    // dash(1): `-o option` takes the next word, even within a cluster.
    {
      names: ["dash"],
      operandOptions: ["o"],
      operandAttachment: "separate-word",
      plusCSelectsCommand: true,
    },
    // zsh 5.9: `-o option` takes an attached or separate name; --emulate
    // and +-emulate consume a mode. Native -b/+b end options after their
    // cluster; a stacked '-' and the whole words '+' / '+-' also end them.
    {
      names: ["zsh"],
      operandOptions: ["o"],
      operandAttachment: "rest-of-cluster",
      operandLongOptions: ["--emulate", "+-emulate"],
      optionTerminatorLetters: ["b", "-"],
      optionTerminatorWords: ["+", "+-"],
      plusCSelectsCommand: true,
    },
    // ksh93u+ AJM 2012-08-01: a separate -o/+o name is omitted when the
    // next word starts with either sign. Attached names still consume the
    // rest of the cluster. +c disables command mode rather than selecting a
    // string (Apple 93u+ and Linux 93u+m); clearing a prior -c is unmodeled.
    // Apple -R consumes a cross-reference database path; Linux rejects -R.
    {
      names: ["ksh", "ksh93"],
      operandOptions: ["o", "R"],
      operandAttachment: "rest-of-cluster",
      optionalOperandOptions: ["o"],
      optionTerminatorWords: ["+"],
      plusCSelectsCommand: false,
    },
    // mksh R59: -o names attach to the cluster or consume the next word;
    // +c does not select a command string. No omitted-operand rule is assumed.
    {
      names: ["mksh"],
      operandOptions: ["o"],
      operandAttachment: "rest-of-cluster",
    },
  ]);

/**
 * Options accepted by {@link resolveArgv0}.
 *
 * @public
 */
export interface ResolveArgv0Options {
  /**
   * Override the dialect used to observe arguments. Omission uses the
   * site's dialect when present and its historical resolutions otherwise.
   */
  readonly dialect?: NonNullable<ResolveWordOptions["dialect"]>;

  /**
   * The transparent-wrapper table to follow. Defaults to
   * {@link DEFAULT_TRANSPARENT_WRAPPERS}. Pass a replacement array to drop
   * a default entry entirely (that wrapper is then treated as an ordinary,
   * non-transparent effective command), or add project-specific entries
   * (e.g. a `with-retry` wrapper) — the table is plain data, not baked-in
   * policy.
   *
   * Only omission or `undefined` selects defaults; an empty array deliberately
   * disables wrapper following. A supplied table must be an array with a valid
   * non-null object at every position, and flag arrays must contain strings in
   * every slot. Non-array containers (including `null`), missing table/field
   * elements and malformed entries throw {@link ShAnalyzeInvalidWrapperSpecError}
   * before command matching rather than becoming defaults or native failures.
   */
  readonly transparentWrappers?: readonly WrapperSpec[];

  /**
   * The shell interpreters whose `-c` operand is reported as an
   * `'embedded-command'`. Defaults to
   * {@link DEFAULT_EMBEDDED_COMMAND_INTERPRETERS}. Pass a replacement array to
   * add or drop interpreters; an empty array disables the behavior, so every
   * interpreter resolves as an ordinary effective command.
   *
   * Validated at the {@link resolveArgv0} boundary like
   * {@link ResolveArgv0Options.transparentWrappers}: the table must be an
   * array. A non-array value (including `null`) or malformed entry throws
   * {@link ShAnalyzeInvalidWrapperSpecError}; only `undefined` uses defaults.
   */
  readonly embeddedCommandInterpreters?: readonly EmbeddedCommandInterpreterSpec[];
}

/**
 * Why {@link resolveArgv0} couldn't identify a single, definite effective
 * command — distinct from {@link WordResolutionReason}, which is about why
 * one *word*'s text is unknowable at the shell-syntax level (an expansion,
 * a glob, …). `Argv0UnresolvedReason` describes uncertainty introduced by
 * wrapper, interpreter, or launcher semantics:
 *
 * - `'unknown-flag'` — a statically known word shaped like a flag (starts
 *   with `-`, isn't exactly `--`) for the wrapper currently being
 *   followed, but that doesn't match any flag/operand shape
 *   {@link WrapperSpec} recognizes for it. Never guessed through as the
 *   wrapped command — see {@link resolveArgv0}'s doc comment.
 * - `'embedded-command'` — a wrapper flag whose value structurally embeds
 *   the real command rather than naming it as a separate word (e.g.
 *   `env -S 'rm -rf /'` — see {@link WrapperSpec.unresolvableFlags}'s doc
 *   comment), or a shell interpreter's `-c` option (`bash -c 'rm x'`, see
 *   {@link EmbeddedCommandInterpreterSpec}). In both cases the chain's
 *   second-to-last element is the wrapper or interpreter word, so its name
 *   stays available.
 * - `'ambiguous-assignment'` — a statically known assignment operand whose
 *   acceptance differs across supported utility implementations, such as
 *   `env =value cmd` (GNU/glibc accepts an empty name; BSD rejects it).
 *   Neither the following command nor the operand itself is guessed as
 *   the effective command.
 * - `'rejected-invocation'` — the wrapper reports a usage error instead of
 *   running the command after it: `timeout nope tool` (invalid duration) or
 *   GNU `env -0 tool`. The chain index identifies the operand or flag at fault.
 * - `'replacement-string'` — an `xargs` template word needed to follow a
 *   wrapper chain contains the launcher’s input replacement string.
 *
 * This union may grow in a **minor** release (mirroring
 * `WordResolutionReason`'s and `CommandContext`'s semver policy in
 * `resolve-word.ts`/`enumerate-commands.ts`) — a reason this version
 * doesn't yet know about only ever accompanies `static: false`; an
 * exhaustive `switch` should still include a `default` case.
 *
 * @public
 */
export type Argv0UnresolvedReason =
  | "unknown-flag"
  | "embedded-command"
  | "ambiguous-assignment"
  | "rejected-invocation"
  | "replacement-string";

/**
 * A word position {@link resolveArgv0} could not resolve to either a known
 * static text or one of {@link WordResolution}'s own `static: false`
 * reasons — see {@link Argv0UnresolvedReason}'s doc comment. Shares
 * `WordResolution`'s `static: false` discriminant shape by design, so a
 * consumer that only branches on `.static` treats it identically to any
 * other unresolvable word.
 *
 * @public
 */
export interface Argv0UnresolvedWord {
  readonly static: false;
  readonly reason: Argv0UnresolvedReason;
}

/**
 * The result of statically resolving one position in an
 * {@link Argv0Resolution.chain}: either an ordinary {@link WordResolution}
 * (from `resolveWord`) or an {@link Argv0UnresolvedWord} (a `resolveArgv0`-
 * level "we don't know", distinct from any reason `resolveWord` itself
 * would report).
 *
 * @public
 */
export type Argv0ChainWord = WordResolution | Argv0UnresolvedWord;

/**
 * The result of following a {@link CommandSite}'s argv0 through zero or
 * more transparent wrapper assumptions to an observed command word.
 * Facts only — no safety verdict; see {@link resolveArgv0}'s doc comment.
 *
 * @public
 */
export interface Argv0Resolution {
  /**
   * Every word resolved along the way, outermost wrapper first, ending
   * with {@link Argv0Resolution.effective} — e.g. for
   * `nohup env A=1 command rm x` this is the four resolutions for
   * `nohup`, `env`, `command`, `rm`, in that order. Always has at least
   * one element.
   */
  readonly chain: readonly Argv0ChainWord[];

  /**
   * Indices into the input {@link CommandSite.argv}, one for each corresponding
   * {@link Argv0Resolution.chain} entry. The arrays always have the same nonzero
   * length. Ordinary entries identify their original word; synthesized failures
   * identify the triggering flag or ambiguous assignment operand instead.
   * Repeated word text does not collapse distinct argument positions.
   *
   * For a resolved effective command, its original argument words start
   * after the last chain index. A dialect-aware scan skips zero-field words
   * while keeping all indices relative to the original site. Sites from
   * {@link enumerateCommands} align argv directly with `site.node.Args`, retaining
   * null slots as unsupported word resolutions, so the same indices select syntax
   * Words. A synthetic failure does not identify a command or its arguments.
   * When wrapper scanning stops or runs out of operands, the existing result
   * remains the wrapper word and its index; no missing command is invented.
   */
  readonly chainIndices: readonly number[];

  /**
   * The last element of {@link Argv0Resolution.chain} — the effective
   * command, or, if resolution hit a statically-unknowable word anywhere
   * along the chain (an expansion, a glob, an unrecognized flag, an
   * embedded-command operand, …), that unknowable result itself.
   * A `static: false` word of unknown role stops the chain. When one is
   * reached (whether at argv0, several wrappers deep, or synthesized by
   * `resolveArgv0` itself for an unrecognized flag), it becomes
   * `effective`. This makes `sudo -u x "$prog"` report an unknowable
   * effective command rather than silently treating `sudo` itself as the
   * answer, and makes `sudo -D /tmp rm x` (an unrecognized `sudo` flag)
   * report `'unknown-flag'` rather than misreporting `rm` — or, worse,
   * `/tmp` — as the effective command.
   */
  readonly effective: Argv0ChainWord;

  /**
   * The number of `VAR=val` shell-assignment prefixes on the `CallExpr`
   * itself (`CommandSite.node.Assigns`, e.g. the `FOO=bar` in
   * `FOO=bar rm x`) that were skipped to reach argv0. This is a distinct
   * mechanism from a wrapper's own `VAR=val` *operands* (e.g. `env`'s or
   * `sudo`'s, see {@link WrapperSpec.assignmentOperands}) — always
   * exactly `CommandSite.node.Assigns`'s length for a direct {@link resolveArgv0}
   * call, independent of the wrapper chain found afterward.
   */
  readonly assignmentsSkipped: number;
}

/** `true` iff `text` is shaped like a shell assignment operand (`NAME=...`). */
function isAssignmentShapedText(text: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(text);
}

/** `true` iff `text` is a `--long-flag=value` attached form of one of `flags`. */
function matchesAttachedLongFlag(
  text: string,
  flags: readonly string[],
): boolean {
  return flags.some(
    (flag) => flag.startsWith("--") && text.startsWith(`${flag}=`),
  );
}

/**
 * `true` iff `text` is shaped like a command-line flag: starts with `-`
 * but isn't exactly `--` (the end-of-options marker, handled separately)
 * or a bare `-` (POSIX reserves a lone `-` as an ordinary operand — e.g.
 * "read from stdin" — never an option, so it is not flag-shaped here
 * either).
 */
function looksLikeFlag(text: string): boolean {
  return text.length > 1 && text.startsWith("-") && text !== "--";
}

/**
 * `true` iff `text` matches one of `flags` for {@link WrapperSpec}'s
 * "whole-token or attached-value" fields ({@link WrapperSpec.unresolvableFlags},
 * {@link WrapperSpec.stopsChainFlags}): an exact match, a `--flag=value`
 * attached form for a `--`-prefixed entry, or a `-Xvalue` attached form
 * for a 2-character short entry. Unlike {@link WrapperSpec.argFlags}, this
 * does not participate in short-flag *clustering* (see
 * {@link matchShortFlagCluster}'s doc comment) — a flag combined into a
 * cluster with other short flags (e.g. hypothetically `-iS'cmd'` for
 * `env`) falls through to the generic unknown-flag path instead of this
 * more specific one; still fails closed, just with a less specific reason.
 */
function matchesWholeOrAttachedFlag(
  text: string,
  flags: readonly string[],
): boolean {
  return flags.some((flag) => {
    if (text === flag) {
      return true;
    }
    if (flag.startsWith("--")) {
      return text.startsWith(`${flag}=`);
    }
    return (
      flag.length === 2 && text.startsWith(flag) && text.length > flag.length
    );
  });
}

/** The option ending a token and its operand, with the number of argv words consumed. @internal */
export interface ArgvOptionMatch {
  readonly flag: string;
  readonly words: 1 | 2;
  readonly attached?: string;
}

/**
 * Recognizes a short-option cluster/attached form for `text` against
 * `spec`'s `noArgFlags`/`argFlags` — the getopt-standard shapes
 * {@link WrapperSpec.argFlags}'s doc comment documents:
 *
 * - `-Xvalue` — a single `argFlags` character `X` with its operand
 *   attached directly (`-ualice`, `-n10`).
 * - `-ABX` / `-ABXvalue` — one or more `noArgFlags` characters (`A`, `B`,
 *   …) clustered before a final `argFlags` character `X`, whose operand is
 *   either attached (`-Eualice`) or the next separate word (`-Eu alice`).
 * - `-AB` — two or more `noArgFlags` characters clustered with no
 *   trailing `argFlags` character at all (`-iv`).
 *
 * Scans `text`'s characters left to right; the first character that is
 * neither a recognized `noArgFlags` nor `argFlags` entry (for that single
 * character, as `-X`) fails the whole match — real getopt
 * clustering has the same "first bad option char aborts" behavior, and a
 * partially-matched guess would be worse than failing closed. Whole-token
 * exact matches and `--`-prefixed long flags are handled earlier by the
 * caller and never reach here (this function only ever sees text that
 * didn't already match `noArgFlags`/`argFlags`/`noArgFlagPattern`/attached
 * long-flag checks directly).
 *
 * The last option determines whether the remainder of the token or the next
 * word is its operand. A cluster of flags without operands consumes one word
 * and retains the original token. Optional operands consume only attached text.
 * An unrecognized cluster returns undefined. The caller handles long flags and
 * end-of-options markers.
 * @internal
 */
export function matchShortFlagCluster(
  text: string,
  spec: Pick<WrapperSpec, "noArgFlags" | "argFlags">,
  optionalArgFlags?: readonly string[],
): ArgvOptionMatch | undefined {
  if (!text.startsWith("-") || text.startsWith("--") || text.length < 2) {
    return undefined;
  }
  const chars = text.slice(1);
  for (let i = 0; i < chars.length; i += 1) {
    const flagToken = `-${chars[i]}`;
    if (spec.noArgFlags?.includes(flagToken) === true) {
      continue;
    }
    const required = spec.argFlags?.includes(flagToken) === true;
    if (required || optionalArgFlags?.includes(flagToken) === true) {
      const attached = chars.slice(i + 1);
      return attached.length > 0
        ? { flag: flagToken, words: 1, attached }
        : { flag: flagToken, words: required ? 2 : 1 };
    }
    return undefined;
  }
  // Every character matched a noArgFlags entry — a pure no-operand
  // cluster (e.g. `-iv`).
  return { flag: text, words: 1 };
}

/** Which commands the word at a chain position can name. */
type CommandLookup = NonNullable<WrapperSpec["commandLookup"]>;

/**
 * The wrapper entry that recognizes `text`: an exact `names` match, else, for
 * an absolute path only, a non-builtin match on its final path segment (see
 * {@link WrapperSpec.names}). The first applicable entry in the table wins.
 * Relative paths and shell builtins never use segment matching.
 */
function findWrapperSpec(
  wrappers: readonly WrapperSpec[],
  text: string,
  lookup: CommandLookup,
  dialect: ResolveArgv0Options["dialect"],
  reservedWordPosition: boolean,
): WrapperSpec | undefined {
  const find = (
    matches: (spec: WrapperSpec) => boolean,
  ): WrapperSpec | undefined =>
    wrappers.find(
      (spec) =>
        matches(spec) &&
        lookup !== (spec.shellBuiltin === true ? "executable" : "builtin") &&
        (spec.dialects === undefined ||
          (dialect !== undefined && spec.dialects.includes(dialect))) &&
        (spec.reservedWord !== true || reservedWordPosition),
    );
  const exact = find((spec) => spec.names.includes(text));
  if (exact !== undefined || !text.startsWith("/")) {
    return exact;
  }
  const name = text.slice(text.lastIndexOf("/") + 1);
  if (name === "") {
    return undefined;
  }
  return find(
    (spec) => spec.shellBuiltin !== true && spec.names.includes(name),
  );
}

/** Whether a syntax word is an unquoted `NAME=`, `NAME+=` or `NAME[...]=` assignment. */
function isShellAssignment(node: Word | null | undefined): boolean {
  const first = node?.Parts?.[0];
  return (
    first?.Type === "Lit" &&
    typeof first.Value === "string" &&
    /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/.test(first.Value)
  );
}

/** Whether a syntax word is exactly `text` with no quotes or escapes, as reserved words require. */
function isBareWord(node: Word | null | undefined, text: string): boolean {
  const parts = node?.Parts;
  return (
    parts?.length === 1 && parts[0]?.Type === "Lit" && parts[0].Value === text
  );
}

/** Tests a caller's pattern without the state that `g` and `y` flags keep in `lastIndex`. */
function matchesPattern(text: string, pattern: RegExp | undefined): boolean {
  return pattern !== undefined && text.search(pattern) !== -1;
}

/** The outcome of {@link advancePastWrapperOperands} scanning `spec`'s own operands forward from a starting index. */
type AdvanceResult =
  | { readonly kind: "next"; readonly index: number }
  | { readonly kind: "truncated"; readonly index: number }
  | {
      readonly kind: "unresolvable";
      readonly reason: Argv0UnresolvedReason;
      /** Argument responsible for the synthetic failure, rather than a guessed command. */
      readonly index: number;
      /** Last word that affected the result, when it lies after `index`. */
      readonly scannedTo?: number;
    };

/**
 * Walks `argv` forward from `startIndex`, skipping every word this `spec`
 * structurally recognizes as its own flag, flag-operand (in any
 * getopt-standard attached/clustered form — see
 * {@link matchShortFlagCluster}'s doc comment), `VAR=val` operand, or
 * required positional operand, and classifies what comes next:
 *
 * - `{ kind: 'next', index }` — either the wrapped command (an ordinary
 *   word not shaped like a flag), or a dynamic (`static: false`) word,
 *   which the caller's own loop already handles via `WordResolution`'s
 *   normal "never guessed through" rule.
 * - `{ kind: 'truncated' }` — `spec`'s own words ran past the end of
 *   `argv` with no wrapped-command word found (a malformed or truncated
 *   invocation, e.g. bare `env` with nothing else, or `sudo -u` with no
 *   operand for `-u`).
 * - `{ kind: 'unresolvable', reason, index }` — an ambiguous assignment, or a
 *   *statically known* word that
 *   looks like a flag for this wrapper (unquoted, unescaped `-` prefix,
 *   not `--`) but matches none of `spec`'s recognized flag/operand shapes,
 *   or matches one of `spec.unresolvableFlags` (see
 *   {@link WrapperSpec.unresolvableFlags}'s doc comment). Such a word is
 *   *never* treated as the wrapped command candidate: a flag-shaped word
 *   this table doesn't recognize is far more likely to be an
 *   unmodeled/unsupported option than a command literally named e.g.
 *   `-D` — see {@link resolveArgv0}'s doc comment.
 *
 * A literal `--` (the standard getopt(3)/getopt_long(3) end-of-options
 * marker — POSIX Utility Syntax Guidelines, guideline 10) is skipped like
 * any other recognized token, but — critically — everything *after* it is
 * no longer eligible for **any** flag recognition at all
 * (`noArgFlags`, `noArgFlagPattern`, `argFlags` in every form,
 * `unresolvableFlags`, `stopsChainFlags`, or the generic
 * flag-shape/`'unknown-flag'` check): once options end, a later word that
 * merely *looks* like a flag (e.g. `-u`) is an ordinary operand — real
 * `sudo(8)` documents this explicitly ("command line arguments after the
 * `--` are passed to the command as-is"), and it's the entire point of
 * `--` for every wrapper here. A wrapper's mandatory positional operand
 * (e.g. `timeout`'s `DURATION`) is a distinct, non-flag concept and is
 * still consumed normally after `--` — only *flag* recognition stops.
 * A model with the legacy dash operand rule skips one initial `-` after
 * `--` or after all declared flag rules have been tried. Assignment
 * recognition follows the explicit grammar: `env` scans assignments
 * after option scanning and ends option scanning at its first assignment.
 * `sudo` and the shell-identifier grammar recognize assignments only
 * before `--` and allow later options.
 */
function advancePastWrapperOperands(
  site: CommandSite,
  argv: readonly WordResolution[],
  startIndex: number,
  spec: WrapperSpec,
  dialect: ResolveArgv0Options["dialect"],
  originalIndex: (index: number) => number,
): AdvanceResult {
  let index = startIndex;
  let positionalSeen = 0;
  let optionsEnded = spec.noOptions === true;
  // A usage error matters only once a command word is found: `env -0` alone is valid.
  let rejectedAt: number | undefined;
  let optionSeen = false;
  /** The operand after a flag, if it might not supply exactly one argument. */
  const uncertainOperand = (flagIndex: number): number | undefined => {
    const operand = flagIndex + 1;
    return operand < argv.length &&
      !argv[operand].static &&
      !occupiesOneField(
        site.node.Args?.[originalIndex(operand)],
        dialect,
        arrayNamerefs,
      )
      ? operand
      : undefined;
  };
  const assignmentGrammar = spec.assignmentOperands;
  const arrayNamerefs =
    dialect === undefined || dialect === "bash"
      ? observedArrayNamerefs(site.node)
      : undefined;
  const requiredPositional = spec.positionalOperandsBeforeCommand ?? 0;
  while (index < argv.length) {
    // `index < argv.length` just checked above, so this is a real element.
    const word = argv[index];
    if (
      spec.reservedWord === true &&
      isShellAssignment(site.node.Args?.[originalIndex(index)])
    ) {
      index += 1;
      continue;
    }
    const text = word.static
      ? word.text
      : assignmentGrammar !== undefined &&
          (assignmentGrammar === "env" || !optionsEnded) &&
          (word.reason === "tilde" ||
            word.reason === "locale" ||
            word.reason === "expansion")
        ? singleFieldAssignmentPrefix(
            site.node.Args?.[originalIndex(index)],
            dialect,
            arrayNamerefs,
          )
        : undefined;
    if (text === undefined) {
      return { kind: "next", index };
    }
    if (!optionsEnded && text === "--") {
      optionsEnded = true;
      index += 1;
      // GNU env checks for a lone dash once after getopt, even after `--`.
      if (spec.loneDashEndsOptions === true) {
        const operand = argv.at(index);
        if (operand?.static === true && operand.text === "-") {
          index += 1;
        }
      }
      continue;
    }
    // An '=' in an active option (e.g. --unset=NAME) does not make it an
    // assignment. After env's option phase, however, even '-x=y' is one.
    const canRecognizeAssignment =
      (assignmentGrammar === "env" || !optionsEnded) &&
      (assignmentGrammar === "shell-identifier" ||
        optionsEnded ||
        !looksLikeFlag(text));
    if (
      canRecognizeAssignment &&
      assignmentGrammar === "env" &&
      text.startsWith("=")
    ) {
      // glibc putenv accepts an empty name, while FreeBSD setenv rejects
      // it. The grammar therefore cannot identify a portable invocation.
      return { kind: "unresolvable", reason: "ambiguous-assignment", index };
    }
    const isAssignment =
      assignmentGrammar === "shell-identifier"
        ? isAssignmentShapedText(text)
        : text.includes("=") &&
          (assignmentGrammar === "env" ||
            (assignmentGrammar === "sudo" &&
              !text.startsWith("/") &&
              !text.startsWith("=")));
    if (canRecognizeAssignment && isAssignment) {
      if (assignmentGrammar === "env") {
        optionsEnded = true;
      }
      index += 1;
      continue;
    }
    // A fixed prefix can establish an assignment, but cannot identify a flag or command.
    if (!word.static) return { kind: "next", index };
    if (!optionsEnded) {
      optionSeen ||= looksLikeFlag(text);
      if (
        spec.unresolvableFlags !== undefined &&
        matchesWholeOrAttachedFlag(text, spec.unresolvableFlags)
      ) {
        return { kind: "unresolvable", reason: "embedded-command", index };
      }
      if (
        spec.stopsChainFlags !== undefined &&
        matchesWholeOrAttachedFlag(text, spec.stopsChainFlags)
      ) {
        // This wrapper's own invocation is the effective command — the
        // caller must not advance past it at all. Modeled as "truncated":
        // the chain simply ends at the wrapper word already pushed, the
        // same outcome as a genuinely truncated invocation (see
        // `resolveArgv0`'s loop) — nothing more to skip or resolve.
        return { kind: "truncated", index };
      }
      if (spec.noArgFlags?.includes(text) === true) {
        if (spec.noCommandFlags?.includes(text) === true) rejectedAt ??= index;
        index += 1;
        continue;
      }
      if (matchesPattern(text, spec.noArgFlagPattern)) {
        index += 1;
        continue;
      }
      if (spec.argFlags?.includes(text) === true) {
        const uncertain = uncertainOperand(index);
        if (uncertain !== undefined) return { kind: "next", index: uncertain };
        index += 2;
        continue;
      }
      if (
        spec.optionalArgFlags?.includes(text) === true ||
        matchesAttachedLongFlag(text, spec.argFlags ?? []) ||
        matchesAttachedLongFlag(text, spec.optionalArgFlags ?? [])
      ) {
        index += 1;
        continue;
      }
      const clusterMatch = matchShortFlagCluster(
        text,
        spec,
        spec.optionalArgFlags,
      );
      if (clusterMatch !== undefined) {
        const letters = text.slice(
          1,
          text.length - (clusterMatch.attached?.length ?? 0),
        );
        if (
          Array.from(letters).some((letter) =>
            spec.noCommandFlags?.includes(`-${letter}`),
          )
        )
          rejectedAt ??= index;
        if (clusterMatch.words === 2) {
          const uncertain = uncertainOperand(index);
          if (uncertain !== undefined)
            return { kind: "next", index: uncertain };
        }
        index += clusterMatch.words;
        continue;
      }
      if (text === "-" && spec.loneDashEndsOptions === true) {
        optionsEnded = true;
        index += 1;
        continue;
      }
      // A flag-shaped word this wrapper doesn't recognize is checked
      // *before* the positional-operand fallback below: real getopt-based
      // parsers reject an unrecognized option outright rather than
      // reinterpreting it as a positional operand (verified against GNU
      // timeout(1)'s getopt_long-based option parsing) — so a required
      // positional slot (e.g. `timeout`'s `DURATION`) may only ever be
      // filled by a non-flag-shaped word, never by an unrecognized `-x`.
      // None of this applies once `optionsEnded` — see this function's
      // doc comment.
      if (looksLikeFlag(text)) {
        return { kind: "unresolvable", reason: "unknown-flag", index };
      }
    }
    if (positionalSeen < requiredPositional) {
      if (
        spec.positionalOperandPattern !== undefined &&
        !matchesPattern(text, spec.positionalOperandPattern)
      )
        rejectedAt ??= index;
      if (spec.positionalOperandsEndOptions === true) optionsEnded = true;
      positionalSeen += 1;
      index += 1;
      continue;
    }
    if (spec.requiresOption === true && !optionSeen) rejectedAt ??= index;
    return rejectedAt === undefined
      ? { kind: "next", index }
      : {
          kind: "unresolvable",
          reason: "rejected-invocation",
          index: rejectedAt,
          scannedTo: index,
        };
  }
  return { kind: "truncated", index };
}

/** The interpreter entry whose name matches `text`'s final path segment, if any. */
function findInterpreterSpec(
  interpreters: readonly EmbeddedCommandInterpreterSpec[],
  text: string,
): EmbeddedCommandInterpreterSpec | undefined {
  const name = text.slice(text.lastIndexOf("/") + 1);
  return interpreters.find((spec) => spec.names.includes(name));
}

/**
 * Scans an interpreter's option words from `startIndex` and returns the index
 * of the word that selects the `-c` command string, or `undefined` when none
 * does or no command-string operand follows it — the options ended first (see {@link EmbeddedCommandInterpreterSpec}),
 * a dynamic word made the grammar undecidable, or the words ran out.
 *
 * Mirrors real shell option parsing, verified against bash, dash, zsh, ksh93
 * and mksh: a cluster is read letter by letter; `c` selects the command
 * string; operand-taking letters consume words or the rest of their cluster.
 * Optional operands and option terminators come from the same table, so a
 * following flag remains visible when an operand is omitted, and a terminating
 * letter affects subsequent words without discarding the rest of its cluster.
 */
function findCommandStringOption(
  argv: readonly WordResolution[],
  startIndex: number,
  spec: EmbeddedCommandInterpreterSpec,
): number | undefined {
  let index = startIndex;
  // The word that selected `-c`; it only counts once an operand follows.
  let selected: number | undefined;
  while (index < argv.length) {
    const word = argv[index];
    // After a selected -c, assume the ordinary reading that this word is
    // its command string. An expansion can instead produce an option that
    // changes command mode; those unusual spellings are a documented limit.
    // Before selection, a dynamic word leaves the option grammar undecidable.
    if (!word.static) {
      return selected;
    }
    const text = word.text;
    // Terminator words end options in the modeled grammar, so only a
    // word after them can be the command string; a lone `+` and any
    // non-option word are the operand itself (a script path before `-c`
    // is selected, the command string after).
    const sign = text[0];
    if (
      text === "--" ||
      text === "-" ||
      spec.optionTerminatorWords?.includes(text) === true
    ) {
      return selected !== undefined && index + 1 < argv.length
        ? selected
        : undefined;
    }
    if (text.length < 2 || (sign !== "-" && sign !== "+")) {
      return selected;
    }
    if (spec.operandLongOptions?.includes(text) === true) {
      // Even a quoted expansion such as "$@" can become several arguments.
      // Advancing by one syntactic word would guess where options resume.
      const operand = argv.at(index + 1);
      if (operand?.static !== true) {
        return undefined;
      }
      index += 2;
      continue;
    }
    if (
      spec.noOperandLongOptions?.includes(text) === true ||
      text.startsWith("--") ||
      text.startsWith("+-")
    ) {
      index += 1;
      continue;
    }
    // Separate operands belong to this cluster in encounter order. Keeping
    // their cursor explicit lets optional operands leave a following flag
    // available to the outer scan without hiding later required operands.
    let nextIndex = index + 1;
    let optionsEnded = false;
    for (let i = 1; i < text.length; i += 1) {
      const letter = text[i];
      if (letter === "c") {
        if (
          (sign === "-" || spec.plusCSelectsCommand === true) &&
          selected === undefined
        ) {
          selected = index;
        }
      } else if (spec.operandOptions.includes(letter)) {
        if (
          spec.operandAttachment === "rest-of-cluster" &&
          i < text.length - 1
        ) {
          break;
        }
        const operand = argv.at(nextIndex);
        // Required operands can expand to several fields too; neither their
        // argument count nor an optional operand's boundary can be guessed.
        if (operand?.static !== true) {
          return undefined;
        }
        if (spec.optionalOperandOptions?.includes(letter) === true) {
          if (operand.text.startsWith("-") || operand.text.startsWith("+")) {
            continue;
          }
        }
        nextIndex += 1;
      } else if (spec.optionTerminatorLetters?.includes(letter) === true) {
        optionsEnded = true;
      }
    }
    if (optionsEnded) {
      return selected !== undefined && nextIndex < argv.length
        ? selected
        : undefined;
    }
    index = nextIndex;
  }
  // Ran out of words: a selected `-c` has no command string (every modeled
  // shell rejects it: "option requires an argument") so nothing is embedded.
  return undefined;
}

/** `true` iff every slot in a non-empty array holds a non-empty string, including sparse slots. */
function isNonEmptyStringArray(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    Array.from(value).every(
      (item) => typeof item === "string" && item.length > 0,
    )
  );
}

/** Dialect names accepted in a supplied wrapper table. */
const SHELL_DIALECTS: readonly string[] = ["posix", "bash", "mksh", "zsh"];

/**
 * Validates one injected {@link WrapperSpec} entry's shape, throwing
 * {@link ShAnalyzeInvalidWrapperSpecError} on the first problem found —
 * see {@link ResolveArgv0Options.transparentWrappers}'s doc comment for
 * why this happens at the boundary rather than surfacing as a confusing
 * native `TypeError` deep inside flag matching.
 */
function validateWrapperSpec(spec: WrapperSpec, index: number): void {
  const context = `transparentWrappers[${String(index)}]`;
  // Runtime callers can bypass the public type, including sparse table slots.
  // Reject the raw entry before reading fields or using object-only operators.
  const entry: unknown = spec;
  if (typeof entry !== "object" || entry === null) {
    throw new ShAnalyzeInvalidWrapperSpecError(
      `${context} must be a non-null object`,
    );
  }
  if (!isNonEmptyStringArray(spec.names)) {
    throw new ShAnalyzeInvalidWrapperSpecError(
      `${context}.names must be a non-empty array of non-empty strings`,
    );
  }
  const stringArrayFields: readonly (keyof WrapperSpec)[] = [
    "noArgFlags",
    "argFlags",
    "optionalArgFlags",
    "noCommandFlags",
    "unresolvableFlags",
    "stopsChainFlags",
  ];
  for (const field of stringArrayFields) {
    const value = spec[field];
    if (
      value !== undefined &&
      !(
        Array.isArray(value) &&
        Array.from(value).every((item) => typeof item === "string")
      )
    ) {
      throw new ShAnalyzeInvalidWrapperSpecError(
        `${context}.${field} must be an array of strings when present`,
      );
    }
  }
  if ("skipAssignmentOperands" in spec) {
    throw new ShAnalyzeInvalidWrapperSpecError(
      `${context}.skipAssignmentOperands was removed; use assignmentOperands`,
    );
  }
  for (const field of [
    "shellBuiltin",
    "loneDashEndsOptions",
    "reservedWord",
    "noOptions",
    "positionalOperandsEndOptions",
    "requiresOption",
  ] as const) {
    const value: unknown = spec[field];
    if (value !== undefined && typeof value !== "boolean") {
      throw new ShAnalyzeInvalidWrapperSpecError(
        `${context}.${field} must be a boolean when present`,
      );
    }
  }
  const lookups: readonly unknown[] = ["shell", "executable", "builtin"];
  if (
    spec.commandLookup !== undefined &&
    !lookups.includes(spec.commandLookup)
  ) {
    throw new ShAnalyzeInvalidWrapperSpecError(
      `${context}.commandLookup must be shell, executable, or builtin when present`,
    );
  }
  const byDialect: unknown = spec.commandLookupByDialect;
  if (
    byDialect !== undefined &&
    (typeof byDialect !== "object" ||
      byDialect === null ||
      !Object.entries(byDialect).every(
        ([dialect, lookup]) =>
          SHELL_DIALECTS.includes(dialect) && lookups.includes(lookup),
      ))
  ) {
    throw new ShAnalyzeInvalidWrapperSpecError(
      `${context}.commandLookupByDialect must map shell dialects to shell, executable, or builtin when present`,
    );
  }
  const dialects: unknown = spec.dialects;
  if (
    dialects !== undefined &&
    !(
      isNonEmptyStringArray(dialects) &&
      dialects.every((dialect) => SHELL_DIALECTS.includes(dialect))
    )
  ) {
    throw new ShAnalyzeInvalidWrapperSpecError(
      `${context}.dialects must be a non-empty array of shell dialects when present`,
    );
  }
  // JavaScript callers can bypass the declared union; validate raw boundary data.
  const assignmentOperands: unknown = spec.assignmentOperands;
  if (
    assignmentOperands !== undefined &&
    assignmentOperands !== "shell-identifier" &&
    assignmentOperands !== "env" &&
    assignmentOperands !== "sudo"
  ) {
    throw new ShAnalyzeInvalidWrapperSpecError(
      `${context}.assignmentOperands must be shell-identifier, env, or sudo when present`,
    );
  }
  for (const field of [
    "noArgFlagPattern",
    "positionalOperandPattern",
  ] as const) {
    if (spec[field] !== undefined && !(spec[field] instanceof RegExp)) {
      throw new ShAnalyzeInvalidWrapperSpecError(
        `${context}.${field} must be a RegExp when present`,
      );
    }
  }
  if (
    spec.positionalOperandsBeforeCommand !== undefined &&
    !(
      typeof spec.positionalOperandsBeforeCommand === "number" &&
      Number.isInteger(spec.positionalOperandsBeforeCommand) &&
      spec.positionalOperandsBeforeCommand >= 0
    )
  ) {
    throw new ShAnalyzeInvalidWrapperSpecError(
      `${context}.positionalOperandsBeforeCommand must be a non-negative integer when present`,
    );
  }
}

/**
 * Validates one injected {@link EmbeddedCommandInterpreterSpec}, throwing
 * {@link ShAnalyzeInvalidWrapperSpecError} on the first problem — the same
 * boundary rule as {@link validateWrapperSpec}, so a malformed JavaScript
 * caller's table fails loudly instead of as a native `TypeError` mid-scan.
 * Every slot in a grammar array must hold a token; sparse holes are invalid
 * entries, not ignorable padding between names or options.
 */
function validateInterpreterSpec(
  spec: EmbeddedCommandInterpreterSpec,
  index: number,
): void {
  const context = `embeddedCommandInterpreters[${String(index)}]`;
  // The declared type cannot constrain JavaScript callers. Validate the raw
  // entry before reading any fields, just as their raw field values are checked.
  const entry: unknown = spec;
  if (typeof entry !== "object" || entry === null) {
    throw new ShAnalyzeInvalidWrapperSpecError(
      `${context} must be a non-null object`,
    );
  }
  if (!isNonEmptyStringArray(spec.names)) {
    throw new ShAnalyzeInvalidWrapperSpecError(
      `${context}.names must be a non-empty array of non-empty strings`,
    );
  }
  if (spec.names.some((name) => name.includes("/"))) {
    throw new ShAnalyzeInvalidWrapperSpecError(
      `${context}.names must contain basenames without '/'`,
    );
  }
  if (
    !Array.isArray(spec.operandOptions) ||
    !Array.from(spec.operandOptions).every(
      (item) => typeof item === "string" && item.length === 1,
    )
  ) {
    throw new ShAnalyzeInvalidWrapperSpecError(
      `${context}.operandOptions must be an array of single-character strings`,
    );
  }
  if (spec.operandOptions.includes("c")) {
    throw new ShAnalyzeInvalidWrapperSpecError(
      `${context}.operandOptions must not contain the command selector 'c'`,
    );
  }
  // JavaScript callers can bypass the declared union; validate raw boundary data.
  const attachment: unknown = spec.operandAttachment;
  if (attachment !== "separate-word" && attachment !== "rest-of-cluster") {
    throw new ShAnalyzeInvalidWrapperSpecError(
      `${context}.operandAttachment must be separate-word or rest-of-cluster`,
    );
  }
  const letterFields = [
    "optionalOperandOptions",
    "optionTerminatorLetters",
  ] as const;
  for (const field of letterFields) {
    const value = spec[field];
    if (
      value !== undefined &&
      !(
        Array.isArray(value) &&
        Array.from(value).every(
          (item) => typeof item === "string" && item.length === 1,
        )
      )
    ) {
      throw new ShAnalyzeInvalidWrapperSpecError(
        `${context}.${field} must be an array of single-character strings`,
      );
    }
  }
  if (
    spec.optionalOperandOptions?.some(
      (letter) => !spec.operandOptions.includes(letter),
    ) === true
  ) {
    throw new ShAnalyzeInvalidWrapperSpecError(
      `${context}.optionalOperandOptions must be a subset of operandOptions`,
    );
  }
  if (
    spec.optionTerminatorLetters?.some(
      (letter) => letter === "c" || spec.operandOptions.includes(letter),
    ) === true
  ) {
    throw new ShAnalyzeInvalidWrapperSpecError(
      `${context}.optionTerminatorLetters must contain only no-operand letters other than 'c'`,
    );
  }
  if (
    spec.optionTerminatorWords !== undefined &&
    !(
      Array.isArray(spec.optionTerminatorWords) &&
      Array.from(spec.optionTerminatorWords).every(
        (item) => typeof item === "string" && item.length > 0,
      )
    )
  ) {
    throw new ShAnalyzeInvalidWrapperSpecError(
      `${context}.optionTerminatorWords must be an array of non-empty strings`,
    );
  }
  // Exact-token fields cannot intercept the selector whose meaning defines
  // this interpreter grammar, just as operandOptions cannot claim letter c.
  if (spec.optionTerminatorWords?.includes("-c") === true) {
    throw new ShAnalyzeInvalidWrapperSpecError(
      `${context}.optionTerminatorWords must not contain the command selector '-c'`,
    );
  }
  // Exact option spellings have the same representation whether or not
  // they consume an operand; validate both before scanning the table.
  for (const field of ["operandLongOptions", "noOperandLongOptions"] as const) {
    const value = spec[field];
    if (
      value !== undefined &&
      !(
        Array.isArray(value) &&
        Array.from(value).every(
          (item) => typeof item === "string" && item.length > 0,
        )
      )
    ) {
      throw new ShAnalyzeInvalidWrapperSpecError(
        `${context}.${field} must be an array of non-empty strings when present`,
      );
    }
    if (value?.includes("-c") === true) {
      throw new ShAnalyzeInvalidWrapperSpecError(
        `${context}.${field} must not contain the command selector '-c'`,
      );
    }
  }
  if (
    spec.plusCSelectsCommand !== undefined &&
    typeof spec.plusCSelectsCommand !== "boolean"
  ) {
    throw new ShAnalyzeInvalidWrapperSpecError(
      `${context}.plusCSelectsCommand must be a boolean when present`,
    );
  }
}

/**
 * Follows `site`'s argv0 through zero or more *transparent wrappers* —
 * commands modeled as locating and re-executing another command (`env FOO=1 rm -rf /`,
 * `command rm`, `nohup rm`, `sudo -u x "$prog"`) — to the **effective**
 * command word under those configured assumptions. This is not runtime lookup
 * or a complete inventory of programs embedded in arguments.
 *
 * The wrapper table ({@link ResolveArgv0Options.transparentWrappers},
 * defaulting to {@link DEFAULT_TRANSPARENT_WRAPPERS}) is plain data: each
 * {@link WrapperSpec} declares how to locate the word it wraps, and
 * neither this function nor the table encodes any safety judgment about
 * *which* commands are dangerous — matching {@link CommandSite}'s and
 * {@link resolveWord}'s "facts only" posture. A caller can drop a default
 * entry (that name then resolves as an ordinary, non-transparent
 * command) or add their own (e.g. a project's `with-retry` helper) and
 * both directions are followed identically to any built-in entry.
 *
 * Wrappers can skip an assignment with a fixed scalar prefix and a quoted
 * value consisting of literal text (including escaped dollars), plain named
 * parameters, or command substitutions. With an explicit Bash dialect, a
 * plain parameter with a simple literal default and quoted arithmetic can
 * also establish one field. Plain parameters use the field-count assumption
 * documented in {@link describeWord}. Literal Bash declarations of namerefs
 * to array `[@]` in the enumerated tree preserve uncertainty for those names.
 * Otherwise,
 * five distinct cases all stop the chain immediately at that word rather than
 * falling back to any other guess:
 *
 * 1. `argv0` or any wrapper's located word itself resolves `static: false`
 *    (an expansion, tilde, glob, …) — `sudo -u x "$prog"` reports
 *    `effective: { static: false, reason: 'expansion' }` with
 *    `chain: [<sudo>, <"$prog">]`, not `rm`/`sudo`/anything static.
 * 2. A *statically known* word shaped like a flag (`-`-prefixed, not
 *    `--`) doesn't match any flag/operand shape the current
 *    {@link WrapperSpec} recognizes — `sudo -D /tmp rm x` (`-D` isn't
 *    modeled for `sudo`) reports an `effective` of `static: false` with
 *    `reason: 'unknown-flag'`. An unmodeled flag cannot identify a wrapped
 *    command or justify skipping its possible operands.
 * 3. A recognized flag's value structurally embeds the real command
 *    rather than naming it as a separate word — `env -S 'rm -rf /'`
 *    reports `effective: { static: false, reason: 'embedded-command' }`
 *    (see {@link WrapperSpec.unresolvableFlags}'s doc comment).
 *
 * 4. The effective command is a shell interpreter
 *    ({@link DEFAULT_EMBEDDED_COMMAND_INTERPRETERS}) invoked with `-c` —
 *    `bash -c "$x"`, `sudo sh -ec ls` — and the command that runs is
 *    inside the string operand. The result is the same
 *    `'embedded-command'` shape `env -S` produces: the interpreter word is
 *    `chain.at(-2)` and `chainIndices.at(-1)` is the option word that
 *    selected `-c`. `bash script.sh`, `bash -e script.sh`, `bash -- -c`
 *    and `bash -o c` are not `-c` invocations and resolve to `bash` as
 *    before. A dynamic word in option position (`bash "$f" -c x`,
 *    `bash -c"$y" x`) is undecidable, so the interpreter stays a static
 *    `bash`: `static: true` then means only that the name is known, not that
 *    the command is a plain shell invocation. The `-c` string itself is never
 *    parsed.
 *
 * 5. The wrapper would reject the invocation, so nothing runs:
 *    `timeout nope tool` and GNU `env -0 tool` report `'rejected-invocation'`.
 *
 * Builtin wrappers are followed only where the shell looks up the command:
 * `env command tool` resolves to an external program named `command`. Zsh
 * precommand modifiers (`noglob`, `nocorrect`, `-`) need the Zsh
 * dialect.
 *
 * Wrapper names are assumed to have their usual meaning. A function or alias
 * that shadows one (`env() { :; }; env tool`) is not detected, and resolution
 * still follows the name as the utility or builtin.
 *
 * Known limits: the table models common option spellings, not a full
 * emulation of each shell's option parser. Unusual spellings can be
 * misclassified in either direction:
 *
 * - Bash/sh single-dash long options after a short option, e.g. `bash -e -rcfile M`.
 * - `ksh -c +c M`, or a dynamic word after `-c` that expands to an option.
 * - mksh's selector-bearing operands in `mksh -o -c M` and `mksh -o +c M`.
 * - A lone `+` before `-c`, e.g. `bash + -c M`.
 * - Zsh `exec` options after a modifier chain that includes `-`, e.g.
 *   `- exec -- M`, where Zsh runs a command named `--`.
 * - Zsh grammar switches, e.g. `zsh -o shoptionletters -b -c M`.
 *
 * `VAR=val` shell-assignment prefixes on the `CallExpr` itself
 * (`CommandSite.node.Assigns`, e.g. `FOO=bar rm x`) are always skipped and
 * counted in {@link Argv0Resolution.assignmentsSkipped} — a mechanism
 * distinct from a wrapper's own `VAR=val` *operands* (`env A=1 rm x`,
 * `sudo A=1 rm x`), which {@link WrapperSpec.assignmentOperands}
 * handles per-wrapper.
 *
 * @param site - A {@link CommandSite}, typically from {@link enumerateCommands}.
 * @param options - See {@link ResolveArgv0Options}.
 * @throws TypeError if `site.argv` is empty — a programmer-error misuse of
 * the API (every `CommandSite` `enumerateCommands` ever produces has at
 * least one argv word; see its doc comment), not a "malformed shell
 * source" case.
 * @throws {@link ShAnalyzeInvalidWrapperSpecError} if
 * `options.transparentWrappers` or `options.embeddedCommandInterpreters`
 * contains a malformed entry (see
 * {@link ResolveArgv0Options.transparentWrappers}'s doc comment).
 * @public
 */
export function resolveArgv0(
  site: CommandSite,
  options?: ResolveArgv0Options,
): Argv0Resolution {
  return prepareArgv0Resolution(site, options).resolve();
}

/**
 * Shares wrapper assumptions and dialect-aware argument observations across the
 * outer invocation and its launch ranges. Ranges use filtered argv positions
 * internally and report provenance in the original site's coordinates.
 * @internal
 */
export function prepareArgv0Resolution(
  site: CommandSite,
  options?: ResolveArgv0Options,
): {
  readonly argv: readonly WordResolution[];
  readonly originalIndex: (index: number) => number;
  readonly factsAt: (index: number) => WordFacts | undefined;
  readonly isSingleField: (index: number) => boolean;
  readonly resolve: (
    start?: number,
    end?: number,
    replacementIndex?: number,
  ) => Argv0Resolution;
  readonly resolveProjection: (
    indices: readonly number[],
    commandText?: string,
  ) => Argv0Resolution;
} {
  if (site.argv.length === 0) {
    throw new TypeError(
      "resolveArgv0 expects a CommandSite with at least one argv word",
    );
  }
  const suppliedWrappers = options?.transparentWrappers;
  const wrappers =
    // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- JavaScript null must reach container validation rather than select defaults.
    suppliedWrappers === undefined
      ? DEFAULT_TRANSPARENT_WRAPPERS
      : suppliedWrappers;
  if (suppliedWrappers !== undefined) {
    // Omission alone selects defaults; a supplied malformed container is not an opt-out.
    const table: unknown = suppliedWrappers;
    if (!Array.isArray(table)) {
      throw new ShAnalyzeInvalidWrapperSpecError(
        "transparentWrappers must be an array",
      );
    }
    // Validate every declared position before scanning, including missing slots.
    for (let index = 0; index < wrappers.length; index++) {
      validateWrapperSpec(wrappers[index], index);
    }
  }
  const interpreters =
    options?.embeddedCommandInterpreters ??
    DEFAULT_EMBEDDED_COMMAND_INTERPRETERS;
  if (options?.embeddedCommandInterpreters !== undefined) {
    // JavaScript callers must supply the same array container promised by
    // the public type; null is invalid rather than an implicit opt-out.
    const table: unknown = options.embeddedCommandInterpreters;
    if (!Array.isArray(table)) {
      throw new ShAnalyzeInvalidWrapperSpecError(
        "embeddedCommandInterpreters must be an array",
      );
    }
    // Every declared slot must be valid, including sparse holes that would
    // otherwise bypass validation and later surface as native TypeErrors.
    for (const [index, spec] of interpreters.entries()) {
      validateInterpreterSpec(spec, index);
    }
  }
  const dialect = options?.dialect ?? site.dialect;
  let argv = site.argv;
  let indices: number[] | undefined;
  let fieldFacts: (WordFacts | undefined)[] | undefined;
  if (dialect !== undefined) {
    const args = site.node.Args ?? [];
    const wordFacts = commandWordFacts(args, {
      context: "command-argument",
      dialect,
    });
    const observed = dialect === site.dialect ? site.argvFacts : undefined;
    const present = site.argv.flatMap((resolution, index) => {
      const word = args[index];
      const facts = observed?.[index] ?? (word ? wordFacts(index) : undefined);
      return facts?.fields.max === 0
        ? []
        : [{ index, resolution: facts?.resolution ?? resolution, facts }];
    });
    argv = present.map(({ resolution }) => resolution);
    indices = present.map(({ index }) => index);
    fieldFacts = present.map(({ facts }) => facts);
  }
  const originalIndex = (index: number): number => indices?.[index] ?? index;
  return {
    argv,
    originalIndex,
    factsAt: (index) => fieldFacts?.[index],
    isSingleField: (index) => {
      if (argv.at(index)?.static) return true;
      const fields = fieldFacts?.[index]?.fields;
      return fields?.min === 1 && fields.max === 1;
    },
    resolve: (start = 0, end = argv.length, replacementIndex) =>
      resolveArgv0Range(
        site,
        end === argv.length ? argv : argv.slice(start, end),
        end === argv.length ? start : 0,
        end === argv.length
          ? originalIndex
          : (index) => originalIndex(start + index),
        start === 0,
        dialect,
        wrappers,
        interpreters,
        replacementIndex === undefined || end === argv.length
          ? replacementIndex
          : replacementIndex - start,
      ),
    resolveProjection: (projection, commandText) =>
      resolveArgv0Range(
        site,
        projection.map((index, position) =>
          position === 0 && commandText !== undefined
            ? { static: true, text: commandText }
            : argv[index],
        ),
        0,
        (index) => originalIndex(projection[index]),
        false,
        dialect,
        wrappers,
        interpreters,
      ),
  };
}

/**
 * Follows only the words belonging to this invocation, keeping their original indices.
 * Only the outer shell invocation supplies shell assignments and builtin wrappers.
 */
function resolveArgv0Range(
  site: CommandSite,
  argv: readonly WordResolution[],
  start: number,
  originalIndex: (index: number) => number,
  shellInvocation: boolean,
  dialect: ResolveArgv0Options["dialect"],
  wrappers: readonly WrapperSpec[],
  interpreters: readonly EmbeddedCommandInterpreterSpec[],
  replacementIndex?: number,
): Argv0Resolution {
  const assignmentsSkipped = shellInvocation
    ? nodeArray(site.node.Assigns).length
    : 0;
  if (argv.length === 0) {
    const effective = { static: false, reason: "unsupported" } as const;
    return {
      chain: [effective],
      chainIndices: [0],
      effective,
      assignmentsSkipped,
    };
  }
  const chain: Argv0ChainWord[] = [];
  // Provenance is captured at discovery, so repeated text and skipped operands are unambiguous.
  const chainIndices: number[] = [];
  let lookup: CommandLookup = shellInvocation ? "shell" : "executable";
  let reservedWordPosition = shellInvocation;
  let index = start;
  while (index < argv.length) {
    // `index < argv.length` just checked above, so this is a real element.
    const word = argv[index];
    chain.push(word);
    chainIndices.push(originalIndex(index));
    if (!word.static) {
      break;
    }
    const spec = findWrapperSpec(
      wrappers,
      word.text,
      lookup,
      dialect,
      reservedWordPosition &&
        isBareWord(site.node.Args?.[originalIndex(index)], word.text),
    );
    if (spec === undefined) {
      // No selector can occur before the first option word. Ordinary
      // commands, scripts and dynamic first operands need no interpreter
      // lookup; this preserves the scanner's existing stop conditions.
      const firstOption = argv.at(index + 1);
      if (
        firstOption?.static !== true ||
        firstOption.text.length < 2 ||
        (!firstOption.text.startsWith("-") && !firstOption.text.startsWith("+"))
      ) {
        break;
      }
      const interpreter = findInterpreterSpec(interpreters, word.text);
      const optionIndex =
        interpreter === undefined
          ? undefined
          : findCommandStringOption(argv, index + 1, interpreter);
      if (optionIndex !== undefined) {
        chain.push({ static: false, reason: "embedded-command" });
        chainIndices.push(originalIndex(optionIndex));
      }
      break;
    }
    const result = advancePastWrapperOperands(
      site,
      argv,
      index + 1,
      spec,
      dialect,
      originalIndex,
    );
    const scannedTo =
      result.kind === "unresolvable"
        ? (result.scannedTo ?? result.index)
        : result.index;
    // The first replacement-sensitive word can change this wrapper’s grammar,
    // even if the template scan consumed it as a required option value.
    if (replacementIndex !== undefined && replacementIndex <= scannedTo) {
      chain.push({ static: false, reason: "replacement-string" });
      chainIndices.push(originalIndex(replacementIndex));
      break;
    }
    if (result.kind === "truncated") {
      break;
    }
    if (result.kind === "unresolvable") {
      chain.push({ static: false, reason: result.reason });
      chainIndices.push(originalIndex(result.index));
      break;
    }
    index = result.index;
    lookup =
      (dialect && spec.commandLookupByDialect?.[dialect]) ??
      spec.commandLookup ??
      lookup;
    reservedWordPosition &&= spec.reservedWord === true;
  }
  // The scan always starts with at least one surviving word.
  const effective = chain[chain.length - 1];
  return { chain, chainIndices, effective, assignmentsSkipped };
}
