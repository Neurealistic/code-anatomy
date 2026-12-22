import * as vscode from "vscode";
import { AnatomyPanel } from "./panel";

const SCOPES = ["repo"];
const REPOS_KEY = "codeAnatomy.reposByAccount"; // { [accountLabel]: "owner/repo"[] }
const REVIEWED_KEY = "codeAnatomy.reviewed";    // "owner/repo#n"[]

type ReposByAccount = Record<string, string[]>;
const msg = (e: unknown) => ((e instanceof Error ? e.message : String(e)).split("\n")[0] ?? "error");

interface Account { id: string; label: string }
interface PR { number: number; title: string; head: { ref: string }; draft: boolean }
interface RepoHit { full_name: string; private: boolean }

// ── auth + REST (per account) ─────────────────────────────────────
async function listAccounts(): Promise<Account[]> {
  const accs = await vscode.authentication.getAccounts("github");
  return accs.map(a => ({ id: a.id, label: a.label }));
}
async function tokenFor(label: string, interactive: boolean): Promise<string | undefined> {
  const accs = await vscode.authentication.getAccounts("github");
  const account = accs.find(a => a.label === label);
  const opts: vscode.AuthenticationGetSessionOptions = account
    ? { account, silent: !interactive, createIfNone: false }
    : { createIfNone: interactive, silent: !interactive };
  const s = await vscode.authentication.getSession("github", SCOPES, opts);
  return s?.accessToken;
}
async function api<T>(label: string, pathAndQuery: string): Promise<T> {
  const token = await tokenFor(label, false);
  if (!token) throw new Error("Not signed in");
  const res = await fetch(`https://api.github.com/${pathAndQuery}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
  });
  if (!res.ok) throw new Error(`GitHub ${res.status} ${res.statusText}`);
  return (await res.json()) as T;
}

// ── sidebar webview ───────────────────────────────────────────────
export class SidebarProvider implements vscode.WebviewViewProvider {
  static readonly viewId = "codeAnatomy.repos";
  private webview?: vscode.Webview;

  constructor(private readonly ctx: vscode.ExtensionContext) {}

  private repos(): ReposByAccount { return this.ctx.globalState.get<ReposByAccount>(REPOS_KEY, {}); }
  private saveRepos(r: ReposByAccount) { return this.ctx.globalState.update(REPOS_KEY, r); }
  private reviewed(): Set<string> { return new Set(this.ctx.globalState.get<string[]>(REVIEWED_KEY, [])); }
  private saveReviewed(s: Set<string>) { return this.ctx.globalState.update(REVIEWED_KEY, [...s]); }
  private repoCache: Record<string, RepoHit[]> = {};

  async addAccount() {
    await vscode.authentication.getSession("github", SCOPES, { createIfNone: true, clearSessionPreference: true });
    await this.pushState();
  }
  refresh() {
    this.repoCache = {};
    this.post({ type: "refresh" });
    void this.pushState();
  }
  private async allRepos(account: string): Promise<RepoHit[]> {
    const cached = this.repoCache[account];
    if (cached) return cached;
    const out: RepoHit[] = [];
    for (let page = 1; page <= 5; page++) {
      const batch = await api<RepoHit[]>(account, `user/repos?per_page=100&page=${page}&sort=updated&affiliation=owner,collaborator,organization_member`);
      out.push(...batch.map(r => ({ full_name: r.full_name, private: r.private })));
      if (batch.length < 100) break;
    }
    this.repoCache[account] = out;
    return out;
  }

  resolveWebviewView(view: vscode.WebviewView) {
    this.webview = view.webview;
    view.webview.options = { enableScripts: true };
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage(m => this.onMessage(m));
    // refresh accounts when auth changes
    const sub = vscode.authentication.onDidChangeSessions(e => { if (e.provider.id === "github") void this.pushState(); });
    view.onDidDispose(() => sub.dispose());
    void this.pushState();
  }

  private post(m: unknown) { void this.webview?.postMessage(m); }

  private async pushState() {
    const accounts = await listAccounts();
    this.post({ type: "state", accounts, repos: this.repos(), reviewed: [...this.reviewed()] });
  }

  private async onMessage(m: any) {
    try {
      switch (m?.type) {
        case "ready": return void this.pushState();

        case "addAccount": return void this.addAccount();

        case "logout": {
          const r = this.repos(); delete r[m.account]; await this.saveRepos(r);
          void vscode.window.showInformationMessage(`Removed ${m.account}. Full GitHub sign-out is in VS Code's Accounts menu (bottom-left).`);
          return void this.pushState();
        }

        case "searchRepos": {
          const all = await this.allRepos(m.account);
          const q = String(m.query ?? "").trim().toLowerCase();
          const items = (q ? all.filter(r => r.full_name.toLowerCase().includes(q)) : all).slice(0, 30);
          return this.post({ type: "repoResults", account: m.account, query: m.query, items });
        }

        case "addRepo": {
          const r = this.repos(); const list = r[m.account] ?? [];
          if (!list.includes(m.fullName)) { r[m.account] = [...list, m.fullName]; await this.saveRepos(r); }
          return void this.pushState();
        }

        case "deleteRepo": {
          const r = this.repos(); r[m.account] = (r[m.account] ?? []).filter((x: string) => x !== m.fullName);
          await this.saveRepos(r);
          return void this.pushState();
        }

        case "loadPRs": {
          const prs = await api<PR[]>(m.account, `repos/${m.fullName}/pulls?state=open&per_page=30`);
          const rv = this.reviewed();
          return this.post({
            type: "prs", account: m.account, fullName: m.fullName,
            prs: prs.map(p => ({ number: p.number, title: p.title, ref: p.head.ref, draft: p.draft, reviewed: rv.has(`${m.fullName}#${p.number}`) })),
          });
        }

        case "generateReview": {
          const key = `${m.fullName}#${m.number}`;
          const s = this.reviewed(); s.add(key); await this.saveReviewed(s);
          AnatomyPanel.show(this.ctx.extensionUri).renderGraph({ note: "review stub — graph build next", repo: m.fullName, pr: m.number });
          void vscode.window.showInformationMessage(`Marked ${m.fullName} #${m.number} for review.`);
          this.post({ type: "reviewed", key });
          return;
        }
      }
    } catch (e) {
      void vscode.window.showErrorMessage(`Code Anatomy: ${msg(e)}`);
      this.post({ type: "error", for: m?.type, account: m?.account, fullName: m?.fullName, message: msg(e) });
    }
  }

  private html(webview: vscode.Webview): string {
    const nonce = Array.from({ length: 24 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
    const csp = `default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';`;
    return `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">
<style>
  :root{ color-scheme: light dark; }
  body{ margin:0; font-family:var(--vscode-font-family); font-size:13px; color:var(--vscode-foreground); }
  .row{ display:flex; align-items:center; height:22px; padding:0 8px 0 0; cursor:pointer; white-space:nowrap; }
  .row:hover{ background:var(--vscode-list-hoverBackground); }
  .tw{ width:16px; height:16px; flex:0 0 auto; display:flex; align-items:center; justify-content:center; opacity:.7; transition:transform .1s; }
  .tw.open{ transform:rotate(90deg); }
  .tw svg,.ic svg{ width:14px; height:14px; display:block; }
  .act svg{ width:16px; height:16px; display:block; }
  .ic{ width:18px; flex:0 0 auto; display:flex; align-items:center; justify-content:center; opacity:.9; }
  .ic.ok{ color:var(--vscode-gitDecoration-addedResourceForeground,#3fb950); opacity:1; }
  .lb{ flex:1 1 auto; overflow:hidden; text-overflow:ellipsis; font-size:13px; }
  .desc{ opacity:.5; font-size:11px; margin-left:8px; }
  .act{ flex:0 0 auto; opacity:0; cursor:pointer; width:24px; height:24px; display:flex; align-items:center; justify-content:center; border:0; background:none; color:inherit; border-radius:5px; }
  .row:hover .act{ opacity:.75; }
  .act:hover{ opacity:1; background:var(--vscode-toolbar-hoverBackground,var(--vscode-list-hoverBackground)); }
  .lvl1{ padding-left:4px; } .lvl2{ padding-left:22px; } .lvl3{ padding-left:40px; }
  .muted{ opacity:.6; padding:4px 10px 4px 24px; font-size:12px; }
  .addbox{ padding:4px 8px 6px 26px; position:relative; }
  .addbox input{ width:100%; box-sizing:border-box; font:inherit; padding:4px 6px;
    background:var(--vscode-input-background); color:var(--vscode-input-foreground);
    border:1px solid var(--vscode-input-border,transparent); border-radius:3px; }
  .drop{ list-style:none; margin:2px 0 0; padding:0; max-height:200px; overflow:auto;
    border:1px solid var(--vscode-input-border,var(--vscode-focusBorder)); border-radius:3px;
    background:var(--vscode-dropdown-background); }
  .drop li{ padding:4px 8px; cursor:pointer; display:flex; gap:6px; align-items:center; }
  .drop li:hover,.drop li.sel{ background:var(--vscode-list-activeSelectionBackground); color:var(--vscode-list-activeSelectionForeground); }
  .toolbar{ display:flex; justify-content:flex-end; padding:4px 6px; border-bottom:1px solid var(--vscode-panel-border); gap:2px; }
  .toolbar button{ background:none; border:0; color:inherit; cursor:pointer; opacity:.8; font-size:13px; padding:2px 5px; }
  .toolbar button:hover{ opacity:1; }
  .signin{ margin:14px; display:block; width:calc(100% - 28px); padding:7px;
    background:var(--vscode-button-background); color:var(--vscode-button-foreground); border:0; border-radius:3px; cursor:pointer; }
  .ctxmenu{ position:fixed; z-index:50; min-width:150px; padding:3px 0; border-radius:4px;
    background:var(--vscode-menu-background,var(--vscode-editor-background)); color:var(--vscode-menu-foreground,inherit);
    border:1px solid var(--vscode-menu-border,var(--vscode-panel-border)); box-shadow:0 2px 10px #0007; }
  .ctxmenu .mi{ padding:5px 12px; cursor:pointer; white-space:nowrap; }
  .ctxmenu .mi:hover{ background:var(--vscode-menu-selectionBackground,var(--vscode-list-activeSelectionBackground));
    color:var(--vscode-menu-selectionForeground,var(--vscode-list-activeSelectionForeground)); }
</style></head><body>
<div id="tree"></div>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
let S = { accounts: [], repos: {}, reviewed: [] };
const open = new Set();            // expanded keys: acct | acct/owner/repo
const prCache = {};                // fullName -> prs
let adding = null;                 // account currently showing add-input
const post = m => vscode.postMessage(m);
const esc = s => String(s).replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
const CHEV = '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M6 4l4 4-4 4z"/></svg>';
const IC = {
  person: '<svg viewBox="0 0 16 16" fill="currentColor"><circle cx="8" cy="5" r="2.6"/><path d="M3 13c0-2.5 2.2-4 5-4s5 1.5 5 4z"/></svg>',
  repo: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M4 2.5h8v9H5a1 1 0 0 1-1-1V2.5z"/><path d="M4 11.5A1.5 1.5 0 0 1 5.5 10H12"/></svg>',
  pr: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><circle cx="4.5" cy="4" r="1.5"/><circle cx="4.5" cy="12" r="1.5"/><circle cx="11.5" cy="12" r="1.5"/><path d="M4.5 5.5v5M11.5 10.5V8a2 2 0 0 0-2-2H6.5M8 4.2L6.3 6 8 7.8"/></svg>',
  check: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M6.6 10.8L3.8 8l1-1 1.8 1.8L10.9 5l1 1z"/></svg>',
};
const PLUS = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M8 3v10M3 8h10"/></svg>';
const DOTS = '<svg viewBox="0 0 16 16" fill="currentColor"><circle cx="3.5" cy="8" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="12.5" cy="8" r="1.4"/></svg>';
const SPARK = '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M8 2.2l1.1 3.6L12.8 7 9.1 8.2 8 11.8 6.9 8.2 3.2 7z"/></svg>';

function row(level, {open, icon, iconOk, label, desc, acts, leaf}) {
  const a = (acts||[]).map(x=>'<button class="act" data-a="'+x.a+'" title="'+x.t+'">'+x.s+'</button>').join('');
  const tw = leaf ? '<span class="tw"></span>' : '<span class="tw'+(open?' open':'')+'">'+CHEV+'</span>';
  return '<div class="row lvl'+level+'">' + tw
    + '<span class="ic'+(iconOk?' ok':'')+'">'+(icon||'')+'</span>'
    + '<span class="lb">'+esc(label)+(desc?'<span class="desc">'+esc(desc)+'</span>':'')+'</span>'
    + a + '</div>';
}

function render() {
  const t = document.getElementById('tree');
  if (!S.accounts.length) { t.innerHTML = '<button class="signin" id="signin">Sign in to GitHub</button>'; document.getElementById('signin').onclick=()=>post({type:'addAccount'}); return; }
  let h = '';
  for (const acc of S.accounts) {
    const aKey = acc.label, aOpen = open.has(aKey);
    h += '<div data-row="acct" data-acct="'+esc(acc.label)+'">' + row(1, { open: aOpen, icon: IC.person, label: acc.label,
      acts:[{a:'addRepo',t:'Add repository',s:PLUS},{a:'acctMenu',t:'Account menu',s:DOTS}] }) + '</div>';
    if (adding === acc.label) h += addBox(acc.label);
    if (!aOpen) continue;
    const repos = S.repos[acc.label] || [];
    if (!repos.length) h += '<div class="muted lvl2">No repositories — click + on the account</div>';
    for (const full of repos) {
      const rKey = acc.label+'/'+full, rOpen = open.has(rKey);
      h += '<div data-row="repo" data-acct="'+esc(acc.label)+'" data-full="'+esc(full)+'">' + row(2, { open: rOpen, icon: IC.repo, label: full,
        acts:[{a:'repoMenu',t:'Repository menu',s:DOTS}] }) + '</div>';
      if (!rOpen) continue;
      const prs = prCache[full];
      if (!prs) { h += '<div class="muted lvl3">Loading PRs…</div>'; continue; }
      if (!prs.length) { h += '<div class="muted lvl3">No open PRs</div>'; continue; }
      for (const p of prs) {
        h += '<div data-row="pr" data-acct="'+esc(acc.label)+'" data-full="'+esc(full)+'" data-num="'+p.number+'">' + row(3, {
          leaf:true, icon: p.reviewed?IC.check:IC.pr, iconOk: p.reviewed, label: '#'+p.number+' '+p.title, desc: p.ref,
          acts: p.reviewed?[]:[{a:'gen',t:'Generate review',s:SPARK}] }) + '</div>';
      }
    }
  }
  t.innerHTML = h;
}

function addBox(account) {
  return '<div class="addbox" data-addbox="'+esc(account)+'">'
    + '<input id="addInput" placeholder="Search owner/repo…" autocomplete="off">'
    + '<ul class="drop" id="drop"></ul></div>';
}

let searchTimer, dropItems = [], dropSel = 0;
function wireAddBox(account) {
  const input = document.getElementById('addInput'); if (!input) return;
  input.focus();
  input.oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(()=>post({type:'searchRepos', account, query: input.value}), 220); };
  input.onkeydown = (e) => {
    if (e.key==='Escape'){ adding=null; render(); }
    else if (e.key==='ArrowDown'){ dropSel=Math.min(dropSel+1,dropItems.length-1); paintDrop(); e.preventDefault(); }
    else if (e.key==='ArrowUp'){ dropSel=Math.max(dropSel-1,0); paintDrop(); e.preventDefault(); }
    else if (e.key==='Enter'){ const it=dropItems[dropSel]; if(it){ choose(account,it.full_name); } }
  };
  post({type:'searchRepos', account, query:''});
}
function paintDrop() {
  const d = document.getElementById('drop'); if (!d) return;
  d.innerHTML = dropItems.map((it,i)=>'<li class="'+(i===dropSel?'sel':'')+'" data-full="'+esc(it.full_name)+'">'+(it.private?'🔒':'📂')+' '+esc(it.full_name)+'</li>').join('')
    || '<li class="muted">No matches</li>';
  d.querySelectorAll('li[data-full]').forEach(li => li.onclick = () => choose(adding, li.getAttribute('data-full')));
}
function choose(account, fullName){ adding=null; post({type:'addRepo', account, fullName}); open.add(account); }
function openAddLocal(account){ adding=account; open.add(account); render(); wireAddBox(account); }
function closeMenu(){ const el=document.getElementById('ctxmenu'); if(el) el.remove(); document.removeEventListener('click', closeMenu, true); }
function openMenu(anchorEl, items){
  closeMenu();
  const r = anchorEl.getBoundingClientRect();
  const el = document.createElement('div'); el.id='ctxmenu'; el.className='ctxmenu';
  el.innerHTML = items.map((it,i)=>'<div class="mi" data-i="'+i+'">'+esc(it.label)+'</div>').join('');
  el.style.top=(r.bottom+2)+'px'; el.style.left=Math.max(4,r.right-158)+'px';
  document.body.appendChild(el);
  el.querySelectorAll('.mi').forEach(mi=>mi.addEventListener('click', ev=>{ ev.stopPropagation(); const it=items[+mi.getAttribute('data-i')]; closeMenu(); it.fn(); }));
  setTimeout(()=>document.addEventListener('click', closeMenu, true), 0);
}

/* +account and refresh are native view-title buttons (code-anatomy.addAccount / .refresh) */

document.getElementById('tree').addEventListener('click', (e) => {
  const act = e.target.closest('.act');
  const rowEl = e.target.closest('[data-row]');
  if (!rowEl) return;
  const kind = rowEl.getAttribute('data-row');
  const acct = rowEl.getAttribute('data-acct'), full = rowEl.getAttribute('data-full'), num = rowEl.getAttribute('data-num');
  if (act) {
    const a = act.getAttribute('data-a');
    if (a==='addRepo'){ adding = (adding===acct?null:acct); open.add(acct); render(); wireAddBox(acct); }
    else if (a==='acctMenu'){ openMenu(act, [
        {label:'Add repository', fn:()=>openAddLocal(acct)},
        {label:'Sign out / remove account', fn:()=>post({type:'logout', account:acct})}]); }
    else if (a==='repoMenu'){ openMenu(act, [
        {label:'Delete repository', fn:()=>post({type:'deleteRepo', account:acct, fullName:full})}]); }
    else if (a==='gen'){ post({type:'generateReview', account:acct, fullName:full, number:Number(num)}); }
    return;
  }
  // toggle expand
  if (kind==='acct'){ toggle(acct); }
  else if (kind==='repo'){ const k=acct+'/'+full; const was=open.has(k); toggle(k); if(!was && !prCache[full]) post({type:'loadPRs', account:acct, fullName:full}); }
});
function toggle(key){ if(open.has(key)) open.delete(key); else open.add(key); render(); }

window.addEventListener('message', (e) => {
  const m = e.data;
  if (m.type==='state'){ S = { accounts:m.accounts, repos:m.repos, reviewed:m.reviewed }; render(); if(adding) wireAddBox(adding); }
  else if (m.type==='prs'){ prCache[m.fullName]=m.prs; render(); }
  else if (m.type==='openAdd'){ adding=m.account; open.add(m.account); render(); wireAddBox(m.account); }
  else if (m.type==='repoResults'){ if(adding===m.account){ dropItems=m.items; dropSel=0; paintDrop(); } }
  else if (m.type==='reviewed'){ for(const f in prCache){ (prCache[f]||[]).forEach(p=>{ if(f+'#'+p.number===m.key) p.reviewed=true; }); } render(); }
  else if (m.type==='refresh'){ for(const k in prCache) delete prCache[k]; render(); [...open].forEach(k=>{ const p=k.split('/'); if(p.length>=3) post({type:'loadPRs', account:p[0], fullName:p.slice(1).join('/')}); }); }
  else if (m.type==='error'){ if(m.for==='loadPRs'&&m.fullName){ prCache[m.fullName]=[]; render(); } }
});
post({type:'ready'});
</script></body></html>`;
  }
}
