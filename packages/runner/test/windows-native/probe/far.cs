using System; using System.IO; using System.Text; using System.Diagnostics;
public static class Far {
  static string dir = Path.GetDirectoryName(Process.GetCurrentProcess().MainModule.FileName);
  static void Log(string s) { for (int i = 0; i < 50; i++) try { File.AppendAllText(Path.Combine(dir, "far.log"), DateTime.Now.ToString("HH:mm:ss.fff") + " [" + Process.GetCurrentProcess().Id + "] " + s + "\r\n"); return; } catch (IOException) { System.Threading.Thread.Sleep(20); } }
  public static int Main(string[] a) {
    string all = string.Join(" ", a);
    string req = Path.Combine(dir, "request.json");
    Log("START " + all);
    int code = 0;
    if (all.Contains("app open")) {
      File.Delete(req);
      Console.Write("JUNO stand-in. Projects: none. Type /add\r\njuno> ");
      string line = Console.ReadLine();
      Log("TYPED " + line);
      if (line != null && line.Trim() == "/add") File.WriteAllText(req, "{\"action\":\"add\"}");
    } else if (all.Contains("app request")) {
      string t = File.Exists(req) ? File.ReadAllText(req) : "{}";
      File.Delete(req);
      Console.WriteLine(t); Log("ANSWERED " + t);
    } else if (all.Contains("doctor")) Console.WriteLine("[]");
    else if (all.Contains("levels")) Console.WriteLine("[{\"name\":\"edit\",\"says\":[\"edit files\"]}]");
    Log("END " + all);
    return code;
  }
}
