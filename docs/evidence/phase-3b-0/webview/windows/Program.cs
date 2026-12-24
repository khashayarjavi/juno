using System; using System.IO; using System.IO.Pipes; using System.Text; using System.Threading.Tasks; using System.Windows.Forms;
using Microsoft.Web.WebView2.Core; using Microsoft.Web.WebView2.WinForms;
static class Program {
  [STAThread] static void Main() { Application.EnableVisualStyles(); var form = new Form { Text = "JUNO shell proof", Width = 1100, Height = 700 }; var view = new WebView2 { Dock = DockStyle.Fill }; form.Controls.Add(view); form.Load += async (s, e) => await Start(form, view); Application.Run(form); }
  static async Task Start(Form form, WebView2 view) {
    var here = AppDomain.CurrentDomain.BaseDirectory;
    var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Path.GetTempPath(), "juno-proof-webview"));
    await view.EnsureCoreWebView2Async(environment);
    var pipe = new NamedPipeClientStream(".", Environment.GetEnvironmentVariable("PROOF_SOCKET").Replace(@"\\.\pipe\", ""), PipeDirection.InOut, PipeOptions.Asynchronous); pipe.Connect();
    var utf8 = new UTF8Encoding(false);
    view.CoreWebView2.WebMessageReceived += (s, e) => { var bytes = utf8.GetBytes(e.TryGetWebMessageAsString() + "\n"); pipe.Write(bytes, 0, bytes.Length); pipe.Flush(); };
    await view.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(File.ReadAllText(Path.Combine(here, "shim.js")));
    view.CoreWebView2.SetVirtualHostNameToFolderMapping("app.juno.invalid", Path.Combine(here, "page"), CoreWebView2HostResourceAccessKind.Deny);
    view.CoreWebView2.Navigate("https://app.juno.invalid/index.html");
    _ = Task.Run(async () => { var reader = new StreamReader(pipe, utf8); string line; while ((line = await reader.ReadLineAsync()) != null) { var each = line; form.BeginInvoke((Action)(() => view.CoreWebView2.PostWebMessageAsString(each))); } form.BeginInvoke((Action)(() => form.Close())); });
  }
}
