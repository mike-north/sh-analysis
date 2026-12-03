import { parseSync } from "sh-ast";
import { describe, expect, it } from "vitest";
import { enumerateCommands, resolveArgv0 } from "../../src/index.js";
import type { CommandSite, ResolveArgv0Options } from "../../src/index.js";

/** Returns the only simple command, retaining argv and syntax for provenance checks. */
function site(source: string, dialect?: "bash"): CommandSite {
  const { commands } = enumerateCommands(
    parseSync(source),
    dialect === undefined ? undefined : { dialect },
  );
  expect(commands).toHaveLength(1);
  return commands[0];
}

describe("embedded program observations", () => {
  // Bash Reference Manual, Invoking Bash, and POSIX sh(1p): -c reads the
  // command string after option processing; -o consumes its option name.
  // Bash 5.3.9 and dash confirm the cluster and terminator cases.
  it.each([
    ["bash -c 'echo x'", "bash", 0, 1, 2, "echo x"],
    ["bash -eo pipefail -c 'echo x'", "bash", 0, 3, 4, "echo x"],
    ["bash -co errexit 'echo x'", "bash", 0, 1, 3, "echo x"],
    ["sh -ec 'echo x'", "sh", 0, 1, 2, "echo x"],
    ["bash -c -- '-e'", "bash", 0, 1, 3, "-e"],
    ["bash --rcfile config -c 'echo x' label", "bash", 0, 3, 4, "echo x"],
    ["sudo bash -c 'x'", "bash", 1, 2, 3, "x"],
    ["env A=1 sh -c 'x'", "sh", 2, 3, 4, "x"],
    ["env A=1 ./sh -c ''", "sh", 2, 3, 4, ""],
    // zsh(1) and ksh(1) accept attached option names. ksh also accepts -co.
    ["zsh -oerrexit -c 'echo x'", "zsh", 0, 2, 3, "echo x"],
    ["ksh -co errexit 'echo x'", "ksh", 0, 1, 3, "echo x"],
  ])(
    "%s identifies the source of the command string",
    (source, name, executableIndex, selectorIndex, payloadIndex, payload) => {
      const input = site(source);
      const result = resolveArgv0(input);
      expect(result.executable).toBe(input.argv[executableIndex]);
      expect(result.executableIndex).toBe(executableIndex);
      expect(result.embeddedProgram).toEqual({
        state: "observed",
        interpreter: name,
        selectorIndex,
        payloadIndex,
      });
      expect(input.argv[payloadIndex]).toEqual({ static: true, text: payload });
      expect(result.effective).toEqual({
        static: false,
        reason: "embedded-command",
      });
      expect(result.chainIndices.at(-1)).toBe(selectorIndex);
    },
  );

  it.each([
    "bash script.sh",
    "bash -e script.sh -c x",
    "bash -- -c",
    "bash -o errexit script.sh",
    "bash --norc script.sh",
    "printf -c x",
  ])("%s has no selector in the modeled option path", (source) => {
    const input = site(source);
    const result = resolveArgv0(input);
    expect(result.executable).toBe(input.argv[0]);
    expect(result.embeddedProgram).toEqual({ state: "absent" });
  });

  // Bash reads options until a non-option word or terminator. In particular,
  // an expansion after -c can still supply -e (or disappear when split).
  it.each([
    ['bash "$opts" -c x', "expansion"],
    ['bash -c "$opts" x', "expansion"],
    ['bash -o "$opts" -c x', "expansion"],
    ["bash --unlisted -c x", "unknown-flag"],
    ["bash -Q", "unknown-flag"],
    ["bash + -c x", "unknown-flag"],
    ["bash -e -rcfile x", "unknown-flag"],
    ["ksh -c +c x", "unknown-flag"],
    ["mksh -o -c x", "unknown-flag"],
    ["zsh -o SH_OPTION_LETTERS -b -c x", "unknown-flag"],
    ["zsh --emulate sh -b -c x", "unknown-flag"],
    ["bash -c --", "missing-operand"],
  ])("%s leaves the payload uncertain", (source, reason) => {
    const input = site(source);
    const result = resolveArgv0(input);
    expect(result.executable).toBe(input.argv[0]);
    expect(result.embeddedProgram).toEqual({ state: "unknown", reason });
  });

  it("keeps an unknown executable when a wrapper cannot locate its operand", () => {
    const input = site('sudo "$program" -c x');
    const result = resolveArgv0(input);
    expect(result.executable).toBe(input.argv[1]);
    expect(result.executableIndex).toBe(1);
    expect(result.embeddedProgram).toEqual({
      state: "unknown",
      reason: "expansion",
    });
    expect(resolveArgv0(site("env -S 'bash -c x'")).embeddedProgram).toEqual({
      state: "unknown",
      reason: "embedded-command",
    });
  });

  it("retains the word facts for a dynamic scalar payload after a terminator", () => {
    const input = site('bash -c -- "$program"', "bash");
    expect(resolveArgv0(input).embeddedProgram).toEqual({
      state: "observed",
      interpreter: "bash",
      selectorIndex: 1,
      payloadIndex: 3,
      payloadFacts: input.argvFacts?.[3],
    });
    expect(input.argvFacts?.[3].resolution).toEqual({
      static: false,
      reason: "expansion",
    });
    expect(
      resolveArgv0(site('bash -c -- "$@"', "bash")).embeddedProgram,
    ).toEqual({ state: "unknown", reason: "expansion" });
  });

  it("uses original indices and override facts when zero-field words disappear", () => {
    const input = site('env "$@" bash -c "$@" "echo $value"');
    // An empty unquoted AST word contributes no argument in Bash.
    const file = parseSync('env placeholder bash -c placeholder "echo $value"');
    const command = file.Stmts?.[0]?.Cmd;
    if (command?.Type !== "CallExpr") throw new Error("Expected a call");
    for (const index of [1, 4]) {
      const literal = command.Args?.[index]?.Parts?.[0];
      if (literal?.Type !== "Lit") throw new Error("Expected a literal");
      literal.Value = "";
    }
    const [zeroField] = enumerateCommands(file).commands;
    const options = { dialect: "bash" } as const;
    expect(resolveArgv0(zeroField, options).embeddedProgram).toMatchObject({
      state: "observed",
      selectorIndex: 3,
      payloadIndex: 5,
      payloadFacts: {
        resolution: { static: false, reason: "expansion" },
        fields: { min: 1, max: 1 },
        knownPrefix: "echo ",
      },
    });
    expect(resolveArgv0(input, options).embeddedProgram).toEqual({
      state: "unknown",
      reason: "expansion",
    });
  });

  it("uses the replacement interpreter grammar", () => {
    const options: ResolveArgv0Options = {
      embeddedCommandInterpreters: [
        {
          names: ["custom-sh"],
          operandOptions: ["o"],
          noOperandOptions: ["e"],
          operandAttachment: "separate-word",
        },
      ],
    };
    expect(
      resolveArgv0(site("custom-sh -eoc option 'echo x'"), options)
        .embeddedProgram,
    ).toEqual({
      state: "observed",
      interpreter: "custom-sh",
      selectorIndex: 1,
      payloadIndex: 3,
    });
    expect(resolveArgv0(site("bash -c x"), options).embeddedProgram).toEqual({
      state: "absent",
    });
  });
});
