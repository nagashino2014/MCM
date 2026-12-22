import { build } from "esbuild";
import { spawnSync } from "node:child_process";

// To-do 순수 모듈 단위 테스트(quick-parse·recurrence·position·board-color·completion)와 due-soon SQL 매개변수 시험 — test-menu-route.mjs 와 같은 방식(esbuild → node --test).
const entryPoints = [
  "tests/todo-quick-parse.test.ts",
  "tests/todo-recurrence.test.ts",
  "tests/todo-position.test.ts",
  "tests/todo-board-color.test.ts",
  "tests/todo-completion.test.ts",
  "tests/todo-due-soon.test.ts",
];

// due-soon 시험용 — DB 는 넘겨받은 SQL·매개변수만 기록하는 가짜로, 로그인 설정은 빈 껍데기로 바꾼다(외부 접속 없음).
const stubs = {
  name: "todo-stubs",
  setup(b) {
    b.onResolve({ filter: /^@\/lib\/db$/ }, () => ({ path: "db", namespace: "stub" }));
    b.onResolve({ filter: /^next\/headers$/ }, () => ({ path: "next-headers", namespace: "stub" }));
    b.onResolve({ filter: /^(\.\/config|@\/lib\/auth\/config)$/ }, (args) =>
      args.path.startsWith("@") || args.importer.replaceAll("\\", "/").includes("/lib/auth/") ? { path: "auth-config", namespace: "stub" } : undefined
    );
    b.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
      contents: {
        db: `const calls = (globalThis.__todoDbCalls ??= []);
          const db = { exec: async (sql, params = []) => { calls.push({ sql, params }); return []; }, run: async () => {} };
          export const getDb = async () => db;
          export const withDbWrite = async (fn) => fn(db);
          export const withDbRead = async (fn) => fn(db);
          export const rowsToObjects = () => [];
          export const invalidateDb = () => {};
          export const currentTenant = async () => ({ tenantId: "kesi", groupId: "kesi-group" });`,
        "next-headers": "export const headers = async () => new Headers(); export const cookies = async () => ({ get: () => undefined, getAll: () => [] });",
        "auth-config": "export const auth = async () => null;",
      }[args.path],
    }));
  },
};
await build({
  entryPoints,
  outdir: ".next/todo-tests",
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
  tsconfig: "tsconfig.json",
  outExtension: { ".js": ".cjs" },
  plugins: [stubs],
});
const files = entryPoints.map((p) => ".next/todo-tests/" + p.replace(/^tests\//, "").replace(/\.ts$/, ".cjs"));
const result = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" });
process.exitCode = result.status ?? 1;
