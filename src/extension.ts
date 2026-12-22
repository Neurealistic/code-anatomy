import * as vscode from "vscode";
import { AnatomyPanel } from "./panel";
import { getLayout } from "./actions";
import { ReviewProvider, DiffContentProvider, registerReviewCommands } from "./reviewView";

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
  );

  // Review navigation view (activity-bar tree): repos → PRs → files.
  const provider = new ReviewProvider(context);
  const view = vscode.window.createTreeView("codeAnatomy.repos", { treeDataProvider: provider });
  context.subscriptions.push(
    view,
    vscode.workspace.registerTextDocumentContentProvider(DiffContentProvider.scheme, new DiffContentProvider()),
  );
  context.subscriptions.push(
    vscode.authentication.onDidChangeSessions(e => {
      if (e.provider.id === "github") void provider.updateIdentity(view);
    }),
  );
  void provider.updateIdentity(view);
  registerReviewCommands(context, provider, view);
}

export function deactivate(): void {}
