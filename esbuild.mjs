import * as esbuild from "esbuild";

const watch = process.argv.includes("--watch");

/** @type {import('esbuild').BuildOptions} */
const base = {
  bundle: true,
  platform: "node",
  target: "node18",
  sourcemap: true,
  logLevel: "info",
};

const targets = [
  // VS Code extension entry — `vscode` is provided by the host, never bundle it.
  { ...base, entryPoints: ["src/extension.ts"], outfile: "dist/extension.js", format: "cjs", external: ["vscode"] },
  // Standalone CLI.
  { ...base, entryPoints: ["src/cli.ts"], outfile: "dist/cli.js", format: "cjs" },
];

if (watch) {
  for (const t of targets) {
    const ctx = await esbuild.context(t);
    await ctx.watch();
  }
  console.log("esbuild: watching…");
} else {
  await Promise.all(targets.map((t) => esbuild.build(t)));
  console.log("esbuild: build complete");
}
