/** Package-runner grammars over resolved shell argv fields. */
import { deepFreeze } from "./deep-freeze.js";
import { matchShortFlagCluster } from "./resolve-argv0.js";
import type { prepareArgv0Resolution } from "./resolve-argv0.js";
import type {
  CommandLauncherSpec,
  LaunchBoundary,
} from "./resolve-command-launches.js";

type PreparedArgv = ReturnType<typeof prepareArgv0Resolution>;
type PackageRunner = Extract<CommandLauncherSpec, { kind: "package-runner" }>;
type UnknownLaunch = Extract<LaunchBoundary, { state: "unknown" }>;

/** Option arity and termination within one phase of a runner's argv. */
interface OptionPhase {
  readonly argFlags?: readonly string[];
  readonly noArgFlags?: readonly string[];
  readonly stopFlags?: readonly string[];
  readonly shortClusters?: boolean;
  readonly separator?: "skip";
  readonly configAssignments?: boolean;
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

/** npm CLI configuration shared by npm exec and npx. Boolean options can take a separate value. */
const npmOptions: OptionPhase = {
  argFlags: spellings(`
    -C -L -c -m -w --_auth --access --allow-directory --allow-file --allow-git --allow-remote
    --allow-scripts --also --audit-level --auth-type --before --ca --cache --cache-max --cache-min
    --cafile --call --cert --cidr --cpu --depth --diff --diff-dst-prefix --diff-src-prefix
    --diff-unified --editor --enjoy-by --expect-result-count --expires --fetch-retries
    --fetch-retry-factor --fetch-retry-maxtimeout --fetch-retry-mintimeout --fetch-timeout --git
    --globalconfig --heading --https-proxy --include --init-author-email --init-author-name
    --init-author-url --init-license --init-module --init-type --init-version --init.author.email
    --init.author.name --init.author.url --init.license --init.module --init.version --install-strategy
    --key --libc --local-address --location --lockfile-version --loglevel --logs-dir --logs-max
    --maxsockets --message --min-release-age --min-release-age-exclude --name --node-gyp
    --node-options --noproxy --omit --only --orgs --orgs-permission --os --otp --pack-destination
    --package --packages --packages-and-scopes-permission --password --prefix --preid
    --provenance-file --proxy --reg --registry --replace-registry-host --save-prefix --sbom-format
    --sbom-type --scope --scopes --script-shell --searchexclude --searchlimit --searchopts
    --searchstaleness --shell --tag --tag-version-prefix --token-description --umask --user-agent
    --userconfig --viewer --which --workspace
  `),
  noArgFlags: spellings(`
    -B -D -E -O -P -S -a -f -g -l -p -y --all --allow-same-version --allow-scripts-pending
    --allow-scripts-pin --audit --bin-links --browser --bypass-2fa --color --commit-hooks
    --dangerously-allow-all-scripts --desc --description --dev --diff-ignore-all-space
    --diff-name-only --diff-no-prefix --diff-text --dry-run --engine-strict --expect-results
    --force --foreground-scripts --format-package-lock --fund --git-tag-version --global
    --global-style --if-present --ignore-scripts --include-attestations --include-staged
    --include-workspace-root --init-private --install-links --iwr --json --legacy-bundling
    --legacy-peer-deps --link --long --omit-lockfile-registry-resolved --offline --optional
    --package-lock --package-lock-only --packages-all --parseable --porcelain --prefer-dedupe
    --prefer-offline --prefer-online --production --progress --provenance --read-only --readonly
    --rebuild-bundle --save --save-bundle --save-dev --save-exact --save-optional --save-peer
    --save-prod --shrinkwrap --sign-git-commit --sign-git-tag --strict-allow-scripts
    --strict-peer-deps --strict-ssl --timing --unicode --update-notifier --workspaces
    --workspaces-update --ws --yes
  `),
  stopFlags: [...helpAndVersion, "-?", "-H", "-v", "--usage", "--versions"],
};

const npmFixedFlags = spellings(
  "-d -dd -ddd -n -q -s --dd --ddd --local --no --quiet --silent --verbose",
);
const npxOptions: OptionPhase = {
  ...npmOptions,
  argFlags: [...(npmOptions.argFlags ?? []), "-p"],
  noArgFlags: (npmOptions.noArgFlags ?? []).filter((name) => name !== "-p"),
};

/** pnpm shares workspace and configuration options on either side of exec or dlx. */
const pnpmOptions: OptionPhase = {
  argFlags: spellings(`
    -C -F --dir --store-dir --state-dir --env-file --npmrc-auth-file --userconfig
    --workspace-packages --registry --http-proxy --https-proxy --no-proxy --reporter
    --loglevel --filter --filter-prod --workspace-concurrency --test-pattern
    --changed-files-ignore-pattern --resume-from
  `),
  noArgFlags: spellings(`
    -r --recursive -w --workspace-root -c --shell-mode -y --yes -s --silent --color
    --no-color --ignore-workspace --no-progress --stream --aggregate-output --use-stderr
    --fail-if-no-match --no-fail-if-no-match --include-workspace-root --no-include-workspace-root
    --sort --no-sort --reverse --parallel --report-summary --no-reporter-hide-prefix
  `),
  stopFlags: [...helpAndVersion, "-v"],
  shortClusters: true,
  configAssignments: true,
};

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
    "--minimum-release-age",
    "--minimum-release-age-exclude",
  ],
};

const bunOptions: OptionPhase = {
  argFlags: spellings(`
    -p --package --cwd --env-file --minimum-release-age --min-release-age --registry --reg
    --config.registry --ca --cafile
  `),
  noArgFlags: spellings(`
    -b --bun --no-install --no --no-yes --yes --yes=false -n --offline --use-system-ca
    --use-openssl-ca --use-bundled-ca --trust --ignore-scripts --verbose --silent
    -v --version --revision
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

/** Literal subcommand selectors and their option phases share frozen defaults. */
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
    leading: pnpmOptions,
    options: pnpmOptions,
    operand: "command",
    shellModeFlags: true,
  },
  "pnpm-dlx": {
    leading: pnpmDlxOptions,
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
    leading: { stopFlags: helpAndVersion, separator: "skip" },
    options: bunOptions,
    operand: "package",
    packageFlags: ["-p", "--package"],
  },
  "uv-tool-run": {
    leading: uvGlobals,
    options: uvOptions,
    operand: "uv",
    packageFlags: ["--from"],
  },
} satisfies Record<PackageRunner["grammar"], RunnerGrammar>);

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
    names: ["pnpm"],
    subcommands: ["exec"],
    grammar: "pnpm-exec",
  },
  {
    kind: "package-runner",
    names: ["pnpm"],
    subcommands: ["dlx"],
    grammar: "pnpm-dlx",
  },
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

/** npm expands a unique configuration prefix after checking the exact spelling. */
function npmLongOption(spelling: string, phase: OptionPhase): string {
  if (!spelling.startsWith("--")) return spelling;
  const names = [
    ...(phase.argFlags ?? []),
    ...(phase.noArgFlags ?? []),
    ...(phase.stopFlags ?? []),
  ];
  if (names.includes(spelling) || npmFixedFlags.includes(spelling))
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
      if (positionals === undefined) break;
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
    const negated = state.npm && spelling.startsWith("--no-");
    const name =
      state.npm === undefined
        ? spelling
        : npmLongOption(negated ? `--${spelling.slice(5)}` : spelling, phase);
    const fixed =
      state.npm !== undefined &&
      (npmFixedFlags.includes(spelling) ||
        (state.npm === "npx" && spelling === "--no-install"));
    const info = phase.stopFlags?.includes(name) === true;
    const flag = phase.noArgFlags?.includes(name) === true;
    let takesValue = phase.argFlags?.includes(name) === true && !negated;
    let value = option.value;
    let matchName = name;
    let shellMode = name === "-c" || name === "--shell-mode";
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
    if (
      !recognized &&
      phase.configAssignments === true &&
      name.startsWith("--config.") &&
      (value !== undefined || option.unknownValue)
    )
      recognized = true;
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
      if (next === undefined || nextText === "--")
        return { state: "unknown", reason: "missing-operand", atIndex: index };
      if (!args.isSingleField(index + 1))
        return { state: "unknown", reason: "dynamic-word", atIndex: index + 1 };
      state.index++;
      value = nextText;
    } else if (value === undefined && !option.unknownValue && !fixed) {
      // npx inserts a separator before its first positional argument, including
      // a separate Boolean-looking word. npm exec instead leaves it to nopt.
      const optional =
        state.npm === "exec"
          ? ["true", "false", ...(name === "--color" ? ["always"] : [])]
          : phase === bunOptions && name === "--yes"
            ? ["false"]
            : [];
      const browserValue = state.npm === "exec" && name === "--browser";
      if (
        nextText !== undefined &&
        (optional.includes(nextText) ||
          (browserValue && !/^-[^-]/.test(nextText)))
      ) {
        state.index++;
        value = nextText;
      } else if (
        next?.static === false &&
        (browserValue ||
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
        negated ? value === "false" : value !== "false",
      );
    }
    if (state.npm && (name === "--call" || name === "-c")) {
      state.callIndex = value === "" ? undefined : index;
    }
    if (grammar.packageFlags?.includes(matchName)) state.explicitPackage = true;
    if (shellMode && grammar.shellModeFlags === true)
      state.shellMode = value !== "false";
    state.index++;
  }
  return undefined;
}

/** A portable shell atom can identify one command without parsing an embedded program. */
const shellAtom = /^[a-z\d_./@%+:-]+$/i;

/** An implicit uv request names a tool through a requirement or an interpreter selector. */
function uvCommand(text: string): string | undefined {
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
): LaunchBoundary {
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
  if (grammar.operand === "uv" && word.static && !state.explicitPackage) {
    commandText = uvCommand(word.text);
    if (commandText === undefined)
      return {
        state: "unknown",
        reason: "package-bin",
        atIndex: commandIndex,
        argvIndices,
      };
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
        result.atIndex === scan.index &&
        option?.value === undefined &&
        option?.unknownValue !== true &&
        next !== undefined &&
        (!next.static || !next.text.startsWith("-"))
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
    spec.grammar === "npm-exec" ? argvIndices : undefined,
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
  if (argvIndices.length > 0)
    return [commandBoundary(args, state, grammar, argvIndices)];
  // npm exec may start a configured interactive shell when no command was supplied.
  return state.npm === undefined
    ? []
    : [{ state: "unknown", reason: "missing-command", atIndex: start - 1 }];
}
