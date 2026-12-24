/**
 * For scripts/rootless/upgrade-check.sh (D-736), read as root: what scripts/windows/earlier/read.mjs printed about the JUNO
 * installed there holds all that a person would miss.
 *
 *   node held.mjs <what it printed> <the provider's key>
 */
import { strict as assert } from "node:assert";
import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import process from "node:process";

const STATE = "/var/lib/juno-runner";
const [file, key] = process.argv.slice(2);
const held = JSON.parse(readFileSync(file, "utf8"));
const [diary, ...more] = held.projects;
assert.deepEqual({ ...diary, loose: diary.loose.map(({ path, base64 }) => [path, Buffer.from(base64, "base64").toString()]) }, { id: "diary", trust: "build", git: false, head: null, loose: [["day-1.md", "my diary\n"]] });
assert.deepEqual([more, held.packages], [[], []]);
for (const [part, path] of [["settings", "/etc/juno/operator.jsonc"], ["models", `${STATE}/models.jsonc`], ["providers", `${STATE}/providers/providers.jsonc`]]) assert.equal(held[part], readFileSync(path, "utf8"), part);
assert.deepEqual(held.keys.map((each) => each.key.trim() === readFileSync(key, "utf8").trim()), [true]);
process.stdout.write("held.mjs: the project, the settings, the models, the providers and their key are read whole\n");
