#!/usr/bin/env node
// MT-1(383) 마이그레이션 생성기 — tenant-table-registry.json 의 mt1 값에서 정적 ALTER 문을 만든다.
// docs/multi-tenant-ecocnm-blueprint.md §4 MT-1.
//
// 원칙
//  - 열 추가만(상수 기본값 → PostgreSQL 11+ 에서 표 재작성 없이 즉시 끝남). RLS·고유 키·인덱스·FK 는 다음 회차.
//  - 동작 변화 없음: 기존 코드·고정 revision 배치가 열을 모른 채 INSERT 해도 기본값('kesi' / 'kesi-group')이 들어간다.
//  - 적용 스크립트(staging-apply-migrations.ps1)의 회계 보호 검사를 일반 회차로 통과해야 한다 →
//    동적 SQL(EXECUTE·format) 금지, 보호 표·함수·인덱스 이름과 보호 접두어를 주석까지 포함해 한 글자도 쓰지 않는다.
//    (보호 대상 표는 등록부에서 mt1='defer:MT-F' 로 빠져 있다.) 생성 후 자기 검사로 확인한다.
//  - 문장 단위 자동 커밋 + lock_timeout: 표 하나씩 짧게 잠그고, 잠금을 못 얻으면 그 자리에서 멈춘다(재실행 멱등).
//
// 사용: node infra/aws/ops/tenant/build-mt1-sql.mjs   → infra/aws/383_tenant_foundation.sql
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const awsDir = path.resolve(here, "..", "..");
const repoRoot = path.resolve(awsDir, "..", "..");
const registry = JSON.parse(fs.readFileSync(path.resolve(here, "..", "tenant-table-registry.json"), "utf8")).tables;
const outPath = path.join(awsDir, "383_tenant_foundation.sql");

const byAction = (prefix) => Object.entries(registry).filter(([, v]) => v.mt1.startsWith(prefix)).map(([k]) => k).sort();
const tTables = byAction("add tenant_id").filter((n) => registry[n].class === "T");
const sTables = byAction("add tenant_id (S");
const pTables = byAction("add group_id");
const deferred = byAction("defer:");
const ident = (n) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(n)) throw new Error(`unexpected table name: ${n}`);
  return n;
};

const lines = [];
const push = (...xs) => lines.push(...xs);
push(
  "-- 383: 멀티 테넌트 기반(MT-1) — 회사(테넌트)·그룹 표 신설, 업무 표에 회사 구분 열 추가.",
  "--   계획: docs/multi-tenant-ecocnm-blueprint.md §4 MT-1 · 분류: infra/aws/ops/tenant-table-registry.json",
  "--   생성: node infra/aws/ops/tenant/build-mt1-sql.mjs (손으로 고치지 말고 등록부·생성기를 고친 뒤 다시 생성)",
  "--",
  `--   회사 소유(T) ${tTables.length}개 → tenant_id text NOT NULL DEFAULT 'kesi'`,
  `--   그룹 공유(P) ${pTables.length}개 → group_id DEFAULT 'kesi-group' · created_tenant_id · updated_tenant_id DEFAULT 'kesi'`,
  `--   주소 원장(S) ${sTables.length}개 → tenant_id DEFAULT 'kesi'(RLS 없음, 주소로 회사를 판정)`,
  `--   제외 ${deferred.length}개: 재무 설치 계약이 구조를 고정한 표와 적용 스크립트의 회계 보호 접두어 표 → MT-F(계약 개정과 함께).`,
  "--   공용 참조(G)·나머지 플랫폼 표(S)는 열 없음.",
  "--",
  "-- 동작 변화 없음: 상수 기본값이라 기존 행은 KESI 로 채워지고(표 재작성 없음), 열을 모르는 기존 코드·고정 revision 배치의",
  "--   INSERT 에도 기본값이 들어간다. RLS·고유 키 범위화·인덱스·FK 는 MT-3·MT-4 에서 한다. FK 는 일부러 달지 않는다.",
  "-- 멱등: IF NOT EXISTS · ON CONFLICT DO NOTHING. 문장마다 자동 커밋되며 잠금 대기 5초를 넘기면 멈춘다 — 그대로 다시 실행하면 이어서 적용된다.",
  "-- 선행 없음. GRANT 없음(265 기본 권한이 새 표에 앱 권한을 준다).",
  "",
  "SET lock_timeout = '5s';",
  "",
  "-- ── 1) 회사 그룹·회사 ──",
  "CREATE TABLE IF NOT EXISTS tenant_groups (",
  "  group_id   text PRIMARY KEY,",
  "  name       text NOT NULL,",
  "  created_at timestamptz NOT NULL DEFAULT now()",
  ");",
  "",
  "CREATE TABLE IF NOT EXISTS tenants (",
  "  tenant_id     text PRIMARY KEY CHECK (tenant_id ~ '^[a-z][a-z0-9-]{1,31}$'),",
  "  group_id      text NOT NULL REFERENCES tenant_groups (group_id),",
  "  display_name  text NOT NULL,",
  "  legal_name    text NOT NULL,",
  "  biz_reg_no    text,",
  "  status        text NOT NULL DEFAULT 'provisioning' CHECK (status IN ('provisioning', 'active', 'suspended')),",
  "  login_visible boolean NOT NULL DEFAULT false,",
  "  sort_order    integer NOT NULL DEFAULT 0,",
  "  created_at    timestamptz NOT NULL DEFAULT now(),",
  "  updated_at    timestamptz NOT NULL DEFAULT now()",
  ");",
  "",
  "INSERT INTO tenant_groups (group_id, name) VALUES ('kesi-group', 'KESI 그룹') ON CONFLICT (group_id) DO NOTHING;",
  "",
  "-- KESI 는 지금 그대로(활성·로그인 목록 표시). 에코씨앤엠은 개설 전(MT-5 에서 active·목록 표시로 바꾼다).",
  "INSERT INTO tenants (tenant_id, group_id, display_name, legal_name, biz_reg_no, status, login_visible, sort_order)",
  "VALUES",
  "  ('kesi',   'kesi-group', '한국환경안전연구원', '(주)한국환경안전연구원', NULL,         'active',       true,  10),",
  "  ('ecocnm', 'kesi-group', '에코씨앤엠',         '(주)에코씨앤엠',         '1678602886', 'provisioning', false, 20)",
  "ON CONFLICT (tenant_id) DO NOTHING;",
  "",
  `-- ── 2) 회사 소유(T) ${tTables.length}개 ──`,
  ...tTables.map((n) => `ALTER TABLE IF EXISTS ${ident(n)} ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';`),
  "",
  `-- ── 3) 그룹 공유(P) ${pTables.length}개 ──`,
  ...pTables.flatMap((n) => [
    `ALTER TABLE IF EXISTS ${ident(n)} ADD COLUMN IF NOT EXISTS group_id text NOT NULL DEFAULT 'kesi-group',`,
    `  ADD COLUMN IF NOT EXISTS created_tenant_id text NOT NULL DEFAULT 'kesi',`,
    `  ADD COLUMN IF NOT EXISTS updated_tenant_id text NOT NULL DEFAULT 'kesi';`,
  ]),
  "",
  `-- ── 4) 메일 주소 원장(S) ${sTables.length}개 — 두 회사가 같은 도메인을 쓰므로 주소마다 회사를 적는다 ──`,
  ...sTables.map((n) => `ALTER TABLE IF EXISTS ${ident(n)} ADD COLUMN IF NOT EXISTS tenant_id text NOT NULL DEFAULT 'kesi';`),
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
if (/\bEXECUTE\b|\bformat\s*\(|\bset_config\b|^\s*\\/im.test(sql)) problems.push("동적 SQL·set_config·psql 메타 명령 금지");
if (/\r(?!\n)/.test(sql)) problems.push("단독 CR");
if (problems.length) {
  console.error([...new Set(problems)].join("\n"));
  process.exit(1);
}

fs.writeFileSync(outPath, sql, "utf8");
console.log(`T=${tTables.length} P=${pTables.length} S=${sTables.length} deferred=${deferred.length} · 보호 이름·접두어 언급 0 · 동적 SQL 0`);
console.log(`→ ${path.relative(process.cwd(), outPath)} (${sql.split("\n").length} lines)`);
