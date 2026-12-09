import { build } from "esbuild";
import { spawnSync } from "node:child_process";

// 계약서 스캔 수신함·자동 입력 시험(397, 2026-12-09) — test-mail-sender-rules.mjs 와 같은 방식(esbuild → node --test).
// 수신·저장 통합 시험은 CONTRACT_SCAN_TEST_DATABASE_URL(로컬 일회용 PG, 스테이징 스키마 + 397)이 있을 때만 돈다.
const root = process.cwd(); // frontend
const atAlias = {
  name: "at-alias",
  setup(b) {
    b.onResolve({ filter: /^@\// }, (args) => b.resolve("./" + args.path.slice(2), { kind: args.kind, resolveDir: root }));
  },
};

const entryPoints = ["tests/contract-scan.test.ts", "tests/contract-scan-inbox.test.ts"];
await build({
  entryPoints,
  outdir: ".next/contract-scan-tests",
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
  plugins: [atAlias],
  outExtension: { ".js": ".cjs" },
});
const files = entryPoints.map((p) => ".next/contract-scan-tests/" + p.replace(/^tests\//, "").replace(/\.ts$/, ".cjs"));
const result = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" });
process.exitCode = result.status ?? 1;
