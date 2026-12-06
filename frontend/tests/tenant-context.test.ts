import { test } from "node:test";
import assert from "node:assert/strict";

// 멀티 테넌트 MT-2 — 회사 문맥·토큰의 회사·DB 세션 변수 시험(2026-12-04).
// DB 시험은 TENANT_TEST_DATABASE_URL(로컬 일회용 PG, 스테이징 스키마 + 383 적용)이 있을 때만 돈다.
// ⚠ AWS 자격증명을 끊은 셸에서 실행한다(메모리 "로컬 시험 AWS 자격증명").

process.env.AUTH_SECRET = "tenant-test-secret-0123456789abcdef0123456789";

import { DEFAULT_TENANT_ID, explicitTenantId, isValidTenantId, runWithTenant } from "../lib/tenant/context";
import { tenantFromRequestHeaders } from "../lib/tenant/request-tenant";
import { signAccessToken, signRefreshToken, verifyAccessToken, verifyRefreshToken } from "../lib/auth/mobile-token";
import { perTenantTick, tenantTickMark } from "../lib/tenant/route-scope";
import { IntegrationNotConfiguredError, integrationAvailable } from "../lib/tenant/integrations";
import { soapCall } from "../lib/barobill/client";
import { sendAlimtalk } from "../lib/notify/kakao-solapi";
import {
  TENANT_FEATURES, TENANT_FEATURE_KEYS, featureOffMarks, featureOfPath, featureOfPermission, featureOfTick, featuresOffOf, isPathFeatureOff,
} from "../config/tenant-features";
import { checkPermission, resolveDeptScope, type UserAccess } from "../lib/auth/rbac";
import { attachTenantStorageKey, physicalStorageKey } from "../lib/storage/tenant-key";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { corpNameForms, KESI_BRAND } from "../lib/company/brand-shared";
import { BrandAssetMissingError, readBrandAsset } from "../lib/company/brand-assets";
import { COMPANY_ADDRESS, COMPANY_CEO, COMPANY_KO } from "../lib/letter/types";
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

test("기능 스위치 목록: 경로·권한키·틱 대응", () => {
  assert.equal(new Set(TENANT_FEATURE_KEYS).size, TENANT_FEATURES.length);
  for (const k of TENANT_FEATURE_KEYS) assert.match(k, /^[a-z][a-z0-9-]{1,31}$/); // 384 CHECK 와 같은 규칙
  assert.equal(featureOfPath("/sales/intel"), "intel");
  assert.equal(featureOfPath("/sales/intel/briefings?x=1"), "intel");
  assert.equal(featureOfPath("/sales/intelligence"), null); // 접두가 같아도 다른 경로
  assert.equal(featureOfPath("/api/finance/journal"), "finance");
  assert.equal(featureOfPath("/staffing"), "bonus"); // "$" = 그 경로만
  assert.equal(featureOfPath("/staffing/records"), null); // 수행인력 실적은 성과급이 아니다
  assert.equal(featureOfPath("/staffing/evaluations/2026"), "bonus");
  assert.equal(featureOfPath("/contracts"), null);
  assert.equal(featureOfPermission("finance.journal.view"), "finance");
  assert.equal(featureOfPermission("taxinvoice.issue"), "finance");
  assert.equal(featureOfPermission("contract.view"), null);
  assert.equal(featureOfTick("bid-notify-tick"), "bid");
  assert.equal(featureOfTick("mail-tick"), null);
  // 경로가 두 기능에 겹치지 않는다
  for (const f of TENANT_FEATURES) for (const r of f.routes) assert.equal(featureOfPath(r.replace(/\$$/, "")), f.key, r);

  const perms = ["contract.view", ...featureOffMarks(["finance", "bid"])];
  assert.deepEqual(featuresOffOf(perms), ["finance", "bid"]);
  assert.equal(isPathFeatureOff("/finance/vat", perms), true);
  assert.equal(isPathFeatureOff("/sales/bids", perms), true);
  assert.equal(isPathFeatureOff("/sales/intel", perms), false);
  assert.equal(isPathFeatureOff("/finance/vat", ["contract.view"]), false);
  assert.equal(isPathFeatureOff("/finance/vat", undefined), false);
});

test("기능 스위치: 끈 기능의 권한키는 grant 가 있어도 거부", () => {
  const access = {
    userId: "u1", role: "member", deptId: null, postDeptIds: [],
    grants: [
      { permissionKey: "finance.journal.view", scopeKind: "all", scopeDeptId: null, effect: "allow" },
      { permissionKey: "contract.view", scopeKind: "all", scopeDeptId: null, effect: "allow" },
    ],
    featuresOff: ["finance"],
  } as unknown as UserAccess;
  assert.equal(checkPermission(access, "finance.journal.view"), false);
  assert.equal(checkPermission(access, "contract.view"), true);
  assert.deepEqual(resolveDeptScope(access, "finance.journal.view"), { kind: "none" });
  assert.deepEqual(resolveDeptScope(access, "contract.view"), { kind: "all" });
  assert.equal(checkPermission({ ...access, featuresOff: [] }, "finance.journal.view"), true);
});

test("S3 물리 키: KESI 그대로, 다른 회사는 tenants/·그룹 공유 파일은 그룹 기준", async () => {
  const kesi = { tenantId: "kesi", groupId: "kesi-group" };
  const eco = { tenantId: "ecocnm", groupId: "kesi-group" };
  const other = { tenantId: "acme", groupId: "acme-group" };
  assert.equal(physicalStorageKey("contracts/documents/2026/a.pdf", kesi), "contracts/documents/2026/a.pdf");
  assert.equal(physicalStorageKey("contracts/documents/2026/a.pdf", eco), "tenants/ecocnm/contracts/documents/2026/a.pdf");
  // 그룹 공유(사업장 로고·사업자등록증·명함) — 같은 그룹이면 KESI 와 같은 객체
  assert.equal(physicalStorageKey("uploads/logos/x.png", eco), "uploads/logos/x.png");
  assert.equal(physicalStorageKey("facilities/business-certificates/f1/a.pdf", eco), "facilities/business-certificates/f1/a.pdf");
  assert.equal(physicalStorageKey("business-cards/f1/c.jpg", other), "groups/acme-group/business-cards/f1/c.jpg");
  assert.equal(physicalStorageKey("chat/1/a.png", other), "tenants/acme/chat/1/a.png");
  // 다른 회사 객체를 논리 키로 가리킬 수 없다
  assert.throws(() => physicalStorageKey("tenants/ecocnm/chat/1/a.png", kesi), /저장소 키/);
  assert.throws(() => physicalStorageKey("/groups/acme-group/x", eco), /저장소 키/);

  // 미들웨어: 명령 실행·미리서명 모두 같은 물리 키(네트워크 없음 — 전송 직전에 가로챈다)
  const client = new S3Client({ region: "ap-northeast-2", credentials: { accessKeyId: "AKIDTEST", secretAccessKey: "test" } });
  let who = eco;
  attachTenantStorageKey(client, async () => who, () => "b");
  const seen: string[] = [];
  client.middlewareStack.add((_next, ctx) => async (args) => {
    seen.push(String((args.input as { Key?: string }).Key) + "@" + ctx.commandName);
    return { output: { $metadata: {} }, response: {} } as never;
  }, { step: "build", name: "testCapture" });
  const put = new PutObjectCommand({ Bucket: "b", Key: "chat/1/a.png", Body: "x" });
  await client.send(put);
  assert.equal((put.input as { Key: string }).Key, "chat/1/a.png"); // 호출부 명령 객체는 그대로
  who = kesi;
  await client.send(new GetObjectCommand({ Bucket: "b", Key: "chat/1/a.png" }));
  who = eco;
  await client.send(new GetObjectCommand({ Bucket: "mail-inbound", Key: "inbound/abc" })); // 데이터 버킷이 아니면 그대로
  assert.deepEqual(seen, ["tenants/ecocnm/chat/1/a.png@PutObjectCommand", "chat/1/a.png@GetObjectCommand", "inbound/abc@GetObjectCommand"]);
  client.middlewareStack.remove("testCapture");
  who = eco;
  const signed = await getSignedUrl(client, new GetObjectCommand({ Bucket: "b", Key: "mail/x.eml" }), { expiresIn: 60 });
  assert.match(new URL(signed).pathname, /\/tenants\/ecocnm\/mail\/x\.eml$/);
});

test("회사 표기: KESI 는 기존 상수 그대로, 법인명 표기 변형", () => {
  assert.equal(KESI_BRAND.nameKo, COMPANY_KO);
  assert.equal(KESI_BRAND.ceo, COMPANY_CEO);
  assert.equal(KESI_BRAND.address, COMPANY_ADDRESS);
  // 견적서·계약서가 쓰던 주소 변형과 같은 문자열
  assert.equal(KESI_BRAND.addressQuoteHead, "서울특별시 금천구 가산디지털1로 100, 12층, 에이스골드타워 12층");
  assert.equal(KESI_BRAND.addressQuote, "서울특별시 금천구 가산디지털1로 100, 12층, 에이스골드타워");
  assert.equal(KESI_BRAND.nameShort, "㈜한국환경안전연구원");
  assert.equal(KESI_BRAND.nameParen, "(주)한국환경안전연구원");
  assert.deepEqual(corpNameForms("(주)에코씨앤엠"), { nameKo: "주식회사 에코씨앤엠", nameShort: "㈜에코씨앤엠", nameParen: "(주)에코씨앤엠" });
  assert.deepEqual(corpNameForms("에코씨앤엠 주식회사"), { nameKo: "주식회사 에코씨앤엠", nameShort: "㈜에코씨앤엠", nameParen: "(주)에코씨앤엠" });
  assert.deepEqual(corpNameForms("개인상회"), { nameKo: "개인상회", nameShort: "개인상회", nameParen: "개인상회" });
});

test("문서 양식·직인: KESI 는 public 파일, 다른 회사는 KESI 파일로 대신하지 않는다", async () => {
  const saved = process.env.MCM_STORAGE_BUCKET;
  delete process.env.MCM_STORAGE_BUCKET; // 저장소 없음 = 그 회사 파일 없음
  try {
    const kesiStamp = await runWithTenant("kesi", () => readBrandAsset("letter/stamp.png"));
    assert.ok(kesiStamp.length > 100);
    await assert.rejects(runWithTenant("ecocnm", () => readBrandAsset("letter/stamp.png")), BrandAssetMissingError);
    await assert.rejects(runWithTenant("ecocnm", () => readBrandAsset("hwpx/letter.hwpx")), /문서 양식 파일이 아직 등록되지 않았습니다/);
    assert.equal(await runWithTenant("ecocnm", () => readBrandAsset("letter/logo.png", { optional: true })), null);
  } finally {
    if (saved !== undefined) process.env.MCM_STORAGE_BUCKET = saved;
  }
});

test("회사 명의 연동: KESI 만 바로빌·알림톡, 다른 회사는 호출 전에 막힘", async () => {
  assert.equal(await runWithTenant("kesi", () => integrationAvailable("barobill")), true);
  assert.equal(await runWithTenant("ecocnm", () => integrationAvailable("barobill")), false);
  // 네트워크 전에 막힌다(자격증명이 있어도 KESI 명의로 나가지 않게)
  Object.assign(process.env, { BAROBILL_CERTKEY: "x", BAROBILL_CORPNUM: "5578600306", BAROBILL_ID: "x" });
  await assert.rejects(runWithTenant("ecocnm", () => soapCall("TI", "GetErrString", {})), IntegrationNotConfiguredError);
  Object.assign(process.env, { SOLAPI_API_KEY: "k", SOLAPI_API_SECRET: "s", SOLAPI_KAKAO_PF_ID: "p", SOLAPI_KAKAO_TEMPLATE_ID: "t" });
  const r = await runWithTenant("ecocnm", () => sendAlimtalk({ to: ["01012345678"], text: "x" }));
  assert.deepEqual(r, { ok: false, skipped: "이 회사의 알림톡 연동 미설정" });
  for (const k of ["BAROBILL_CERTKEY", "BAROBILL_CORPNUM", "BAROBILL_ID", "SOLAPI_API_KEY", "SOLAPI_API_SECRET", "SOLAPI_KAKAO_PF_ID", "SOLAPI_KAKAO_TEMPLATE_ID"]) delete process.env[k];
});

test("틱 처리 표시는 회사별", () => {
  const mark = tenantTickMark("test-tick");
  runWithTenant("kesi", () => mark.set("2026-12-04T10"));
  assert.equal(runWithTenant("kesi", () => mark.get()), "2026-12-04T10");
  assert.equal(runWithTenant("ecocnm", () => mark.get()), undefined); // KESI 가 처리했어도 다른 회사는 아직
  runWithTenant("kesi", () => mark.set(undefined));
  assert.equal(runWithTenant("kesi", () => mark.get()), undefined);
});

const url = process.env.TENANT_TEST_DATABASE_URL;

test("로그인 회사(MT-5): 목록 회사만, 값 없으면 기존 회사, 모르는 회사·형식 오류는 거부", async () => {
  const { resolveLoginTenant } = await import("../lib/tenant/login-tenants");
  const both = [{ tenantId: "kesi", name: "한국환경안전연구원" }, { tenantId: "ecocnm", name: "에코씨앤엠" }];
  assert.equal(await resolveLoginTenant(undefined, both), "kesi", "옛 앱·옛 화면 = 기존 회사");
  assert.equal(await resolveLoginTenant("", both), "kesi");
  assert.equal(await resolveLoginTenant(" ecocnm ", both), "ecocnm");
  assert.equal(await resolveLoginTenant("rh-none", both), null, "목록에 없는 회사");
  assert.equal(await resolveLoginTenant("Bad ID", both), null, "형식 오류");
  assert.equal(await resolveLoginTenant(42, both), null);
  assert.equal(await resolveLoginTenant("ecocnm", [both[0]]), null, "개설 전(목록 밖) 회사로는 로그인하지 않는다");
  assert.equal(await resolveLoginTenant(undefined, [both[1]]), null, "기존 회사가 목록에 없으면 값 없는 요청도 거부");
  // 숨김 회사(MT-5 2차) — 지정하면 로그인, 값 없는 요청의 기본 회사는 되지 않는다
  const hidden = [both[0], { ...both[1], hidden: true }];
  assert.equal(await resolveLoginTenant("ecocnm", hidden), "ecocnm", "지정 링크(?tenant=)의 숨김 회사");
  assert.equal(await resolveLoginTenant(undefined, hidden), "kesi");
  assert.equal(await resolveLoginTenant(undefined, [{ ...both[0], hidden: true }]), null, "숨김 기존 회사는 값 없는 요청의 기본이 아니다");
});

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

test("일회용 PostgreSQL: 기능 스위치(384) 시드·끈 회사의 내부 틱 건너뛰기", { skip: !url && "TENANT_TEST_DATABASE_URL 없음" }, async () => {
  Object.assign(process.env, { DATABASE_URL: url, PGSSL: "disable", PG_POOL_MAX: "2" });
  const { getDb } = await import("../lib/db");
  const { disabledFeaturesFor, isFeatureEnabledFor } = await import("../lib/tenant/features");
  assert.deepEqual(await disabledFeaturesFor("kesi"), []);
  assert.deepEqual(await disabledFeaturesFor("ecocnm"), [...TENANT_FEATURE_KEYS]);
  assert.equal(await isFeatureEnabledFor("ecocnm", "bid"), false);

  // 에코씨앤엠을 잠시 active 로 — 두 회사 활성일 때 공공입찰 틱은 KESI 만, 메일 틱(기능 없음)은 두 회사 모두
  const db = await runWithTenant("kesi", () => getDb());
  await db.exec("UPDATE tenants SET status = 'active' WHERE tenant_id = 'ecocnm'");
  try {
    const ran: string[] = [];
    const handler = async () => {
      ran.push(String(explicitTenantId()));
      return Response.json({ ok: true });
    };
    const headers = { "x-cron-key": process.env.AUTH_SECRET! };
    const bid = await perTenantTick("bid-notify-tick", handler)(new Request("http://x/api/internal/bid-notify-tick", { method: "POST", headers }));
    assert.deepEqual(ran, ["kesi"]);
    assert.deepEqual(await bid.json(), { ok: true }); // 남은 회사가 하나면 응답 그대로
    ran.length = 0;
    const mail = await perTenantTick("mail-tick", handler)(new Request("http://x/api/internal/mail-tick", { method: "POST", headers }));
    assert.deepEqual(ran, ["kesi", "ecocnm"]);
    assert.deepEqual(Object.keys((await mail.json()).tenants), ["kesi", "ecocnm"]);
  } finally {
    await db.exec("UPDATE tenants SET status = 'provisioning' WHERE tenant_id = 'ecocnm'");
  }
});

test("일회용 PostgreSQL: 회사 표기·회사 프로필은 그 회사 행만", { skip: !url && "TENANT_TEST_DATABASE_URL 없음" }, async () => {
  Object.assign(process.env, { DATABASE_URL: url, PGSSL: "disable", PG_POOL_MAX: "2" });
  const { getCompanyBrandFor } = await import("../lib/company/brand");
  const { getCompanyProfile, saveCompanyProfile } = await import("../lib/company/profile");
  assert.equal(await getCompanyBrandFor("kesi"), KESI_BRAND);
  const eco = await runWithTenant("ecocnm", () => getCompanyBrandFor("ecocnm"));
  assert.equal(eco.nameKo, "주식회사 에코씨앤엠"); // tenants.legal_name(383) 에서
  assert.equal(eco.bizNo, "167-86-02886");
  assert.equal(eco.ceo, ""); // 프로필이 없으면 빈 칸 — KESI 대표자로 대신하지 않는다
  assert.equal(eco.address, "");
  // 'default' 프로필 행은 회사마다(393·394, MT-5 2차) — 다른 회사 저장은 자기 행에만, KESI 행은 그대로
  const { getDb, rowsToObjects } = await import("../lib/db");
  const db = await getDb();
  const kesiBefore = await runWithTenant("kesi", () => getCompanyProfile());
  const keyed = Boolean(
    (await db.exec(
      `SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
        WHERE i.indrelid = 'company_profile'::regclass AND i.indisprimary AND a.attname = 'tenant_id'`
    ))[0]?.values.length
  );
  const ecoBefore = await runWithTenant("ecocnm", () => getCompanyProfile());
  const ecoRowBefore = rowsToObjects(await db.exec(`SELECT company_name, updated_at FROM company_profile WHERE tenant_id = 'ecocnm'`))[0];
  try {
    if (!keyed) {
      // 394 전: 키에 회사가 없어 새 회사 저장은 실패한다 — KESI 행을 덮지 않는다
      await runWithTenant("ecocnm", async () => {
        await assert.rejects(saveCompanyProfile({ ...ecoBefore, companyName: "시험 에코" }, null));
      });
    } else {
      await runWithTenant("ecocnm", () => saveCompanyProfile({ ...ecoBefore, companyName: "시험 에코" }, null));
      assert.equal((await runWithTenant("ecocnm", () => getCompanyProfile())).companyName, "시험 에코", "새 회사는 자기 행에 저장");
    }
    assert.deepEqual(await runWithTenant("kesi", () => getCompanyProfile()), kesiBefore, "KESI 프로필은 그대로");
  } finally {
    if (keyed && !ecoRowBefore) await db.run(`DELETE FROM company_profile WHERE tenant_id = 'ecocnm'`);
    else if (keyed) {
      await db.run(`UPDATE company_profile SET company_name = $1, updated_at = $2 WHERE tenant_id = 'ecocnm'`, [
        ecoRowBefore.company_name,
        ecoRowBefore.updated_at,
      ]);
    }
  }
});

test("일회용 PostgreSQL: 회사 데이터 캐시는 회사별(계약 분류·AI 설정)", { skip: !url && "TENANT_TEST_DATABASE_URL 없음" }, async () => {
  Object.assign(process.env, { DATABASE_URL: url, PGSSL: "disable", PG_POOL_MAX: "2" });
  const { loadContractServiceTypesWithSource, invalidateContractServiceCache } = await import("../lib/contracts/service-categories-server");
  const { loadAiSettings, invalidateAiSettingsCache } = await import("../lib/ai/settings");
  invalidateContractServiceCache();
  invalidateAiSettingsCache();
  const kesi = await runWithTenant("kesi", () => loadContractServiceTypesWithSource());
  assert.ok(kesi.list.length > 0);
  // 같은 프로세스에서 다른 회사가 KESI 캐시를 받지 않는다(조회는 회사 문맥으로 다시)
  const { getDb } = await import("../lib/db");
  const db = await getDb();
  const seen: string[] = [];
  const spy = { exec: async (sql: string, p?: unknown[]) => (seen.push(sql), db.exec(sql, p)) } as unknown as typeof db;
  await runWithTenant("ecocnm", () => loadContractServiceTypesWithSource(spy));
  assert.ok(seen.length > 0, "다른 회사는 KESI 캐시를 쓰지 않고 다시 조회");
  seen.length = 0;
  await runWithTenant("kesi", () => loadContractServiceTypesWithSource(spy));
  assert.equal(seen.length, 0, "KESI 는 자기 캐시를 쓴다");
  // AI 설정도 회사마다 따로 읽는다
  const a = await runWithTenant("kesi", () => loadAiSettings());
  const b = await runWithTenant("ecocnm", () => loadAiSettings());
  assert.ok(a && b);
});

test("계약 분류 속성(388) — 견적번호 종류·할 일 유형은 대분류 행, 없으면 기본 귀속 분류", async () => {
  const { DEFAULT_CONTRACT_SERVICE_TYPES, resolveQuoteNoLabel, serviceTypeAttribute } = await import("../lib/contracts/service-categories");
  const { parseQuoteNo } = await import("../lib/quote/types");
  // KESI 기본 5종 = 예전 코드 상수와 같은 값
  const kesi = DEFAULT_CONTRACT_SERVICE_TYPES;
  assert.deepEqual(
    ["통합허가", "장외&화관법", "HAPs", "ESG탄소중립", "기타"].map((t) => resolveQuoteNoLabel(kesi, t)),
    ["통합허가", "화관법", "HAPs", "ESG", "기타"]
  );
  assert.equal(resolveQuoteNoLabel(kesi, "새 대분류"), "기타", "매핑 없는 이름은 기본 귀속(기타)");
  assert.equal(serviceTypeAttribute(kesi, "HAPs", "todoWorkType"), "haps");
  assert.equal(serviceTypeAttribute(kesi, "", "todoWorkType"), "etc");
  // 다른 회사 — 자기 분류만, KESI 이름은 기본 귀속으로
  const eco = [{ id: "tech-diagnosis", label: "기술진단", sortOrder: 10, active: true, lockReason: null, quoteNoLabel: "기술진단", todoWorkType: null, isFallback: true, subtypes: [] }];
  assert.equal(resolveQuoteNoLabel(eco, "기술진단"), "기술진단");
  assert.equal(resolveQuoteNoLabel(eco, "통합허가"), "기술진단");
  assert.equal(serviceTypeAttribute(eco, "기술진단", "todoWorkType"), null);
  assert.equal(resolveQuoteNoLabel([], "통합허가"), "기타", "분류가 없으면 예전 규칙");
  // 견적번호 파싱 — 종류 목록에 묶이지 않는다. 공문(5자리)·일반 문서는 견적이 아니다.
  assert.deepEqual(parseQuoteNo("2026-기술진단-0012"), { year: "2026", label: "기술진단", seq: 12 });
  assert.deepEqual(parseQuoteNo("2026-화관법-0001"), { year: "2026", label: "화관법", seq: 1 });
  assert.equal(parseQuoteNo("2026-대외-01003"), null);
  assert.equal(parseQuoteNo("휴가신청-2026-0042"), null);
  assert.equal(parseQuoteNo("2026-2026-0001"), null);
});

test("일회용 PostgreSQL: 분류 속성(388) 회사별 해석 · 그룹 보조 함수(389)", { skip: !url && "TENANT_TEST_DATABASE_URL 없음" }, async () => {
  Object.assign(process.env, { DATABASE_URL: url, PGSSL: "disable", PG_POOL_MAX: "2" });
  const { getDb, withDbWrite, rowsToObjects } = await import("../lib/db");
  const { quoteNoLabelFor, todoWorkTypeFor, invalidateContractServiceCache } = await import("../lib/contracts/service-categories-server");
  const { facilityContractRefs, facilityDeleteBlockedMessage } = await import("../lib/facilities/contract-refs");
  const db = await runWithTenant("kesi", () => getDb());
  const now = new Date().toISOString();
  // ── 388: 두 회사 분류(시험 행) ──
  await db.run(`DELETE FROM contract_service_types WHERE type_id LIKE 'rh-%'`);
  await db.run(
    `INSERT INTO contract_service_types (tenant_id, type_id, label, sort_order, quote_no_label, todo_work_type, is_fallback)
     VALUES ('kesi','rh-chem','rh장외',20,'rh화관',  'chem', false),
            ('kesi','rh-etc', 'rh기타',90,'rh기타',  'etc',  false),
            ('ecocnm','rh-diag','rh기술진단',10,'rh기술진단', NULL, true)`
  );
  // KESI 기본 귀속 분류가 이미 있으면(388 시드) 그대로, 없으면 rh-etc 를 기본 귀속으로
  const kesiFallback = rowsToObjects(await db.exec(`SELECT type_id FROM contract_service_types WHERE tenant_id='kesi' AND is_fallback`));
  if (!kesiFallback.length) await db.run(`UPDATE contract_service_types SET is_fallback = true WHERE tenant_id='kesi' AND type_id='rh-etc'`);
  const kesiFallbackLabel = String(
    rowsToObjects(await db.exec(`SELECT quote_no_label FROM contract_service_types WHERE tenant_id='kesi' AND is_fallback`))[0]?.quote_no_label
  );
  await assert.rejects(
    db.run(`UPDATE contract_service_types SET is_fallback = true WHERE tenant_id='kesi' AND type_id='rh-chem'`),
    /duplicate key|unique/i,
    "회사마다 기본 귀속 분류는 하나"
  );
  invalidateContractServiceCache();
  assert.equal(await runWithTenant("kesi", () => quoteNoLabelFor("rh장외")), "rh화관");
  assert.equal(await runWithTenant("kesi", () => quoteNoLabelFor("rh기술진단")), kesiFallbackLabel, "다른 회사 분류 이름은 기본 귀속");
  assert.equal(await runWithTenant("kesi", () => todoWorkTypeFor("rh장외")), "chem");
  assert.equal(await runWithTenant("ecocnm", () => quoteNoLabelFor("rh기술진단")), "rh기술진단");
  assert.equal(await runWithTenant("ecocnm", () => quoteNoLabelFor("rh장외")), "rh기술진단", "KESI 분류 이름은 에코씨앤엠 기본 귀속");
  assert.equal(await runWithTenant("ecocnm", () => todoWorkTypeFor("rh기술진단")), null);
  await db.run(`DELETE FROM contract_service_types WHERE type_id LIKE 'rh-%'`);
  invalidateContractServiceCache();

  // ── 389: 그룹 공유 사업장의 회사별 계약 건수 ──
  const fac = "rh-fac-389";
  await db.run(`DELETE FROM contract_facilities WHERE contract_id LIKE 'rh-c-%'`);
  await db.run(`DELETE FROM contracts WHERE contract_id LIKE 'rh-c-%'`);
  await db.run(`DELETE FROM purchase_contracts WHERE purchase_contract_id LIKE 'rh-p-%'`);
  await db.run(`DELETE FROM facilities WHERE facility_id IN ($1, 'rh-other')`, [fac]);
  await db.run(`DELETE FROM employee_profiles WHERE employee_id LIKE 'rh-e-%'`);
  await db.run(
    `INSERT INTO facilities (facility_id, company_name, created_at, updated_at) VALUES ($1, '시험 사업장', $2, $2), ('rh-other', '다른 계약상대', $2, $2)`,
    [fac, now]
  );
  await db.run(
    `INSERT INTO contracts (tenant_id, contract_id, contract_title, counterparty_facility_id, created_at, updated_at)
     VALUES ('kesi', 'rh-c-k1', 'KESI 계약', $1, $2, $2),
            ('ecocnm', 'rh-c-e1', '에코 계약 1', $1, $2, $2),
            ('ecocnm', 'rh-c-e2', '에코 계약 2', 'rh-other', $2, $2)`,
    [fac, now]
  );
  await db.run(`INSERT INTO contract_facilities (tenant_id, contract_id, facility_id, created_at, updated_at) VALUES ('ecocnm', 'rh-c-e2', $1, $2, $2)`, [fac, now]);
  await db.run(
    `INSERT INTO purchase_contracts (tenant_id, purchase_contract_id, contract_title, counterparty_facility_id, contract_type, contract_category, created_at, updated_at)
     VALUES ('ecocnm', 'rh-p-e1', '에코 매입', $1, 'outsourcing', '시험', $2, $2)`,
    [fac, now]
  );
  const viaFn = rowsToObjects(await db.exec(`SELECT * FROM facility_group_references($1)`, [fac]));
  assert.deepEqual(
    viaFn.map((r) => [r.tenant_id, r.tenant_name, Number(r.sales_count), Number(r.purchase_count)]),
    [["kesi", "한국환경안전연구원", 1, 0], ["ecocnm", "에코씨앤엠", 2, 1]]
  );
  // 사업장 삭제 막기 — 이 회사 계약은 이름까지, 다른 그룹사는 회사 이름·건수만
  const kesiRefs = await runWithTenant("kesi", async () => facilityContractRefs(await getDb(), fac));
  assert.deepEqual([kesiRefs.sales, kesiRefs.purchase, kesiRefs.titles, kesiRefs.otherTenants], [1, 0, ["KESI 계약"], [{ tenantName: "에코씨앤엠", count: 3 }]]);
  assert.match(facilityDeleteBlockedMessage(kesiRefs)!, /매출 계약 1건·에코씨앤엠 계약 3건 \(예: KESI 계약\)/);
  const ecoRefs = await runWithTenant("ecocnm", async () => facilityContractRefs(await getDb(), fac));
  assert.deepEqual([ecoRefs.sales, ecoRefs.purchase, ecoRefs.otherTenants], [2, 1, [{ tenantName: "한국환경안전연구원", count: 1 }]]);
  assert.doesNotMatch(facilityDeleteBlockedMessage(ecoRefs)!, /KESI 계약/, "다른 회사 계약 이름은 안 보인다");
  // 그룹 직원 목록 — 같은 그룹 회사 직원, 최소 열만
  await db.run(
    `INSERT INTO employee_profiles (tenant_id, employee_id, name, status, mobile_phone, created_at, updated_at)
     VALUES ('kesi', 'rh-e-k', '케이시 직원', 'active', '010-0000-0001', $1, $1), ('ecocnm', 'rh-e-e', '에코 직원', 'active', '010-0000-0002', $1, $1)`,
    [now]
  );
  const dir = rowsToObjects(await db.exec(`SELECT * FROM group_member_directory() WHERE employee_id LIKE 'rh-e-%' ORDER BY employee_id`));
  assert.deepEqual(dir.map((r) => [r.employee_id, r.tenant_name, r.is_active]), [["rh-e-e", "에코씨앤엠", true], ["rh-e-k", "한국환경안전연구원", true]]);
  assert.ok(!("mobile_phone" in dir[0]), "연락처는 내주지 않는다");
  // 그룹 값이 다르거나 없으면 아무것도 안 돌려준다 · 앱 역할로 실행 가능(소유자 권한)
  await runWithTenant("kesi", () =>
    withDbWrite(async (tx) => {
      await tx.exec(`SELECT set_config('app.group_id', 'other-group', true)`);
      assert.equal(Number(rowsToObjects(await tx.exec(`SELECT count(*) AS n FROM facility_group_references($1)`, [fac]))[0].n), 0);
      assert.equal(Number(rowsToObjects(await tx.exec(`SELECT count(*) AS n FROM group_member_directory()`))[0].n), 0);
      await tx.exec(`SELECT set_config('app.group_id', '', true)`);
      assert.equal(Number(rowsToObjects(await tx.exec(`SELECT count(*) AS n FROM group_member_directory()`))[0].n), 0);
      await tx.exec(`SELECT set_config('app.group_id', 'kesi-group', true)`);
      await tx.exec(`SET LOCAL ROLE mcm_app`);
      assert.equal(Number(rowsToObjects(await tx.exec(`SELECT count(*) AS n FROM facility_group_references($1)`, [fac]))[0].n), 2);
    })
  );
  await db.run(`DELETE FROM employee_profiles WHERE employee_id LIKE 'rh-e-%'`);
  await db.run(`DELETE FROM contract_facilities WHERE contract_id LIKE 'rh-c-%'`);
  await db.run(`DELETE FROM contracts WHERE contract_id LIKE 'rh-c-%'`);
  await db.run(`DELETE FROM purchase_contracts WHERE purchase_contract_id LIKE 'rh-p-%'`);
  await db.run(`DELETE FROM facilities WHERE facility_id IN ($1, 'rh-other')`, [fac]);
});
