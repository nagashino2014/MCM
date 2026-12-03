import { build } from "esbuild";
import { spawnSync } from "node:child_process";

await build({
  entryPoints: ["tests/kst-time.test.ts"],
  outfile: ".next/kst-time.test.cjs",
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
  tsconfig: "tsconfig.json",
});
const result = spawnSync(process.execPath, ["--test", ".next/kst-time.test.cjs"], { stdio: "inherit" });
process.exitCode = result.status ?? 1;
