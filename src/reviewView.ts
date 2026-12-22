import * as vscode from "vscode";
import * as path from "node:path";
import { AnatomyPanel } from "./panel";

export interface Repo { owner: string; repo: string }

const REPOS_KEY = "codeAnatomy.repos";
const REVIEWED_KEY = "codeAnatomy.reviewed";
const SCOPES = ["repo"];

const slug = (r: Repo) => `${r.owner}/${r.repo}`;
const prKey = (r: Repo, n: number) => `${slug(r)}#${n}`;
const msg = (e: unknown) => ((e instanceof Error ? e.message : String(e)).split("\n")[0] ?? "error");

// ── GitHub auth (VS Code built-in OAuth) + REST ───────────────────
async function getToken(interactive: boolean): Promise<string | undefined> {
  const s = await vscode.authentication.getSession("github", SCOPES, { createIfNone: interactive, silent: !interactive });
  return s?.accessToken;
}
async function api<T>(pathAndQuery: string, interactive = true): Promise<T> {
  const token = await getToken(interactive);
  if (!token) throw new Error("Not signed in to GitHub");
  const res = await fetch(`https://api.github.com/${pathAndQuery}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!res.ok) throw new Error(`GitHub ${res.status} ${res.statusText}`);
  return (await res.json()) as T;
}
async function fileAtRef(owner: string, repo: string, filePath: string, ref: string): Promise<string> {
  try {
    const r = await api<{ content?: string; encoding?: string }>(
      `repos/${owner}/${repo}/contents/${filePath}?ref=${encodeURIComponent(ref)}`);
    return r.content && r.encoding === "base64" ? Buffer.from(r.content, "base64").toString("utf8") : "";
  } catch {
    return ""; // absent at this ref (added / deleted) → empty side
  }
}

// ── persisted state ───────────────────────────────────────────────
const getRepos = (ctx: vscode.ExtensionContext) => ctx.globalState.get<Repo[]>(REPOS_KEY, []);
const setRepos = (ctx: vscode.ExtensionContext, r: Repo[]) => ctx.globalState.update(REPOS_KEY, r);
const reviewed = (ctx: vscode.ExtensionContext) => new Set(ctx.globalState.get<string[]>(REVIEWED_KEY, []));
const setReviewed = (ctx: vscode.ExtensionContext, s: Set<string>) => ctx.globalState.update(REVIEWED_KEY, [...s]);

interface PR { number: number; title: string; head: { ref: string } }
interface PRFull { base: { ref: string }; head: { ref: string } }
interface PRFile { filename: string }

// ── tree nodes ────────────────────────────────────────────────────
class RepoNode extends vscode.TreeItem {
  constructor(public readonly repo: Repo) {
    super(slug(repo), vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = "repo";
    this.iconPath = new vscode.ThemeIcon("repo");
  }
}
class PrNode extends vscode.TreeItem {
  constructor(public readonly repo: Repo, public readonly pr: PR, isReviewed: boolean) {
    super(`#${pr.number} ${pr.title}`, vscode.TreeItemCollapsibleState.Collapsed);
    this.description = pr.head.ref;
    this.contextValue = isReviewed ? "pr-reviewed" : "pr-unreviewed";
    this.iconPath = new vscode.ThemeIcon(isReviewed ? "pass-filled" : "git-pull-request");
    this.tooltip = isReviewed ? "Review generated" : "No review yet — Generate review";
  }
}
class FileNode extends vscode.TreeItem {
  constructor(repo: Repo, prNumber: number, filePath: string) {
    super(path.basename(filePath), vscode.TreeItemCollapsibleState.None);
    const dir = path.dirname(filePath);
    this.description = dir === "." ? "" : dir;
    this.resourceUri = vscode.Uri.file(filePath);
    this.iconPath = vscode.ThemeIcon.File;
    this.contextValue = "file";
    this.command = { command: "code-anatomy.openFileDiff", title: "Open Diff", arguments: [repo, prNumber, filePath] };
  }
}
class MsgNode extends vscode.TreeItem {
  constructor(label: string, icon = "info") { super(label); this.iconPath = new vscode.ThemeIcon(icon); }
}
type Node = RepoNode | PrNode | FileNode | MsgNode;

// ── tree data provider ────────────────────────────────────────────
export class ReviewProvider implements vscode.TreeDataProvider<Node> {
  private readonly _changed = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this._changed.event;
  constructor(private readonly ctx: vscode.ExtensionContext) {}

  refresh() { this._changed.fire(undefined); }
  getTreeItem(n: Node) { return n; }

  async getChildren(n?: Node): Promise<Node[]> {
    if (!n) {
      // empty → the view's welcome content (package.json viewsWelcome) shows instead
      return getRepos(this.ctx).map(r => new RepoNode(r));
    }
    if (n instanceof RepoNode) return this.prs(n.repo);
    if (n instanceof PrNode) return this.files(n.repo, n.pr.number);
    return [];
  }

  private async prs(repo: Repo): Promise<Node[]> {
    try {
      const prs = await api<PR[]>(`repos/${slug(repo)}/pulls?state=open&per_page=30`);
      if (!prs.length) return [new MsgNode("No open PRs")];
      const rv = reviewed(this.ctx);
      return prs.map(p => new PrNode(repo, p, rv.has(prKey(repo, p.number))));
    } catch (e) {
      return [new MsgNode(msg(e), "warning")];
    }
  }

  private async files(repo: Repo, num: number): Promise<Node[]> {
    try {
      const files = await api<PRFile[]>(`repos/${slug(repo)}/pulls/${num}/files?per_page=100`);
      return files.length ? files.map(f => new FileNode(repo, num, f.filename)) : [new MsgNode("No files")];
    } catch (e) {
      return [new MsgNode(msg(e), "warning")];
    }
  }

  async updateIdentity(view: vscode.TreeView<Node>) {
    let signedIn = false;
    try {
      const me = await api<{ login: string }>("user", false);
      view.description = `signed in as ${me.login}`;
      signedIn = true;
    } catch {
      view.description = undefined;
    }
    await vscode.commands.executeCommand("setContext", "codeAnatomy.signedIn", signedIn);
  }
}

// ── whole-file diff (base ↔ head), via a virtual content provider ──
export class DiffContentProvider implements vscode.TextDocumentContentProvider {
  static readonly scheme = "code-anatomy";
  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const q = new URLSearchParams(uri.query);
    const owner = q.get("o") ?? "", repo = q.get("r") ?? "", ref = q.get("ref") ?? "";
    return fileAtRef(owner, repo, uri.path.replace(/^\//, ""), ref);
  }
}
function diffUri(repo: Repo, ref: string, filePath: string): vscode.Uri {
  return vscode.Uri.from({
    scheme: DiffContentProvider.scheme,
    path: "/" + filePath,
    query: `o=${repo.owner}&r=${repo.repo}&ref=${encodeURIComponent(ref)}`,
  });
}

// ── command wiring ────────────────────────────────────────────────
export function registerReviewCommands(ctx: vscode.ExtensionContext, provider: ReviewProvider, view: vscode.TreeView<unknown>) {
  const reg = (id: string, fn: (...a: any[]) => any) => ctx.subscriptions.push(vscode.commands.registerCommand(id, fn));

  reg("code-anatomy.refresh", () => provider.refresh());

  reg("code-anatomy.signIn", async () => {
    try { await getToken(true); await provider.updateIdentity(view as vscode.TreeView<never>); provider.refresh(); }
    catch (e) { void vscode.window.showErrorMessage(`GitHub sign-in failed: ${msg(e)}`); }
  });

  reg("code-anatomy.addRepo", async () => {
    interface GhRepo { full_name: string; private: boolean }
    const existing = new Set(getRepos(ctx).map(slug));
    const picked = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: "Code Anatomy: loading repositories…" },
      async (): Promise<vscode.QuickPickItem | undefined> => {
        let repos: GhRepo[];
        try {
          repos = await api<GhRepo[]>("user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member");
        } catch (e) {
          void vscode.window.showErrorMessage(`Load repositories failed: ${msg(e)}`);
          return undefined;
        }
        const items: vscode.QuickPickItem[] = repos
          .filter(r => !existing.has(r.full_name))
          .map(r => ({ label: r.full_name, description: r.private ? "private" : "public" }));
        items.push({ label: "$(edit) Enter owner/repo manually…", alwaysShow: true });
        return vscode.window.showQuickPick(items, {
          title: "Add repository", placeHolder: "Pick a repository (type to filter)", matchOnDescription: true,
        });
      });
    if (!picked) return;

    let full = picked.label;
    if (full.startsWith("$(edit)")) {
      const input = await vscode.window.showInputBox({
        prompt: "Add repository", placeHolder: "owner/repo",
        validateInput: v => /^[^/\s]+\/[^/\s]+$/.test(v.trim()) ? null : "Use owner/repo",
      });
      if (!input) return;
      full = input.trim();
      const [o, r] = full.split("/") as [string, string];
      try { await api(`repos/${o}/${r}`); }
      catch (e) { void vscode.window.showErrorMessage(`Cannot access ${full}: ${msg(e)}`); return; }
    }

    const [owner, repo] = full.split("/") as [string, string];
    const list = getRepos(ctx);
    if (!list.some(r => r.owner === owner && r.repo === repo)) {
      await setRepos(ctx, [...list, { owner, repo }]);
      provider.refresh();
    }
  });

  reg("code-anatomy.removeRepo", async (node: RepoNode) => {
    if (!node?.repo) return;
    await setRepos(ctx, getRepos(ctx).filter(r => !(r.owner === node.repo.owner && r.repo === node.repo.repo)));
    provider.refresh();
  });

  reg("code-anatomy.generateReview", async (node: PrNode) => {
    if (!node?.pr) return;
    const { repo, pr } = node;
    const s = reviewed(ctx); s.add(prKey(repo, pr.number)); await setReviewed(ctx, s);
    provider.refresh();
    AnatomyPanel.show(ctx.extensionUri).renderGraph({
      note: "review stub — the graph build is the next milestone (will fetch the PR's files then)",
      repo: slug(repo), pr: pr.number, branch: pr.head.ref,
    });
    void vscode.window.showInformationMessage(`Marked ${slug(repo)} #${pr.number} for review.`);
  });

  reg("code-anatomy.openFileDiff", async (repo: Repo, prNumber: number, filePath: string) => {
    try {
      const d = await api<PRFull>(`repos/${slug(repo)}/pulls/${prNumber}`);
      await vscode.commands.executeCommand("vscode.diff",
        diffUri(repo, d.base.ref, filePath),
        diffUri(repo, d.head.ref, filePath),
        `${path.basename(filePath)} (#${prNumber}: ${d.base.ref} ↔ ${d.head.ref})`);
    } catch (e) {
      void vscode.window.showErrorMessage(`Open diff failed: ${msg(e)}`);
    }
  });
}
