/**
 * What stands in for the outside world in scripts/rootless/upgrade-check.sh:
 *
 *   node stand-ins.mjs key <folder>                     the Windows account's key: device.xml (.NET's form, which JUNO Setup's
 *                                                       stand-in reads) and device.pem (what ssh-add takes). Made here, for this run.
 *   node stand-ins.mjs provider <cert> <key> <secret>   the AI provider: an https server on port 443 whose model list answers
 *                                                       only the key in the file <secret>
 */
import { Buffer } from "node:buffer";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { join } from "node:path";
import process from "node:process";

const [what, ...rest] = process.argv.slice(2);

if (what === "key") {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = privateKey.export({ format: "jwk" });
  const fields = [["Modulus", jwk.n], ["Exponent", jwk.e], ["P", jwk.p], ["Q", jwk.q], ["DP", jwk.dp], ["DQ", jwk.dq], ["InverseQ", jwk.qi], ["D", jwk.d]];
  const xml = fields.map(([name, value]) => `<${name}>${Buffer.from(value, "base64url").toString("base64")}</${name}>`).join("");
  writeFileSync(join(rest[0], "device.xml"), `<RSAKeyValue>${xml}</RSAKeyValue>`, { mode: 0o600 });
  writeFileSync(join(rest[0], "device.pem"), privateKey.export({ format: "pem", type: "pkcs1" }), { mode: 0o600 });
} else if (what === "provider") {
  const [cert, key, secret] = rest;
  const wanted = `Bearer ${readFileSync(secret, "utf8").trim()}`;
  createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (request, response) => {
    const known = request.headers.authorization === wanted;
    response.writeHead(known ? 200 : 401, { "content-type": "application/json" });
    response.end(JSON.stringify(known ? { data: [{ id: "stand-in-model" }] } : { error: { message: "no" } }));
  }).listen(443, "127.0.0.1");
} else {
  process.stderr.write("usage: stand-ins.mjs key <folder> | provider <cert> <key> <secret>\n");
  process.exitCode = 2;
}
