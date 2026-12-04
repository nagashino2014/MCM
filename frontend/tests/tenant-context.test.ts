import { test } from "node:test";
import assert from "node:assert/strict";

// 멀티 테넌트 MT-2 — 회사 문맥·토큰의 회사·DB 세션 변수 시험(2026-12-04).
// DB 시험은 TENANT_TEST_DATABASE_URL(로컬 일회용 PG, 스테이징 스키마 + 383 적용)이 있을 때만 돈다.
// ⚠ AWS 자격증명을 끊은 셸에서 실행한다(메모리 "로컬 시험 AWS 자격증명").

process.env.AUTH_SECRET = "tenant-test-secret-0123456789abcdef0123456789";

import { DEFAULT_TENANT_ID, explicitTenantId, isValidTenantId, runWithTenant } from "../lib/tenant/context";
import { tenantFromRequestHeaders } from "../lib/tenant/request-tenant";
import { signAccessToken, signRefreshToken, verifyAccessToken, verifyRefreshToken } from "../lib/auth/mobile-token";
import { perTenantTick } from "../lib/tenant/route-scope";
import { SignJWT } from "jose";
import { encode } from "next-auth/jwt";

const claims = { userId: "u1", email: "e1", name: "n1", role: "member" as const, status: "active" as const, mustChangePassword: false };

test("회사 식별자 규칙과 runWithTenant 중첩", async () => {
  assert.equal(isValidTenantId("kesi"), true);
  assert.equal(isValidTenantId("ecocnm"), true);
  assert.equal(isValidTenantId("Kesi"), false);
  assert.equal(isValidTenantId("k"), false);
  assert.equal(isValidTenantId("kesi'; drop"), false);
  assert.throws(() => runWithTenant("BAD", () => 1));
  assert.equal(explicitTenantId(), null);
  await runWithTenant("ecocnm", async () => {
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(explicitTenantId(), "ecocnm");
    await runWithTenant("kesi", async () => assert.equal(explicitTenantId(), "kesi"));
    assert.equal(explicitTenantId(), "ecocnm");
  });
  assert.equal(explicitTenantId(), null);
});

test("모바일 토큰: tid 클레임, 옛 토큰은 기존 회사", async () => {
  const access = await signAccessToken({ ...claims, tenantId: "ecocnm" });
  assert.equal((await verifyAccessToken(access))?.tenantId, "ecocnm");
  const refresh = await signRefreshToken("u1", "ecocnm");
  assert.deepEqual(await verifyRefreshToken(refresh), { userId: "u1", tenantId: "ecocnm" });

  const key = new TextEncoder().encode(process.env.AUTH_SECRET);
  const legacyAccess = await new SignJWT({ email: "e1", name: "n1", role: "member", status: "active", mustChangePassword: false, typ: "access" })
    .setProtectedHeader({ alg: "HS256" }).setSubject("u1").setIssuedAt().setExpirationTime("5m").sign(key);
  assert.equal((await verifyAccessToken(legacyAccess))?.tenantId, DEFAULT_TENANT_ID);
  const legacyRefresh = await new SignJWT({ typ: "refresh" })
    .setProtectedHeader({ alg: "HS256" }).setSubject("u1").setIssuedAt().setExpirationTime("5m").sign(key);
  assert.equal((await verifyRefreshToken(legacyRefresh))?.tenantId, DEFAULT_TENANT_ID);

  // 요청 헤더 판정 — Bearer 우선, 무효 토큰은 null
  assert.equal(await tenantFromRequestHeaders(new Headers({ authorization: "Bearer " + access })), "ecocnm");
  assert.equal(await tenantFromRequestHeaders(new Headers({ authorization: "Bearer " + legacyAccess })), DEFAULT_TENANT_ID);
  assert.equal(await tenantFromRequestHeaders(new Headers({ authorization: "Bearer not-a-token" })), null);
});

test("웹 세션 쿠키: tenantId, 옛 토큰은 기존 회사, 보안 쿠키 이름·변조", async () => {
  const secret = process.env.AUTH_SECRET!;
  for (const name of ["authjs.session-token", "__Secure-authjs.session-token"]) {
    const withTenant = await encode({ token: { userId: "u1", tenantId: "ecocnm" }, secret, salt: name });
    assert.equal(await tenantFromRequestHeaders(new Headers({ cookie: `theme=dark; ${name}=${withTenant}` })), "ecocnm", name);
    const legacy = await encode({ token: { userId: "u1" }, secret, salt: name });
    assert.equal(await tenantFromRequestHeaders(new Headers({ cookie: `${name}=${legacy}` })), DEFAULT_TENANT_ID, name);
    assert.equal(await tenantFromRequestHeaders(new Headers({ cookie: `${name}=${withTenant.slice(0, -4)}AAAA` })), null, name);
  }
  // 다른 비밀값으로 만든 토큰은 무효
  const foreign = await encode({ token: { userId: "u1", tenantId: "ecocnm" }, secret: "other-secret-0123456789abcdef0123456789", salt: "authjs.session-token" });
  assert.equal(await tenantFromRequestHeaders(new Headers({ cookie: `authjs.session-token=${foreign}` })), null);
  assert.equal(await tenantFromRequestHeaders(new Headers({ cookie: "theme=dark" })), null);
});

test("내부 틱: 비밀 헤더가 틀리면 회사 목록(DB) 조회 전에 403", async () => {
  let called = 0;
  const POST = perTenantTick("t", async () => { called += 1; return new Response("{}"); });
  const res = await POST(new Request("http://x/api/internal/t", { method: "POST", headers: { "x-cron-key": "wrong" } }));
  assert.equal(res.status, 403);
  assert.equal(called, 0);
});

const url = process.env.TENANT_TEST_DATABASE_URL;

test("일회용 PostgreSQL: 연결마다 회사 세션 변수", { skip: !url && "TENANT_TEST_DATABASE_URL 없음" }, async () => {
  Object.assign(process.env, { DATABASE_URL: url, PGSSL: "disable", PG_POOL_MAX: "2" });
  const { getDb, withDbRead, withDbWrite, currentTenant } = await import("../lib/db");
  const setting = async () => {
    const db = await getDb();
    const r = await db.exec("SELECT current_setting('app.tenant_id', true) AS t, current_setting('app.group_id', true) AS g, pg_backend_pid() AS pid");
    return { t: r[0].values[0][0], g: r[0].values[0][1], pid: r[0].values[0][2] };
  };

  // 문맥 없음(요청 밖) → 경고 + 기존 회사
  const warns: string[] = [];
  const origWarn = console.warn;
  console.warn = (m: unknown) => { warns.push(String(m)); };
  try {
    assert.deepEqual((await setting()).t, "kesi");
  } finally {
    console.warn = origWarn;
  }
  assert.ok(warns.some((w) => w.includes("회사 문맥 없음(no-request)")), warns.join("\n"));

  await runWithTenant("ecocnm", async () => {
    const s = await setting();
    assert.equal(s.t, "ecocnm");
    assert.equal(s.g, "kesi-group");
    assert.deepEqual(await currentTenant(), { tenantId: "ecocnm", groupId: "kesi-group" });
  });

  // 같은 연결을 번갈아 써도 매번 맞는 회사(풀 2개에 40건 동시)
  const results = await Promise.all(
    Array.from({ length: 40 }, (_, i) => runWithTenant(i % 2 ? "ecocnm" : "kesi", async () => ({ want: i % 2 ? "ecocnm" : "kesi", got: (await setting()).t }))),
  );
  for (const r of results) assert.equal(r.got, r.want);

  // 트랜잭션: 안에서 회사 값, 롤백 뒤에도 다음 대여가 맞는 값
  await runWithTenant("ecocnm", async () => {
    await assert.rejects(withDbWrite(async (db) => {
      const r = await db.exec("SELECT current_setting('app.tenant_id', true)");
      assert.equal(r[0].values[0][0], "ecocnm");
      throw new Error("rollback-probe");
    }), /rollback-probe/);
    const read = await withDbRead(async (db) => (await db.exec("SELECT current_setting('app.tenant_id', true)"))[0].values[0][0]);
    assert.equal(read, "ecocnm");
  });
  await runWithTenant("kesi", async () => {
    for (let i = 0; i < 4; i += 1) assert.equal((await setting()).t, "kesi");
    const w = await withDbWrite(async (db) => (await db.exec("SELECT current_setting('app.tenant_id', true)"))[0].values[0][0]);
    assert.equal(w, "kesi");
  });

  // 등록되지 않은 회사는 연결을 내주지 않는다
  await assert.rejects(runWithTenant("nope-co", () => getDb()), /등록되지 않은 회사/);

  // SQL 오류가 난 연결은 폐기되고 다음 대여도 정상
  await runWithTenant("ecocnm", async () => {
    await assert.rejects((await getDb()).exec("SELECT * FROM no_such_table_mt2"));
    assert.equal((await setting()).t, "ecocnm");
  });
});
