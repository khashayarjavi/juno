import type { KeyObject } from "node:crypto";

/**
 * The Windows Hello stand-in's key (D-580): RSA in .NET's XML form (`RSA.FromXmlString`), which both Windows PowerShell
 * 5.1 (.NET Framework) and PowerShell 7 read; PEM is PowerShell 7's only. `secret` is the private exponent, as base64,
 * for the tests that prove the private half never leaves "Windows".
 */
export function helloFakeKey(privateKey: KeyObject): { readonly xml: string; readonly secret: string } {
  const jwk = privateKey.export({ format: "jwk" });
  const b64 = (field: string | undefined): string => Buffer.from(field ?? "", "base64url").toString("base64");
  const parts: [string, string | undefined][] = [["Modulus", jwk.n], ["Exponent", jwk.e], ["P", jwk.p], ["Q", jwk.q], ["DP", jwk.dp], ["DQ", jwk.dq], ["InverseQ", jwk.qi], ["D", jwk.d]];
  return { xml: `<RSAKeyValue>${parts.map(([name, value]) => `<${name}>${b64(value)}</${name}>`).join("")}</RSAKeyValue>`, secret: b64(jwk.d) };
}
