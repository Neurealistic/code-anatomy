import * as vscode from "vscode";

/**
 * The Code Anatomy webview panel — the surface the relationship graph renders on.
 * `renderGraph(data)` is what the MCP bridge calls to push a graph in.
 */
export class AnatomyPanel {
  public static current: AnatomyPanel | undefined;
  private static readonly viewType = "codeAnatomy";

  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];

  static show(_extensionUri: vscode.Uri): AnatomyPanel {
    const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.One;
    if (AnatomyPanel.current) {
      AnatomyPanel.current.panel.reveal(column);
      return AnatomyPanel.current;
    }
    const panel = vscode.window.createWebviewPanel(
      AnatomyPanel.viewType,
      "Code Anatomy",
      column,
      { enableScripts: true, retainContextWhenHidden: true },
    );
    AnatomyPanel.current = new AnatomyPanel(panel);
    return AnatomyPanel.current;
  }

  private constructor(panel: vscode.WebviewPanel) {
    this.panel = panel;
    this.panel.webview.html = this.html(panel.webview);
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage(
      (msg: unknown) => {
        // messages FROM the webview (e.g. a node was clicked) land here
        console.log("[code-anatomy] webview →", msg);
      },
      null,
      this.disposables,
    );
  }

  /** Push graph data to the webview. */
  renderGraph(data: unknown): void {
    void this.panel.webview.postMessage({ type: "renderGraph", data });
  }

  private html(webview: vscode.Webview): string {
    const nonce = Array.from({ length: 24 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
    const csp = `default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';`;
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { margin:0; height:100vh; display:flex; font-family: var(--vscode-font-family);
         color: var(--vscode-foreground); background: var(--vscode-editor-background); }
  #empty { margin:auto; text-align:center; opacity:.7; }
  #empty h1 { font-size:15px; margin:0 0 6px; font-weight:600; }
  #empty p { font-size:12px; margin:0; }
  #graph { flex:1; overflow:auto; }
  pre { font-size:11px; white-space:pre-wrap; padding:12px; margin:0;
        font-family: var(--vscode-editor-font-family, monospace); }
</style>
</head>
<body>
<div id="empty">
  <h1>Code Anatomy</h1>
  <p>No graph yet — this panel will render code &amp; code-change relationships.</p>
</div>
<div id="graph"></div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  window.addEventListener('message', (e) => {
    const msg = e.data;
    if (msg && msg.type === 'renderGraph') {
      document.getElementById('empty').style.display = 'none';
      const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;' }[c]));
      document.getElementById('graph').innerHTML =
        '<pre>' + esc(JSON.stringify(msg.data, null, 2)) + '</pre>';
    }
  });
  vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
  }

  dispose(): void {
    AnatomyPanel.current = undefined;
    this.panel.dispose();
    while (this.disposables.length) this.disposables.pop()?.dispose();
  }
}
