import assert from "node:assert/strict";
import { test } from "node:test";
import { listDueSoon } from "@/lib/todo/store";
import { authErrorToResponse, AuthError } from "@/lib/auth/guards";

// scripts/test-todo.mjs 가 @/lib/db 를 이 가짜로 바꿔 묶는다 — 실제 DB 없이 SQL 과 매개변수만 본다.
type Call = { sql: string; params: unknown[] };
const calls = ((globalThis as { __todoDbCalls?: Call[] }).__todoDbCalls ??= []);

test("due-soon SQL 은 넘긴 매개변수를 빠짐없이 쓴다 — 안 쓰는 번호가 있으면 PostgreSQL 이 42P18 로 항상 실패", async () => {
  calls.length = 0;
  assert.deepEqual(await listDueSoon("u-1", 24), []);
  assert.equal(calls.length, 1);
  const { sql, params } = calls[0];
  const used = [...new Set([...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
  assert.deepEqual(used, params.map((_, i) => i + 1));
  assert.equal(params[0], "u-1");
  assert.match(String(params[1]), /^\d{4}-\d{2}-\d{2}$/);
});

test("authErrorToResponse 는 예상 못 한 500 만 서버 로그에 남기고 pg detail 은 뺀다", async () => {
  const logged: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
  try {
    assert.equal(authErrorToResponse(new AuthError("권한이 없습니다.", 403)).status, 403);
    assert.equal(authErrorToResponse(Object.assign(new Error("입력 오류"), { status: 400 })).status, 400);
    assert.equal(logged.length, 0);
    const err = Object.assign(new Error("could not determine data type of parameter $2"), { code: "42P18", detail: "비밀값" });
    assert.equal(authErrorToResponse(err).status, 500);
  } finally {
    console.error = original;
  }
  assert.equal(logged.length, 1);
  assert.match(logged[0], /^\[api\] 500 code=42P18 Error: could not determine data type of parameter \$2 \| at /);
  assert.ok(!logged[0].includes("비밀값") && !logged[0].includes("\n"));
});
