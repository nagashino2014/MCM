import { build } from "esbuild";
import { spawnSync } from "node:child_process";

// 같은 이름 업체 확인·이어서 등록·병합 시 간이 등록 기록 이전 시험 — 2026-12-09
// DB 시험은 FACILITY_SAME_NAME_TEST_DATABASE_URL(로컬 일회용 PG, 스테이징 스키마)이 있을 때만 돈다.
await build({
  entryPoints: ["tests/facility-same-name.test.ts"],
  outfile: ".next/facility-same-name.test.cjs",
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
  tsconfig: "tsconfig.json",
});
const result = spawnSync(process.execPath, ["--test", ".next/facility-same-name.test.cjs"], { stdio: "inherit" });
process.exitCode = result.status ?? 1;
