import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Queue item 3 of the operator's instructions of 2026-11-25 (D-251), built as D-260: the repository is public, so every
// workflow is safe to run on a pull request from anyone, a fork included. This test reads every workflow and fails on:
// a `pull_request_target` trigger; any permission but `contents: read`, or one granted per job; a secret; a third-party
// action not pinned by its full commit SHA; a checkout that keeps the token; and a concurrency setting that could cancel
// a run on main or a manual run (each is in a group of its own run id), or that is missing. It also pins the four verify jobs and their commands, so none can
// quietly stop running (CLAUDE.md §7: the CI workflow's checks are never loosened).

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const DIR = join(ROOT, ".github", "workflows");
const workflows = (): { readonly name: string; readonly text: string }[] =>
  readdirSync(DIR)
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => ({ name, text: readFileSync(join(DIR, name), "utf8") }));

/** The one job that may write (the director's order of 2026-12-25, the one exception to D-260; D-761), as it stands. */
const PUBLISHING = "    permissions:\n      contents: write\n    # One at a time, and none is stopped in the middle.\n    concurrency:\n      group: publish\n      cancel-in-progress: false\n";

/** Every rule, as a function of a workflow's text: the problems it finds. */
function problems(text: string): string[] {
  const found: string[] = [];
  const code = text
    .split("\n")
    .map((line) => line.replace(/(^|\s)#.*$/, ""))
    .join("\n");
  if (/pull_request_target/.test(code)) found.push("pull_request_target");
  if (/\bsecrets\./.test(code) || /\$\{\{\s*secrets/.test(code)) found.push("a secret");
  // One top-level permissions block, exactly `contents: read`; none per job.
  const blocks = [...code.matchAll(/^([ \t]*)permissions:[ \t]*(.*)$/gm)];
  if (blocks.length !== 1 || blocks[0]?.[1] !== "" || (blocks[0]?.[2] ?? "").trim() !== "") found.push("permissions: one top-level block only");
  const top = /^permissions:\n((?:[ \t]+.*\n)+)/m.exec(code)?.[1] ?? "";
  if (top.trim().split("\n").map((line) => line.trim()).join(";") !== "contents: read") found.push("permissions: contents: read only");
  if (/\bwrite-all\b|:\s*write\b/.test(code)) found.push("a write permission");
  for (const [, action] of code.matchAll(/uses:\s*([^\s]+)/g)) {
    if (action === undefined || action.startsWith("./")) continue;
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+@[0-9a-f]{40}$/.test(action)) found.push(`an action not pinned by full commit SHA: ${action}`);
  }
  // Each checkout step's own lines: from its `uses:` to the first line indented left of its keys (the next step's `- `,
  // or the next job); never into the next step (review round 1 of PR #69).
  const lines = code.split("\n");
  lines.forEach((line, index) => {
    if (!/uses:\s*actions\/checkout@/.test(line)) return;
    const indent = line.indexOf("uses:");
    const body: string[] = [];
    for (const next of lines.slice(index + 1)) {
      if (next.trim() === "") continue;
      const at = next.length - next.trimStart().length;
      // The step's keys sit at `uses:`'s indentation; the next step's `- ` (or the next job) sits left of it.
      if (at < indent) break;
      body.push(next);
    }
    if (!body.some((text) => /^\s*persist-credentials:\s*false\s*$/.test(text))) found.push("a checkout that keeps the token");
  });
  const concurrency = /^concurrency:\n((?:[ \t]+.*\n)+)/m.exec(code)?.[1] ?? "";
  if (!/group:.*github\.event_name == 'pull_request' && format\('pr-\{0\}', github\.event\.pull_request\.number\) \|\| github\.run_id \}\}/.test(concurrency)) found.push("concurrency: one group per pull request, and one per run otherwise");
  if (!/cancel-in-progress:\s*\$\{\{\s*github\.event_name == 'pull_request'\s*\}\}/.test(concurrency)) found.push("concurrency: cancel only a pull request's superseded run");
  return found;
}

describe("the workflows are safe for a public repository (D-251 queue item 3, D-260)", () => {
  // proves D-260: no workflow can give a fork's code write access or a secret, every action is pinned, and only a pull
  // request's superseded run is cancelled
  it("finds no problem in any workflow", () => {
    const all = workflows();
    expect(all.map(({ name }) => name).sort()).toEqual(["north-star.yml", "publish.yml", "verify.yml"]);
    for (const { name, text } of all) if (name !== "publish.yml") expect(problems(text), name).toEqual([]);
  });

  // proves the director's order of 2026-12-25 (D-747, D-761): one workflow may publish, on a push to main only; one job of it
  // may write, to nothing but the repository's contents, once every job of that commit is green, and it publishes what those made
  it("lets one job alone publish, from main, what the green jobs of the same commit made", () => {
    const text = readFileSync(join(DIR, "publish.yml"), "utf8");
    expect(text).toContain("\non:\n  push:\n    branches: [main]\n\npermissions:\n  contents: read\n");
    expect(text.split("write").length - 1).toBe(text.replace(PUBLISHING, "").split("write").length);
    const job = /\n {2}publish:\n([\s\S]*?)\n {2}verify-public-download:\n/.exec(text)?.[1] ?? "";
    expect(job).toContain("    needs: verify\n");
    expect(job).toContain(PUBLISHING);
    expect(text).toContain("\n  verify:\n    uses: ./.github/workflows/verify.yml\n\n");
    expect([...job.matchAll(/uses: (\S+)@/g)].map(([, used]) => used)).toEqual(["actions/checkout", "actions/download-artifact"]);
    expect([...job.matchAll(/run: (.*)/g)].map(([, words]) => words)).toEqual(['node tools/publish.mjs juno-download "$GITHUB_SHA" "$GITHUB_REPOSITORY"']);
    expect(job).toContain("          name: juno\n");
    // Without the publishing job's own lines it keeps every rule of the others; it runs on no pull request, so none is cancelled.
    expect(problems(text.replace(PUBLISHING, "")).filter((problem) => !problem.startsWith("concurrency: "))).toEqual([]);
    expect(text).not.toMatch(/continue-on-error|workflow_dispatch|pull_request|if:\s*(?:false|always)/);
    // And main has no second run of the same jobs, whose downloads nobody publishes.
    expect(readFileSync(join(DIR, "verify.yml"), "utf8")).toContain("  push:\n    branches: [phase-3a]\n  workflow_dispatch:\n");
  });

  // proves D-480 (docs/plans/phase-0-reset.md Increment 0.1 item 2): every pull request's description is checked for its
  // Layer and North Star lines, again whenever it is edited, by the script and its self-test, never by interpolating it
  it("runs the North Star check on every pull request, edits included", () => {
    const text = readFileSync(join(DIR, "north-star.yml"), "utf8");
    expect(text).toContain("on:\n  pull_request:\n    branches: [main, phase-3a]\n    types: [opened, edited, reopened, synchronize]\n");
    expect(text).toContain("\n  north-star:\n");
    expect(text).toContain("run: node tools/check-north-star.mjs --self-test\n");
    expect(text).toContain("run: node tools/check-north-star.mjs\n");
    expect(text).not.toMatch(/pull_request\.body|continue-on-error|if:\s*false/);
  });

  // proves D-747 step 2: no job stands aside; what a job leaves out on a draft is in its matrix (D-726)
  it("lets no job stand aside", () => {
    const text = readFileSync(join(DIR, "verify.yml"), "utf8");
    expect([...text.matchAll(/^ {4}if: (.*)$/gm)].map(([, condition]) => condition)).toEqual([]);
  });

  // proves CLAUDE.md §7 (the CI workflow's checks are never loosened): the jobs the merge gate reads still run their
  // full commands, on pull requests into main and phase-3a (D-671), and on both; verify-slow (D-465 item 4, D-466) runs them on half a CPU and
  // checks at the end that the limit held; verify-removal (R1, D-509) runs the core with each optional engine removed
  it("keeps the verify jobs and the commands the merge gate reads", () => {
    const text = readFileSync(join(DIR, "verify.yml"), "utf8");
    expect(text).toContain("on:\n  pull_request:\n    branches: [main, phase-3a]\n    types: [opened, reopened, synchronize, ready_for_review]\n  push:\n    branches: [phase-3a]\n");
    for (const [job, command] of [
      ["verify", "run: make verify"],
      ["verify-rootless", 'run: sudo env JUNO_NODE_BIN="$(dirname "$(command -v node)")" bash scripts/rootless/run-verify.sh\n'],
      ["verify-rootless-operator", 'run: sudo env JUNO_NODE_BIN="$(dirname "$(command -v node)")" bash scripts/rootless/run-verify.sh --login-shell'],
      // D-655: JUNO Setup upgrades the version on the operator's PC to this one.
      ["verify-rootless-operator", 'run: sudo env JUNO_NODE_BIN="$(dirname "$(command -v node)")" bash scripts/rootless/upgrade-check.sh\n'],
      ["verify-slow", "run: sudo bash scripts/slow-machine.sh cpu\n"],
      ["verify-slow", "run: make test VITEST_ARGS=--reporter=verbose\n"],
      ["verify-slow", 'run: sudo env JUNO_NODE_BIN="$(dirname "$(command -v node)")" bash scripts/rootless/run-verify.sh\n'],
      ["verify-slow", "run: sudo bash scripts/slow-machine.sh cpu --check"],
      // D-468 item 3: the operator's PC, every CPU and a slow disk, beside the half-CPU job.
      ["verify-slow-disk", "run: sudo bash scripts/slow-machine.sh disk\n"],
      ["verify-slow-disk", "run: npx vitest run test/evidence/no-clock-waits.test.ts test/evidence/one-scan-hand-out.test.ts test/lint --reporter=verbose\n"],
      ["verify-slow-disk", 'run: sudo env JUNO_NODE_BIN="$(dirname "$(command -v node)")" bash scripts/rootless/run-verify.sh\n'],
      ["verify-slow-disk", "run: npx vitest run packages/enforcement/test/phone.test.ts --reporter=verbose\n"],
      // D-654: the decision queue's hang guards, checked on the shape they are sized for.
      ["verify-slow-disk", "run: npx vitest run packages/enforcement/test/queue.test.ts --reporter=verbose\n"],
      // D-560: the real repository's hang guards, checked on the shape they are sized for.
      ["verify-slow-disk", "run: npx vitest run packages/mediated/test/real-repository.test.ts --reporter=verbose\n"],
      ["verify-slow-disk", "run: sudo bash scripts/slow-machine.sh disk --check"],
      // R1 (D-506, D-509): the core builds and passes its tests with each optional engine removed.
      ["verify-removal", "run: bash scripts/check-removal.sh claude-sdk\n"],
      ["verify-removal", "run: bash scripts/check-removal.sh open\n"],
      // Increment 1.5 (D-535): the core builds and passes its tests with the terminal app removed (architecture §5.3).
      ["verify-removal", "run: bash scripts/check-removal.sh tui\n"],
      ["verify-removal", "run: bash scripts/check-removal.sh extensions\n"],
      ["verify-removal", "run: bash scripts/check-removal.sh app\n"],
      // D-1008: the desktop app's screens in a real browser, on each system.
      ["verify-app", "os: [ubuntu-latest, windows-latest, macos-15]\n"],
      ["verify-app", "run: npx vitest run packages/app --reporter=verbose\n"],
      ["verify-app", "run: npx vitest run --config packages/app/browser/vitest.config.ts --reporter=verbose\n"],
      // D-581: the Windows scripts on a real Windows, under Windows PowerShell 5.1 (powershell.exe, never pwsh).
      ["verify-windows", "runs-on: windows-latest\n"],
      ["verify-windows", "run: powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File packages\\runner\\test\\windows-native\\run.ps1\n"],
      // D-598, D-740: the installed JUNO in a real window of a real Windows, answered from the keyboard.
      ["verify-windows-app", "runs-on: windows-latest\n"],
      ["verify-windows-app", 'run: powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts\\clean-machine\\window.ps1 "%CD%\\juno-download"\n'],
      // D-688: the attacks on a held program, on a real Windows 11 and a real macOS, at level Strong or red.
      ["verify-confinement", "os: [ubuntu-24.04, windows-11-arm, macos-latest]\n"],
      ["verify-confinement", "JUNO_TEST_LEVEL: strong\n        run: npx vitest run packages/platform --reporter=verbose\n"],
      ["verify-confinement", "run: |\n          sudo bash scripts/native/linux-sandbox.sh\n          echo \"JUNO_TEST_ACCOUNTS=0\" >> \"$GITHUB_ENV\"\n"],
      // D-755: Setup's own scripts and downloads on a bad network, on each system.
      ["verify-confinement", "run: npx vitest run packages/runner/test/own-download.test.ts packages/runner/test/setup-script.test.ts packages/runner/test/own-setup.test.ts --reporter=verbose\n"],
      // D-760: the same held by JUNO's own program on Windows, and each engine's real work where nothing holds it.
      ["verify-own-container", "os: [windows-2022, windows-2025, windows-11-arm]\n"],
      ["verify-own-container", "JUNO_TEST_LEVEL: strong\n        run: npx vitest run packages/platform --reporter=verbose\n"],
      // D-798: the page reader is tried in a box that holds, on Windows too.
      ["verify-own-container", "run: npx vitest run packages/claude-sdk packages/open packages/reader packages/runner/test/boxes.test.ts packages/extensions/test/own-box.test.ts --reporter=verbose\n"],
      ["verify-own-container", 'run: node scripts/native/real-programs.mjs "$USERPROFILE/programs" "$USERPROFILE/parts" packages/claude-sdk packages/open --reporter=verbose\n'],
      ["verify-basic", "os: [ubuntu-24.04, windows-2025, macos-latest]\n"],
      ["verify-basic", 'run=(node scripts/native/real-programs.mjs "$HOME/programs" "$HOME/parts" packages/claude-sdk packages/open --reporter=verbose -t "nothing holds")\n'],
      // D-698: the engines' suites there, and the real Claude Code and the commands of JUNO's own engine held by the system's own sandbox.
      ["verify-engines-native", "os: [ubuntu-24.04, windows-11-arm, macos-latest]\n        engine: [claude-sdk, open]\n"],
      ["verify-engines-native", "JUNO_TEST_LEVEL: strong\n        run: npx vitest run packages/${{ matrix.engine }} packages/reader packages/runner/test/boxes.test.ts packages/runner/test/project-servers.test.ts packages/extensions/test/own-box.test.ts --reporter=verbose\n"],
      ["verify-engines-native", 'run: node scripts/native/real-programs.mjs "$HOME/programs" "$HOME/parts" packages/${{ matrix.engine }} --reporter=verbose\n'],
      // D-757: a real small open model on JUNO's own engine, on each system, at level Strong or red.
      ["verify-small-model", "os: [ubuntu-24.04, windows-11-arm, macos-latest]\n"],
      ["verify-small-model", 'JUNO_TEST_LEVEL: strong\n        run: node scripts/native/small-model.mjs "$HOME/small" "$(node -p process.execPath)" node_modules/vitest/vitest.mjs run -c vitest.real.config.ts packages/open/test/real/small-model.real.ts --reporter=verbose\n'],
      // D-682, D-686: the core's suites on a real Windows 11 and a real macOS.
      ["verify-native", "        include: ${{ fromJSON(format('[{0}{1}]', '{\"os\":\"windows-11-arm\",\"part\":\"1/5\"},{\"os\":\"windows-11-arm\",\"part\":\"2/5\"},{\"os\":\"windows-11-arm\",\"part\":\"3/5\"},{\"os\":\"windows-11-arm\",\"part\":\"4/5\"},{\"os\":\"windows-11-arm\",\"part\":\"5/5\"}', !github.event.pull_request.draft && ',{\"os\":\"macos-latest\",\"part\":\"1/1\"}' || '')) }}\n"],
      // D-726: a draft runs no macOS job; every job runs once the pull request is ready, on the head that is merged.
      ["verify-app", "        exclude: ${{ fromJSON(github.event.pull_request.draft && '[{\"os\":\"macos-15\"}]' || '[]') }}\n"],
      ["verify-confinement", "        exclude: ${{ fromJSON(github.event.pull_request.draft && '[{\"os\":\"macos-latest\"}]' || '[]') }}\n"],
      ["verify-native", 'run: npx vitest run packages/platform packages/contracts packages/config packages/documents packages/journal packages/enforcement packages/service packages/router packages/registry packages/extensions packages/tui packages/mediated --shard="$PART" --reporter=verbose\n'],
      // D-735: the downloads as they would be published, and a person's use of them on machines made clean.
      ["pack", 'run: node tools/pack.mjs "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/releases/download/next" "$GITHUB_SHA"\n'],
      // D-1021: with the window of the app for each of them.
      ["window-linux", "        run: cargo build --release --locked && ./target/release/juno-window --check\n"],
      ["pack", "    needs: [verify-app, window-linux]\n"],
      ["verify-clean-machine", "    needs: pack\n"],
      // D-760: with the best sandbox each has, with JUNO's own on Windows, and with none.
      ["verify-clean-machine", "        include: ${{ fromJSON(format('[{0}{1}]', '{\"os\":\"ubuntu-24.04\",\"way\":\"\"},{\"os\":\"ubuntu-24.04\",\"way\":\"basic\"},{\"os\":\"ubuntu-24.04-arm\",\"way\":\"\"},{\"os\":\"windows-2022\",\"way\":\"\"},{\"os\":\"windows-2025\",\"way\":\"basic\"},{\"os\":\"windows-11-arm\",\"way\":\"\"},{\"os\":\"windows-11-arm\",\"way\":\"own\"}', !github.event.pull_request.draft && ',{\"os\":\"macos-latest\",\"way\":\"\"},{\"os\":\"macos-latest\",\"way\":\"basic\"}' || '')) }}\n"],
      ["verify-clean-machine", 'run: bash scripts/clean-machine/run.sh "$PWD/juno-download" ${{ matrix.way }}\n'],
      ["verify-clean-machine", "run: scripts\\clean-machine\\run.cmd \"%CD%\\juno-download\" ${{ matrix.way }}\n"],
    ] as const) {
      expect(text, job).toContain(`\n  ${job}:\n`);
      expect(text, job).toContain(command);
    }
    expect(text).not.toMatch(/continue-on-error|if:\s*false/);
  });

  // proves the scan itself: each rule catches what it forbids
  it("catches each unsafe form", () => {
    const safe = readFileSync(join(DIR, "verify.yml"), "utf8");
    const planted: readonly (readonly [string, string])[] = [
      ["pull_request_target", safe.replace("  pull_request:\n", "  pull_request_target:\n")],
      ["a secret", safe.replace("run: make verify", "run: make verify ${{ secrets.TOKEN }}")],
      ["a write permission", safe.replace("  contents: read\n", "  contents: write\n")],
      ["permissions: one top-level block only", safe.replace("    runs-on: ubuntu-latest\n", "    runs-on: ubuntu-latest\n    permissions:\n      contents: read\n")],
      ["an action not pinned by full commit SHA: actions/setup-node@v5", safe.replace(/actions\/setup-node@[0-9a-f]{40}/, "actions/setup-node@v5")],
      ["a checkout that keeps the token", safe.replace("          persist-credentials: false\n", "")],
      ["concurrency: cancel only a pull request's superseded run", safe.replace("cancel-in-progress: ${{ github.event_name == 'pull_request' }}", "cancel-in-progress: true")],
      ["concurrency: one group per pull request, and one per run otherwise", safe.replace("|| github.run_id }}", "|| github.sha }}")],
      // Two checkouts in a row, the first without the setting: the second's line never counts for the first.
      ["a checkout that keeps the token", safe.replace("        with:\n          fetch-depth: 0\n          persist-credentials: false\n", "        with:\n          fetch-depth: 0\n      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09\n        with:\n          persist-credentials: false\n")],
    ];
    for (const [rule, text] of planted) expect(problems(text), rule).toContain(rule);
  });
});
