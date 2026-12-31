import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
// Test support of the engine package, for other packages' tests (D-481: one entry point).
export { RecordingLauncher, StandInProcess } from "../src/index.js";
export { agentLauncherFromEnvironment, exchangeFromEnvironment } from "./recording-launcher.js";
export { LOCAL_STAND_IN, agentStandIn, agentUid, launcherCloser, outputOf, withServiceAccountLauncher } from "./isolation.js";

const der = (tag: number, ...parts: readonly Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  const { length } = body;
  return Buffer.concat([Buffer.from(length < 128 ? [tag, length] : length < 256 ? [tag, 0x81, length] : [tag, 0x82, length >> 8, length & 255]), body]);
};
/** A certificate this run makes for itself, for this machine's own names: no key ever lies in the repository. */
export function ownCertificate(more: readonly string[] = []): { readonly key: string; readonly cert: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const oid = (...bytes: readonly number[]): Buffer => der(6, Buffer.from(bytes));
  const how = der(0x30, oid(0x2a, 0x86, 0x48, 0xce, 0x3d, 4, 3, 2));
  const name = der(0x30, der(0x31, der(0x30, oid(0x55, 4, 3), der(12, Buffer.from("a test of JUNO")))));
  const time = (text: string): Buffer => der(0x18, Buffer.from(text));
  const names = der(0x30, oid(0x55, 0x1d, 0x11), der(4, der(0x30, der(0x82, Buffer.from("localhost")), ...more.map((each) => der(0x82, Buffer.from(each))), der(0x87, Buffer.from([127, 0, 0, 1])))));
  const said = der(0x30, der(0xa0, der(2, Buffer.from([2]))), der(2, Buffer.from([1])), how, name, der(0x30, time("20200101000000Z"), time("20900101000000Z")), name, publicKey.export({ type: "spki", format: "der" }), der(0xa3, der(0x30, names)));
  const whole = der(0x30, said, how, der(3, Buffer.from([0]), sign("sha256", said, createPrivateKey(privateKey.export({ type: "pkcs8", format: "pem" })))));
  return { key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), cert: `-----BEGIN CERTIFICATE-----\n${whole.toString("base64")}\n-----END CERTIFICATE-----\n` };
}
