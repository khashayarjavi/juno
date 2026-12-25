import cp from "node:child_process"; import path from "node:path"; import fs from "node:fs"; import { promisify } from "node:util";
const run = promisify(cp.execFile); const node = process.execPath; const npm = path.join(path.dirname(node), "npm.cmd");
async function t(name, work) { const at = Date.now(); try { console.log(`OK   ${name}: ${String(await work()).trim().replace(/\r?\n\s*\r?\n/g, "\n").slice(0, 900)} (${Date.now() - at} ms)`); } catch (e) { console.log(`FAIL ${name}: ${e.code ?? ""} ${String((e.stdout ?? "") + (e.stderr || e.message)).trim().replace(/\r?\n\s*\r?\n/g, "\n").slice(0, 900)} (${Date.now() - at} ms)`); } }
const pre = "$s = $ExecutionContext.SessionState; [void]$s.Drive.New([Management.Automation.PSDriveInfo]::new('juno', $s.Provider.GetOne('FileSystem'), [IO.Directory]::GetCurrentDirectory(), '', $null), 'global'); [void]$s.Path.SetLocation('juno:\\'); ";
fs.mkdirSync("sub", { recursive: true });
for (const shell of ["powershell.exe", "C:\\Program Files\\PowerShell\\7\\pwsh.exe"]) {
  const ps = (words) => run(shell, ["-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-Command", words], { timeout: 60000 }).then((r) => r.stdout + r.stderr);
  console.log("---- " + shell);
  await t("where", () => ps("[Console]::WriteLine($PWD.Path + ' | ' + $PWD.ProviderPath + ' | ' + [IO.Directory]::GetCurrentDirectory())"));
  await t("plain cwd", () => ps(`& '${node}' -p 'process.cwd()'`));
  await t("pre where", () => ps(pre + "[Console]::WriteLine($PWD.Path + ' | ' + $PWD.ProviderPath + ' | ' + [IO.Directory]::GetCurrentDirectory())"));
  await t("pre node", () => ps(pre + `& '${node}' -p 'process.cwd()'`));
  await t("pre npm", () => ps(pre + `& '${npm}' --version`));
  await t("pre gci", () => ps(pre + "$env:PSModulePath='C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules'; (Get-ChildItem).Count; Get-Content dp0.txt"));
  await t("pre abs", () => ps(pre + `$env:PSModulePath='C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules'; Get-Content '${path.join(process.cwd(), "dp0.txt")}'; Get-Content -LiteralPath '${path.join(process.cwd(), "dp0.txt")}'; 'x' | Out-File '${path.join(process.cwd(), "o.txt")}'; Set-Location '${path.join(process.cwd(), "sub")}'; $PWD.ProviderPath`));
  await t("autoload", () => ps(pre + "(Get-ChildItem).Count"));
}
