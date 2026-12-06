import { build } from "esbuild";
import { spawnSync } from "node:child_process";

// 멀티 테넌트 MT-4 격리 시험(RLS) — 2026-12-05
// DB 시험은 TENANT_TEST_DATABASE_URL(로컬 일회용 PG, 스테이징 스키마 + 383~391(+392))이 있을 때만 돈다.
await build({
  entryPoints: ["tests/tenant-isolation.test.ts"],
  outfile: ".next/tenant-isolation.test.cjs",
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
  tsconfig: "tsconfig.json",
});
const result = spawnSync(process.execPath, ["--test", ".next/tenant-isolation.test.cjs"], { stdio: "inherit" });
process.exitCode = result.status ?? 1;
