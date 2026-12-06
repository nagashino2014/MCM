import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { runWithTenant } from "../lib/tenant/context";
import { FACILITY_REF_COLUMNS, FACILITY_REF_UNIQUE_GUARDED, facilityMergeBlockedMessage } from "../lib/facilities/merge-refs";

// 멀티 테넌트 MT-4 격리 시험(390 RLS·391 병합 막기·392 엄격 전환) — 2026-12-05
// TENANT_TEST_DATABASE_URL(로컬 일회용 PG, 스테이징 스키마 + 383~391(+392), 관리자 접속)이 있을 때만 돈다.
// 392 적용 여부(판정 함수 본문)를 읽어 과도기·엄격 두 상태를 모두 시험한다.
// 관리자(표 소유자·슈퍼유저)는 RLS 를 받지 않으므로, 시험이 앱 역할(mcm_app)의 로그인 역할 rh_app 을 만들어 그 역할로 확인한다.
// ⚠ 로컬 전용: 일회용 DB 에서만 권한을 준다(스테이징에 쓰지 않는다).

const url = process.env.TENANT_TEST_DATABASE_URL;
const skip = !url && "TENANT_TEST_DATABASE_URL 없음";
const catalog = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "../infra/aws/ops/tenant/mt4-staging-catalog.json"), "utf8")) as {
  tenantTables: string[];
  groupTables: string[];
  addressTables: string[];
  platformTables: string[];
  groupStampOnlyTables: string[];
  views: Array<{ view: string }>;
};

const appUrl = (u: string) => {
  const x = new URL(u);
  x.username = "rh_app";
  x.password = "";
  return x.toString();
};
/** pg 는 저장소에서 타입 없이 선언돼 있다(types/aws-migration.d.ts) — 시험에 쓰는 메서드만 적는다. */
type PgClient = {
  connect(): Promise<void>;
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, any>>; rowCount: number | null }>;
  end(): Promise<void>;
};
async function connect(u: string): Promise<PgClient> {
  const c: PgClient = new pg.Client({ connectionString: u });
  await c.connect();
  return c;
}
/** 관리자 연결 — 마이그레이션 적용 스크립트처럼 기존 회사(KESI) 문맥을 넣는다(392 뒤 기본값이 문맥에서만 나온다). */
async function connectAdmin(u: string): Promise<PgClient> {
  const c = await connect(u);
  await c.query("SELECT set_config('app.tenant_id', 'kesi', false), set_config('app.group_id', 'kesi-group', false)");
  return c;
}
/** 392(엄격 전환) 적용 여부 — 판정 함수에 과도기 대체값이 없으면 엄격. */
async function isStrict(c: PgClient): Promise<boolean> {
  const src = String((await c.query(`SELECT prosrc FROM pg_proc WHERE oid = 'app_tenant_id()'::regprocedure`)).rows[0].prosrc);
  return !src.includes("'kesi'");
}
/** 앱(lib/db.ts)처럼 연결에 회사·그룹 값을 넣는다. null = 값 없음(빈 문자열). */
async function setCtx(c: PgClient, tenant: string | null, group: string | null) {
  await c.query("SELECT set_config('app.tenant_id', $1, false), set_config('app.group_id', $2, false)", [tenant ?? "", group ?? ""]);
}
const ids = async (c: PgClient, sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows.map((r: Record<string, unknown>) => Object.values(r)[0]);

test("RLS 구조(390) — 회사 열이 있는 표는 전부 정책, 그룹 표는 그룹 정책·고친 회사 기록, 뷰는 부른 역할 기준", { skip }, async () => {
  const admin = await connectAdmin(url!);
  try {
    const cols = (await admin.query(`
      SELECT c.relname AS t, a.attname AS col, c.relrowsecurity AS rls, pg_get_expr(d.adbin, d.adrelid) AS def,
             (SELECT array_agg(p.polname::text ORDER BY p.polname) FROM pg_policy p WHERE p.polrelid = c.oid) AS pols,
             EXISTS (SELECT 1 FROM pg_trigger tg WHERE tg.tgrelid = c.oid AND tg.tgname = 'tenant_stamp_updated' AND NOT tg.tgisinternal) AS stamp
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname IN ('tenant_id', 'group_id', 'created_tenant_id', 'updated_tenant_id') AND NOT a.attisdropped
        LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`)).rows as Array<{ t: string; col: string; rls: boolean; def: string | null; pols: string[] | null; stamp: boolean }>;
    const tenantTables = new Set(cols.filter((r) => r.col === "tenant_id").map((r) => r.t));
    const groupTables = new Set(cols.filter((r) => r.col === "group_id").map((r) => r.t));
    const address = new Set(catalog.addressTables);
    const platform = new Set(catalog.platformTables);
    const stampOnly = new Set(catalog.groupStampOnlyTables);
    // 스냅숏(스테이징 카탈로그)의 표는 모두 있다. 뒤에 생긴 회사 표도 아래 검사(정책 필수)를 받는다.
    assert.deepEqual(catalog.tenantTables.filter((t) => !tenantTables.has(t)), []);
    assert.deepEqual(catalog.groupTables.filter((t) => !groupTables.has(t)), []);
    const problems: string[] = [];
    for (const r of cols) {
      if (platform.has(r.t)) continue; // 회사·기능 스위치 표 자체 — RLS 없음
      if (r.col === "tenant_id" && !address.has(r.t)) {
        if (!r.rls || !(r.pols ?? []).includes("tenant_isolation")) problems.push(`${r.t}: RLS·tenant_isolation 없음`);
        if (r.def !== "app_tenant_id()") problems.push(`${r.t}.tenant_id 기본값 ${r.def}`);
      }
      if (r.col === "tenant_id" && address.has(r.t)) {
        if (r.rls) problems.push(`${r.t}: 주소 원장은 RLS 없음`);
        if (r.def !== "app_tenant_id()") problems.push(`${r.t}.tenant_id 기본값 ${r.def}`);
      }
      if (stampOnly.has(r.t)) {
        // 그룹 공유지만 group_id 가 사업장 그룹 ID(회사 그룹 열 없음) — RLS 없이 고친 회사 기록만
        if (r.rls) problems.push(`${r.t}: 회사 그룹 열이 없는데 RLS`);
        if (!r.stamp) problems.push(`${r.t}: tenant_stamp_updated 트리거 없음`);
        if ((r.col === "created_tenant_id" || r.col === "updated_tenant_id") && r.def !== "app_tenant_id()") problems.push(`${r.t}.${r.col} 기본값 ${r.def}`);
        continue;
      }
      if (r.col === "group_id") {
        if (!r.rls || !(r.pols ?? []).includes("group_shared")) problems.push(`${r.t}: RLS·group_shared 없음`);
        if (r.def !== "app_group_id()") problems.push(`${r.t}.group_id 기본값 ${r.def}`);
        if (!r.stamp) problems.push(`${r.t}: tenant_stamp_updated 트리거 없음`);
      }
      if ((r.col === "created_tenant_id" || r.col === "updated_tenant_id") && r.def !== "app_tenant_id()") problems.push(`${r.t}.${r.col} 기본값 ${r.def}`);
    }
    assert.deepEqual(problems, []);
    // RLS 가 켜졌는데 정책이 없는 표(앱에 빈 표)는 없다
    const bare = await ids(admin, `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relrowsecurity AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)`);
    assert.deepEqual(bare, []);
    for (const v of catalog.views) {
      const opts = (await admin.query(`SELECT reloptions FROM pg_class WHERE relname = $1`, [v.view])).rows[0]?.reloptions ?? [];
      assert.ok(opts.includes("security_invoker=true"), `${v.view}: security_invoker`);
    }
    // 판정 함수 — 문맥 없으면 과도기는 KESI, 엄격(392)은 NULL. 문맥이 있으면 그 값.
    const strict = await isStrict(admin);
    assert.deepEqual((await admin.query(`SELECT app_tenant_id() AS t, app_group_id() AS g`)).rows[0], { t: "kesi", g: "kesi-group" });
    await admin.query("BEGIN");
    try {
      await admin.query(`SELECT set_config('app.tenant_id', '', true), set_config('app.group_id', '', true)`);
      assert.deepEqual(
        (await admin.query(`SELECT app_tenant_id() AS t, app_group_id() AS g`)).rows[0],
        strict ? { t: null, g: null } : { t: "kesi", g: "kesi-group" },
        strict ? "엄격: 문맥 없으면 NULL" : "과도기: 문맥 없으면 KESI"
      );
    } finally {
      await admin.query("ROLLBACK");
    }
  } finally {
    await admin.end();
  }
});

test("RLS 동작(390·391) — 회사 격리·그룹 공유·다른 그룹 차단·엄격 전환 모의·병합 막기", { skip }, async () => {
  const admin = await connectAdmin(url!);
  const strict = await isStrict(admin);
  const fnBefore = String((await admin.query(`SELECT prosrc FROM pg_proc WHERE oid = 'app_tenant_id()'::regprocedure`)).rows[0].prosrc);
  const now = new Date().toISOString();
  const cleanup = async () => {
    await admin.query(`DELETE FROM contracts WHERE contract_id LIKE 'rh-iso-%'`);
    await admin.query(`DELETE FROM contract_service_types WHERE type_id = 'rh-iso'`);
    await admin.query(`DELETE FROM facilities WHERE facility_id LIKE 'rh-iso-%'`);
    await admin.query(`DELETE FROM tenants WHERE tenant_id = 'rh-third'`);
    await admin.query(`DELETE FROM tenant_groups WHERE group_id = 'rh-group'`);
  };
  // 로컬 일회용 DB: 앱 역할 권한·로그인 역할
  await admin.query(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mcm_app') THEN CREATE ROLE mcm_app; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rh_app') THEN CREATE ROLE rh_app LOGIN IN ROLE mcm_app; END IF;
  END $$`);
  await admin.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO mcm_app`);
  await admin.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO mcm_app`);
  await cleanup();
  await admin.query(`INSERT INTO tenant_groups (group_id, name) VALUES ('rh-group', '시험 그룹')`);
  await admin.query(`INSERT INTO tenants (tenant_id, group_id, display_name, legal_name, status) VALUES ('rh-third', 'rh-group', '시험 회사', '시험 회사', 'active')`);
  // 관리자(KESI 문맥)가 만든 공유 사업장 → 기본값이 KESI 그룹·KESI
  await admin.query(`INSERT INTO facilities (facility_id, company_name, created_at, updated_at) VALUES ('rh-iso-f1', '격리 시험 사업장', $1, $1)`, [now]);
  assert.deepEqual(
    (await admin.query(`SELECT group_id, created_tenant_id, updated_tenant_id FROM facilities WHERE facility_id = 'rh-iso-f1'`)).rows[0],
    { group_id: "kesi-group", created_tenant_id: "kesi", updated_tenant_id: "kesi" }
  );
  await admin.query(
    `INSERT INTO contract_service_types (tenant_id, type_id, label, sort_order) VALUES ('kesi', 'rh-iso', 'K 분류', 991), ('ecocnm', 'rh-iso', 'E 분류', 991)`
  );
  await admin.query(
    `INSERT INTO contracts (tenant_id, contract_id, contract_title, counterparty_facility_id, created_at, updated_at)
     VALUES ('kesi', 'rh-iso-k1', 'K 계약', 'rh-iso-f1', $1, $1), ('ecocnm', 'rh-iso-e1', 'E 계약', 'rh-iso-f1', $1, $1)`,
    [now]
  );

  const app = await connect(appUrl(url!));
  try {
  try {
    const myContracts = () => ids(app, `SELECT contract_id FROM contracts WHERE contract_id LIKE 'rh-iso-%' ORDER BY 1`);
    // ── 회사 격리 ──
    await setCtx(app, "ecocnm", "kesi-group");
    assert.deepEqual(await myContracts(), ["rh-iso-e1"]);
    assert.deepEqual(await ids(app, `SELECT label FROM contract_service_types WHERE type_id = 'rh-iso'`), ["E 분류"], "같은 키를 회사마다 따로");
    await setCtx(app, "kesi", "kesi-group");
    assert.deepEqual(await myContracts(), ["rh-iso-k1"]);
    await setCtx(app, null, null);
    if (strict) {
      assert.deepEqual(await myContracts(), [], "엄격: 문맥 없으면 0행");
      assert.deepEqual(await ids(app, `SELECT facility_id FROM facilities WHERE facility_id LIKE 'rh-iso-%'`), [], "엄격: 그룹 표도 0행");
      await assert.rejects(
        app.query(`INSERT INTO contracts (contract_id, contract_title, counterparty_facility_id, created_at, updated_at) VALUES ('rh-iso-n1', 'x', 'rh-iso-f1', $1, $1)`, [now]),
        /null value|not-null|row-level security/,
        "엄격: 문맥 없는 쓰기는 실패"
      );
    } else {
      assert.deepEqual(await myContracts(), ["rh-iso-k1"], "과도기: 문맥 없으면 KESI");
    }

    // ── 쓰기: 기본값은 세션 회사, 다른 회사 값은 거부, 다른 회사 행은 고치거나 지울 수 없다 ──
    await setCtx(app, "ecocnm", "kesi-group");
    const ins = await app.query(
      `INSERT INTO contracts (contract_id, contract_title, counterparty_facility_id, created_at, updated_at) VALUES ('rh-iso-e2', 'E 새 계약', 'rh-iso-f1', $1, $1) RETURNING tenant_id`,
      [now]
    );
    assert.equal(ins.rows[0].tenant_id, "ecocnm");
    await assert.rejects(
      app.query(`INSERT INTO contracts (tenant_id, contract_id, contract_title, counterparty_facility_id, created_at, updated_at) VALUES ('kesi', 'rh-iso-x', 'x', 'rh-iso-f1', $1, $1)`, [now]),
      /row-level security/
    );
    assert.equal((await app.query(`UPDATE contracts SET contract_title = '덮어씀' WHERE contract_id = 'rh-iso-k1'`)).rowCount, 0);
    assert.equal((await app.query(`DELETE FROM contracts WHERE contract_id = 'rh-iso-k1'`)).rowCount, 0);
    await assert.rejects(app.query(`UPDATE contracts SET tenant_id = 'kesi' WHERE contract_id = 'rh-iso-e2'`), /row-level security/, "자기 행을 다른 회사로 넘길 수 없다");

    // ── 그룹 공유: 같은 그룹은 함께 보고, 고친 회사가 남는다 ──
    assert.deepEqual(await ids(app, `SELECT facility_id FROM facilities WHERE facility_id LIKE 'rh-iso-%'`), ["rh-iso-f1"]);
    assert.equal((await app.query(`UPDATE facilities SET memo = '에코 메모' WHERE facility_id = 'rh-iso-f1'`)).rowCount, 1);
    await app.query(`INSERT INTO facilities (facility_id, company_name, created_at, updated_at) VALUES ('rh-iso-f2', '에코가 만든 사업장', $1, $1)`, [now]);
    assert.deepEqual(
      (await admin.query(`SELECT facility_id, group_id, created_tenant_id, updated_tenant_id FROM facilities WHERE facility_id LIKE 'rh-iso-%' ORDER BY 1`)).rows,
      [
        { facility_id: "rh-iso-f1", group_id: "kesi-group", created_tenant_id: "kesi", updated_tenant_id: "ecocnm" },
        { facility_id: "rh-iso-f2", group_id: "kesi-group", created_tenant_id: "ecocnm", updated_tenant_id: "ecocnm" },
      ]
    );
    // ── 다른 그룹: 사업장도 안 보이고, 다른 그룹 값으로 쓸 수 없다 ──
    await setCtx(app, "rh-third", "rh-group");
    assert.deepEqual(await ids(app, `SELECT facility_id FROM facilities WHERE facility_id LIKE 'rh-iso-%'`), []);
    assert.deepEqual(await myContracts(), []);
    await assert.rejects(
      app.query(`INSERT INTO facilities (group_id, facility_id, company_name, created_at, updated_at) VALUES ('kesi-group', 'rh-iso-x', 'x', $1, $1)`, [now]),
      /row-level security/
    );
    assert.equal(
      (await app.query(`INSERT INTO facilities (facility_id, company_name, created_at, updated_at) VALUES ('rh-iso-t1', '다른 그룹 사업장', $1, $1) RETURNING group_id`, [now])).rows[0].group_id,
      "rh-group"
    );
    assert.equal((await app.query(`SELECT count(*)::int AS n FROM facility_group_references('rh-iso-f1')`)).rows[0].n, 0, "다른 그룹은 소유자 함수로도 0행");

    // ── 소유자 권한 함수는 RLS 를 넘어 그룹 전체를 센다(389·391) ──
    await setCtx(app, "kesi", "kesi-group");
    assert.deepEqual(
      (await app.query(`SELECT tenant_id, sales_count FROM facility_group_references('rh-iso-f1')`)).rows,
      [{ tenant_id: "kesi", sales_count: 1 }, { tenant_id: "ecocnm", sales_count: 2 }]
    );
    assert.deepEqual(
      (await app.query(`SELECT tenant_id, tenant_name, ref_count FROM facility_group_merge_refs(ARRAY['rh-iso-f1'])`)).rows,
      [{ tenant_id: "kesi", tenant_name: "한국환경안전연구원", ref_count: 1 }, { tenant_id: "ecocnm", tenant_name: "에코씨앤엠", ref_count: 2 }]
    );
  } finally {
    await app.end().catch(() => undefined);
  }

  // ── 엄격 전환 모의(MT-4 2차): 함수 본문에서 대체값을 빼면 문맥 없는 연결은 0행·쓰기 실패 ──
  try {
    await admin.query("BEGIN");
    await admin.query(`CREATE OR REPLACE FUNCTION app_tenant_id() RETURNS text LANGUAGE sql STABLE PARALLEL SAFE AS $fn$ SELECT NULLIF(current_setting('app.tenant_id', true), '') $fn$`);
    await admin.query(`CREATE OR REPLACE FUNCTION app_group_id() RETURNS text LANGUAGE sql STABLE PARALLEL SAFE AS $fn$ SELECT NULLIF(current_setting('app.group_id', true), '') $fn$`);
    await admin.query(`SET LOCAL ROLE mcm_app`);
    await admin.query(`SELECT set_config('app.tenant_id', '', true), set_config('app.group_id', '', true)`);
    assert.equal((await admin.query(`SELECT count(*)::int AS n FROM contracts WHERE contract_id LIKE 'rh-iso-%'`)).rows[0].n, 0);
    assert.equal((await admin.query(`SELECT count(*)::int AS n FROM facilities WHERE facility_id LIKE 'rh-iso-%'`)).rows[0].n, 0);
    await admin.query("SAVEPOINT s1");
    await assert.rejects(
      admin.query(`INSERT INTO contract_service_types (type_id, label, sort_order) VALUES ('rh-iso-strict', 'x', 1)`),
      /null value|not-null|row-level security/,
      "문맥 없는 쓰기는 실패(fail-closed)"
    );
    await admin.query("ROLLBACK TO SAVEPOINT s1");
    await admin.query(`SELECT set_config('app.tenant_id', 'ecocnm', true), set_config('app.group_id', 'kesi-group', true)`);
    assert.deepEqual(await ids(admin, `SELECT contract_id FROM contracts WHERE contract_id LIKE 'rh-iso-%' ORDER BY 1`), ["rh-iso-e1", "rh-iso-e2"]);
  } finally {
    await admin.query("ROLLBACK");
  }
  assert.equal(String((await admin.query(`SELECT prosrc FROM pg_proc WHERE oid = 'app_tenant_id()'::regprocedure`)).rows[0].prosrc), fnBefore, "모의는 되돌려진다");

  // ── 앱 계층(lib/db.ts)이 넣는 회사 값으로 RLS 가 거른다 · 병합 막기(391) ──
  Object.assign(process.env, { DATABASE_URL: appUrl(url!), PGSSL: "disable", PG_POOL_MAX: "2" });
  const { getDb, rowsToObjects } = await import("../lib/db");
  const { facilityForeignMergeRefs } = await import("../lib/facilities/merge-refs");
  const contractsOf = (tenant: string) =>
    runWithTenant(tenant, async () => rowsToObjects(await (await getDb()).exec(`SELECT contract_id FROM contracts WHERE contract_id LIKE 'rh-iso-%' ORDER BY 1`)).map((r) => r.contract_id));
  assert.deepEqual(await contractsOf("ecocnm"), ["rh-iso-e1", "rh-iso-e2"]);
  assert.deepEqual(await contractsOf("kesi"), ["rh-iso-k1"]);
  const kesiView = await runWithTenant("kesi", async () => facilityForeignMergeRefs(await getDb(), ["rh-iso-f1"]));
  assert.deepEqual(kesiView, [{ tenantName: "에코씨앤엠", count: 2 }]);
  assert.match(facilityMergeBlockedMessage(kesiView)!, /에코씨앤엠 자료 2건/);
  assert.equal(facilityMergeBlockedMessage([]), null);

  // 병합이 옮기는 회사 소유 표 = 391 함수가 세는 표(목록이 갈라지면 실패)
  const tenantCol = new Set(await ids(admin, `SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'`));
  const fnSrc = String((await admin.query(`SELECT pg_get_functiondef('facility_group_merge_refs(text[])'::regprocedure) AS d`)).rows[0].d);
  const counted = new Set([...fnSrc.matchAll(/FROM (\w+) r\s+WHERE r\.(\w+) IN/g)].map((m) => `${m[1]}.${m[2]}`));
  const moved = [...FACILITY_REF_COLUMNS, ...FACILITY_REF_UNIQUE_GUARDED].filter((x) => tenantCol.has(x.table)).map((x) => `${x.table}.${x.column}`);
  assert.deepEqual([...counted].sort(), [...new Set(moved)].sort());

  // ── 시설 품질 워커(scraper) 연결도 작업 메시지의 회사로 맞춘다(392 전제) ──
  const { connectQualityDb, qualityTenant } = await import("../../scraper/lib/facility-quality/postgres");
  assert.throws(() => qualityTenant("Bad ID", "kesi-group"), /tenant/);
  assert.throws(() => qualityTenant("ecocnm", undefined), /group/, "메시지에 회사만 있고 그룹이 없으면 거부(환경 값과 섞지 않음)");
  assert.deepEqual(qualityTenant(undefined, undefined), { tenantId: "kesi", groupId: "kesi-group" }, "옛 메시지 = 기존 회사");
  const seen = async (tenantId: string, groupId: string) => {
    const q = connectQualityDb(qualityTenant(tenantId, groupId));
    try {
      const pooled = (await q.db.exec(`SELECT current_setting('app.tenant_id', true) AS t, (SELECT count(*)::int FROM facilities WHERE facility_id LIKE 'rh-iso-%') AS n`))[0].values[0];
      const inTx = await q.tx(async (t) => (await t.exec(`SELECT current_setting('app.group_id', true)`))[0].values[0][0]);
      return { t: pooled[0], n: pooled[1], g: inTx };
    } finally {
      await q.close();
    }
  };
  assert.deepEqual(await seen("ecocnm", "kesi-group"), { t: "ecocnm", n: 2, g: "kesi-group" });
  assert.deepEqual(await seen("rh-third", "rh-group"), { t: "rh-third", n: 1, g: "rh-group" }, "다른 그룹은 자기 그룹 사업장만");

  // ── 로그인 회사(MT-5): 목록 = active·login_visible, 상단바 회사 이름은 회사가 둘 이상일 때만 ──
  const { listLoginTenants, resolveLoginTenant, shellTenantName, clearLoginTenantCache, findHiddenLoginTenant } = await import("../lib/tenant/login-tenants");
  const ecoBefore = (await admin.query(`SELECT status, login_visible FROM tenants WHERE tenant_id = 'ecocnm'`)).rows[0];
  try {
    await admin.query(`UPDATE tenants SET status = 'provisioning', login_visible = false WHERE tenant_id = 'ecocnm'`);
    clearLoginTenantCache();
    assert.deepEqual((await listLoginTenants()).map((t) => t.tenantId), ["kesi"]);
    assert.equal(await resolveLoginTenant("ecocnm"), null, "개설 전 회사로는 로그인 불가");
    assert.equal(await shellTenantName("kesi"), null, "회사 하나면 상단바 그대로");
    assert.equal(await findHiddenLoginTenant("ecocnm"), null, "개설 중 회사는 지정 링크로도 안 보인다");
    // 숨김 회사(MT-5 2차): active 이지만 login_visible 아님 — 목록에는 없고 지정 링크(?tenant=)로만 로그인
    await admin.query(`UPDATE tenants SET status = 'active', login_visible = false WHERE tenant_id = 'ecocnm'`);
    clearLoginTenantCache();
    assert.deepEqual((await listLoginTenants()).map((t) => t.tenantId), ["kesi"], "숨김 회사는 목록에 없다");
    assert.deepEqual(await findHiddenLoginTenant(" ecocnm "), { tenantId: "ecocnm", name: "에코씨앤엠" });
    assert.equal(await findHiddenLoginTenant("kesi"), null, "목록 회사는 숨김 회사가 아니다");
    assert.equal(await resolveLoginTenant("ecocnm"), "ecocnm", "숨김 회사는 지정하면 로그인");
    assert.equal(await resolveLoginTenant(undefined), "kesi");
    assert.equal(await shellTenantName("kesi"), null, "목록 회사가 하나면 KESI 상단바 그대로");
    assert.equal(await shellTenantName("ecocnm"), "에코씨앤엠", "숨김 회사 관리자는 어느 회사인지 보인다");
    await admin.query(`UPDATE tenants SET status = 'active', login_visible = true WHERE tenant_id = 'ecocnm'`);
    clearLoginTenantCache();
    assert.deepEqual(await listLoginTenants(), [{ tenantId: "kesi", name: "한국환경안전연구원" }, { tenantId: "ecocnm", name: "에코씨앤엠" }]);
    assert.equal(await resolveLoginTenant("ecocnm"), "ecocnm");
    assert.equal(await shellTenantName("ecocnm"), "에코씨앤엠");
    assert.equal(await shellTenantName("rh-third"), "시험 회사", "목록 밖 회사는 회사 표의 이름");
  } finally {
    await admin.query(`UPDATE tenants SET status = $1, login_visible = $2 WHERE tenant_id = 'ecocnm'`, [ecoBefore.status, ecoBefore.login_visible]);
    clearLoginTenantCache();
  }
  } finally {
    // 실패해도 연결을 닫아 시험 프로세스가 멈추지 않게
    await cleanup().catch(() => undefined);
    await admin.end().catch(() => undefined);
  }
});

test("단일 행 설정·회사 범위 키(393·394) — 회사마다 자기 'default' 행, 회사가 빠진 옛 고유 키 없음", { skip }, async (t) => {
  const admin = await connectAdmin(url!);
  const restore: Array<() => Promise<unknown>> = [];
  try {
    const pkHasTenant = async (table: string) =>
      (await admin.query(
        `SELECT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
                         WHERE i.indrelid = $1::regclass AND i.indisprimary AND a.attname = 'tenant_id') AS ok`,
        [table]
      )).rows[0].ok as boolean;
    if (!(await pkHasTenant("company_profile"))) {
      t.skip("394 미적용");
      return;
    }
    for (const table of ["company_profile", "leave_settings", "attendance_settings", "meal_out_alert_settings", "ai_budgets"]) {
      assert.ok(await pkHasTenant(table), `${table} PK 에 회사`);
    }
    const oldKeys = await ids(
      admin,
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1)`,
      [["ux_ai_budget_alerts_dedup", "idx_permission_template_grants_unique", "contract_service_subtypes_type_label_uq", "uq_approval_final_rules"]]
    );
    assert.deepEqual(oldKeys, [], "회사가 빠진 옛 고유 인덱스는 394 에서 지운다");

    // 앱 코드(lib) — 앱 역할(rh_app, RLS)로 회사마다 따로 저장된다(옛 ON CONFLICT (id) 는 다른 회사 행과 충돌했다).
    Object.assign(process.env, { DATABASE_URL: appUrl(url!), PGSSL: "disable", PG_POOL_MAX: "2" });
    const { getLeaveSettings, saveLeaveSettings } = await import("../lib/approval/leave");
    const { getAttendanceSettings, saveAttendanceSettings } = await import("../lib/adt/queries");
    for (const table of ["leave_settings", "attendance_settings"]) {
      const before = (await admin.query(`SELECT * FROM ${table} WHERE tenant_id = 'ecocnm'`)).rows;
      restore.push(async () => {
        await admin.query(`DELETE FROM ${table} WHERE tenant_id = 'ecocnm'`);
        for (const row of before) {
          const cols = Object.keys(row);
          await admin.query(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})`, Object.values(row));
        }
      });
    }
    const kesiLeave = await runWithTenant("kesi", () => getLeaveSettings());
    const other = kesiLeave.accrualBasis === "jan1" ? "hire_date" : "jan1";
    await runWithTenant("ecocnm", () => saveLeaveSettings(other));
    assert.equal((await runWithTenant("ecocnm", () => getLeaveSettings())).accrualBasis, other, "새 회사는 자기 행에 저장");
    assert.deepEqual(await runWithTenant("kesi", () => getLeaveSettings()), kesiLeave, "기존 회사 행은 그대로");
    const kesiAtt = await runWithTenant("kesi", () => getAttendanceSettings());
    await runWithTenant("ecocnm", () => saveAttendanceSettings({ breakMinutes: kesiAtt.breakMinutes + 5 }));
    assert.equal((await runWithTenant("ecocnm", () => getAttendanceSettings())).breakMinutes, kesiAtt.breakMinutes + 5);
    assert.deepEqual(await runWithTenant("kesi", () => getAttendanceSettings()), kesiAtt, "기존 회사 근태 기준은 그대로");
  } finally {
    for (const fn of restore.reverse()) await fn().catch(() => undefined);
    await admin.end().catch(() => undefined);
  }
});

test("계약 분류 서버 검증(§6-1 5번) — 다른 회사 분류로 저장 불가, 자기 분류·이미 저장된 값은 허용", { skip }, async (t) => {
  const admin = await connectAdmin(url!);
  try {
    const eco = (await admin.query(`SELECT label FROM contract_service_types WHERE tenant_id = 'ecocnm' AND active ORDER BY sort_order LIMIT 1`)).rows[0];
    const kesi = (await admin.query(`SELECT label FROM contract_service_types WHERE tenant_id = 'kesi' AND active ORDER BY sort_order LIMIT 1`)).rows[0];
    if (!eco || !kesi) {
      t.skip("두 회사 분류 시드 없음(개설 전)");
      return;
    }
    const ecoSub = (await admin.query(
      `SELECT s.label FROM contract_service_subtypes s JOIN contract_service_types t ON t.tenant_id = s.tenant_id AND t.type_id = s.type_id
        WHERE s.tenant_id = 'ecocnm' AND t.label = $1 AND s.active ORDER BY s.sort_order LIMIT 1`,
      [eco.label]
    )).rows[0];
    Object.assign(process.env, { DATABASE_URL: appUrl(url!), PGSSL: "disable", PG_POOL_MAX: "2" });
    const { assertServiceSelection, invalidateContractServiceCache } = await import("../lib/contracts/service-categories-server");
    invalidateContractServiceCache();
    await runWithTenant("ecocnm", async () => {
      await assert.rejects(assertServiceSelection({ type: kesi.label }), (e: Error & { status?: number }) => e.status === 400, "다른 회사 대분류 거부");
      await assertServiceSelection({ type: eco.label, subtype: ecoSub?.label ?? null });
      await assert.rejects(assertServiceSelection({ type: eco.label, subtype: "없는 세분류" }), /세분류/);
      await assertServiceSelection({ type: kesi.label, subtype: "옛 값" }, { type: kesi.label, subtype: "옛 값" }); // 이미 저장된 값은 그대로
      await assertServiceSelection({ type: "", subtype: null }); // 분류 없이 저장
    });
    await runWithTenant("kesi", async () => {
      await assertServiceSelection({ type: kesi.label });
      await assert.rejects(assertServiceSelection({ type: eco.label }), /사용 중인 계약 대분류가 아닙니다/, "KESI 에서 에코씨앤엠 분류 거부");
    });
  } finally {
    await admin.end().catch(() => undefined);
  }
});

test("그룹사 직원 표시(§3-4) — 영업 담당자 목록·조직도 그룹사 묶음·관계자 목록에 다른 그룹사 직원", { skip }, async () => {
  const admin = await connectAdmin(url!);
  const empId = "emp-test-group-eco";
  try {
    const now = new Date().toISOString();
    await admin.query(
      `INSERT INTO employee_profiles (employee_id, name, status, created_at, updated_at, tenant_id) VALUES ($1, '시험그룹직원', 'active', $2, $2, 'ecocnm')
       ON CONFLICT DO NOTHING`,
      [empId, now]
    );
    await admin.query(
      `INSERT INTO sales_assignees (employee_id, created_at, group_id, created_tenant_id, updated_tenant_id) VALUES ($1, $2, 'kesi-group', 'ecocnm', 'ecocnm')
       ON CONFLICT DO NOTHING`,
      [empId, now]
    );
    Object.assign(process.env, { DATABASE_URL: appUrl(url!), PGSSL: "disable", PG_POOL_MAX: "2" });
    const { listOtherGroupMembers, appendGroupCompanies } = await import("../lib/tenant/group-directory");
    const { listSalesAssignees, listActiveEmployees } = await import("../lib/sales/queries");
    await runWithTenant("kesi", async () => {
      const others = await listOtherGroupMembers();
      const me = others.find((m) => m.employeeId === empId);
      assert.ok(me, "KESI 문맥에서 에코씨앤엠 직원이 그룹 목록에 보인다");
      assert.equal(me!.tenantName, "에코씨앤엠");
      assert.ok(!others.some((m) => m.tenantId === "kesi"), "자기 회사 직원은 그룹 목록(다른 회사)에 없다");
      const snap = appendGroupCompanies({ departments: [], positions: [], departmentPositions: [], employees: [], deptHeads: [] }, others);
      assert.ok(snap.departments.some((d) => d.deptId === "group:ecocnm" && d.parentDeptId === "group-companies"));
      assert.ok(snap.employees.some((e) => e.employeeId === empId && e.deptId === "group:ecocnm"));
      const assignees = await listSalesAssignees();
      const row = assignees.find((a) => a.employeeId === empId);
      assert.equal(row?.name, "시험그룹직원", "그룹 공유 영업 담당자 목록에 이름이 남는다");
      assert.equal(row?.deptName, "에코씨앤엠");
      assert.ok((await listActiveEmployees()).some((a) => a.employeeId === empId && a.deptName === "에코씨앤엠"));
      // 이름을 그룹 목록으로 채우는 영업건·참여자·활동 쿼리가 그대로 실행된다(SQL 확인)
      const q = await import("../lib/sales/queries");
      const projects = await q.listSalesProjects({});
      const pid = projects[0]?.projectId ?? "none"; // 행이 없어도 SQL 은 실행된다
      await q.listProjectMembers(pid);
      await q.listActivities(pid);
    });
    await runWithTenant("ecocnm", async () => {
      assert.ok(!(await listOtherGroupMembers()).some((m) => m.employeeId === empId), "에코씨앤엠 문맥에서는 자기 직원이 그룹사 묶음에 없다");
    });
  } finally {
    await admin.query(`DELETE FROM sales_assignees WHERE employee_id = $1`, [empId]).catch(() => undefined);
    await admin.query(`DELETE FROM employee_profiles WHERE employee_id = $1`, [empId]).catch(() => undefined);
    await admin.end().catch(() => undefined);
  }
});

test("메일 회사 판정(§6-3, 395) — 같은 도메인의 주소마다 회사, 공개 라우트·주소 충돌·별칭·자동완성·게이트웨이 문맥", { skip }, async () => {
  const admin = await connectAdmin(url!);
  const now = new Date().toISOString();
  const T = { ecoUser: "u-test-mail-eco", kesiUser: "u-test-mail-kesi", ecoEmp: "emp-test-mail-eco", ecoBox: "mb-test-mail-eco", ecoAlias: "al-test-mail-eco", ecoMsg: "msg-test-mail-eco" };
  const cleanup = async () => {
    await admin.query(`DELETE FROM mail_messages WHERE message_id = $1`, [T.ecoMsg]).catch(() => undefined);
    await admin.query(`DELETE FROM mail_aliases WHERE alias_id = $1 OR alias_local LIKE 'tmtest%'`, [T.ecoAlias]).catch(() => undefined);
    await admin.query(`DELETE FROM mailboxes WHERE mailbox_id = $1`, [T.ecoBox]).catch(() => undefined);
    await admin.query(`DELETE FROM employee_profiles WHERE employee_id = $1`, [T.ecoEmp]).catch(() => undefined);
    await admin.query(`DELETE FROM users WHERE user_id = ANY($1::text[])`, [[T.ecoUser, T.kesiUser]]).catch(() => undefined);
  };
  try {
    await cleanup();
    Object.assign(process.env, { DATABASE_URL: appUrl(url!), PGSSL: "disable", PG_POOL_MAX: "2" });
    const { MAIL_DOMAIN } = await import("../lib/mail/mailbox");
    const at = (local: string) => `${local}@${MAIL_DOMAIN}`;
    const userSql = `INSERT INTO users (user_id, email, password_hash, name, role, status, created_at, updated_at, tenant_id, email_local)
                     VALUES ($1, $2, 'x', $3, 'member', 'active', $4, $4, $5, $6)`;
    await admin.query(userSql, [T.ecoUser, at("tmtesteco"), "시험메일에코", now, "ecocnm", "tmtesteco"]);
    await admin.query(userSql, [T.kesiUser, at("tmtestkesi"), "시험메일케시", now, "kesi", "tmtestkesi"]);
    await admin.query(
      `INSERT INTO employee_profiles (employee_id, name, status, created_at, updated_at, tenant_id, user_id) VALUES ($1, '시험메일에코', 'active', $2, $2, 'ecocnm', $3)`,
      [T.ecoEmp, now, T.ecoUser]
    );
    await admin.query(`UPDATE users SET employee_id = $1 WHERE user_id = $2`, [T.ecoEmp, T.ecoUser]).catch(() => undefined);
    await admin.query(
      `INSERT INTO mailboxes (mailbox_id, user_id, address, local_part, status, created_at, updated_at, tenant_id)
       VALUES ($1, $2, $3, 'tmtestecobox', 'active', $4, $4, 'ecocnm')`,
      [T.ecoBox, T.ecoUser, at("tmtestecobox"), now]
    );
    await admin.query(
      `INSERT INTO mail_aliases (alias_id, alias_local, kind, target_mailbox_ids, active, created_at, tenant_id)
       VALUES ($1, 'tmtestecoalias', 'alias', $2::jsonb, 1, $3, 'ecocnm')`,
      [T.ecoAlias, JSON.stringify([T.ecoBox]), now]
    );
    await admin.query(
      `INSERT INTO mail_messages (message_id, mailbox_id, direction, created_at, tenant_id) VALUES ($1, $2, 'in', $3, 'ecocnm')`,
      [T.ecoMsg, T.ecoBox, now]
    );

    const r = await import("../lib/mail/tenant-resolve");
    const { suggestRecipients } = await import("../lib/directory");
    const aliases = await import("../lib/mail/aliases");
    await runWithTenant("kesi", async () => {
      // 1) 주소 → 회사: 메일함 주소·직원 주소 앞자리·별칭은 에코씨앤엠, KESI 직원은 KESI, 모르는 주소·다른 도메인은 판정 없음
      const m = await r.mailAddressTenants([at("tmtestecobox"), at("TMTESTECO"), at("tmtestecoalias"), at("tmtestkesi"), at("tmtestnobody"), "tmtesteco@other.example"]);
      assert.equal(m.get(at("tmtestecobox")), "ecocnm");
      assert.equal(m.get(at("tmtesteco")), "ecocnm", "대소문자 무시");
      assert.equal(m.get(at("tmtestecoalias")), "ecocnm");
      assert.equal(m.get(at("tmtestkesi")), "kesi");
      assert.ok(!m.has(at("tmtestnobody")));
      assert.ok(!m.has("tmtesteco@other.example"), "회사 도메인이 아닌 주소는 앞자리로 판정하지 않는다");
      const g = await r.groupAddressesByTenant([at("tmtestecobox"), at("tmtestkesi"), at("tmtestnobody")]);
      assert.deepEqual(g.get("ecocnm"), [at("tmtestecobox")]);
      assert.deepEqual(g.get("kesi"), [at("tmtestkesi"), at("tmtestnobody")], "모르는 주소는 기존 회사 묶음(그 회사 판정에서 걸러짐)");
      // 2) 공개 라우트: 메일 ID → 그 메일의 회사(KESI 문맥에서도 에코씨앤엠 메일을 찾는다)
      assert.equal(await r.mailMessageTenant(T.ecoMsg), "ecocnm");
      assert.equal(await r.mailMessageTenant("msg-none"), null);
      assert.equal(await r.mailLargeAttachmentTenant("tok-none"), null);
      // 3) 주소 앞자리 충돌은 다른 회사까지
      assert.equal(await r.mailLocalPartTaken("tmtestecobox", null), true, "에코씨앤엠 메일함 앞자리");
      assert.equal(await r.mailLocalPartTaken("tmtesteco", null), true, "에코씨앤엠 직원 주소");
      assert.equal(await r.mailLocalPartTaken("tmtesteco", T.ecoUser), false, "자기 자신은 제외");
      assert.equal(await r.mailLocalPartTaken("tmtestfresh", null), false);
      // 4) 별칭: 목록은 자기 회사만, 새 별칭은 다른 회사 주소와 겹치면 거부
      assert.ok(!(await aliases.listAliases()).some((a) => a.aliasLocal === "tmtestecoalias"), "KESI 별칭 목록에 에코씨앤엠 별칭 없음");
      await assert.rejects(aliases.createAlias({ aliasLocal: "tmtestecobox", kind: "alias", targetMailboxIds: [] }), /그룹사 주소/);
      await assert.rejects(aliases.createAlias({ aliasLocal: "tmtestecoalias", kind: "alias", targetMailboxIds: [] }), /별칭이 이미/);
      // 5) 자동완성: 그룹사 직원 항목(회사명 표시), 다른 회사 별칭은 제안하지 않음
      const sug = await suggestRecipients("tmtesteco");
      const eco = sug.find((s) => s.address === at("tmtestecobox"));
      assert.ok(eco && eco.name === "시험메일에코" && /^에코씨앤엠/.test(eco.detail ?? ""), JSON.stringify(sug));
      assert.ok(!sug.some((s) => s.kind === "alias" && s.name === "tmtestecoalias"));
    });
    await runWithTenant("ecocnm", async () => {
      assert.ok((await aliases.listAliases()).some((a) => a.aliasLocal === "tmtestecoalias"), "에코씨앤엠 별칭 목록");
      const { aliasId } = await aliases.createAlias({ aliasLocal: "tmtestecoalias2", kind: "alias", targetMailboxIds: [] });
      const row = (await admin.query(`SELECT tenant_id FROM mail_aliases WHERE alias_id = $1`, [aliasId])).rows[0];
      assert.equal(row?.tenant_id, "ecocnm", "새 별칭은 만든 회사 소속");
      assert.ok(!(await suggestRecipients("tmtesteco")).some((s) => /^에코씨앤엠/.test(s.detail ?? "")), "자기 회사 직원은 그룹사 항목으로 나오지 않는다");
    });
    await runWithTenant("kesi", async () => {
      await aliases.deleteAlias((await admin.query(`SELECT alias_id FROM mail_aliases WHERE alias_local = 'tmtestecoalias2'`)).rows[0].alias_id);
      assert.equal((await admin.query(`SELECT count(*)::int AS n FROM mail_aliases WHERE alias_local = 'tmtestecoalias2'`)).rows[0].n, 1, "다른 회사 별칭은 지우지 못한다");
    });
    // 6) 게이트웨이: 세션 저장소 호출은 사용자의 회사 문맥으로(소켓 콜백이 물려받은 기존 회사 문맥을 덮는다)
    const { tenantScopedStore } = await import("../lib/mail/gateway/pg-store");
    const { explicitTenantId } = await import("../lib/tenant/context");
    const fake = { listFolders: async () => explicitTenantId(), authenticate: async () => explicitTenantId() } as unknown as import("../lib/mail/gateway/types").GwStore;
    const scoped = tenantScopedStore(fake);
    await runWithTenant("kesi", async () => {
      const user = { userId: "u", mailboxId: "m", address: "a", sendAddresses: [], displayName: "a", appPasswordId: "p", tenantId: "ecocnm" };
      assert.equal(await scoped.listFolders(user), "ecocnm");
      assert.equal(await scoped.listFolders({ ...user, tenantId: undefined }), "kesi");
      assert.equal(await scoped.authenticate("x", "y", "ip", "imap"), "kesi", "인증은 감싸지 않는다(스스로 판정)");
    });
  } finally {
    await cleanup();
    await admin.end().catch(() => undefined);
  }
});

test("소속 이동 도구(§6-2, 396) — 차단·이동·정리·남김·회사소개서 유지·옛 세션 끊기·대화 이름", { skip }, async (t) => {
  const admin = await connectAdmin(url!);
  const ok = (await admin.query(`SELECT to_regclass('tenant_transfer_log') IS NOT NULL AS a, to_regclass('catalog_retained_people') IS NOT NULL AS b`)).rows[0];
  if (!ok.a || !ok.b) {
    await admin.end();
    t.skip("396 미적용");
    return;
  }
  const { execFileSync } = await import("node:child_process");
  const script = path.resolve(process.cwd(), "../infra/aws/ops/tenant/transfer-user-tenant.mjs");
  const run = (...extra: string[]) =>
    execFileSync(process.execPath, [script, "--user", "tt-move", "--to", "ecocnm", "--database-url", url!, ...extra], {
      encoding: "utf8",
      env: { ...process.env, MCM_STORAGE_BUCKET: "", AWS_PROFILE: "", AWS_ACCESS_KEY_ID: "" },
    });
  const now = new Date().toISOString();
  const I = { u: "u-tt-move", k: "u-tt-peer", e: "emp-tt-move", pos: "pos-tt-move", mb: "mb-tt-move", fd: "fd-tt-move", msg: "msg-tt-move", b: "bd-tt-move", it: "ti-tt-move", cert: "cert-tt-move" };
  let roomId = 0;
  const cleanup = async () => {
    const q = (sql: string, p: unknown[] = []) => admin.query(sql, p).catch(() => undefined);
    await q(`DELETE FROM chat_messages WHERE room_id IN (SELECT room_id FROM chat_rooms WHERE created_by = $1)`, [I.k]);
    await q(`DELETE FROM chat_room_members WHERE room_id IN (SELECT room_id FROM chat_rooms WHERE created_by = $1)`, [I.k]);
    await q(`DELETE FROM chat_rooms WHERE created_by = $1`, [I.k]);
    await q(`DELETE FROM tenant_transfer_log WHERE user_id = $1`, [I.u]);
    await q(`DELETE FROM catalog_retained_people WHERE employee_id = $1`, [I.e]);
    await q(`DELETE FROM catalog_people_meta WHERE employee_id = $1`, [I.e]);
    await q(`DELETE FROM todo_items WHERE item_id = $1`, [I.it]);
    await q(`DELETE FROM todo_boards WHERE board_id = $1`, [I.b]);
    await q(`DELETE FROM mail_messages WHERE message_id = $1`, [I.msg]);
    await q(`DELETE FROM mail_folders WHERE folder_id = $1`, [I.fd]);
    await q(`DELETE FROM mailboxes WHERE mailbox_id = $1`, [I.mb]);
    await q(`DELETE FROM approval_delegates WHERE user_id = $1`, [I.u]);
    await q(`DELETE FROM user_permission_assignments WHERE user_id = $1`, [I.u]);
    await q(`DELETE FROM employee_certifications WHERE certification_id = $1`, [I.cert]);
    await q(`DELETE FROM employee_profiles WHERE employee_id = $1`, [I.e]);
    await q(`DELETE FROM users WHERE user_id = ANY($1::text[])`, [[I.u, I.k]]);
    await q(`DELETE FROM positions WHERE position_id = $1`, [I.pos]);
  };
  try {
    await cleanup();
    Object.assign(process.env, { DATABASE_URL: appUrl(url!), PGSSL: "disable", PG_POOL_MAX: "2" });
    const { MAIL_DOMAIN } = await import("../lib/mail/mailbox");
    // ── KESI 직원 한 명과 대화 상대 ──
    await admin.query(`INSERT INTO positions (position_id, position_name, rank_order, created_at, updated_at, tenant_id) VALUES ($1, '시험직급', 88, $2, $2, 'kesi')`, [I.pos, now]);
    const userSql = `INSERT INTO users (user_id, email, password_hash, name, role, status, created_at, updated_at, tenant_id, login_id, email_local, position_id)
                     VALUES ($1, $2, 'x', $3, 'member', 'active', $4, $4, 'kesi', $5, $6, $7)`;
    await admin.query(userSql, [I.u, "tt-move@example.test", "이동시험", now, "tt-move", "tttransfer", I.pos]);
    await admin.query(userSql, [I.k, "tt-peer@example.test", "대화상대", now, "tt-peer", null, null]);
    await admin.query(
      `INSERT INTO employee_profiles (employee_id, user_id, employee_no, name, position_id, env_grade, status, created_at, updated_at, tenant_id)
       VALUES ($1, $2, 'TT-001', '이동시험', $3, '고급기술인', 'active', $4, $4, 'kesi')`,
      [I.e, I.u, I.pos, now]
    );
    await admin.query(`UPDATE users SET employee_id = $1 WHERE user_id = $2`, [I.e, I.u]);
    await admin.query(
      `INSERT INTO employee_certifications (certification_id, employee_id, certification_name, created_at, updated_at, tenant_id) VALUES ($1, $2, '시험자격', $3, $3, 'kesi')`,
      [I.cert, I.e, now]
    );
    await admin.query(`INSERT INTO catalog_people_meta (employee_id, display_override, updated_at, tenant_id) VALUES ($1, 'always', $2, 'kesi')`, [I.e, now]);
    await admin.query(
      `INSERT INTO mailboxes (mailbox_id, user_id, address, local_part, status, created_at, updated_at, tenant_id) VALUES ($1, $2, $3, 'tttransfer', 'active', $4, $4, 'kesi')`,
      [I.mb, I.u, `tttransfer@${MAIL_DOMAIN}`, now]
    );
    await admin.query(`INSERT INTO mail_folders (folder_id, mailbox_id, name, created_at, tenant_id) VALUES ($1, $2, '받은편지함', $3, 'kesi')`, [I.fd, I.mb, now]);
    await admin.query(`INSERT INTO mail_messages (message_id, mailbox_id, direction, created_at, tenant_id) VALUES ($1, $2, 'in', $3, 'kesi')`, [I.msg, I.mb, now]);
    await admin.query(`INSERT INTO todo_boards (board_id, name, owner_user_id, created_at, updated_at, tenant_id) VALUES ($1, '내 보드', $2, $3, $3, 'kesi')`, [I.b, I.u, now]);
    await admin.query(`INSERT INTO todo_items (item_id, board_id, title, owner_user_id, created_at, updated_at, tenant_id) VALUES ($1, $2, '할 일', $3, $4, $4, 'kesi')`, [I.it, I.b, I.u, now]);
    const tpl = (await admin.query(`SELECT template_id FROM permission_templates WHERE tenant_id = 'kesi' LIMIT 1`)).rows[0].template_id;
    await admin.query(
      `INSERT INTO user_permission_assignments (assignment_id, user_id, template_id, effective_from, assigned_at, tenant_id) VALUES ('upa-tt-move', $1, $2, '2026-01-01', $3, 'kesi')`,
      [I.u, tpl, now]
    );
    await admin.query(`INSERT INTO approval_delegates (user_id, delegate_user_id, enabled, updated_at, tenant_id) VALUES ($1, $2, 1, $3, 'kesi')`, [I.u, I.k, now]);
    roomId = Number((await admin.query(`INSERT INTO chat_rooms (room_type, created_by, created_at, tenant_id) VALUES ('dm', $1, $2, 'kesi') RETURNING room_id`, [I.k, now])).rows[0].room_id);
    for (const uid of [I.u, I.k]) {
      await admin.query(`INSERT INTO chat_room_members (room_id, user_id, joined_at, tenant_id) VALUES ($1, $2, $3, 'kesi')`, [roomId, uid, now]);
    }
    await admin.query(`INSERT INTO chat_messages (room_id, sender_id, body, created_at, tenant_id) VALUES ($1, $2, '안녕하세요', $3, 'kesi')`, [roomId, I.u, now]);

    // ── 1) 미리보기: 차단 항목(전결·대리 위임)이 보이고 아무것도 바뀌지 않는다 ──
    const preview = run("--keep-catalog");
    assert.match(preview, /전결·대리 위임\(켜짐\): 1/);
    assert.match(preview, /미리보기 — ROLLBACK/);
    assert.equal((await admin.query(`SELECT tenant_id FROM users WHERE user_id = $1`, [I.u])).rows[0].tenant_id, "kesi");
    // ── 2) 차단이 남아 있으면 적용 거부 ──
    assert.throws(() => run("--keep-catalog", "--skip-files", "--apply"), /차단 항목/);
    assert.equal((await admin.query(`SELECT count(*)::int AS n FROM tenant_transfer_log WHERE user_id = $1`, [I.u])).rows[0].n, 0, "거부되면 기록도 없다");
    // ── 3) 역할을 정리하고 적용 ──
    await admin.query(`DELETE FROM approval_delegates WHERE user_id = $1`, [I.u]);
    const applied = run("--keep-catalog", "--skip-files", "--operator", "시험", "--apply");
    assert.match(applied, /적용 완료\(COMMIT\)/);
    const tenantOf = async (sql: string, p: unknown[]) => (await admin.query(sql, p)).rows.map((r: Record<string, unknown>) => r.tenant_id);
    assert.deepEqual(await tenantOf(`SELECT tenant_id, dept_id, position_id FROM users WHERE user_id = $1`, [I.u]), ["ecocnm"]);
    assert.equal((await admin.query(`SELECT position_id FROM users WHERE user_id = $1`, [I.u])).rows[0].position_id, null, "출발 회사 직급 지정은 비운다");
    assert.deepEqual(await tenantOf(`SELECT tenant_id FROM employee_profiles WHERE employee_id = $1`, [I.e]), ["ecocnm"]);
    assert.deepEqual(await tenantOf(`SELECT tenant_id FROM employee_certifications WHERE certification_id = $1`, [I.cert]), ["ecocnm"]);
    assert.deepEqual(await tenantOf(`SELECT tenant_id FROM mailboxes WHERE mailbox_id = $1`, [I.mb]), ["ecocnm"]);
    assert.deepEqual(await tenantOf(`SELECT tenant_id FROM mail_folders WHERE folder_id = $1`, [I.fd]), ["ecocnm"]);
    assert.deepEqual(await tenantOf(`SELECT tenant_id FROM mail_messages WHERE message_id = $1`, [I.msg]), ["ecocnm"]);
    assert.deepEqual(await tenantOf(`SELECT tenant_id FROM todo_boards WHERE board_id = $1`, [I.b]), ["ecocnm"]);
    assert.deepEqual(await tenantOf(`SELECT tenant_id FROM todo_items WHERE item_id = $1`, [I.it]), ["ecocnm"]);
    assert.equal((await admin.query(`SELECT count(*)::int AS n FROM user_permission_assignments WHERE user_id = $1`, [I.u])).rows[0].n, 0, "출발 회사 권한 정리");
    assert.deepEqual(await tenantOf(`SELECT tenant_id FROM catalog_people_meta WHERE employee_id = $1`, [I.e]), ["kesi"], "노출 설정은 출발 회사에 남는다");
    assert.deepEqual(await tenantOf(`SELECT tenant_id FROM chat_messages WHERE room_id = $1`, [roomId]), ["kesi"], "대화는 출발 회사 기록으로 남는다");
    const kept = (await admin.query(`SELECT tenant_id, status, position_name, rank_order, hr_detail FROM catalog_retained_people WHERE employee_id = $1`, [I.e])).rows[0];
    assert.equal(kept?.tenant_id, "kesi");
    assert.equal(kept?.position_name, "시험직급");
    assert.deepEqual(kept?.hr_detail?.certs, ["시험자격"]);
    const log = (await admin.query(`SELECT from_tenant_id, to_tenant_id, operator FROM tenant_transfer_log WHERE user_id = $1`, [I.u])).rows;
    assert.deepEqual(log.map((r: Record<string, unknown>) => [r.from_tenant_id, r.to_tenant_id, r.operator]), [["kesi", "ecocnm", "시험"]]);

    // ── 4) 앱(앱 역할·엄격 RLS)으로 확인 ──
    const { listCatalogPeople } = await import("../lib/catalog/people");
    const { movedToOtherTenant, resetTransferGuardCache } = await import("../lib/tenant/transfer-guard");
    const { mailAddressTenants } = await import("../lib/mail/tenant-resolve");
    const { listMessages, listRooms } = await import("../lib/chat/queries");
    await runWithTenant("kesi", async () => {
      const p = (await listCatalogPeople()).find((x) => x.employeeId === I.e);
      assert.ok(p, "출발 회사 회사소개서 인물 목록에 계속 나온다");
      assert.equal(p!.positionName, "시험직급");
      assert.equal(p!.envGrade, "고급기술인");
      assert.equal(p!.meta?.displayOverride, "always", "노출 설정 그대로");
      resetTransferGuardCache();
      assert.equal(await movedToOtherTenant(I.u, "kesi"), true, "옛 회사 세션은 끝낸다");
      assert.equal(await movedToOtherTenant(I.u, "ecocnm"), false, "새 회사 세션은 그대로");
      assert.equal(await movedToOtherTenant(I.k, "kesi"), false, "이동하지 않은 사람은 영향 없음");
      assert.equal((await mailAddressTenants([`tttransfer@${MAIL_DOMAIN}`])).get(`tttransfer@${MAIL_DOMAIN}`), "ecocnm", "메일 주소는 새 회사로 배달");
      const msgs = await listMessages(roomId, I.k, {});
      assert.equal(msgs.length, 1, "옮긴 사람이 보낸 메시지가 사라지지 않는다");
      assert.equal(msgs[0].senderName, "에코씨앤엠 이동시험");
      const room = (await listRooms(I.k)).find((r) => r.roomId === roomId);
      assert.ok(room, "대화 상대 목록에 방이 남는다");
    });
    await runWithTenant("ecocnm", async () => {
      assert.ok(!(await listCatalogPeople()).some((x) => x.employeeId === I.e && x.positionName === "시험직급"), "도착 회사 회사소개서에는 스냅숏이 없다");
    });
    // ── 5) 되돌리기(같은 도구로 돌아오기) — 출발 회사 스냅숏이 끝나고 재직자로 다시 나온다 ──
    const back = execFileSync(process.execPath, [script, "--user", "tt-move", "--from", "ecocnm", "--to", "kesi", "--database-url", url!, "--skip-files", "--apply"], {
      encoding: "utf8",
      env: { ...process.env, MCM_STORAGE_BUCKET: "" },
    });
    assert.match(back, /스냅숏 종료\(복귀\): 1/);
    assert.equal((await admin.query(`SELECT status FROM catalog_retained_people WHERE tenant_id = 'kesi' AND employee_id = $1`, [I.e])).rows[0].status, "ended");
    resetTransferGuardCache();
    await runWithTenant("kesi", async () => {
      assert.equal(await movedToOtherTenant(I.u, "kesi"), false, "돌아온 뒤에는 출발 회사 세션이 다시 유효(마지막 이동 기준)");
      assert.equal((await listCatalogPeople()).filter((x) => x.employeeId === I.e).length, 1, "재직자로 한 번만 나온다");
    });
  } finally {
    await cleanup();
    await admin.end().catch(() => undefined);
  }
});
