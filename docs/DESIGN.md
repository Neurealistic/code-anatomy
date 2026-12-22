# Code Anatomy — UI design

Design spec for the visualization UI. First implemented as a Claude-artifact prototype
(`prototype/ui.html`); the VS Code extension webview will render the same layout.

> **Claude-only for now** — the per-card analysis is authored by Claude; other models / agents
> are not wired yet.

## Where the UI runs — two hosts

The same UI is served from one of two hosts, chosen by *where the tool is invoked*:

| Host | When | Surface |
|---|---|---|
| **Claude artifact** | invoked from the web, **or** from VS Code without the extension installed | a published Claude artifact page |
| **Extension UI** | invoked in VS Code **with** the extension installed | the extension's own webview |

Both hosts render the **same layout** (below). Only the *click → open code* behaviour differs
(see the layout notes).

## Two review modes

The UI opens in one of two modes (a toggle switches between them):

1. **Review code on a branch** — each card is a code symbol: a whole **class / function / variable**.
2. **Review change on a PR / branch diff** — each card is a **git-change hunk**.

The mode only changes *what a card represents* and its title; the layout is identical.

## Shared layout

- **Columns = modules.** Each column is one code module. In the e2e repo these are `spec`, `steps`,
  `page`.
- **Left → right follows import direction.** A module sits to the **left** of the modules it imports;
  e.g. for a test-script review the `spec` file is on the far left and the `page` objects on the right.
- **Cards = code chunks.** Each card is one chunk on its module's column:
  - *code-review* mode → a class / function / variable;
  - *change-review* mode → a git-change hunk.
  - Card **title** = the function/class/variable name, or a one-line **change summary**.
- **A file can have several cards** — different functions / classes / changes from the same file each
  get their own card.
- **Card order within a column**: by **file path**, then by **code line** (for cards sharing a path).
- **Relationship lines** connect related cards (calls / imports / a change's dependents) across and
  within columns.
- **Relationship-depth control** — a number input, **default 5**. Cards and lines **deeper than N
  relationship hops** from the focus are hidden.
- **Per-card AI analysis field (required).** A text box on each card where the AI (Claude) fills the
  explanation of the code / change — e.g. *"what does this change mean for the product's business?"*.
  **Character-limited, default 100.**
- **Click a card → open the code.**
  - **artifact / webview host** → opens a **code tab** showing that chunk (like the code / diff panel
    in the claude.ai code UI).
  - **extension host** → opens the **git change view**. *(Extension behaviour is a separate track,
    discussed later.)*

## Open questions / later
- Extension host: exact git-change-view integration.
- How relationships + per-card analysis are produced (graph core + the MCP bridge that lets Claude
  fill the analysis fields) — see the main README.
