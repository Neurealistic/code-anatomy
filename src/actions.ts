import * as vscode from "vscode";

/**
 * The VS Code-side capability layer.
 *
 * These are the things only an extension can do (read tab layout, open into a
 * specific group, close a tab, push data to a webview). The MCP bridge will
 * expose each of these as a tool the AI can call — see ARCHITECTURE in the README.
 */

export interface TabInfo {
  label: string;
  uri: string | null;
  active: boolean;
  pinned: boolean;
  dirty: boolean;
}

export interface GroupInfo {
  viewColumn: number;
  active: boolean;
  tabs: TabInfo[];
}

export interface LayoutSnapshot {
  activeTab: string | null;
  groups: GroupInfo[];
}

/** `getLayout` — full editor layout: every group, every tab, which is active. */
export function getLayout(): LayoutSnapshot {
  const groups: GroupInfo[] = vscode.window.tabGroups.all.map((g) => ({
    viewColumn: g.viewColumn,
    active: g.isActive,
    tabs: g.tabs.map((t) => ({
      label: t.label,
      uri: t.input instanceof vscode.TabInputText ? t.input.uri.toString() : null,
      active: t.isActive,
      pinned: t.isPinned,
      dirty: t.isDirty,
    })),
  }));
  return {
    activeTab: vscode.window.tabGroups.activeTabGroup.activeTab?.label ?? null,
    groups,
  };
}

/** `openInColumn` — open a file in a given group (1-based column) at an optional 1-based line. */
export async function openInColumn(
  path: string,
  column: vscode.ViewColumn = vscode.ViewColumn.Active,
  line?: number,
): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path));
  const editor = await vscode.window.showTextDocument(doc, { viewColumn: column });
  if (line !== undefined) {
    const pos = new vscode.Position(Math.max(0, line - 1), 0);
    editor.selection = new vscode.Selection(pos, pos);
    editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
  }
}

/** `closeTab` — close the first tab whose label matches. Returns whether one was closed. */
export async function closeTabByLabel(label: string): Promise<boolean> {
  for (const g of vscode.window.tabGroups.all) {
    const tab = g.tabs.find((t) => t.label === label);
    if (tab) {
      await vscode.window.tabGroups.close(tab);
      return true;
    }
  }
  return false;
}
