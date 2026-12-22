import * as vscode from "vscode";
import * as path from "node:path";
import * as fs from "node:fs";
import { mkdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { AnatomyPanel } from "./panel";

const pexec = promisify(execFile);

export interface Repo { owner: string; repo: string }

const REPOS_KEY = "codeAnatomy.repos";
const REVIEWED_KEY = "codeAnatomy.reviewed";

const slug = (r: Repo) => `${r.owner}/${r.repo}`;
const prKey = (r: Repo, n: number) => `${slug(r)}#${n}`;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0] ?? "error";

// ── persisted state ───────────────────────────────────────────────
function getRepos(ctx: vscode.ExtensionContext): Repo[] {
  return ctx.globalState.get<Repo[]>(REPOS_KEY, []);
}
function setRepos(ctx: vscode.ExtensionContext, r: Repo[]) {
  return ctx.globalState.update(REPOS_KEY, r);
}
function reviewed(ctx: vscode.ExtensionContext): Set<string> {
  return new Set(ctx.globalState.get<string[]>(REVIEWED_KEY, []));
}
function setReviewed(ctx: vscode.ExtensionContext, s: Set<string>) {
  return ctx.globalState.update(REVIEWED_KEY, [...s]);
}

// ── gh CLI ────────────────────────────────────────────────────────
async function gh(args: string[], cwd?: string): Promise<string> {
  const { stdout } = await pexec("gh", args, { cwd, maxBuffer: 16 * 1024 * 1024 });
  return stdout.trim();
}
async function ghJson<T>(args: string[]): Promise<T> {
  return JSON.parse(await gh(args)) as T;
}

interface PR { number: number; title: string; headRefName: string; url: string }
interface PRFile { path: string; additions: number; deletions: number }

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
    this.description = pr.headRefName;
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
  constructor(label: string, icon = "info") {
    super(label);
    this.iconPath = new vscode.ThemeIcon(icon);
  }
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
      const repos = getRepos(this.ctx);
      return repos.length ? repos.map(r => new RepoNode(r)) : [new MsgNode("No repositories — click + to add", "add")];
    }
    if (n instanceof RepoNode) return this.prs(n.repo);
    if (n instanceof PrNode) return this.files(n.repo, n.pr.number);
    return [];
  }

  private async prs(repo: Repo): Promise<Node[]> {
    try {
      const prs = await ghJson<PR[]>(["pr", "list", "--repo", slug(repo), "--state", "open",
        "--json", "number,title,headRefName,url", "--limit", "30"]);
      if (!prs.length) return [new MsgNode("No open PRs")];
      const rv = reviewed(this.ctx);
      return prs.map(p => new PrNode(repo, p, rv.has(prKey(repo, p.number))));
    } catch (e) {
      return [new MsgNode(`gh failed: ${msg(e)}`, "warning")];
    }
  }

  private async files(repo: Repo, num: number): Promise<Node[]> {
    try {
      const r = await ghJson<{ files: PRFile[] }>(["pr", "view", String(num), "--repo", slug(repo), "--json", "files"]);
      const files = r.files ?? [];
      return files.length ? files.map(f => new FileNode(repo, num, f.path)) : [new MsgNode("No files")];
    } catch (e) {
      return [new MsgNode(`gh failed: ${msg(e)}`, "warning")];
    }
  }

  async updateIdentity(view: vscode.TreeView<Node>) {
    try { view.description = `signed in as ${await gh(["api", "user", "--jq", ".login"])}`; }
    catch { view.description = "gh not signed in"; }
  }
}

// ── whole-file diff for a PR (base vs head), via a virtual content provider ──
export class DiffContentProvider implements vscode.TextDocumentContentProvider {
  static readonly scheme = "code-anatomy";
  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    // uri = code-anatomy://<owner>/<repo>/<ref>/<path...>
    const [owner, repo, ref, ...rest] = uri.path.replace(/^\//, "").split("/");
    const filePath = rest.join("/");
    try {
      const b64 = await gh(["api", `repos/${owner}/${repo}/contents/${filePath}?ref=${ref}`, "--jq", ".content"]);
      return Buffer.from(b64.replace(/\n/g, ""), "base64").toString("utf8");
    } catch {
      return ""; // file absent at this ref (added / deleted) → empty side
    }
  }
}
function diffUri(repo: Repo, ref: string, filePath: string): vscode.Uri {
  return vscode.Uri.parse(`${DiffContentProvider.scheme}://${repo.owner}/${repo.repo}/${ref}/${filePath}`);
}

// ── review generation: pull the PR branch into a cache checkout ──────
async function ensureCheckout(ctx: vscode.ExtensionContext, repo: Repo, num: number): Promise<string> {
  const base = path.join(ctx.globalStorageUri.fsPath, "repos", `${repo.owner}-${repo.repo}`);
  if (!fs.existsSync(path.join(base, ".git"))) {
    await mkdir(path.dirname(base), { recursive: true });
    await gh(["repo", "clone", slug(repo), base, "--", "--depth", "50"]);
  }
  await gh(["pr", "checkout", String(num), "--repo", slug(repo)], base);
  return base;
}

// ── command wiring ────────────────────────────────────────────────
export function registerReviewCommands(ctx: vscode.ExtensionContext, provider: ReviewProvider) {
  const reg = (id: string, fn: (...a: any[]) => any) => ctx.subscriptions.push(vscode.commands.registerCommand(id, fn));

  reg("code-anatomy.refresh", () => provider.refresh());

  reg("code-anatomy.addRepo", async () => {
    const input = await vscode.window.showInputBox({
      prompt: "Add repository", placeHolder: "owner/repo",
      validateInput: v => /^[^/\s]+\/[^/\s]+$/.test(v.trim()) ? null : "Use owner/repo",
    });
    if (!input) return;
    const [owner, repo] = input.trim().split("/") as [string, string];
    const repos = getRepos(ctx);
    if (!repos.some(r => r.owner === owner && r.repo === repo)) {
      await setRepos(ctx, [...repos, { owner, repo }]);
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
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Code Anatomy: pulling #${pr.number}…` },
      async () => {
        try {
          const dir = await ensureCheckout(ctx, repo, pr.number);
          const s = reviewed(ctx); s.add(prKey(repo, pr.number)); await setReviewed(ctx, s);
          provider.refresh();
          AnatomyPanel.show(ctx.extensionUri).renderGraph({
            note: "review stub — graph build is the next milestone",
            repo: slug(repo), pr: pr.number, branch: pr.headRefName, checkout: dir,
          });
          void vscode.window.showInformationMessage(`Pulled ${slug(repo)} #${pr.number} → ${dir}`);
        } catch (e) {
          void vscode.window.showErrorMessage(`Generate review failed: ${msg(e)}`);
        }
      });
  });

  reg("code-anatomy.openFileDiff", async (repo: Repo, prNumber: number, filePath: string) => {
    try {
      const refs = await ghJson<{ baseRefName: string; headRefName: string }>(
        ["pr", "view", String(prNumber), "--repo", slug(repo), "--json", "baseRefName,headRefName"]);
      await vscode.commands.executeCommand("vscode.diff",
        diffUri(repo, refs.baseRefName, filePath),
        diffUri(repo, refs.headRefName, filePath),
        `${path.basename(filePath)} (#${prNumber}: ${refs.baseRefName} ↔ ${refs.headRefName})`);
    } catch (e) {
      void vscode.window.showErrorMessage(`Open diff failed: ${msg(e)}`);
    }
  });
}
