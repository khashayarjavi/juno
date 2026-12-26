// For run.ps1: a signature asked for as a program would that wants no window (D-585). A file of its own, so that GitHub's code scan reads it (D-762).
using System; using System.Runtime.InteropServices;
public static class SilentSign {
  [DllImport("ncrypt.dll", CharSet = CharSet.Unicode)] static extern int NCryptOpenStorageProvider(out IntPtr provider, string name, int flags);
  [DllImport("ncrypt.dll", CharSet = CharSet.Unicode)] static extern int NCryptOpenKey(IntPtr provider, out IntPtr key, string name, int spec, int flags);
  [DllImport("ncrypt.dll")] static extern int NCryptSignHash(IntPtr key, ref Padding padding, byte[] hash, int size, byte[] signature, int room, out int length, int flags);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Padding { public string Algorithm; }
  // NCRYPT_PAD_PKCS1_FLAG with NCRYPT_SILENT_FLAG: what a program that wants no window would do.
  public static string Try(string name) {
    IntPtr provider, key; int length; Padding padding = new Padding { Algorithm = "SHA256" };
    NCryptOpenStorageProvider(out provider, "Microsoft Software Key Storage Provider", 0);
    int opened = NCryptOpenKey(provider, out key, name, 0, 0);
    if (opened != 0) return "not opened " + opened.ToString("X8");
    return NCryptSignHash(key, ref padding, new byte[32], 32, new byte[256], 256, out length, 2 | 0x40).ToString("X8");
  }
}
