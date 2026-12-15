/** Package-runner grammars over resolved shell argv fields. */
import { deepFreeze } from "./deep-freeze.js";
import { matchShortFlagCluster } from "./resolve-argv0.js";
import type { prepareArgv0Resolution } from "./resolve-argv0.js";
import type {
  CommandLauncherSpec,
  LaunchBoundary,
} from "./resolve-command-launches.js";

/** Resolved argv observations shared between an invocation and its launch ranges. @internal */
export type PreparedArgv = ReturnType<typeof prepareArgv0Resolution>;
/** A launcher whose command template is located by a package-runner grammar. @internal */
export type PackageRunner = Extract<
  CommandLauncherSpec,
  { kind: "package-runner" }
>;
/** A scan result that cannot locate the launch, with the word that prevents it. @internal */
export type UnknownLaunch = Extract<LaunchBoundary, { state: "unknown" }>;

/** Option arity and termination within one phase of a runner's argv. */
interface OptionPhase {
  readonly argFlags?: readonly string[];
  readonly noArgFlags?: readonly string[];
  /** Zero-operand flags that must appear without an attached value. */
  readonly bareFlags?: readonly string[];
  readonly stopFlags?: readonly string[];
  readonly shortClusters?: boolean;
  readonly separator?: "skip" | "stop";
  /** pnpm configuration overrides have their own open-ended, single-word spelling. */
  readonly configOverrides?: boolean;
  readonly negateFlags?: boolean;
  /** Before a subcommand, a value-taking option must carry its value in the same word. */
  readonly attachedOperandsOnly?: boolean;
  /** Known subcommands stop recovery from treating them as operands of unknown options. */
  readonly subcommands?: readonly string[];
}

/** The source of the executable name after option and subcommand selection. */
interface RunnerGrammar {
  readonly leading?: OptionPhase;
  readonly options: OptionPhase;
  readonly operand: "command" | "shell" | "package" | "yarn" | "uv";
  readonly packageFlags?: readonly string[];
  readonly shellModeFlags?: boolean;
}

const help = ["-h", "--help"];
const helpAndVersion = [...help, "--version"];

/** Option tables use whitespace only to lay out literal spellings. */
function spellings(list: string): readonly string[] {
  return list.trim().split(/\s+/);
}

/**
 * Value-taking keys from npm 12.2.2's config definitions, plus their
 * value-taking shorthands. nopt treats other bare long keys as Boolean and
 * keeps an attached value in the option word. Known short shorthands supply
 * the letters available to the short-cluster parser.
 * npm 12 rejects unknown config flags with `EUNKNOWNCONFIG`.
 *
 * @see https://github.com/npm/cli/blob/v12.2.2/workspaces/config/lib/definitions/definitions.js
 * @see https://github.com/npm/cli/blob/v12.2.2/workspaces/config/lib/definitions/index.js
 * @see https://github.com/npm/cli/blob/v12.2.2/bin/npx-cli.js
 * @see https://github.com/npm/nopt
 */
const npmOptions: OptionPhase = {
  argFlags: spellings(`
    -C -L -c -m -w --_auth --access --allow-directory --allow-file --allow-git --allow-remote
    --allow-scripts --also --audit-level --auth-type --before --ca --cache --cache-max --cache-min
    --cafile --call --cert --cidr --cpu --depth --diff --diff-dst-prefix --diff-src-prefix
    --diff-unified --edit-dir --editor --enjoy-by --expect-result-count --expires --extension-file
    --fetch-retries --fetch-retry-factor --fetch-retry-maxtimeout --fetch-retry-mintimeout --fetch-timeout --git
    --global-ignore-file --globalconfig --heading --https-proxy --include --init-author-email --init-author-name
    --init-author-url --init-license --init-module --init-type --init-version --init.author.email
    --init.author.name --init.author.url --init.license --init.module --init.version --install-strategy
    --key --libc --local-address --location --lockfile-version --loglevel --logs-dir --logs-max
    --maxsockets --message --min-release-age --min-release-age-exclude --name --node-gyp
    --node-options --noproxy --omit --only --orgs --orgs-permission --os --otp --pack-destination
    --package --packages --packages-and-scopes-permission --password --patches-dir --prefix --preid
    --provenance-file --proxy --reg --registry --replace-registry-host --save-prefix --sbom-format
    --sbom-type --scope --scopes --script-shell --searchexclude --searchlimit --searchopts
    --searchstaleness --shell --tag --tag-version-prefix --to --token-description --umask --user-agent
    --userconfig --viewer --which --workspace
  `),
  noArgFlags: spellings("-B -D -E -O -P -S -a -f -g -l -p -y"),
  stopFlags: [...helpAndVersion, "-?", "-H", "-v", "--usage", "--versions"],
};

const npmFixedFlags = spellings(
  "-d -dd -ddd -n -q -s --dd --ddd --quiet --silent --verbose",
);
const npxOptions: OptionPhase = {
  ...npmOptions,
  argFlags: [...(npmOptions.argFlags ?? []), "-p"],
  noArgFlags: (npmOptions.noArgFlags ?? []).filter((name) => name !== "-p"),
};

/**
 * pnpm 12 reads global, recursive and filtering options on either side of
 * `exec`, up to the utility word. Some pnpm 11 releases treat `-r` after
 * `exec` as the utility. The arities count separate words, so `--color`
 * and `--link-workspace-packages` can carry a value only when attached.
 * The standalone `pnx` alias selects dlx. `pnpm pnx` uses script or executable lookup.
 *
 * @see https://pnpm.io/pnpm-cli
 * @see https://pnpm.io/cli/recursive
 * @see https://pnpm.io/filtering
 * @see https://pnpm.io/cli/exec
 * @see https://github.com/pnpm/pnpm/blob/v12.29.0/pnpm/crates/cli/src/config_overrides/tokens.rs
 */
const pnpmOptions: OptionPhase = {
  argFlags: spellings(`
    -C --dir --store-dir --state-dir --env-file --npmrc-auth-file --userconfig
    --workspace-packages --registry --http-proxy --https-proxy --no-proxy --reporter
    --loglevel
    --workspace-concurrency --resume-from
    -F --filter --filter-prod --test-pattern --changed-files-ignore-pattern
    --cache-dir --child-concurrency --global-dir --hoist-pattern --lockfile-dir --local-address
    --merge-git-branch-lockfiles-branch-pattern --minimum-release-age --minimum-release-age-exclude
    --modules-dir --node-linker --package-import-method --pm-on-fail --public-hoist-pattern
    --runtime-on-fail --trust-policy --trust-policy-exclude --trust-policy-ignore-after --virtual-store-dir
  `),
  noArgFlags: spellings(`
    -w --workspace-root -y --yes -s --silent --color --ignore-workspace --no-progress
    --use-stderr --ignore-scripts --offline --prefer-offline
    -r --recursive --bail --sort --reverse --parallel --stream --aggregate-output
    --report-summary --link-workspace-packages --include-workspace-root
    --fail-if-no-match
    -c --shell-mode --no-reporter-hide-prefix
  `),
  stopFlags: [...helpAndVersion, "-v"],
  shortClusters: true,
  configOverrides: true,
  negateFlags: true,
};

const pnpmNames = ["pnpm", "pn"];
const pnpmRecursive = ["recursive", "m", "multi"];
const pnpmDlxNames = ["dlx", "pnpx"];

/** Command spellings from pnpm 12 help, including aliases and script commands. */
const pnpmSubcommands = [
  ...pnpmRecursive,
  ...pnpmDlxNames,
  ...spellings(`
    access add adduser approve approve-builds audit bin bugs c cache cat-file cat-index catalog
    change ci clean clean-install completion config create dedupe deploy deprecate dislink
    dist-tag dist-tags docs doctor edit env exec fetch find-hash fund get help home i ic
    ignored-builds import info init install install-clean install-test it issues la lane licenses
    licences link list ll ln login logout ls outdated owner owners pack pack-app patch
    patch-commit peers permissions ping pipeline pkg pm prefix profile prune publish purge
    rb rebuild remove repo restart rm root rt run run-script runtime sbom se search self-update
    set set-script setup shim show ss stage star start stop store t tasks team test token tst
    un uninstall uni unlink unpublish unstar up update upgrade v version view whoami why with
  `),
];

const pnpmSelectors = {
  separator: "stop",
  subcommands: pnpmSubcommands,
} as const;

/** dlx installation options can also appear before the subcommand. */
const pnpmDlxOptions: OptionPhase = {
  ...pnpmOptions,
  argFlags: [
    ...(pnpmOptions.argFlags ?? []),
    "--package",
    "--allow-build",
    "--cpu",
    "--os",
    "--libc",
  ],
};

/**
 * Flags accepted by Bun's package launcher, with the first package or binary
 * operand ending option processing.
 *
 * @see https://bun.com/docs/pm/bunx
 * @see https://bun.com/docs/runtime/environment-variables#disabling-automatic-env-loading
 * @see https://bun.com/blog/bun-v1.4#no-orphans
 * @see https://bun.com/blog/bun-v1.4.1#no-ffi-cc-disables-cc-from-bun-ffi
 * @see https://bun.com/blog/bun-v1.4.4#env-file-for-the-package-manager-and-new-bunx-flags
 * @see https://github.com/oven-sh/bun/blob/bun-v1.4.5/src/install/PackageManager/CommandLineArguments.rs
 */
const bunOptions: OptionPhase = {
  argFlags: spellings(`
    -p --package --cwd --env-file --minimum-release-age --min-release-age --registry --reg
    --config.registry --ca --cafile
  `),
  noArgFlags: ["--yes", "--no-yes", "--ignore-scripts", "--prefer-online"],
  bareFlags: spellings(`
    -b --bun --no-install --no -n --offline --use-system-ca --use-openssl-ca --use-bundled-ca
    --trust --no-trust --verbose --silent -v --version --revision --no-env-file --no-orphans
    --no-addons --no-ffi-cc --prefer-offline --prefer-latest --no-progress --no-summary
    --quiet --no-cache --no-verify --production --frozen-lockfile --lockfile-only
  `),
  stopFlags: help,
  separator: "skip",
};

const uvGlobals: OptionPhase = {
  argFlags: spellings(
    "--cache-dir --color --config-file --directory --project --allow-insecure-host --trusted-host",
  ),
  noArgFlags: spellings(`
    -n -q -v --no-cache --no-cache-dir --quiet --verbose --offline --system-certs
    --native-tls --no-config --no-progress --managed-python --no-managed-python --no-python-downloads
  `),
  stopFlags: [...helpAndVersion, "-V"],
  shortClusters: true,
};

const uvOptions: OptionPhase = {
  ...uvGlobals,
  argFlags: [
    ...(uvGlobals.argFlags ?? []),
    ...spellings(`
      -b -C -c -f -i -p -P -w --build-constraints --build-constraint --config-setting
      --config-settings --config-settings-package --constraints --constraint --default-index
      --env-file --exclude-newer --exclude-newer-package --extra-index-url --find-links
      --fork-strategy --from --index --index-strategy --index-url --keyring-provider
      --link-mode --no-binary-package --no-build-isolation-package --no-build-package
      --no-sources-package --overrides --override --prerelease --prerelease-package --python
      --python-platform --refresh-package --reinstall-package --resolution --torch-backend
      --upgrade-group --upgrade-package --with --with-editable --with-requirements
    `),
  ],
  noArgFlags: [
    ...(uvGlobals.noArgFlags ?? []),
    ...spellings(`
      -U --compile-bytecode --compile --force-reinstall --isolated --lfs --no-binary
      --no-build --no-build-isolation --no-env-file --no-index --no-require-build-hashes
      --no-sources --refresh --reinstall --require-build-hashes --upgrade
    `),
  ],
};

const yarnLeading = { argFlags: ["--cwd"], stopFlags: helpAndVersion };

/** Literal subcommand selectors and their option phases share frozen defaults. @internal */
export const PACKAGE_RUNNER_GRAMMARS = deepFreeze({
  npx: {
    options: npxOptions,
    operand: "package",
    packageFlags: ["-p", "--package"],
  },
  "npm-exec": {
    leading: npmOptions,
    options: npmOptions,
    operand: "package",
    packageFlags: ["--package"],
  },
  "pnpm-exec": {
    leading: { ...pnpmOptions, ...pnpmSelectors },
    options: pnpmOptions,
    operand: "command",
    shellModeFlags: true,
  },
  "pnpm-dlx": {
    leading: { ...pnpmDlxOptions, ...pnpmSelectors },
    options: pnpmDlxOptions,
    operand: "package",
    packageFlags: ["--package"],
    shellModeFlags: true,
  },
  "yarn-exec": {
    leading: yarnLeading,
    options: { stopFlags: helpAndVersion },
    operand: "shell",
  },
  "yarn-dlx": {
    leading: yarnLeading,
    options: {
      argFlags: ["-p", "--package"],
      noArgFlags: ["-q", "--quiet", "--no-quiet"],
      stopFlags: helpAndVersion,
    },
    operand: "yarn",
    packageFlags: ["-p", "--package"],
  },
  bunx: {
    leading: { ...bunOptions, attachedOperandsOnly: true },
    options: bunOptions,
    operand: "package",
    packageFlags: ["-p", "--package"],
  },
  "uv-tool-run": {
    leading: { ...uvGlobals, separator: "stop" },
    options: uvOptions,
    operand: "uv",
    packageFlags: ["--from"],
  },
} satisfies Record<PackageRunner["grammar"], RunnerGrammar>);

/**
 * Default package-runner launchers: each entry names the executables and literal
 * subcommand selectors that choose one grammar in {@link PACKAGE_RUNNER_GRAMMARS}.
 * @internal
 */
export const PACKAGE_RUNNER_LAUNCHERS: readonly PackageRunner[] = [
  { kind: "package-runner", names: ["npx"], grammar: "npx" },
  {
    kind: "package-runner",
    names: ["npm"],
    subcommands: ["exec"],
    grammar: "npm-exec",
  },
  {
    kind: "package-runner",
    names: ["npm"],
    subcommands: ["x"],
    grammar: "npm-exec",
  },
  {
    kind: "package-runner",
    names: pnpmNames,
    subcommands: ["exec"],
    grammar: "pnpm-exec",
  },
  ...pnpmDlxNames.map((selector): PackageRunner => ({
    kind: "package-runner",
    names: pnpmNames,
    subcommands: [selector],
    grammar: "pnpm-dlx",
  })),
  ...pnpmRecursive.flatMap((recursive): PackageRunner[] => [
    {
      kind: "package-runner",
      names: pnpmNames,
      subcommands: [recursive, "exec"],
      grammar: "pnpm-exec",
    },
    ...pnpmDlxNames.map((selector): PackageRunner => ({
      kind: "package-runner",
      names: pnpmNames,
      subcommands: [recursive, selector],
      grammar: "pnpm-dlx",
    })),
  ]),
  { kind: "package-runner", names: ["pnx", "pnpx"], grammar: "pnpm-dlx" },
  {
    kind: "package-runner",
    names: ["yarn"],
    subcommands: ["dlx"],
    grammar: "yarn-dlx",
  },
  {
    kind: "package-runner",
    names: ["yarn"],
    subcommands: ["exec"],
    grammar: "yarn-exec",
  },
  { kind: "package-runner", names: ["bunx"], grammar: "bunx" },
  {
    kind: "package-runner",
    names: ["bun"],
    subcommands: ["x"],
    grammar: "bunx",
  },
  { kind: "package-runner", names: ["uvx"], grammar: "uv-tool-run" },
  {
    kind: "package-runner",
    names: ["uv"],
    subcommands: ["tool", "run"],
    grammar: "uv-tool-run",
  },
];

/** The option scan retains choices that affect the meaning of the command operand. */
interface RunnerState {
  readonly npm: "exec" | "npx" | undefined;
  index: number;
  literal: boolean;
  explicitPackage: boolean;
  uvSource: { readonly text: string; readonly index: number } | undefined;
  shellMode: boolean;
  callIndex: number | undefined;
  readonly info: Map<string, boolean>;
}

interface Option {
  readonly spelling: string;
  readonly value: string | undefined;
  readonly unknownValue: boolean;
}

/** A dynamic value can still have a fixed option spelling and argv boundary. */
function optionAt(args: PreparedArgv, index: number): Option | undefined {
  const word = args.argv[index];
  const text = word.static
    ? word.text
    : (args.factsAt(index)?.knownPrefix ?? "");
  const equals = text.indexOf("=");
  if (!text.startsWith("-") || text.length === 1) return undefined;
  if (!word.static && (equals === -1 || !args.isSingleField(index)))
    return undefined;
  return equals === -1
    ? { spelling: text, value: undefined, unknownValue: false }
    : {
        spelling: text.slice(0, equals),
        value: word.static ? text.slice(equals + 1) : undefined,
        unknownValue: !word.static,
      };
}

/** A dynamic word can stand in for a literal when its known edges allow it. */
function couldEqual(args: PreparedArgv, index: number, text: string): boolean {
  const facts = args.factsAt(index);
  return (
    text.startsWith(facts?.knownPrefix ?? "") &&
    text.endsWith(facts?.knownSuffix ?? "")
  );
}

/**
 * The longest prefixes where an npm 11.21.3 Boolean key blocks an
 * abbreviation of a value-taking or information option. Retaining these
 * boundaries avoids a table of Boolean keys. npm 12 rejects abbreviations.
 *
 * @see https://github.com/npm/cli/blob/v11.21.3/workspaces/config/lib/definitions/definitions.js
 * @see https://github.com/npm/cli/releases/tag/v12.0.0
 */
const npmAbbreviationConflicts = spellings(`
  --allow-script --audit --b --de --expect-result --global --includ --install-
  --li --omi --packages-a --pref --provenance --save-pr --sh --workspac
`);

/** Retains npm 11's unique-prefix behavior where it affects argv boundaries. */
function npmLongOption(spelling: string, phase: OptionPhase): string {
  if (!spelling.startsWith("--")) return spelling;
  const names = [...(phase.argFlags ?? []), ...(phase.stopFlags ?? [])];
  if (
    names.includes(spelling) ||
    npmFixedFlags.includes(spelling) ||
    npmAbbreviationConflicts.some((prefix) => prefix.startsWith(spelling))
  )
    return spelling;
  const matches = names.filter((name) => name.startsWith(spelling));
  return matches.length === 1 ? matches[0] : spelling;
}

/** npm shorthands expand independently. Only the final option can take a source operand. */
function npmCluster(spelling: string, phase: OptionPhase): readonly string[] {
  if (!/^-[^-].+$/.test(spelling) || npmFixedFlags.includes(spelling))
    return [spelling];
  const flags = Array.from(spelling.slice(1), (letter) => `-${letter}`);
  return flags
    .slice(0, -1)
    .every(
      (flag) =>
        phase.noArgFlags?.includes(flag) === true ||
        phase.stopFlags?.includes(flag) === true ||
        npmFixedFlags.includes(flag),
    )
    ? flags
    : [spelling];
}

/** Canonical npm information flags share a setting across aliases and negations. */
function npmInfo(name: string): string {
  switch (name) {
    case "-v":
      return "--version";
    case "--versions":
    case "--version":
      return name;
    default:
      return "--usage";
  }
}

/**
 * The npx pre-scan can pass a positional word when its npm version does not
 * declare the preceding key as a switch. That distinction matters if nopt
 * can consume a Boolean literal or see another option before a separator
 * would be inserted.
 */
function npxConfigBoundaryIsAmbiguous(
  args: PreparedArgv,
  index: number,
  name: string,
): boolean {
  if (
    !name.startsWith("--") ||
    name === "--yes" ||
    name === "--color" ||
    name === "--browser"
  )
    return false;
  const next = args.argv.at(index + 1);
  if (next?.static !== true || next.text.startsWith("-")) return false;
  if (next.text === "true" || next.text === "false") return true;
  const following = args.argv.at(index + 2);
  return (
    following !== undefined &&
    (!following.static || following.text.startsWith("-"))
  );
}

/** Reads a runner phase up to its first operand, or visits all operands for npm exec. */
function readOptions(
  args: PreparedArgv,
  state: RunnerState,
  phase: OptionPhase,
  grammar: RunnerGrammar,
  positionals?: number[],
): UnknownLaunch | "stop" | undefined {
  while (state.index < args.argv.length && !state.literal) {
    const index = state.index;
    const word = args.argv[index];
    if (word.static && word.text === "--") {
      if (phase.separator === "stop") return "stop";
      state.index++;
      state.literal = phase.separator !== "skip";
      continue;
    }
    const option = optionAt(args, index);
    if (option === undefined) {
      const prefix = args.factsAt(index)?.knownPrefix ?? "";
      if (
        !word.static &&
        (!args.isSingleField(index) || prefix === "" || prefix.startsWith("-"))
      )
        return { state: "unknown", reason: "dynamic-word", atIndex: index };
      if (positionals === undefined || state.npm === "npx") break;
      positionals.push(state.index++);
      continue;
    }

    const cluster =
      state.npm === "exec"
        ? npmCluster(option.spelling, phase)
        : [option.spelling];
    const spelling = cluster[cluster.length - 1];
    for (const flag of cluster.slice(0, -1)) {
      if (phase.stopFlags?.includes(flag)) state.info.set(npmInfo(flag), true);
    }
    const npmSpelling =
      state.npm !== undefined && spelling === "--no"
        ? "--no-yes"
        : state.npm !== undefined && spelling === "--local"
          ? "--no-global"
          : spelling;
    const negation =
      state.npm === undefined
        ? undefined
        : /^--(?:no-)+/i.exec(npmSpelling)?.[0];
    const name =
      state.npm === undefined
        ? spelling
        : npmLongOption(
            negation === undefined
              ? npmSpelling
              : `--${npmSpelling.slice(negation.length)}`,
            phase,
          );
    const fixed =
      state.npm !== undefined &&
      (npmFixedFlags.includes(spelling) ||
        (state.npm === "npx" && spelling === "--no-install"));
    const info = phase.stopFlags?.includes(name) === true;
    const noValue = option.value === undefined && !option.unknownValue;
    const configOverride =
      phase.configOverrides === true &&
      name.startsWith("--config.") &&
      name.length > "--config.".length;
    const negatedFlag =
      phase.negateFlags === true &&
      name.startsWith("--no-") &&
      !name.startsWith("--no-no-") &&
      phase.noArgFlags?.includes(`--${name.slice(5)}`) === true;
    const flag =
      phase.noArgFlags?.includes(name) === true ||
      (noValue && phase.bareFlags?.includes(name) === true) ||
      negatedFlag ||
      configOverride ||
      (state.npm !== undefined &&
        npmSpelling.startsWith("--") &&
        npmSpelling.length > 2);
    let takesValue =
      phase.argFlags?.includes(name) === true && negation === undefined;
    let value = option.value;
    let matchName = name;
    let shellMode =
      name === "-c" ||
      name === "--shell-mode" ||
      (negatedFlag && name === "--no-shell-mode");
    let recognized = info || flag || fixed || takesValue;
    if (
      !recognized &&
      phase.shortClusters &&
      option.value === undefined &&
      !option.unknownValue
    ) {
      const match = matchShortFlagCluster(name, phase);
      if (match !== undefined) {
        recognized = true;
        matchName = match.flag;
        value = match.attached;
        takesValue = match.words === 2 || match.attached !== undefined;
        const flags = takesValue
          ? name.slice(1, name.indexOf(matchName.slice(1), 1))
          : name.slice(1);
        shellMode = flags.includes("c");
      }
    }
    if (!recognized)
      return {
        state: "unknown",
        reason: word.static ? "unknown-option" : "dynamic-word",
        atIndex: index,
      };
    if (info && !state.npm) return "stop";

    const next = args.argv.at(index + 1);
    const nextText = next?.static ? next.text : undefined;
    if (takesValue && value === undefined && !option.unknownValue) {
      if (phase.attachedOperandsOnly === true) return "stop";
      if (next === undefined || nextText === "--")
        return { state: "unknown", reason: "missing-operand", atIndex: index };
      if (!args.isSingleField(index + 1))
        return { state: "unknown", reason: "dynamic-word", atIndex: index + 1 };
      state.index++;
      value = nextText;
    } else if (value === undefined && !option.unknownValue && !fixed) {
      // npx's pre-scan walks past one non-option after a bare negated key
      // (including --no, expanded to --no-yes). nopt still sees that word
      // before the implicit separator and can interpret a later --version.
      // --no-install is a recognized switch rewritten to --yes=false.
      const npxSkipsPositional = state.npm === "npx" && negation !== undefined;
      if (
        state.npm === "npx" &&
        !npxSkipsPositional &&
        !info &&
        npxConfigBoundaryIsAmbiguous(args, index, name)
      )
        return { state: "unknown", reason: "unknown-option", atIndex: index };
      const npmReadsBooleanValue = state.npm === "exec" || npxSkipsPositional;
      const optional = npmReadsBooleanValue
        ? ["true", "false", ...(name === "--color" ? ["always"] : [])]
        : phase === bunOptions && name === "--yes"
          ? ["false"]
          : [];
      const browserValue = npmReadsBooleanValue && name === "--browser";
      if (
        nextText !== undefined &&
        (optional.includes(nextText) ||
          (browserValue && !/^-[^-]/.test(nextText)))
      ) {
        state.index++;
        value = nextText;
      } else if (
        npxSkipsPositional &&
        nextText !== undefined &&
        !nextText.startsWith("-")
      ) {
        state.index++;
        positionals?.push(state.index);
      } else if (
        next?.static === false &&
        (browserValue ||
          npxSkipsPositional ||
          optional.some((text) => couldEqual(args, index + 1, text)))
      ) {
        return { state: "unknown", reason: "dynamic-word", atIndex: index + 1 };
      }
    }
    if (info) {
      if (option.unknownValue)
        return { state: "unknown", reason: "dynamic-word", atIndex: index };
      state.info.set(
        npmInfo(name),
        negation !== undefined && (negation.length - 2) % 6 === 3
          ? value === "false"
          : value !== "false",
      );
    }
    if (
      state.npm &&
      negation === undefined &&
      (name === "--call" || name === "-c")
    ) {
      state.callIndex = value === "" ? undefined : index;
    }
    if (negation === undefined && grammar.packageFlags?.includes(matchName)) {
      if (grammar.operand === "uv") {
        // uv's --from selects exactly one package request.
        if (state.explicitPackage) return "stop";
        state.uvSource =
          value === undefined ? undefined : { text: value, index: state.index };
      }
      state.explicitPackage = true;
    }
    if (shellMode && grammar.shellModeFlags === true)
      state.shellMode =
        option.unknownValue ||
        (negatedFlag ? value === "false" : value !== "false");
    state.index++;
  }
  return undefined;
}

/** A portable shell atom can identify one command without parsing an embedded program. */
const shellAtom = /^[a-z\d_./@%+:-]+$/i;

/**
 * uv rejects bare Python script names as package requests. A path with the
 * same extension may name a local package directory, which needs filesystem
 * information to distinguish from a script. Git requirements may also end
 * in a script extension.
 *
 * @see https://github.com/astral-sh/uv/blob/0.13.15/crates/uv-tool-commands/src/run.rs#L161-L242
 */
function uvScriptRequest(
  text: string,
): "script" | "possible-script" | undefined {
  if (!/\.pyw?(?:[/\\]\.?)*$/i.test(text)) return undefined;
  if (/^[a-z\d][a-z\d_.-]*\.pyw?$/i.test(text)) return "script";
  if (/^(?:[a-z\d][a-z\d_.-]*(?:\[[^\]]*\])?\s*@\s*)?git\+/i.test(text))
    return undefined;
  return "possible-script";
}

/**
 * An implicit uv request names a tool through a requirement or an interpreter
 * selector. Leave concatenated variant selectors such as `python3.14t`
 * unresolved as executable names.
 *
 * @see https://docs.astral.sh/uv/concepts/python-versions/
 */
function uvCommand(text: string): string | undefined {
  if (/^(?:python|pypy|graalpy)\d+(?:\.\d+)*[td]+$/.test(text))
    return undefined;
  if (/^(?:python|pypy|graalpy)(?:\d+(?:\.\d+)*)?(?:@\d[\w.+-]*)?$/.test(text))
    return "python";
  if (/\.(?:whl|zip|tar(?:\.[a-z\d]+)?|tgz)$/i.test(text)) return undefined;
  return /^\s*([a-z\d](?:[a-z\d_.-]*[a-z\d])?)(?=\s*(?:$|\[|@|[<>=!~;(]))/i.exec(
    text,
  )?.[1];
}

/** Selects a literal command or records why its spelling requires information beyond argv. */
function commandBoundary(
  args: PreparedArgv,
  state: RunnerState,
  grammar: RunnerGrammar,
  argvIndices: readonly number[],
): LaunchBoundary | undefined {
  const [commandIndex] = argvIndices;
  const word = args.argv[commandIndex];
  if (!args.isSingleField(commandIndex))
    return { state: "unknown", reason: "dynamic-word", atIndex: commandIndex };
  if (word.static && word.text === "")
    return {
      state: "unknown",
      reason: "missing-command",
      atIndex: commandIndex,
    };
  if (
    !state.explicitPackage &&
    (grammar.operand === "package" || grammar.operand === "yarn")
  )
    return {
      state: "unknown",
      reason: "package-bin",
      atIndex: commandIndex,
      argvIndices,
    };
  if (state.shellMode || grammar.operand === "shell" || state.npm) {
    const atIndex = (state.shellMode ? argvIndices : [commandIndex]).find(
      (index) => {
        const part = args.argv[index];
        return !part.static || !shellAtom.test(part.text);
      },
    );
    if (atIndex !== undefined)
      return {
        state: "unknown",
        reason: "embedded-command",
        atIndex,
        argvIndices,
      };
  }
  let commandText: string | undefined;
  if (grammar.operand === "yarn" && word.static) {
    commandText = /^(?:@[^/@]+\/)?([^/@]+)(?:@.+)?$/.exec(word.text)?.[1];
    if (commandText === undefined)
      return {
        state: "unknown",
        reason: "package-bin",
        atIndex: commandIndex,
        argvIndices,
      };
  }
  if (grammar.operand === "uv") {
    const request = state.explicitPackage
      ? state.uvSource
      : word.static
        ? { text: word.text, index: commandIndex }
        : undefined;
    if (request !== undefined) {
      const script = uvScriptRequest(request.text);
      if (script === "script") return undefined;
      if (!state.explicitPackage) commandText = uvCommand(request.text);
      if (
        script === "possible-script" ||
        (!state.explicitPackage && commandText === undefined)
      )
        return {
          state: "unknown",
          reason: "package-bin",
          atIndex: request.index,
          argvIndices,
        };
    }
  }
  return {
    state: "located",
    commandIndex,
    argvIndices,
    ...(commandText === undefined ? {} : { commandText }),
  };
}

/**
 * Tests whether a literal selector sequence is reachable from an unparseable
 * leading option. An unmodeled option can occupy one field or take a separate
 * operand. Known options still consume their operands on either path.
 */
function hasLiteralSelectors(
  args: PreparedArgv,
  state: RunnerState,
  phase: OptionPhase,
  grammar: RunnerGrammar,
  selectors: readonly string[],
  firstSelector: number,
): boolean {
  const pending = [
    { index: state.index, literal: state.literal, selector: firstSelector },
  ];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const position = pending.pop();
    if (position === undefined) break;
    const key = `${String(position.index)}:${String(position.selector)}:${String(position.literal)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const scan = { ...state, ...position, info: new Map(state.info) };
    const result = readOptions(args, scan, phase, grammar);
    if (result === "stop") continue;
    if (result !== undefined) {
      const afterFailure = result.atIndex + 1;
      pending.push({ ...position, index: afterFailure, literal: scan.literal });
      const option = optionAt(args, scan.index);
      const next = args.argv.at(afterFailure);
      if (
        phase.configOverrides !== true &&
        result.atIndex === scan.index &&
        option?.value === undefined &&
        option?.unknownValue !== true &&
        next !== undefined &&
        (!next.static ||
          (!next.text.startsWith("-") &&
            phase.subcommands?.includes(next.text) !== true))
      )
        pending.push({
          ...position,
          index: afterFailure + 1,
          literal: scan.literal,
        });
      continue;
    }
    const word = args.argv.at(scan.index);
    if (word?.static !== true || word.text !== selectors[position.selector])
      continue;
    if (position.selector + 1 === selectors.length) return true;
    pending.push({
      index: scan.index + 1,
      literal: scan.literal,
      selector: position.selector + 1,
    });
  }
  return false;
}

/**
 * A selected grammar returns its observations. A leading uncertainty with
 * literal selector evidence is tentative until all candidate grammars have
 * had a chance to select the subcommand.
 * @internal
 */
export function scanPackageRunner(
  args: PreparedArgv,
  start: number,
  spec: PackageRunner,
): readonly LaunchBoundary[] | UnknownLaunch | undefined {
  const grammar: RunnerGrammar = PACKAGE_RUNNER_GRAMMARS[spec.grammar];
  const state: RunnerState = {
    index: start,
    npm:
      spec.grammar === "npx"
        ? "npx"
        : spec.grammar === "npm-exec"
          ? "exec"
          : undefined,
    literal: false,
    explicitPackage: false,
    uvSource: undefined,
    shellMode: false,
    callIndex: undefined,
    info: new Map(),
  };
  const selectors = spec.subcommands ?? [];
  const leading = grammar.leading ?? {};
  for (const [index, selector] of selectors.entries()) {
    const result = readOptions(args, state, leading, grammar);
    if (result === "stop") return [];
    if (result !== undefined)
      return hasLiteralSelectors(
        args,
        state,
        leading,
        grammar,
        selectors,
        index,
      )
        ? result
        : undefined;
    const word = args.argv.at(state.index);
    if (word?.static !== true || word.text !== selector) return undefined;
    state.index++;
  }
  const argvIndices: number[] = [];
  const result = readOptions(
    args,
    state,
    grammar.options,
    grammar,
    state.npm === undefined ? undefined : argvIndices,
  );
  if (result === "stop") return [];
  if (result !== undefined) return [result];
  if ([...state.info.values()].includes(true)) return [];
  if (state.callIndex !== undefined)
    return [
      {
        state: "unknown",
        reason: "embedded-command",
        atIndex: state.callIndex,
      },
    ];
  for (let index = state.index; index < args.argv.length; index++)
    argvIndices.push(index);
  if (argvIndices.length > 0) {
    const launch = commandBoundary(args, state, grammar, argvIndices);
    return launch === undefined ? [] : [launch];
  }
  // npm exec may start a configured interactive shell when no command was supplied.
  return state.npm === undefined
    ? []
    : [{ state: "unknown", reason: "missing-command", atIndex: start - 1 }];
}
