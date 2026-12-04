#!/usr/bin/env node
// MT-3 1차(385) 마이그레이션 생성기 — 고유 키 회사 범위화의 "확장" 단계.
// docs/multi-tenant-ecocnm-blueprint.md §4 MT-3 · 등록부 tenant-table-registry.json 의 pkAction·naturalKeys.
//
// 순서(계획서): ① 새 복합 고유 인덱스 추가(옛 키와 공존, 이 파일) → ② ON CONFLICT 를 (tenant_id, …)·(group_id, …) 로
//   바꾼 앱 배포 → ③ 옛 단일 키 삭제·PK 교체·복합 FK(2차 "수축", 고정 revision 배치 재고정과 함께).
//   옛 키를 먼저 지우면 배포 사이와 옛 코드(고정 revision 배치·worker)의 ON CONFLICT 가 깨진다.
//
// 원칙
//  - 인덱스 추가만. 지금 모든 행이 한 회사(kesi / kesi-group)이고 옛 키가 유일하므로 새 인덱스는 항상 만들어진다.
//  - 대상: 복합 PK 로 바꿀 표(pkAction 'composite …') → (회사 열, PK 열) 고유 인덱스,
//          회사 범위로 바꿀 고유 키(naturalKeys action 'scope') → to 열(부분 인덱스면 같은 WHERE).
//    재무 설치 계약 표·회계 보호 접두어 표(mt1 'defer:MT-F')는 제외 → MT-F.
//  - 적용 스크립트의 회계 보호 검사를 일반 회차로 통과해야 한다 → 동적 SQL 금지, 보호 이름·접두어를 주석까지 쓰지 않는다.
//  - 문장 단위 자동 커밋 + lock_timeout: 표 하나씩 짧게 잠그고, 잠금을 못 얻으면 멈춘다(IF NOT EXISTS 로 재실행 멱등).
//
// 사용: node infra/aws/ops/tenant/build-mt3-sql.mjs   → infra/aws/385_tenant_scoped_keys.sql
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const awsDir = path.resolve(here, "..", "..");
const repoRoot = path.resolve(awsDir, "..", "..");
const registry = JSON.parse(fs.readFileSync(path.resolve(here, "..", "tenant-table-registry.json"), "utf8")).tables;
const outPath = path.join(awsDir, "385_tenant_scoped_keys.sql");

const IDENT = /^[a-z_][a-z0-9_]*$/;
const ident = (n) => {
  if (!IDENT.test(n)) throw new Error(`unexpected identifier: ${n}`);
  return n;
};
// 열 목록: 일반 열은 이름 검사, 식(coalesce(…) 등)은 괄호로 감싼다.
const colSql = (c) => (IDENT.test(c) ? c : `(${c})`);

// 인덱스 이름: <표>_tk_<열들>, 63자를 넘으면 짧은 해시로 줄인다.
function indexName(table, cols) {
  const base = `${table}_tk_${cols.filter((c) => IDENT.test(c) && c !== "tenant_id" && c !== "group_id").join("_")}`;
  if (base.length <= 63 && IDENT.test(base) && cols.every((c) => IDENT.test(c))) return base;
  const h = crypto.createHash("sha1").update(`${table}|${cols.join("|")}`).digest("hex").slice(0, 8);
  return `${table.slice(0, 50)}_tk_${h}`;
}

const items = [];
for (const [table, v] of Object.entries(registry).sort(([a], [b]) => a.localeCompare(b))) {
  if (v.mt1.startsWith("defer") || (v.class !== "T" && v.class !== "P")) continue;
  const scopeCol = v.class === "P" ? "group_id" : "tenant_id";
  if (v.pkAction.startsWith("composite")) {
    const cols = [scopeCol, ...v.pk];
    items.push({ table, cols, where: null, why: `PK (${v.pk.join(", ")})` });
  }
  for (const k of v.naturalKeys) {
    if (k.action !== "scope") continue;
    if (k.to[0] !== scopeCol) throw new Error(`${table}: 범위 열이 ${scopeCol} 가 아님 — ${k.to.join(",")}`);
    items.push({ table, cols: k.to, where: k.where, why: `고유 ${k.name ?? "(" + k.columns.join(", ") + ")"}` });
  }
}

const seen = new Set();
const stmts = [];
for (const it of items) {
  const name = indexName(it.table, it.cols);
  if (seen.has(name)) throw new Error(`인덱스 이름 중복: ${name}`);
  seen.add(name);
  const where = it.where ? ` WHERE ${it.where}` : "";
  stmts.push(`-- ${it.table}: ${it.why}`);
  stmts.push(`CREATE UNIQUE INDEX IF NOT EXISTS ${ident(name)} ON ${ident(it.table)} (${it.cols.map(colSql).join(", ")})${where};`);
}
const tCount = items.filter((i) => i.cols[0] === "tenant_id").length;
const pCount = items.length - tCount;

const lines = [
  "-- 385: 멀티 테넌트 MT-3 1차 — 고유 키 회사 범위화 \"확장\" 단계(새 복합 고유 인덱스 추가, 옛 키와 공존).",
  "--   계획: docs/multi-tenant-ecocnm-blueprint.md §4 MT-3 · 분류: infra/aws/ops/tenant-table-registry.json",
  "--   생성: node infra/aws/ops/tenant/build-mt3-sql.mjs (손으로 고치지 말고 등록부·생성기를 고친 뒤 다시 생성)",
  "--",
  `--   회사 범위(tenant_id, …) ${tCount}개 · 그룹 범위(group_id, …) ${pCount}개. 재무 설치 계약 표 등은 MT-F.`,
  "--",
  "-- 동작 변화 없음: 지금은 모든 행이 한 회사라 옛 키가 유일하면 새 인덱스도 유일하다. 옛 키는 그대로 두므로 옛 코드",
  "--   (고정 revision 배치·worker)의 ON CONFLICT 도 계속 맞는다. 이 파일을 적용한 뒤에 ON CONFLICT 를 바꾼 앱을 배포한다.",
  "--   옛 키 삭제·PK 교체·복합 FK 는 MT-3 2차(수축, 고정 revision 배치를 새 이미지로 재고정한 뒤).",
  "-- 멱등: IF NOT EXISTS. 문장마다 자동 커밋되며 잠금 대기 5초를 넘기면 멈춘다 — 그대로 다시 실행하면 이어서 적용된다.",
  "-- 선행: 383(회사·그룹 열).",
  "",
  "SET lock_timeout = '5s';",
  "",
  ...stmts,
  "",
  "RESET lock_timeout;",
  "",
];
const sql = lines.join("\n");

// ── 자기 검사: 적용 스크립트의 회계 보호 검사에 걸릴 이름·구문이 없어야 한다(build-mt1-sql.mjs 와 같은 규칙) ──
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
console.log(`indexes=${items.length} (tenant ${tCount} · group ${pCount}) · 보호 이름·접두어 언급 0 · 동적 SQL 0`);
console.log(`→ ${path.relative(process.cwd(), outPath)} (${sql.split("\n").length} lines)`);
