/** Declaration consumers receive analysis-owned observations over public faithful syntax types. */
import { expectType, expectError, expectAssignable } from "tsd";
import { LangZsh, parseSync } from "sh-ast";
import type { CallExpr, FlagsArithm, GoString, Word } from "sh-ast";
import * as analysis from "../dist/index.js";
import type {
  Argv0Resolution,
  CommandInventory,
  CommandSite,
  CommandUncertainty,
  WordResolution,
} from "../dist/index.js";

const file = parseSync("echo x", { Variant: LangZsh });
const inventory = analysis.enumerateCommands(file);
expectType<CommandInventory>(inventory);
expectType<CommandSite[]>(inventory.commands);
expectType<CommandUncertainty[]>(inventory.uncertainties);
expectType<CallExpr>(inventory.commands[0].node);
const frame = inventory.commands[0].context[0];
if (frame.kind === "function") {
  expectType<readonly GoString[]>(frame.names);
}
expectType<FlagsArithm>(inventory.uncertainties[0].node);
expectType<"opaque-zsh-subscript">(inventory.uncertainties[0].reason);
expectType<Argv0Resolution>(analysis.resolveArgv0(inventory.commands[0]));
expectType<readonly analysis.CommandLauncherSpec[]>(
  analysis.DEFAULT_COMMAND_LAUNCHERS,
);
const launches = analysis.resolveCommandLaunches(inventory.commands[0], {
  commandLaunchers: [{ kind: "options", names: ["batch"], argFlags: ["-j"] }],
});
expectType<readonly analysis.CommandLaunch[]>(launches);
const launch = launches[0];
if (launch.state === "located") {
  expectType<number>(launch.commandIndex);
  expectType<number | undefined>(launch.endIndex);
  expectType<Argv0Resolution>(launch.initialArgv0);
} else if (launch.state === "default") {
  expectType<string>(launch.command);
} else {
  expectType<analysis.CommandLaunchUnknownReason>(launch.reason);
}
expectType<WordResolution>(
  analysis.resolveWord({ Type: "Word", Parts: null } satisfies Word, {
    filenameGeneration: false,
  }),
);
expectAssignable<Error>(new analysis.ShAnalyzeMaxDepthError(500));
expectType<"SH_ANALYSIS_MAX_DEPTH">(
  new analysis.ShAnalyzeMaxDepthError(500).code,
);
// Parsing remains a separate dependency, rather than a forwarded analysis API.
// eslint-disable-next-line @typescript-eslint/no-unsafe-call -- tsd must receive this invalid public API call to assert its compile-time rejection.
expectError(analysis.parseSync("echo x"));
// The hard break returns a record; callers must explicitly examine its commands and uncertainty.
// eslint-disable-next-line @typescript-eslint/no-unsafe-call -- tsd must receive this invalid public API call to assert its compile-time rejection.
expectError(analysis.enumerateCommands(file).map(() => 0));
// Analysis failure ownership is independent of the binding failure hierarchy.
expectError(analysis.ShAstError);
// Legacy assignment shorthand is absent from the independent package contract.
expectError(
  analysis.resolveArgv0(inventory.commands[0], {
    transparentWrappers: [{ names: ["retry"], skipAssignmentOperands: true }],
  }),
);

const copyCause = new RangeError("Maximum call stack size exceeded");
const copyRefusal = new analysis.ShAnalyzeResourceError(
  "brace-observation-copy",
  copyCause,
);
expectAssignable<analysis.ShAnalysisError>(copyRefusal);
expectType<"SH_ANALYSIS_RESOURCE">(copyRefusal.code);
expectType<"brace-observation-copy">(copyRefusal.operation);
expectType<RangeError>(copyRefusal.cause);
// Only the documented copy operation is part of this resource-refusal contract.
expectError(
  new analysis.ShAnalyzeResourceError("enumerate-commands", copyCause),
);

const wordOptions: analysis.DescribeWordOptions = {
  context: "command-argument",
  dialect: "zsh",
  braceExpansion: false,
};
const facts = analysis.describeWord({ Type: "Word", Parts: null }, wordOptions);
expectType<analysis.WordFacts>(facts);
expectType<WordResolution>(facts.resolution);
expectType<readonly analysis.WordResolutionReason[]>(facts.features);
expectType<number>(facts.fields.min);
expectType<number | null>(facts.fields.max);
expectType<string>(facts.knownPrefix);
expectType<string>(facts.knownSuffix);
expectType<boolean>(facts.quoted);
if (facts.basename.known) expectType<string>(facts.basename.text);
expectType<readonly analysis.WordFacts[] | undefined>(
  inventory.commands[0].argvFacts,
);
expectType<analysis.DescribeWordOptions["dialect"] | undefined>(
  inventory.commands[0].dialect,
);
expectError(analysis.describeWord({ Type: "Word", Parts: null }));
expectError(analysis.describeWord({ Type: "Word", Parts: null }, {}));
expectError(analysis.enumerateCommands(file, {}));
const commandOptions: analysis.EnumerateCommandsOptions = { dialect: "posix" };
expectType<CommandInventory>(analysis.enumerateCommands(file, commandOptions));
expectType<Argv0Resolution>(
  analysis.resolveArgv0(inventory.commands[0], { dialect: "mksh" }),
);
expectError(
  analysis.describeWord({ Type: "Word", Parts: null }, { dialect: "dash" }),
);

expectType<WordResolution>(
  analysis.resolveWord(
    { Type: "Word", Parts: null },
    { context: "declaration-argument", dialect: "posix" },
  ),
);
