# code-anatomy

Visualize code and code changes.

> Early scaffold — the visualizer is being built.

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
