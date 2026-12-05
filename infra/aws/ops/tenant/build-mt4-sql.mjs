#!/usr/bin/env node
// MT-4 1차(390) 마이그레이션 생성기 — 회사(T)·그룹(P) 표에 RLS 정책을 켠다(과도기: 문맥 없으면 KESI).
// docs/multi-tenant-ecocnm-blueprint.md §2·§3-1·§4 MT-4.
//
// 대상은 스테이징 읽기 전용 카탈로그 스냅숏(mt4-staging-catalog.json)에서만 가져온다 — 회사 열·그룹 열이 실제로 있는 표.
//   (등록부는 386 이후 다시 생성하지 않으므로(PRIMARY KEY USING INDEX 미해석) 등록부 등급은 교차 확인에만 쓴다.)
//
// 원칙
//  - 판정은 함수 두 개에 모은다: app_tenant_id()·app_group_id(). 정책·열 기본값이 모두 이 함수를 부른다.
//    과도기(이번)는 "세션 값이 없으면 kesi / kesi-group" → 누락 경로가 있어도 KESI 운영이 멈추지 않는다.
//    엄격 전환(MT-4 2차)은 두 함수 본문만 바꾼다(정책·기본값 재작성 없음). 그래서 이 파일은 함수를 **없을 때만** 만든다 —
//    엄격 전환 뒤 이 파일을 다시 돌려도 과도기로 되돌아가지 않는다.
//  - 정책 식은 `(SELECT app_tenant_id())` — 질의마다 한 번만 계산(InitPlan)되고 색인 조건으로 쓰인다.
//  - 표마다 한 트랜잭션: 정책 다시 만들기 → RLS 켜기 → 기본값. RLS 가 켜진 채 정책이 없는 순간(앱에 빈 표)이 생기지 않는다.
//    잠금 대기 5초를 넘기면 그 표에서 멈춘다 — 그대로 다시 실행하면 이어서 적용된다(멱등).
//  - 표 소유자(mcm, 마이그레이션 역할)는 RLS 를 받지 않는다(FORCE 없음). 앱 역할(mcm_app)·워커는 정책을 받는다.
//  - 적용 스크립트(staging-apply-migrations.ps1)의 회계 보호 검사를 일반 회차로 통과해야 한다 →
//    보호 표·함수·인덱스 이름과 보호 접두어를 주석까지 포함해 쓰지 않는다. 동적 SQL(EXECUTE 문·format) 금지
//    (트리거의 `EXECUTE FUNCTION` 절과 판정 함수 실행 권한 GRANT 만 허용). 생성 후 자기 검사로 확인한다.
//
// 사용: node infra/aws/ops/tenant/build-mt4-sql.mjs   → infra/aws/390_tenant_rls.sql
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const awsDir = path.resolve(here, "..", "..");
const repoRoot = path.resolve(awsDir, "..", "..");
const catalog = JSON.parse(fs.readFileSync(path.join(here, "mt4-staging-catalog.json"), "utf8"));
const registry = JSON.parse(fs.readFileSync(path.resolve(here, "..", "tenant-table-registry.json"), "utf8")).tables;
const outPath = path.join(awsDir, "390_tenant_rls.sql");

const ident = (n) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(n)) throw new Error(`unexpected name: ${n}`);
  return n;
};
const tTables = [...catalog.tenantTables].sort();
const pTables = [...catalog.groupTables].sort();
const sTables = [...catalog.addressTables].sort();
const stampOnly = [...(catalog.groupStampOnlyTables ?? [])].sort();
const views = catalog.views ?? [];

// 교차 확인 — 카탈로그와 등록부 등급이 어긋나면 멈춘다
const mismatch = [
  ...tTables.filter((n) => registry[n]?.class !== "T").map((n) => `${n}: 카탈로그=회사 열, 등록부=${registry[n]?.class}`),
  ...pTables.filter((n) => registry[n]?.class !== "P").map((n) => `${n}: 카탈로그=그룹 열, 등록부=${registry[n]?.class}`),
  ...sTables.filter((n) => registry[n]?.class !== "S").map((n) => `${n}: 카탈로그=주소 원장, 등록부=${registry[n]?.class}`),
  ...stampOnly.filter((n) => registry[n]?.class !== "P").map((n) => `${n}: 카탈로그=그룹 열 겹침, 등록부=${registry[n]?.class}`),
  ...tTables.filter((n) => pTables.includes(n)).map((n) => `${n}: 회사 열·그룹 열 둘 다`),
];
if (mismatch.length) {
  console.error(mismatch.join("\n"));
  process.exit(1);
}

const TENANT = "(SELECT app_tenant_id())";
const GROUP = "(SELECT app_group_id())";

const lines = [];
const push = (...xs) => lines.push(...xs);
push(
  "-- 390: 멀티 테넌트 MT-4 1차 — 회사(T)·그룹(P) 표 RLS(과도기: 회사 문맥이 없으면 KESI).",
  "--   계획: docs/multi-tenant-ecocnm-blueprint.md §4 MT-4 · 대상: infra/aws/ops/tenant/mt4-staging-catalog.json(스테이징 읽기 전용 카탈로그)",
  "--   생성: node infra/aws/ops/tenant/build-mt4-sql.mjs (손으로 고치지 말고 스냅숏·생성기를 고친 뒤 다시 생성)",
  "--",
  `--   회사 소유(T) ${tTables.length}개 → 정책 tenant_isolation: tenant_id = app_tenant_id(), 기본값 app_tenant_id()`,
  `--   그룹 공유(P) ${pTables.length}개 → 정책 group_shared: group_id = app_group_id(), 기본값 group_id·created_tenant_id·updated_tenant_id,`,
  "--     고칠 때마다 updated_tenant_id 를 고친 회사로(트리거 tenant_stamp_updated)",
  `--   그룹 공유(P) 중 ${stampOnly.length}개(${stampOnly.join("·")}) → RLS 없음: 383 이전부터 group_id 가 사업장 그룹 ID 라 회사 그룹 열이`,
  "--     생기지 않았다(ADD COLUMN IF NOT EXISTS 가 건너뜀). 같은 그룹 두 회사는 지금처럼 함께 보고, 회사 그룹 열은 다른 그룹 회사 전(MT-6)에 따로 단다.",
  "--     고친 회사 기록(기본값·트리거)만 맞춘다.",
  `--   메일 주소 원장(S) ${sTables.length}개 → RLS 없음(주소로 회사를 판정), 기본값만 app_tenant_id()`,
  `--   뷰 ${views.map((v) => v.view).join("·")} → security_invoker(뷰를 부른 역할의 RLS 를 받는다)`,
  "--",
  "-- 회사·그룹 판정은 app_tenant_id()·app_group_id() 두 함수에 모은다. 앱(lib/db.ts)은 연결마다 app.tenant_id·app.group_id 를 넣는다.",
  "--   과도기(이번): 값이 없으면 'kesi' / 'kesi-group' → 문맥을 안 넣는 경로(시설 품질 워커 등)도 지금처럼 KESI 로 동작한다.",
  "--   엄격 전환(MT-4 2차, 별도 번호): 두 함수 본문에서 대체값을 뺀다 → 문맥 없으면 행 0건·쓰기는 NOT NULL 로 실패(fail-closed).",
  "--   이 파일은 함수를 **없을 때만** 만든다 — 엄격 전환 뒤 다시 돌려도 과도기로 되돌아가지 않는다.",
  "--",
  "-- 동작 변화 없음(지금 모든 행이 KESI·KESI 그룹): 앱·배치·워커가 보던 행이 그대로 보인다. 표 소유자(마이그레이션 역할)는 RLS 를 받지 않는다.",
  "-- 재무 설치 계약 표·회계 보호 접두어 표는 회사 열이 없어 대상이 아니다(MT-F).",
  "-- 멱등: 표마다 한 트랜잭션(정책 다시 만들기 → RLS 켜기 → 기본값)이라 RLS 가 켜진 채 정책이 없는 순간이 없다.",
  "--   잠금 대기 5초를 넘기면 그 표에서 멈춘다 — 그대로 다시 실행하면 이어서 적용된다.",
  "-- 선행: 383(회사·그룹 열)·384~389. 함수 실행 권한은 PUBLIC(정책이 부르는 역할 모두).",
  "",
  "SET lock_timeout = '5s';",
  "",
  "-- ── 1) 회사·그룹 판정 함수(없을 때만 — 엄격 전환 뒤 재실행 보호) ──",
  "DO $do$",
  "BEGIN",
  "  IF to_regprocedure('app_tenant_id()') IS NULL THEN",
  "    CREATE FUNCTION app_tenant_id() RETURNS text",
  "      LANGUAGE sql STABLE PARALLEL SAFE",
  "      AS $fn$ SELECT COALESCE(NULLIF(current_setting('app.tenant_id', true), ''), 'kesi') $fn$;",
  "  END IF;",
  "  IF to_regprocedure('app_group_id()') IS NULL THEN",
  "    CREATE FUNCTION app_group_id() RETURNS text",
  "      LANGUAGE sql STABLE PARALLEL SAFE",
  "      AS $fn$ SELECT COALESCE(NULLIF(current_setting('app.group_id', true), ''), 'kesi-group') $fn$;",
  "  END IF;",
  "END",
  "$do$;",
  "GRANT EXECUTE ON FUNCTION app_tenant_id() TO PUBLIC;",
  "GRANT EXECUTE ON FUNCTION app_group_id() TO PUBLIC;",
  "",
  "-- 그룹 공유 표: 고친 회사 기록",
  "CREATE OR REPLACE FUNCTION stamp_updated_tenant_id() RETURNS trigger",
  "LANGUAGE plpgsql",
  "AS $fn$",
  "BEGIN",
  "  NEW.updated_tenant_id := app_tenant_id();",
  "  RETURN NEW;",
  "END",
  "$fn$;",
  "",
  `-- ── 2) 회사 소유(T) ${tTables.length}개 ──`,
  ...tTables.flatMap((n) => [
    "BEGIN;",
    `DROP POLICY IF EXISTS tenant_isolation ON ${ident(n)};`,
    `CREATE POLICY tenant_isolation ON ${ident(n)} USING (tenant_id = ${TENANT}) WITH CHECK (tenant_id = ${TENANT});`,
    `ALTER TABLE ${ident(n)} ENABLE ROW LEVEL SECURITY, ALTER COLUMN tenant_id SET DEFAULT app_tenant_id();`,
    "COMMIT;",
  ]),
  "",
  `-- ── 3) 그룹 공유(P) ${pTables.length}개 ──`,
  ...pTables.flatMap((n) => [
    "BEGIN;",
    `DROP POLICY IF EXISTS group_shared ON ${ident(n)};`,
    `CREATE POLICY group_shared ON ${ident(n)} USING (group_id = ${GROUP}) WITH CHECK (group_id = ${GROUP});`,
    `ALTER TABLE ${ident(n)} ENABLE ROW LEVEL SECURITY, ALTER COLUMN group_id SET DEFAULT app_group_id(),`,
    "  ALTER COLUMN created_tenant_id SET DEFAULT app_tenant_id(), ALTER COLUMN updated_tenant_id SET DEFAULT app_tenant_id();",
    `CREATE OR REPLACE TRIGGER tenant_stamp_updated BEFORE UPDATE ON ${ident(n)} FOR EACH ROW EXECUTE FUNCTION stamp_updated_tenant_id();`,
    "COMMIT;",
  ]),
  "",
  `-- ── 4) 그룹 공유(P) 중 회사 그룹 열이 없는 ${stampOnly.length}개 — RLS 없음, 고친 회사 기록만 ──`,
  ...stampOnly.flatMap((n) => [
    "BEGIN;",
    `ALTER TABLE ${ident(n)} ALTER COLUMN created_tenant_id SET DEFAULT app_tenant_id(), ALTER COLUMN updated_tenant_id SET DEFAULT app_tenant_id();`,
    `CREATE OR REPLACE TRIGGER tenant_stamp_updated BEFORE UPDATE ON ${ident(n)} FOR EACH ROW EXECUTE FUNCTION stamp_updated_tenant_id();`,
    "COMMIT;",
  ]),
  "",
  `-- ── 5) 메일 주소 원장(S) ${sTables.length}개 — RLS 없음, 기본값만 ──`,
  ...sTables.map((n) => `ALTER TABLE ${ident(n)} ALTER COLUMN tenant_id SET DEFAULT app_tenant_id();`),
  "",
  "-- ── 6) 회사 표를 읽는 뷰 — 부른 역할의 RLS 를 받게 ──",
  ...views.map((v) => `ALTER VIEW ${ident(v.view)} SET (security_invoker = true);`),
  "",
  "RESET lock_timeout;",
  ""
);
const sql = lines.join("\n");

// ── 자기 검사: 적용 스크립트의 회계 보호 검사에 걸릴 이름·구문이 없어야 한다 ──
const manifest = JSON.parse(fs.readFileSync(path.join(here, "..", "accounting-definition-migrations.json"), "utf8"));
const names = new Set((manifest.protectedIndexes ?? []).map((x) => String(x).toLowerCase()));
const prefixes = new Set();
for (const cf of manifest.contracts ?? []) {
  const c = JSON.parse(fs.readFileSync(path.join(repoRoot, cf), "utf8")).contract;
  for (const f of c.functions ?? []) {
    const n = String(f.name).toLowerCase();
    names.add(n);
    const m = /^([a-z][a-z0-9]*_)/.exec(n);
    if (m) prefixes.add(m[1]);
  }
  for (const t of c.tables ?? []) names.add(String(t).toLowerCase());
  for (const t of c.strictRelations ?? []) names.add(String(typeof t === "string" ? t : t.name).toLowerCase());
}
const problems = [];
for (const tok of sql.match(/[A-Za-z_][A-Za-z0-9_$]*/g) ?? []) {
  const t = tok.toLowerCase();
  if (names.has(t)) problems.push(`보호 이름 언급: ${tok}`);
  for (const p of prefixes) if (t.startsWith(p)) problems.push(`보호 접두어 언급: ${tok}`);
}
const withoutTriggerClause = sql
  .replace(/\bEXECUTE FUNCTION stamp_updated_tenant_id\(\)/g, "")
  .replace(/^GRANT EXECUTE ON FUNCTION app_(?:tenant|group)_id\(\) TO PUBLIC;$/gm, "");
if (/\bEXECUTE\b|\bformat\s*\(|\bset_config\b|^\s*\\|\bCASCADE\b/im.test(withoutTriggerClause)) problems.push("동적 SQL·set_config·CASCADE·psql 메타 명령 금지");
if (/\r(?!\n)/.test(sql)) problems.push("단독 CR");
if (problems.length) {
  console.error([...new Set(problems)].join("\n"));
  process.exit(1);
}

fs.writeFileSync(outPath, sql, "utf8");
console.log(`T=${tTables.length} P=${pTables.length} P(기록만)=${stampOnly.length} S=${sTables.length} views=${views.length} · 보호 이름·접두어 언급 0 · 동적 SQL 0`);
console.log(`→ ${path.relative(process.cwd(), outPath)} (${sql.split("\n").length} lines)`);
