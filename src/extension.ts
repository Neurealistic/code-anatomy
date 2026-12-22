import * as vscode from "vscode";
import { AnatomyPanel } from "./panel";
import { getLayout } from "./actions";
import { SidebarProvider } from "./sidebar";

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("code-anatomy.open", () => {
      AnatomyPanel.show(context.extensionUri).renderGraph(getLayout());
    }),

    vscode.commands.registerCommand("code-anatomy.getLayout", () => {
      const layout = getLayout();
      const tabs = layout.groups.reduce((n, g) => n + g.tabs.length, 0);
      void vscode.window.showInformationMessage(
        `Code Anatomy: ${tabs} tab(s) across ${layout.groups.length} group(s).`,
      );
    }),

    vscode.window.registerWebviewViewProvider(SidebarProvider.viewId, new SidebarProvider(context)),
  );
}

export function deactivate(): void {}
