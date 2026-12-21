# code-anatomy

Visualize code and code changes.

> Early scaffold — the visualizer is being built.

## Goals

Target capabilities this tool is being developed toward:

- [ ] **Visualize code and code changes by relationship** — render the relationship graph (calls, imports, module dependencies) and overlay a git change on it, so a diff is read in the context of what it connects to, not file-by-file.
- [ ] **Capture business-level AI analysis along the relationship flow** — a UI to fill in and collect AI analysis that ties a code module and its git change to the product's business meaning (e.g. *"what does this change mean for the product's business?"*), threaded through the code ↔ change relationship graph.
- [ ] **Ship a VS Code extension** — so the AI can interact with the analysis and display it directly inside VS Code.

## Develop

```bash
npm install
npm run dev -- [path]     # watch + run the CLI
npm run build             # compile src/ -> dist/
npm start -- [path]       # run the built CLI
```

## Scripts

| Script | What |
|---|---|
| `npm run build` | Compile `src/` → `dist/` |
| `npm run dev` | Watch + run the CLI with `tsx` |
| `npm run typecheck` | Type-check without emitting |
| `npm start` | Run the built CLI |
| `npm run clean` | Remove `dist/` |

## Layout

```
src/
  index.ts   # library API (analyze)
  cli.ts     # CLI entry
```
