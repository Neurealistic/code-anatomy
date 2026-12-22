# code-anatomy

Visualize code and code changes — as a Claude artifact or a VS Code extension.

> Early scaffold — the visualizer is being built.
>
> **Claude-only for now** — the per-card analysis is authored by Claude; other models / agents aren't wired yet.

The visualization UI is specced in [docs/DESIGN.md](docs/DESIGN.md) (and prototyped in [`prototype/ui.html`](prototype/ui.html)).

## Goals

Target capabilities this tool is being developed toward:

- [ ] **Visualize code and code changes by relationship** — render the relationship graph (calls, imports, module dependencies) and overlay a git change on it, so a diff is read in the context of what it connects to, not file-by-file.
- [ ] **Capture business-level AI analysis along the relationship flow** — a UI to fill in and collect AI analysis that ties a code module and its git change to the product's business meaning (e.g. *"what does this change mean for the product's business?"*), threaded through the code ↔ change relationship graph.
- [ ] **Ship a VS Code extension** — so the AI can interact with the analysis and display it directly inside VS Code.

## Status

Scaffolded — nothing in the Goals list is functional yet, but the foundation is in place.

**Done**
- VS Code extension skeleton: command `code-anatomy.open` opens a webview panel (`panel.ts`); `actions.ts` is the capability layer (`getLayout` / `openInColumn` / `closeTabByLabel`); esbuild build (`dist/extension.js` + `dist/cli.js`); typecheck green.
- Repo public at `Neurealistic/code-anatomy`.

**Next — pick up here**
1. **Graph core** (Goal 1) — replace the `analyze()` stub in `index.ts` with a real parser + relationship model (calls / imports / module deps) and a git-diff overlay.
2. **Render in the webview** — `panel.ts` `renderGraph()` currently dumps JSON; draw the actual graph (the panel + message plumbing already works).
3. **MCP bridge** — expose `getLayout` / `openInColumn` / `renderGraph` as MCP tools (via `code --add-mcp` or the VS Code MCP provider API) so an AI can drive the panel.
4. **Business-analysis UI** (Goal 2).

**Before publishing** — add `LICENSE`, `repository`, and an `icon` to `package.json` (the Marketplace warns without them); see [Publish](#publish).

**Capability note (verified):** from a terminal the `code` CLI can open / goto / diff files in the running window and read window + workspace via `code --status`, but it *cannot* read per-tab layout, close tabs, or render a webview — those need this extension. That gap is exactly what `actions.ts` + the MCP bridge fill.

## Run the extension

```bash
npm install
npm run build          # bundle src/ -> dist/ (esbuild)
```

Then press **F5** in VS Code (uses `.vscode/launch.json`) to open an Extension Development Host, and run **"Code Anatomy: Open Panel"** from the Command Palette. `npm run watch` rebuilds on change.

## Scripts

| Script | What |
|---|---|
| `npm run build` | Bundle `src/` → `dist/` (esbuild, CJS) |
| `npm run watch` | Rebuild on change |
| `npm run typecheck` | Type-check (`tsc`, no emit) |
| `npm start` | Run the CLI (`dist/cli.js`) |
| `npm run clean` | Remove `dist/` |

## Architecture

The extension is the **VS Code-side actor**; an AI assistant drives it through a bridge.

- `src/extension.ts` — activation; registers the `code-anatomy.*` commands.
- `src/panel.ts` — the webview panel (`createWebviewPanel`) where the relationship graph renders; `renderGraph(data)` pushes data in.
- `src/actions.ts` — the capability layer only an extension can provide: `getLayout()` (tab groups / active tab), `openInColumn()`, `closeTabByLabel()`. These are what the **MCP bridge** will expose as tools to the AI — the same pattern as VS Code's own `getDiagnostics`.
- `src/index.ts` / `src/cli.ts` — the core `analyze()` API + a headless CLI entry.

**Next:** wire the MCP bridge — expose `getLayout` / `openInColumn` / `renderGraph` as MCP tools (via `code --add-mcp` or VS Code's MCP provider API) so the AI can call them directly.

## Publish

### VS Code Marketplace — `@vscode/vsce`

1. Create a **publisher** at <https://marketplace.visualstudio.com/manage> (backed by an Azure DevOps organization). `package.json`'s `publisher` must match its ID.
2. Create a **Personal Access Token**: <https://dev.azure.com> → User settings → Personal access tokens, scope **Marketplace → Manage** (this is an Azure DevOps token, separate from GitHub/npm tokens).
3. `npm i -g @vscode/vsce` (or `npx @vscode/vsce`).
4. `vsce login <publisher>` (paste the PAT), then `vsce publish`. `vsce publish minor|patch` also bumps the version.
5. `vsce package` builds a local `.vsix` without publishing — good for testing / side-loading via *Extensions → … → Install from VSIX*.

The Marketplace requires `name`, `publisher`, `version`, `engines.vscode`, and wants `repository`, `icon`, `README`, and a `LICENSE` (it warns without one).

### Open VSX (VSCodium, Cursor, Gitpod) — `ovsx`

`npm i -g ovsx`, create a token at <https://open-vsx.org>, then `ovsx publish -p <token>`.

## Layout

```
src/
  extension.ts   # activation + commands
  panel.ts       # webview panel (renderGraph)
  actions.ts     # VS Code capability layer (getLayout / openInColumn / closeTab)
  index.ts       # core analyze() API
  cli.ts         # CLI entry
```
