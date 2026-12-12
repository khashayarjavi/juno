# Phase 0: Reset — plan

**Phase:** 0 of `spec/roadmap.md`. **Time box:** 1.5 weeks. **Layers:** L0, L2, L3.
**Written by:** the director, 2026-12-13.

Work through the increments in order. Each is its own pull request through the merge gate (CLAUDE.md §7). Each pull request names its layer (CLAUDE.md §4).

---

## Increment 0.1: Adoption (layer: L0, process)

1. Record D-numbers for the adoption: the North Star (NS-1 to NS-6), the architecture v1.0, the roadmap, and the rewritten CLAUDE.md, each quoting its file.
2. **The CI North Star check.** A job reads the pull request's description and fails unless it contains a line `Layer: L<n>[, L<n>...]`, plus a line `North Star: <one sentence>`. The job has a self-test proving it rejects a description without them.
3. Create `BACKLOG.md`. Its format: one entry per non-blocking review finding, with the date, its source (PR and round), the layer, and one plain sentence. Move every open residual, note and "for later" item in `STATE.md` and `DECISIONS.md` into it by reference, without deleting history.
4. Rewrite `README.md` from `spec/north-star.md` §1 and `spec/architecture.md` §2. State plainly what works today: the kernel, the guest modes and the console.
5. Reset `STATE.md` to the new shape: the current phase and increment; done; remaining; the verify line; the North Star scorecard (which layers moved, and days used against the time box); notes for the next session.
6. The module boundary lint (architecture §5.3): packages import one another only through public entry points. Fix what it finds by adding entry points, not by moving code.

**Done when:** CI green, including the North Star check on this very pull request.

## Increment 0.2: Configuration and the Parameter Registry (layer: L0)

1. **Choose the configuration file format** (it must support comments, have a schema, and load in Node 22 without a native build). Record the choice as a D-number, with the alternatives and why.
2. **Layered configuration** (architecture §5.1): `defaults` → `operator` → `project` → `agent` → `session` → `request`; schema validation; refusal with the field and reason; keep the last valid configuration.
3. **The Parameter Registry** (architecture §5.2), with all its fields and the four governance classes.
4. **Register the existing tunables** that a user could reasonably want to change. At least: the interruption budget, the digest time and batch size, the escalation threshold, the concurrency limit, the estate recovery fraction, and the scan deadline. Keep their current defaults. Kernel safety limits are `governance: kernel`.
5. **Effective parameters are journalled** at session start and on every change.
6. Structural tests: one definition per parameter; every registered parameter is read only through the registry; no unread parameter; a `kernel` parameter cannot be raised from any layer but the kernel's.
7. Profiles: named bundles of parameter values, loaded from configuration, with one example profile.

**Done when:** CI green; the tests above fail when their rule is broken (show each one).

## Increment 0.3: The Engine contract and its conformance suite (layer: L2)

1. Define the Engine contract (architecture §4.1) as a versioned interface.
2. **The conformance suite.** Using the scripted fake model, an engine must: route every tool call through `interceptToolCall` to the kernel; obey a deny; obey a park and resume; report usage; and apply each parameter it declares. Include adversarial cases: a model asking for a tool the session does not have; parallel tool calls; a tool call issued after stop.
3. **Wrap the existing native loop (mode A) as engine `native`**, and make it pass the suite. This proves the suite against code that already exists.

**Done when:** `native` passes; a deliberately non-conforming test engine (one that runs a tool without interception) is refused.

## Increment 0.4: Spike A, engine `claude-sdk` (layer: L2, L3)

1. Build the `claude-sdk` engine on the Claude Agent SDK (TypeScript). Every tool call passes the kernel through the SDK's own pre-tool-use interception. Built-in tools that cannot be intercepted are disabled. Record which ones.
2. Passing the conformance suite in CI uses the scripted fake transport. **Never put a key or a login in the repo or in CI.**
3. Write `docs/evidence/phase-0-claude-sdk.md`: how authentication with the operator's plan works (per Anthropic's support article 15036540, checked 2026-12-13); what it cannot do; and the exact command the operator will run later to prove it on his machine with his own login.
4. Register its parameters (model, effort, max turns, and the rest) in the registry.

**Done when:** it passes the suite; the evidence document exists.

## Increment 0.5: Spike B, engine `open` (layer: L2, L3)

1. **Candidate A:** OpenCode's server (`opencode serve`) and its SDK, as engine `open`. Its plugin hooks must route every tool call to the kernel and be able to deny. Prove that, or prove it impossible.
2. **Candidate B (only if A fails a conformance property):** a JUNO loop on the Vercel AI SDK, with the same suite.
3. **Decision.** Record a D-number: the chosen candidate, the conformance results for each candidate tried, and licence compatibility (MIT and Apache-2.0 only).
4. The CI check uses the scripted fake model. Document in `docs/evidence/phase-0-open.md` how the operator later connects a free provider key (OpenRouter's free models, Groq, Gemini) on his own machine.

**Done when:** one candidate passes the suite; the decision is recorded.

## Phase 0 exit

- Every increment merged, CI green on main.
- The director writes the one-page spike summary for the operator.
- The director writes `docs/plans/phase-1-juno-agent.md`.
