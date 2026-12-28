import { build } from "esbuild";
import { spawnSync } from "node:child_process";

// 휴가 종류별 예외 결재선(401) 시험. APPROVAL_LINE_TEST_DATABASE_URL 이 있을 때만 돈다.
// (스테이징 스키마 + 401 을 올린 로컬 일회용 Postgres 에 앱 역할로 접속한다 — RLS 까지 실제로 걸린다. 로컬 주소가 아니면 시험이 거부한다.)
// 라우트를 그대로 부르고, 로그인 세션만 시험용 사용자로 바꾼다.
const dbUrl = process.env.APPROVAL_LINE_TEST_DATABASE_URL ?? "";

const stubs = {
  name: "test-session",
  setup(b) {
    b.onResolve({ filter: /^next\/headers$/ }, () => ({ path: "next-headers", namespace: "stub" }));
    b.onResolve({ filter: /^(\.\/config|@\/lib\/auth\/config)$/ }, (args) =>
      args.path.startsWith("@") || args.importer.replaceAll("\\", "/").includes("/lib/auth/") ? { path: "auth-config", namespace: "stub" } : undefined
    );
    b.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
      contents:
        args.path === "next-headers"
          ? "export const headers = async () => new Headers(); export const cookies = async () => ({ get: () => undefined, getAll: () => [] });"
          : "export const auth = async () => (globalThis.__testUserId ? { user: { id: globalThis.__testUserId, email: 'test@example.invalid', role: 'member', status: 'active', tenantId: 'kesi' } } : null);",
    }));
  },
};

await build({
  entryPoints: ["tests/approval-leave-line.test.ts"],
  outfile: ".next/approval-leave-line.test.cjs",
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
  tsconfig: "tsconfig.json",
  plugins: [stubs],
});

// 시험이 외부로 나가지 않게 AWS 자격증명과 기존 DB 설정을 끊는다.
const env = { ...process.env };
for (const key of Object.keys(env)) if (/^(AWS_|PG|DATABASE_URL)/.test(key)) delete env[key];
Object.assign(env, {
  AWS_PROFILE: "none",
  AWS_CONFIG_FILE: "none",
  AWS_SHARED_CREDENTIALS_FILE: "none",
  AWS_EC2_METADATA_DISABLED: "true",
  DATABASE_URL: dbUrl,
  PGSSL: "disable",
});
const result = spawnSync(process.execPath, ["--test", "--test-force-exit", ".next/approval-leave-line.test.cjs"], { stdio: "inherit", env });
process.exitCode = result.status ?? 1;
