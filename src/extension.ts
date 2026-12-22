import * as vscode from "vscode";
import { AnatomyPanel } from "./panel";
import { getLayout } from "./actions";
import { SidebarProvider } from "./sidebar";

export function activate(context: vscode.ExtensionContext): void {
  const sidebar = new SidebarProvider(context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(SidebarProvider.viewId, sidebar),
    vscode.commands.registerCommand("code-anatomy.addAccount", () => sidebar.addAccount()),
    vscode.commands.registerCommand("code-anatomy.refresh", () => sidebar.refresh()),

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
  );
}

export function deactivate(): void {}
