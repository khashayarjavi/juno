// What driver.ps1 asks of Windows itself: the kind of window in front. A file of its own, so that GitHub's code scan reads it (D-762).
using System; using System.Runtime.InteropServices; using System.Text;
public static class Hand {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
  public static string Front() { var name = new StringBuilder(256); GetClassName(GetForegroundWindow(), name, 256); return name.ToString(); }
}
