import { build } from "esbuild";
import { spawnSync } from "node:child_process";

await build({
  entryPoints: ["tests/invoice-cancel.test.ts"],
  outfile: ".next/invoice-cancel.test.cjs",
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
  tsconfig: "tsconfig.json",
});
const result = spawnSync(process.execPath, ["--test", "--test-force-exit", ".next/invoice-cancel.test.cjs"], {
  stdio: "inherit",
  // 실제 바로빌·AWS 로 나가지 않게 자격증명을 가짜로 고정한다(시험 안에서 fetch 도 모의 서버로 바꾼다).
  env: {
    ...process.env,
    AWS_PROFILE: "", AWS_ACCESS_KEY_ID: "test", AWS_SECRET_ACCESS_KEY: "test", AWS_SESSION_TOKEN: "",
    BAROBILL_ENV: "test", BAROBILL_CERTKEY: "TEST", BAROBILL_CORPNUM: "0000000000", BAROBILL_ID: "test",
  },
});
process.exitCode = result.status ?? 1;
