// Temporary: puts time marks into an installed JUNO's service.
import { readFileSync, writeFileSync } from "node:fs";
const [dist] = process.argv.slice(2);
function mark(file, list) {
  const lines = readFileSync(`${dist}/${file}`, "utf8").split("\n");
  for (const [pattern, label] of list) {
    const at = lines.findIndex((line) => line.includes(pattern) && !line.includes("`T "));
    if (at < 0) console.log("miss", pattern);
    else lines.splice(at, 0, `process.stderr.write(\`T ${label} \${Math.round(process.uptime()*1000)}\\n\`);`);
  }
  writeFileSync(`${dist}/${file}`, lines.join("\n"));
}
mark("mediated/src/hook-serve.js", [["const single = [", "program"], ["layer = await SessionLayer.open", "before-journal"], ["const trust = layer.anchor", "journal"], ["const protection = await", "before-sandbox"], ["hosted = (await io.engines", "sandbox"], ["for (const note of hosted.notes", "engines"], ["await hook.listen", "before-listen"], ["layer.startAnchoring", "listening"]]);
mark("runner/src/engines.js", [["const hosted = await module.hostEngine", "build-engine"], ["const report = await runConformance", "conformance"], ["const registration = registry.register", "conformance-done"]]);
