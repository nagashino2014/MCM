import { build } from "esbuild";
import { spawnSync } from "node:child_process";

// 멀티 테넌트 MT-2 회사 문맥 시험 — 2026-12-04
// DB 시험은 TENANT_TEST_DATABASE_URL(로컬 일회용 PG, 스테이징 스키마 + 383)이 있을 때만 돈다.
await build({
  entryPoints: ["tests/tenant-context.test.ts"],
  outfile: ".next/tenant-context.test.cjs",
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
  tsconfig: "tsconfig.json",
});
const result = spawnSync(process.execPath, ["--test", ".next/tenant-context.test.cjs"], { stdio: "inherit" });
process.exitCode = result.status ?? 1;
