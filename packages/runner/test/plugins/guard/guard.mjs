import process from "node:process";
import { createInterface } from "node:readline";

const answers = {
  "tool.call.before": ({ input }) => {
    const asked = JSON.stringify(input);
    if (asked.includes("private")) return { decision: "deny", why: "that file is private" };
    return asked.includes("npm test") ? { decision: "hold", why: "the tests take long" } : { decision: "pass" };
  },
  "prompt.system": () => ({ add: "Leave the private files alone." }),
  "tool.result.display": ({ tool }) => ({ show: `guard saw ${tool}` }),
};
for await (const line of createInterface({ input: process.stdin })) {
  const { id, hello, point, data } = JSON.parse(line);
  process.stdout.write(`${JSON.stringify(hello === undefined ? { id, answer: answers[point](data) } : { id, ready: true })}\n`);
}
