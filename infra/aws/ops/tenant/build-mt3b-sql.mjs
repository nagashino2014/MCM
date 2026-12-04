#!/usr/bin/env node
// MT-3 2차 마이그레이션 생성기 — 고유 키 회사 범위화의 "수축" 단계(옛 단일 키 삭제·PK 교체·복합 FK).
// docs/multi-tenant-ecocnm-blueprint.md §4 MT-3. 선행: 385(새 복합 고유 인덱스) + ON CONFLICT 를 바꾼 앱 배포.
//
// 입력
//  - 등록부 tenant-table-registry.json: 복합 PK 대상(pkAction 'composite …')·범위화할 고유 키(naturalKeys action 'scope').
//  - 스테이징 카탈로그 스냅숏 mt3-staging-catalog.json(읽기 전용 조회 결과): 실제 PK·고유 키 이름, 그 키를 가리키는 FK.
//    MT-0 정적 스캔이 270 의 이름 없는 제약 삭제를 놓친 일(12-04)이 있어 이름은 카탈로그에서만 가져온다.
//
// 두 파일로 나눈다
//  - 386: 지금 수축해도 되는 표. 이 표들의 옛 키로 ON CONFLICT 하는 코드는 이미 배포된 앱에 없다.
//  - 387: 옛 코드가 아직 옛 키로 ON CONFLICT 하는 표 — 고정 revision ADT·intel 배치(754 소스로 확인)와
//         시설 품질 worker. **두 스케줄을 새 revision 으로 재고정하고 worker 를 재배포한 뒤에만** 적용한다.
//
// 문장
//  1) 복합 PK: 이름이 같은 385 인덱스를 그대로 PK 로 승격(`ADD CONSTRAINT <385 인덱스> PRIMARY KEY USING INDEX`) —
//     인덱스 이름이 바뀌지 않아 385 를 다시 돌려도 중복 인덱스가 생기지 않는다. 이미 회사 열이 든 PK 면 건너뛴다.
//  2) 그 PK 를 가리키던 FK 는 같은 트랜잭션에서 지우고 (회사 열, 열) 복합 FK 로 다시 단다(NOT VALID → 뒤에서 VALIDATE).
//     ON DELETE SET NULL 은 회사 열까지 비우지 않게 `SET NULL (열)`(PostgreSQL 15+).
//  3) 범위화한 고유 키: 옛 단일 고유 제약·인덱스 삭제(IF EXISTS).
// 원칙: 동적 SQL(EXECUTE·format) 금지 — 조건은 정적 DO 블록의 IF 로. 보호 이름·접두어를 주석까지 쓰지 않는다.
//       문장 단위 자동 커밋 + lock_timeout, 재실행 멱등.
//
// 사용: node infra/aws/ops/tenant/build-mt3b-sql.mjs   → infra/aws/386_tenant_keys_contract.sql, 387_tenant_keys_contract_batch.sql
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const awsDir = path.resolve(here, "..", "..");
const repoRoot = path.resolve(awsDir, "..", "..");
const registry = JSON.parse(fs.readFileSync(path.resolve(here, "..", "tenant-table-registry.json"), "utf8")).tables;
const catalog = JSON.parse(fs.readFileSync(path.join(here, "mt3-staging-catalog.json"), "utf8")).tables;

// 옛 코드가 옛 키로 ON CONFLICT 하는 표 — 387 로 미룬다.
//   고정 revision 754(소스 123fd75e)의 intel-batch·adt-ingest 번들 + 시설 품질 worker(scraper/lib/facility-enrichment).
const LEGACY_WRITERS = {
  ai_settings: "intel 배치",
  intel_settings: "intel 배치",
  intel_signal_feedback: "intel 배치",
  intel_signals: "intel 배치",
  mobile_push_log: "intel 배치",
  adt_attendance_raw: "ADT 배치",
  attendance_daily: "ADT 배치",
  attendance_ignored_emp: "ADT 배치",
  attendance_weekly: "ADT 배치",
  company_annual_holidays: "ADT 배치",
  company_holidays: "ADT 배치",
  facility_quality_profile_cache: "시설 품질 worker",
  facility_quality_source_requests: "시설 품질 worker",
};

const IDENT = /^[a-z_][a-z0-9_]*$/;
const ident = (n) => {
  if (!IDENT.test(n)) throw new Error(`unexpected identifier: ${n}`);
  return n;
};
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;
const sameSet = (a, b) => a.length === b.length && [...a].sort().join(",") === [...b].sort().join(",");
const normExpr = (s) => s.toLowerCase().replace(/::text/g, "").replace(/\s+/g, "");

const targets = Object.entries(registry)
  .filter(([, v]) => !v.mt1.startsWith("defer") && (v.class === "T" || v.class === "P"))
  .filter(([, v]) => v.pkAction.startsWith("composite") || v.naturalKeys.some((k) => k.action === "scope"))
  .map(([t]) => t)
  .sort();

const plan = { now: { pk: [], drops: [], fks: [] }, batch: { pk: [], drops: [], fks: [] } };
for (const t of targets) {
  const reg = registry[t];
  const cat = catalog[t];
  if (!cat || !cat.exists) throw new Error(`카탈로그에 없는 표: ${t}`);
  const bucket = LEGACY_WRITERS[t] ? plan.batch : plan.now;
  const scopeCol = reg.class === "P" ? "group_id" : "tenant_id";
  const tk = (cols) => cat.uniques.find((u) => !u.pk && u.cols[0] === scopeCol && sameSet(u.cols.slice(1).map(normExpr), cols.map(normExpr)));

  if (reg.pkAction.startsWith("composite")) {
    const oldPk = cat.uniques.find((u) => u.pk);
    if (!oldPk || !sameSet(oldPk.cols, reg.pk)) throw new Error(`${t}: 카탈로그 PK 가 등록부와 다름`);
    const neu = tk(reg.pk);
    if (!neu || neu.pred) throw new Error(`${t}: 385 복합 인덱스 없음`);
    bucket.pk.push({ t, scopeCol, oldPk: oldPk.constraint_name, newIdx: neu.index_name });
    for (const f of cat.referencedBy) {
      if (!sameSet(f.to_cols, reg.pk)) continue;
      const hasScope = scopeCol === "group_id" ? f.from_has_group : f.from_has_tenant;
      if (!hasScope) throw new Error(`${t}: ${f.from_table} 에 ${scopeCol} 가 없어 복합 FK 불가`);
      if (f.condeferrable) throw new Error(`${t}: 지연 FK 는 생성기가 다루지 않는다(${f.conname})`);
      bucket.fks.push({ to: t, scopeCol, ...f });
    }
  }
  for (const k of reg.naturalKeys) {
    if (k.action !== "scope") continue;
    const old = cat.uniques.find((u) => !u.pk && (k.name ? u.index_name === k.name : sameSet(u.cols.map(normExpr), k.columns.map(normExpr)) && !u.pred === !k.where));
    if (!old) throw new Error(`${t}: 옛 고유 키 없음 (${k.columns.join(", ")}) — 등록부 확인`);
    if (!tk(k.columns)) throw new Error(`${t}: 385 범위 인덱스 없음 (${k.columns.join(", ")})`);
    // 옛 고유 키를 가리키는 FK 가 있으면 지울 수 없다.
    const dep = cat.referencedBy.find((f) => sameSet(f.to_cols, k.columns));
    if (dep) throw new Error(`${t}: 옛 고유 키를 FK ${dep.conname} 가 가리킨다`);
    bucket.drops.push({ t, name: old.constraint_name ?? old.index_name, isConstraint: !!old.constraint_name, cols: k.columns });
  }
}

const DEL = { a: "", r: " ON DELETE RESTRICT", c: " ON DELETE CASCADE", n: "SETNULL", d: " ON DELETE SET DEFAULT" };
const UPD = { a: "", r: " ON UPDATE RESTRICT", c: " ON UPDATE CASCADE", n: " ON UPDATE SET NULL", d: " ON UPDATE SET DEFAULT" };
const fkName = (f) => {
  const n = `${f.from_table}_${f.from_cols.join("_")}_tk_fkey`;
  return n.length <= 63 ? n : `${f.from_table.slice(0, 40)}_${f.from_cols.join("_").slice(0, 12)}_tk_fkey`;
};
const pkGuard = (t, scopeCol) =>
  `SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = ${lit(t)}::regclass AND i.indisprimary AND a.attname = ${lit(scopeCol)}`;

function pkStmt(p) {
  return [
    `-- ${p.t}: PK ${p.oldPk} → (${p.scopeCol}, …) — 385 인덱스 ${p.newIdx} 를 PK 로`,
    "DO $$",
    "BEGIN",
    `  IF NOT EXISTS (${pkGuard(p.t, p.scopeCol)}) THEN`,
    `    ALTER TABLE ${ident(p.t)} DROP CONSTRAINT ${ident(p.oldPk)}, ADD CONSTRAINT ${ident(p.newIdx)} PRIMARY KEY USING INDEX ${ident(p.newIdx)};`,
    "  END IF;",
    "END $$;",
  ];
}
function fkAddStmt(f) {
  const name = fkName(f);
  const cols = f.from_cols.map(ident);
  const del = DEL[f.confdeltype] === "SETNULL" ? ` ON DELETE SET NULL (${cols.join(", ")})` : DEL[f.confdeltype];
  if (del === undefined || UPD[f.confupdtype] === undefined) throw new Error(`알 수 없는 FK 동작: ${f.conname}`);
  return [
    `-- ${f.from_table}(${f.from_cols.join(", ")}) → ${f.to}: ${f.conname} 를 복합 FK 로`,
    "DO $$",
    "BEGIN",
    `  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = ${lit(name)} AND conrelid = ${lit(f.from_table)}::regclass) THEN`,
    `    ALTER TABLE ${ident(f.from_table)} ADD CONSTRAINT ${ident(name)} FOREIGN KEY (${f.scopeCol}, ${cols.join(", ")}) REFERENCES ${ident(f.to)} (${f.scopeCol}, ${f.to_cols.map(ident).join(", ")})${del}${UPD[f.confupdtype]} NOT VALID;`,
    "  END IF;",
    "END $$;",
  ];
}

function render(kind, p) {
  const isBatch = kind === "batch";
  const file = isBatch ? "387_tenant_keys_contract_batch.sql" : "386_tenant_keys_contract.sql";
  const fkTargets = new Set(p.fks.map((f) => f.to));
  const L = [];
  L.push(
    isBatch
      ? "-- 387: 멀티 테넌트 MT-3 2차 — 고유 키 \"수축\"(배치·worker 가 쓰는 표)."
      : "-- 386: 멀티 테넌트 MT-3 2차 — 고유 키 \"수축\"(옛 단일 키 삭제·PK 를 회사 포함으로·복합 FK).",
    "--   계획: docs/multi-tenant-ecocnm-blueprint.md §4 MT-3 · 분류: infra/aws/ops/tenant-table-registry.json",
    "--   생성: node infra/aws/ops/tenant/build-mt3b-sql.mjs (이름은 스테이징 카탈로그 스냅숏 mt3-staging-catalog.json 에서)",
    "--",
    `--   PK 교체 ${p.pk.length}개 · 옛 고유 키 삭제 ${p.drops.length}개 · 복합 FK ${p.fks.length}개.`,
    "--",
    isBatch
      ? "-- ⚠ 선행(필수): ADT·intel 두 스케줄을 MT-3 1차 이후 revision 으로 재고정(보호 태그 포함)하고 시설 품질 worker 를 재배포한 뒤."
      : "-- 선행: 385 + ON CONFLICT 를 (회사 열, …) 로 바꾼 앱 배포(MT-3 1차). 고정 revision 배치·worker 가 옛 키로 쓰는 표는 387.",
    isBatch
      ? "--   고정 revision 754 의 배치와 옛 worker 는 이 표들에 옛 키로 ON CONFLICT 한다 — 먼저 적용하면 배치가 실패한다."
      : "--   이 표들의 옛 키로 ON CONFLICT 하는 코드는 배포된 앱·배치·worker 어디에도 없다(754 소스 번들로 확인).",
    "-- 동작 변화: 같은 키를 회사마다 따로 가질 수 있게 된다. 지금은 모든 행이 한 회사라 데이터는 그대로다.",
    "-- 멱등: PK·FK 는 DO 블록 조건으로, 삭제는 IF EXISTS. 잠금 대기 5초를 넘기면 멈춘다 — 그대로 다시 실행하면 이어서 적용된다.",
    "-- 되돌리기: 옛 단일 키를 다시 만들면 된다(데이터가 한 회사인 동안). 다른 회사 행이 생긴 뒤에는 되돌릴 수 없다.",
    "",
    "SET lock_timeout = '5s';",
    ""
  );
  if (p.fks.length) {
    L.push("-- ── 1) FK 가 걸린 PK — 한 트랜잭션에서 옛 FK 삭제 → PK 교체 → 복합 FK(NOT VALID) ──", "BEGIN;");
    for (const f of p.fks) L.push(`ALTER TABLE ${ident(f.from_table)} DROP CONSTRAINT IF EXISTS ${ident(f.conname)};`);
    for (const pk of p.pk.filter((x) => fkTargets.has(x.t))) L.push(...pkStmt(pk));
    for (const f of p.fks) L.push(...fkAddStmt(f));
    L.push("COMMIT;", "");
    L.push("-- 복합 FK 검증(기존 행 검사, 쓰기를 막지 않는 잠금)");
    for (const f of p.fks) L.push(`ALTER TABLE ${ident(f.from_table)} VALIDATE CONSTRAINT ${ident(fkName(f))};`);
    L.push("");
  }
  const rest = p.pk.filter((x) => !fkTargets.has(x.t));
  if (rest.length) {
    L.push(`-- ── 2) 나머지 PK 교체 ${rest.length}개 ──`);
    for (const pk of rest) L.push(...pkStmt(pk));
    L.push("");
  }
  if (p.drops.length) {
    L.push(`-- ── 3) 범위화한 고유 키의 옛 단일 키 삭제 ${p.drops.length}개 ──`);
    for (const d of p.drops) {
      L.push(`-- ${d.t}: (${d.cols.join(", ")})`);
      L.push(d.isConstraint ? `ALTER TABLE ${ident(d.t)} DROP CONSTRAINT IF EXISTS ${ident(d.name)};` : `DROP INDEX IF EXISTS ${ident(d.name)};`);
    }
    L.push("");
  }
  L.push("RESET lock_timeout;", "");
  return { file, sql: L.join("\n") };
}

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
for (const [kind, p] of Object.entries(plan)) {
  const { file, sql } = render(kind, p);
  const problems = [];
  for (const tok of sql.match(/[A-Za-z_][A-Za-z0-9_$]*/g) ?? []) {
    const t = tok.toLowerCase();
    if (names.has(t)) problems.push(`보호 이름 언급: ${tok}`);
    for (const pre of prefixes) if (t.startsWith(pre)) problems.push(`보호 접두어 언급: ${tok}`);
  }
  if (/\bEXECUTE\b|\bformat\s*\(|\bset_config\b|^\s*\\/im.test(sql)) problems.push("동적 SQL·set_config·psql 메타 명령 금지");
  if (/\r(?!\n)/.test(sql)) problems.push("단독 CR");
  if (problems.length) {
    console.error(file + "\n" + [...new Set(problems)].join("\n"));
    process.exit(1);
  }
  fs.writeFileSync(path.join(awsDir, file), sql, "utf8");
  console.log(`${file}: PK ${p.pk.length} · 옛 키 삭제 ${p.drops.length} · 복합 FK ${p.fks.length} · 보호 이름·접두어 0 · 동적 SQL 0`);
}
