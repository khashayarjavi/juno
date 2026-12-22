// A stand-in for wsl.exe on a real Windows runner (the field fix of 2026-12-21; D-581). Compiled by run.ps1 under
// Windows PowerShell 5.1 (Add-Type), it receives the raw command line Windows gives it and reads it as wsl.exe does:
//
//   - the arguments are split by Windows' own CommandLineToArgvW (shell32), not by code of ours;
//   - wsl.exe's options (-d/--distribution, -u/--user, --cd, --shutdown, -e/--exec) count only when written bare, as
//     wsl.exe recognises them; anything else, a quoted "-d" included, makes wsl.exe hand the rest of its command line to
//     the distribution's shell, which here answers as bash did on the operator's PC:
//       /bin/bash: line 1: -d: command not found   (exit 127)
//   - a distribution other than the one named in the machine file is refused, as wsl.exe refuses an unknown one.
//
// Every call is appended to the log (JUNO_STANDIN_LOG) as one JSON line: the raw command line, the mode (exec, shutdown,
// shell, login), the distribution, account and folder, the program's argv after --exec, and what it was given on
// standard input (base64; read only when the matching rule says so). Its answer comes from the machine file
// (JUNO_STANDIN_MACHINE): the first rule whose "has" words are all in the argv gives the output and the exit code.

using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;

public static class WslStandIn
{
    [DllImport("shell32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CommandLineToArgvW(string line, out int count);

    [DllImport("kernel32.dll")]
    static extern IntPtr LocalFree(IntPtr memory);

    // Windows' own split of a command line.
    static List<string> Argv(string line)
    {
        int count;
        IntPtr list = CommandLineToArgvW(line, out count);
        if (list == IntPtr.Zero) throw new Exception("CommandLineToArgvW failed");
        List<string> argv = new List<string>();
        for (int i = 0; i < count; i++) argv.Add(Marshal.PtrToStringUni(Marshal.ReadIntPtr(list, i * IntPtr.Size)));
        LocalFree(list);
        return argv;
    }

    // Where each argument starts and ends in the line, by the same rules (the program's name: to its closing quote, or
    // to the first space or tab).
    static List<int[]> Spans(string line)
    {
        List<int[]> spans = new List<int[]>();
        int i = 0, n = line.Length;
        if (n > 0 && line[0] == '"') { i = line.IndexOf('"', 1); i = i < 0 ? n : i + 1; }
        while (i < n && line[i] != ' ' && line[i] != '\t') i++;
        spans.Add(new int[] { 0, i });
        while (true)
        {
            while (i < n && (line[i] == ' ' || line[i] == '\t')) i++;
            if (i >= n) return spans;
            int start = i;
            bool quoted = false;
            while (i < n && (quoted || (line[i] != ' ' && line[i] != '\t')))
            {
                if (line[i] == '\\')
                {
                    int slashes = 0;
                    while (i < n && line[i] == '\\') { slashes++; i++; }
                    if (i < n && line[i] == '"' && slashes % 2 == 1) i++;
                    continue;
                }
                if (line[i] == '"')
                {
                    if (quoted && i + 1 < n && line[i + 1] == '"') { i += 2; continue; }
                    quoted = !quoted;
                }
                i++;
            }
            spans.Add(new int[] { start, i });
        }
    }

    static string Setting(string name)
    {
        string value = Environment.GetEnvironmentVariable(name);
        if (string.IsNullOrEmpty(value)) throw new Exception(name + " is not set");
        return value;
    }

    static int Main()
    {
        string line = Environment.CommandLine;
        List<string> argv = Argv(line);
        List<int[]> spans = Spans(line);
        JavaScriptSerializer json = new JavaScriptSerializer();
        json.MaxJsonLength = int.MaxValue;
        Dictionary<string, object> machine = json.Deserialize<Dictionary<string, object>>(File.ReadAllText(Setting("JUNO_STANDIN_MACHINE"), Encoding.UTF8));
        Dictionary<string, object> call = new Dictionary<string, object>();
        call["raw"] = line;
        if (spans.Count != argv.Count)
        {
            call["mode"] = "unsplittable";
            Log(json, call);
            Console.Error.WriteLine("wsl stand-in: the command line does not split the same way twice: " + line);
            return 2;
        }

        string distro = null, user = null, folder = null, mode = "login";
        List<string> exec = new List<string>();
        int k = 1;
        while (k < argv.Count)
        {
            string raw = line.Substring(spans[k][0], spans[k][1] - spans[k][0]);
            if ((raw == "-d" || raw == "--distribution" || raw == "-u" || raw == "--user" || raw == "--cd") && k + 1 < argv.Count)
            {
                if (raw == "-d" || raw == "--distribution") distro = argv[k + 1];
                else if (raw == "-u" || raw == "--user") user = argv[k + 1];
                else folder = argv[k + 1];
                k += 2;
                continue;
            }
            if (raw == "--shutdown") { mode = "shutdown"; k++; continue; }
            if (raw == "-e" || raw == "--exec") { mode = "exec"; exec = argv.GetRange(k + 1, argv.Count - k - 1); break; }
            // Not an option as written: the rest of the line, as written, is a command for the distribution's shell.
            mode = "shell";
            call["shell"] = line.Substring(spans[k][0]);
            call["mode"] = mode;
            Log(json, call);
            Console.Error.WriteLine("/bin/bash: line 1: " + argv[k] + ": command not found");
            return 127;
        }
        call["mode"] = mode;
        call["distro"] = distro;
        call["user"] = user;
        call["cd"] = folder;
        call["argv"] = exec;
        call["stdin"] = "";

        string expected = (string)machine["distro"];
        if (mode != "shutdown" && distro != null && distro != expected)
        {
            Log(json, call);
            Console.Error.WriteLine("There is no distribution with the supplied name.");
            return 1;
        }

        Dictionary<string, object> rule = null;
        if (mode == "exec")
        {
            foreach (object each in (IEnumerable)machine["rules"])
            {
                Dictionary<string, object> candidate = (Dictionary<string, object>)each;
                bool all = true;
                foreach (object word in (IEnumerable)candidate["has"]) if (!exec.Contains((string)word)) { all = false; break; }
                if (all) { rule = candidate; break; }
            }
        }
        if (rule != null && rule.ContainsKey("read") && (bool)rule["read"])
        {
            MemoryStream given = new MemoryStream();
            Console.OpenStandardInput().CopyTo(given);
            call["stdin"] = Convert.ToBase64String(given.ToArray());
        }
        Log(json, call);
        if (rule == null) return 0;
        if (rule.ContainsKey("out"))
        {
            byte[] bytes = new UTF8Encoding(false).GetBytes((string)rule["out"]);
            Stream stdout = Console.OpenStandardOutput();
            stdout.Write(bytes, 0, bytes.Length);
            stdout.Flush();
        }
        return rule.ContainsKey("code") ? (int)rule["code"] : 0;
    }

    static void Log(JavaScriptSerializer json, Dictionary<string, object> call)
    {
        // JUNO's window and what waits for it are two calls at once: each waits its turn at the log.
        for (int turn = 0; ; turn++)
        {
            try { File.AppendAllText(Setting("JUNO_STANDIN_LOG"), json.Serialize(call) + "\n", new UTF8Encoding(false)); return; }
            catch (IOException) { if (turn == 200) throw; System.Threading.Thread.Sleep(20); }
        }
    }
}
