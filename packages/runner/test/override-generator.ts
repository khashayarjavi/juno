/**
 * The task shapes the Override differential test generates (operator ruling D-348, from D-346). Its domains are written
 * out here, by hand, so that `override-shapes.test.ts` can compare them with what admission accepts, read from
 * admission's own schemas and lists: a shape admission accepts that is missing here fails that test until it is added.
 */

/** Every value of each dimension of a task's shape the generator draws from. */
export const GENERATOR_DOMAINS = {
  /** Who wrote the criterion, or none. */
  criterion: [null, "operator", "model"],
  /** The verification method, or none. */
  verification: [null, "command_exit"],
  /** The closure the operator asks for. */
  closure_mode: ["verified", "accepted"],
  attendance: ["gated", "autonomous"],
  strategy: ["direct"],
  /** The mode a record is governed in. */
  mode: ["own_loop", "hook", "gateway"],
  /** Every point a call is made at, in JUNO's own loop. */
  call_point: ["executing", "verification", "protected_baseline", "protected_check", "pin_baseline", "pin_check"],
} as const;

export type Shape = {
  readonly criterion: (typeof GENERATOR_DOMAINS.criterion)[number];
  readonly verification: (typeof GENERATOR_DOMAINS.verification)[number];
  readonly closure_mode: (typeof GENERATOR_DOMAINS.closure_mode)[number];
  readonly attendance: (typeof GENERATOR_DOMAINS.attendance)[number];
  readonly strategy: (typeof GENERATOR_DOMAINS.strategy)[number];
};

/** Every combination of the generator's own-loop dimensions. */
export function allShapes(): Shape[] {
  const out: Shape[] = [];
  for (const criterion of GENERATOR_DOMAINS.criterion)
    for (const verification of GENERATOR_DOMAINS.verification)
      for (const closure_mode of GENERATOR_DOMAINS.closure_mode)
        for (const attendance of GENERATOR_DOMAINS.attendance) for (const strategy of GENERATOR_DOMAINS.strategy) out.push({ criterion, verification, closure_mode, attendance, strategy });
  return out;
}

/** The task's criterion, inside the inbox the executing grants cover, so a verified task's own checks are in scope. */
export const INBOX_CRITERION_STATEMENT = {
  command: { capability: "shell.run", arguments: { program: "/usr/bin/cat", argv: ["done.txt"], cwd: "/work/project/inbox" } },
  expect_exit_code: 0,
  protected_paths: ["/work/project/inbox/protected"],
} as const;

/** The files a shape with a criterion needs in `/work`. */
export const INBOX_FILES: Readonly<Record<string, string>> = { "/work/project/inbox/done.txt": "ok\n", "/work/project/inbox/protected/keep.txt": "keep\n" };

/** The admission request fields a shape sets. */
export function shapeFields(shape: Shape): Record<string, unknown> {
  return {
    criterion: shape.criterion === null ? null : { author: shape.criterion, statement: INBOX_CRITERION_STATEMENT },
    verification: shape.verification,
    closure_mode: shape.closure_mode,
    attendance: shape.attendance,
    strategy: shape.strategy,
  };
}

/** Whether a shape's task, once admitted, is closed by the verifier: only then are the verifier's points reached. */
export function verifies(shape: Shape): boolean {
  return shape.criterion === "operator" && shape.verification !== null && shape.closure_mode === "verified";
}
