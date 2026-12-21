import * as vscode from "vscode";
import { AnatomyPanel } from "./panel";
import { getLayout } from "./actions";

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("code-anatomy.open", () => {
      const panel = AnatomyPanel.show(context.extensionUri);
      // Placeholder: show the live editor layout as the first "graph" so the
      // panel renders something real until the relationship graph lands.
      panel.renderGraph(getLayout());
    }),

    vscode.commands.registerCommand("code-anatomy.getLayout", () => {
      const layout = getLayout();
      console.log("[code-anatomy] layout", JSON.stringify(layout, null, 2));
      const tabs = layout.groups.reduce((n, g) => n + g.tabs.length, 0);
      void vscode.window.showInformationMessage(
        `Code Anatomy: ${tabs} tab(s) across ${layout.groups.length} group(s).`,
      );
    }),
  );
}

export function deactivate(): void {}
