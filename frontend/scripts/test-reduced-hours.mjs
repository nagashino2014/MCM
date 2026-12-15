import { build } from "esbuild";
import { spawnSync } from "node:child_process";

await build({
  entryPoints: ["tests/reduced-hours.test.ts"],
  outfile: ".next/reduced-hours.test.cjs",
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
  tsconfig: "tsconfig.json",
});
const result = spawnSync(process.execPath, ["--test", ".next/reduced-hours.test.cjs"], { stdio: "inherit" });
process.exitCode = result.status ?? 1;
