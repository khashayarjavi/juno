#include <webkit2/webkit2.h>
#include <gio/gunixsocketaddress.h>
#include <string.h>
static char *here; static GOutputStream *to; static WebKitWebView *view;
static void asked(WebKitURISchemeRequest *r, gpointer d) { const char *name = strrchr(webkit_uri_scheme_request_get_path(r), '/') + 1; char *path = g_build_filename(here, "page", name, NULL), *data; gsize n; g_file_get_contents(path, &data, &n, NULL); GInputStream *s = g_memory_input_stream_new_from_data(data, n, g_free); webkit_uri_scheme_request_finish(r, s, n, g_str_has_suffix(name, ".js") ? "text/javascript" : g_str_has_suffix(name, ".css") ? "text/css" : "text/html"); g_object_unref(s); }
static void said(WebKitUserContentManager *m, WebKitJavascriptResult *r, gpointer d) { char *text = jsc_value_to_string(webkit_javascript_result_get_js_value(r)), *line = g_strconcat(text, "\n", NULL); g_output_stream_write_all(to, line, strlen(line), NULL, NULL, NULL); g_free(line); g_free(text); }
static void got(GObject *o, GAsyncResult *a, gpointer d) { char *line = g_data_input_stream_read_line_finish_utf8(G_DATA_INPUT_STREAM(o), a, NULL, NULL); if (!line) { gtk_main_quit(); return; }
  GVariantDict dict; g_variant_dict_init(&dict, NULL); g_variant_dict_insert(&dict, "line", "s", line); webkit_web_view_call_async_javascript_function(view, "window.__line(line)", -1, g_variant_dict_end(&dict), NULL, NULL, NULL, NULL, NULL); g_free(line); g_data_input_stream_read_line_async(G_DATA_INPUT_STREAM(o), 0, NULL, got, NULL); }
int main(int c, char **v) { gtk_init(&c, &v); here = g_path_get_dirname(v[0]);
  GSocketClient *client = g_socket_client_new(); GSocketConnection *s = g_socket_client_connect(client, G_SOCKET_CONNECTABLE(g_unix_socket_address_new(g_getenv("PROOF_SOCKET"))), NULL, NULL); to = g_io_stream_get_output_stream(G_IO_STREAM(s));
  WebKitWebContext *context = webkit_web_context_new(); webkit_web_context_register_uri_scheme(context, "juno", asked, NULL, NULL);
  WebKitUserContentManager *m = webkit_user_content_manager_new(); g_signal_connect(m, "script-message-received::shell", G_CALLBACK(said), NULL); webkit_user_content_manager_register_script_message_handler(m, "shell");
  char *shim; g_file_get_contents(g_build_filename(here, "shim.js", NULL), &shim, NULL, NULL); webkit_user_content_manager_add_script(m, webkit_user_script_new(shim, WEBKIT_USER_CONTENT_INJECT_TOP_FRAME, WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START, NULL, NULL));
  view = g_object_new(WEBKIT_TYPE_WEB_VIEW, "web-context", context, "user-content-manager", m, NULL); GtkWidget *w = gtk_window_new(GTK_WINDOW_TOPLEVEL); gtk_window_set_default_size(GTK_WINDOW(w), 1100, 700); gtk_container_add(GTK_CONTAINER(w), GTK_WIDGET(view)); gtk_widget_show_all(w);
  webkit_web_view_load_uri(view, "juno://app/index.html"); g_data_input_stream_read_line_async(g_data_input_stream_new(g_io_stream_get_input_stream(G_IO_STREAM(s))), 0, NULL, got, NULL); gtk_main(); return 0; }
