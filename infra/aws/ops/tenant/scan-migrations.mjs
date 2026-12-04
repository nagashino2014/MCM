#!/usr/bin/env node
// MT-0 멀티 테넌트 인벤토리 — 마이그레이션 SQL 정적 파서(docs/multi-tenant-ecocnm-blueprint.md §4 MT-0).
//
// infra/aws/NNN_*.sql 을 파일명 순서로 읽어 표·열·PK·UNIQUE(부분 고유 포함)·FK·인덱스·함수·뷰·트리거를 모은다.
// 정적 분석이라 DO $$ … EXECUTE format(…) 로 동적으로 만든 객체는 놓칠 수 있다 — 최종 판정은 스테이징
// pg_catalog 조회(staging-catalog.sql)와 대조한다. DB 에 접속하지 않으며 파일만 읽는다.
//
// 사용: node infra/aws/ops/tenant/scan-migrations.mjs [--out <json>]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(here, "..", "..");
const outArg = process.argv.indexOf("--out");
const outPath = outArg > 0 ? path.resolve(process.argv[outArg + 1]) : path.join(here, "schema-inventory.json");

/** 주석 제거 — 문자열 리터럴·달러 인용 안의 `--` 는 보존한다. */
function stripComments(sql) {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    const n = sql[i + 1];
    if (c === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") { j += 2; continue; }
        if (sql[j] === "'") break;
        j++;
      }
      out += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (c === "$") {
      const m = /^\$[A-Za-z_]*\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        const end = sql.indexOf(tag, i + tag.length);
        const stop = end < 0 ? sql.length : end + tag.length;
        // 달러 인용 본문(함수·DO 블록)도 주석을 지운 채 남겨 안쪽 DDL 을 잡는다.
        out += tag + stripComments(sql.slice(i + tag.length, end < 0 ? sql.length : end)) + (end < 0 ? "" : tag);
        i = stop;
        continue;
      }
    }
    if (c === "-" && n === "-") {
      while (i < sql.length && sql[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && n === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end < 0 ? sql.length : end + 2;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** 여는 괄호 위치에서 짝이 맞는 닫는 괄호까지의 본문을 돌려준다. */
function balanced(text, openIdx) {
  let depth = 0;
  let inStr = false;
  for (let i = openIdx; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === "'" && text[i + 1] === "'") { i++; continue; }
      if (c === "'") inStr = false;
      continue;
    }
    if (c === "'") { inStr = true; continue; }
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) return { body: text.slice(openIdx + 1, i), end: i };
    }
  }
  return null;
}

/** 최상위 쉼표로 나눈다(괄호·문자열 안 쉼표 무시). */
function splitTop(body) {
  const parts = [];
  let depth = 0;
  let inStr = false;
  let cur = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (inStr) {
      cur += c;
      if (c === "'" && body[i + 1] === "'") { cur += body[++i]; continue; }
      if (c === "'") inStr = false;
      continue;
    }
    if (c === "'") { inStr = true; cur += c; continue; }
    if (c === "(") depth++;
    if (c === ")") depth--;
    if (c === "," && depth === 0) { parts.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

const ident = (s) => s.replace(/"/g, "").replace(/^public\./i, "").toLowerCase();
const cols = (s) => s.split(",").map((x) => ident(x.trim().split(/\s+/)[0])).filter(Boolean);

const tables = new Map(); // name -> { columns: Map, pk, uniques[], fks[], createdIn, alteredIn:Set, dropped }
const indexes = new Map(); // name -> { table, unique, columns, where, file }
const functions = new Map(); // name -> { file, securityDefiner, language, returnsTrigger, mentions:Set }
const views = new Map();
const triggers = [];
const policies = [];

function table(name, file) {
  if (!tables.has(name)) {
    tables.set(name, { name, columns: new Map(), pk: null, uniques: [], fks: [], createdIn: file, alteredIn: new Set(), dropped: null, rls: false });
  }
  return tables.get(name);
}

function parseColumnOrConstraint(t, part, file) {
  const p = part.replace(/\s+/g, " ").trim();
  const upper = p.toUpperCase();
  const cm = /^CONSTRAINT\s+("?[\w]+"?)\s+(.*)$/i.exec(p);
  const body = cm ? cm[2] : p;
  const bodyUpper = body.toUpperCase();
  if (bodyUpper.startsWith("PRIMARY KEY")) {
    const m = /PRIMARY KEY\s*\(([^)]*)\)/i.exec(body);
    if (m) t.pk = { columns: cols(m[1]), file };
    return;
  }
  if (bodyUpper.startsWith("UNIQUE")) {
    const m = /UNIQUE\s*(?:NULLS\s+(?:NOT\s+)?DISTINCT\s*)?\(([^)]*)\)/i.exec(body);
    if (m) t.uniques.push({ name: cm ? ident(cm[1]) : null, columns: cols(m[1]), where: null, file, kind: "constraint" });
    return;
  }
  if (bodyUpper.startsWith("FOREIGN KEY")) {
    const m = /FOREIGN KEY\s*\(([^)]*)\)\s*REFERENCES\s+([\w."]+)\s*(?:\(([^)]*)\))?(.*)$/i.exec(body);
    if (m) t.fks.push({ columns: cols(m[1]), refTable: ident(m[2]), refColumns: m[3] ? cols(m[3]) : null, onDelete: (/ON DELETE (CASCADE|SET NULL|RESTRICT|NO ACTION|SET DEFAULT)/i.exec(m[4]) || [])[1] || null, file });
    return;
  }
  if (bodyUpper.startsWith("CHECK") || bodyUpper.startsWith("EXCLUDE") || upper.startsWith("LIKE ")) return;
  // 열 정의
  const m = /^("?[\w]+"?)\s+(.*)$/.exec(p);
  if (!m) return;
  const colName = ident(m[1]);
  const rest = m[2];
  const typeMatch = /^([\w\s\[\]().,]+?)(?=\s+(?:NOT|NULL|DEFAULT|PRIMARY|UNIQUE|REFERENCES|CHECK|CONSTRAINT|GENERATED|COLLATE)\b|$)/i.exec(rest);
  const type = (typeMatch ? typeMatch[1] : rest.split(" ")[0]).trim().toLowerCase();
  const def = (/DEFAULT\s+(.+?)(?=\s+(?:NOT NULL|NULL|PRIMARY|UNIQUE|REFERENCES|CHECK|CONSTRAINT|GENERATED)\b|$)/i.exec(rest) || [])[1] || null;
  t.columns.set(colName, { type, notNull: /NOT NULL/i.test(rest) || /PRIMARY KEY/i.test(rest), default: def, file });
  if (/PRIMARY KEY/i.test(rest)) t.pk = { columns: [colName], file };
  if (/\bUNIQUE\b/i.test(rest)) t.uniques.push({ name: null, columns: [colName], where: null, file, kind: "inline" });
  const ref = /REFERENCES\s+([\w."]+)\s*(?:\(([^)]*)\))?(.*)$/i.exec(rest);
  if (ref) t.fks.push({ columns: [colName], refTable: ident(ref[1]), refColumns: ref[2] ? cols(ref[2]) : null, onDelete: (/ON DELETE (CASCADE|SET NULL|RESTRICT|NO ACTION|SET DEFAULT)/i.exec(ref[3]) || [])[1] || null, file });
}

function parseAlter(name, actions, file) {
  const t = table(name, file);
  t.alteredIn.add(file);
  for (const raw of splitTop(actions)) {
    const a = raw.replace(/\s+/g, " ").trim();
    let m;
    if ((m = /^ADD\s+COLUMN\s+(?:IF NOT EXISTS\s+)?(.*)$/i.exec(a)) || (/^ADD\s+(?!CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK)/i.test(a) && (m = /^ADD\s+(?:IF NOT EXISTS\s+)?(.*)$/i.exec(a)))) {
      parseColumnOrConstraint(t, m[1], file);
    } else if ((m = /^ADD\s+(.*)$/i.exec(a))) {
      parseColumnOrConstraint(t, m[1], file);
    } else if ((m = /^DROP\s+COLUMN\s+(?:IF EXISTS\s+)?("?\w+"?)/i.exec(a))) {
      t.columns.delete(ident(m[1]));
    } else if ((m = /^DROP\s+CONSTRAINT\s+(?:IF EXISTS\s+)?("?\w+"?)/i.exec(a))) {
      const cn = ident(m[1]);
      // 이름 없이 만든 UNIQUE 는 PostgreSQL 기본 이름(<표>_<열들>_key)으로 지운다(270 quote_rate_sets 가 그 예).
      const pgName = (u) => u.name ?? `${t.name}_${u.columns.join("_")}_key`.slice(0, 63);
      t.uniques = t.uniques.filter((u) => pgName(u) !== cn);
      if (cn.endsWith("_pkey")) t.pk = null;
    } else if ((m = /^RENAME\s+COLUMN\s+("?\w+"?)\s+TO\s+("?\w+"?)/i.exec(a))) {
      const from = ident(m[1]);
      const to = ident(m[2]);
      if (t.columns.has(from)) { t.columns.set(to, t.columns.get(from)); t.columns.delete(from); }
    } else if ((m = /^RENAME\s+TO\s+("?[\w.]+"?)/i.exec(a))) {
      const to = ident(m[1]);
      tables.delete(name);
      t.name = to;
      tables.set(to, t);
    } else if (/^ENABLE ROW LEVEL SECURITY/i.test(a)) {
      t.rls = true;
    }
  }
}

const files = fs.readdirSync(migrationsDir).filter((f) => /^\d{3}_.*\.sql$/.test(f)).sort();
for (const file of files) {
  const sql = stripComments(fs.readFileSync(path.join(migrationsDir, file), "utf8"));

  // CREATE TABLE
  const ctRe = /CREATE\s+(?:UNLOGGED\s+|TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w."]+)\s*\(/gi;
  let m;
  while ((m = ctRe.exec(sql))) {
    if (/CREATE\s+TEMP(?:ORARY)?\s+TABLE/i.test(m[0])) continue; // 표 이름의 'template' 은 임시 표가 아니다
    const name = ident(m[1]);
    const b = balanced(sql, m.index + m[0].length - 1);
    if (!b) continue;
    const t = table(name, file);
    t.dropped = null;
    for (const part of splitTop(b.body)) parseColumnOrConstraint(t, part, file);
  }

  // ALTER TABLE
  const atRe = /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?([\w."]+)\s+([\s\S]*?);/gi;
  while ((m = atRe.exec(sql))) {
    const name = ident(m[1]);
    if (/^(ALTER\s+COLUMN|OWNER|SET\s|RESET|CLUSTER|FORCE ROW)/i.test(m[2].trim()) && !/,\s*(ADD|DROP|RENAME)/i.test(m[2])) {
      table(name, file).alteredIn.add(file);
      continue;
    }
    parseAlter(name, m[2], file);
  }

  // CREATE INDEX
  const ciRe = /CREATE\s+(UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?("?[\w]+"?)?\s*ON\s+(?:ONLY\s+)?([\w."]+)\s*(?:USING\s+\w+\s*)?\(/gi;
  while ((m = ciRe.exec(sql))) {
    const b = balanced(sql, m.index + m[0].length - 1);
    if (!b) continue;
    const after = sql.slice(b.end + 1, b.end + 400);
    const where = (/^\s*(?:INCLUDE\s*\([^)]*\)\s*)?(?:WITH\s*\([^)]*\)\s*)?WHERE\s+([\s\S]*?);/i.exec(after) || [])[1] || null;
    const idx = { name: m[2] ? ident(m[2]) : null, table: ident(m[3]), unique: Boolean(m[1]), columns: splitTop(b.body).map((x) => x.trim().replace(/\s+/g, " ").toLowerCase()), where: where ? where.replace(/\s+/g, " ").trim() : null, file };
    if (idx.name) indexes.set(idx.name, idx);
    if (idx.unique) table(idx.table, file).uniques.push({ name: idx.name, columns: idx.columns.map((c) => c.replace(/"/g, "")), where: idx.where, file, kind: "index" });
  }

  // DROP INDEX
  const diRe = /DROP\s+INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+EXISTS\s+)?([\w.",\s]+?);/gi;
  while ((m = diRe.exec(sql))) {
    for (const n of m[1].split(",").map((x) => ident(x.trim())).filter(Boolean)) {
      const idx = indexes.get(n);
      if (idx) {
        const t = tables.get(idx.table);
        if (t) t.uniques = t.uniques.filter((u) => u.name !== n);
        indexes.delete(n);
      }
    }
  }

  // DROP TABLE
  const dtRe = /DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([\w.",\s]+?)(?:\s+CASCADE|\s+RESTRICT)?\s*;/gi;
  while ((m = dtRe.exec(sql))) {
    for (const n of m[1].split(",").map((x) => ident(x.trim())).filter(Boolean)) {
      const t = tables.get(n);
      if (t) t.dropped = file;
    }
  }

  // FUNCTION
  const fnRe = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([\w."]+)\s*\(/gi;
  while ((m = fnRe.exec(sql))) {
    const name = ident(m[1]);
    const head = sql.slice(m.index, m.index + 4000);
    const bodyStart = head.search(/AS\s+\$[A-Za-z_]*\$/i);
    let body = "";
    if (bodyStart >= 0) {
      const tagM = /\$[A-Za-z_]*\$/.exec(head.slice(bodyStart));
      const abs = m.index + bodyStart + tagM.index;
      const end = sql.indexOf(tagM[0], abs + tagM[0].length);
      body = sql.slice(abs, end < 0 ? abs + 2000 : end);
    }
    const tail = sql.slice(m.index, m.index + 200 + (body.length || 0) + 400);
    functions.set(name, {
      file,
      securityDefiner: /SECURITY\s+DEFINER/i.test(tail),
      returnsTrigger: /RETURNS\s+trigger/i.test(head.slice(0, 600)),
      language: (/LANGUAGE\s+(\w+)/i.exec(tail) || [])[1]?.toLowerCase() ?? null,
      body,
    });
  }

  // VIEW
  const vRe = /CREATE\s+(?:OR\s+REPLACE\s+)?(MATERIALIZED\s+)?VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w."]+)/gi;
  while ((m = vRe.exec(sql))) views.set(ident(m[2]), { file, materialized: Boolean(m[1]) });

  // TRIGGER
  const tRe = /CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+("?\w+"?)[\s\S]*?\bON\s+([\w."]+)[\s\S]*?EXECUTE\s+(?:FUNCTION|PROCEDURE)\s+([\w."]+)/gi;
  while ((m = tRe.exec(sql))) triggers.push({ name: ident(m[1]), table: ident(m[2]), fn: ident(m[3]), file });

  // POLICY
  const pRe = /CREATE\s+POLICY\s+("?\w+"?)\s+ON\s+([\w."]+)/gi;
  while ((m = pRe.exec(sql))) policies.push({ name: ident(m[1]), table: ident(m[2]), file });
}

// 함수 본문이 참조하는 표(RLS 아래에서 동작이 바뀌는지 점검용)
const liveTables = [...tables.values()].filter((t) => !t.dropped);
const tableNames = new Set(liveTables.map((t) => t.name));
const fnOut = {};
for (const [name, f] of functions) {
  const refs = new Set();
  const re = /\b(?:FROM|JOIN|INTO|UPDATE|DELETE\s+FROM|TABLE)\s+(?:ONLY\s+)?(?:public\.)?"?(\w+)"?/gi;
  let mm;
  while ((mm = re.exec(f.body))) {
    const n = mm[1].toLowerCase();
    if (tableNames.has(n)) refs.add(n);
  }
  fnOut[name] = { file: f.file, securityDefiner: f.securityDefiner, returnsTrigger: f.returnsTrigger, language: f.language, tables: [...refs].sort() };
}

const out = {
  generatedAt: new Date().toISOString(),
  source: "infra/aws/NNN_*.sql 정적 파싱 — 동적 DDL 은 누락 가능, 스테이징 pg_catalog 와 대조 필요",
  migrationFiles: files.length,
  tables: Object.fromEntries(
    liveTables
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((t) => [
        t.name,
        {
          createdIn: t.createdIn,
          alteredIn: [...t.alteredIn].sort(),
          columns: Object.fromEntries([...t.columns].map(([k, v]) => [k, { type: v.type, notNull: v.notNull, default: v.default }])),
          pk: t.pk?.columns ?? null,
          uniques: t.uniques.map((u) => ({ name: u.name, columns: u.columns, where: u.where, kind: u.kind, file: u.file })),
          fks: t.fks.map((f) => ({ columns: f.columns, refTable: f.refTable, refColumns: f.refColumns, onDelete: f.onDelete })),
          rls: t.rls,
        },
      ])
  ),
  droppedTables: [...tables.values()].filter((t) => t.dropped).map((t) => ({ name: t.name, droppedIn: t.dropped })),
  functions: fnOut,
  views: Object.fromEntries(views),
  triggers,
  policies,
};

fs.writeFileSync(outPath, JSON.stringify(out, null, 2) + "\n");
const fkCount = liveTables.reduce((s, t) => s + t.fks.length, 0);
const uqCount = liveTables.reduce((s, t) => s + t.uniques.length, 0);
console.log(`files=${files.length} tables=${liveTables.length} dropped=${out.droppedTables.length} uniques=${uqCount} fks=${fkCount} functions=${functions.size} views=${views.size} triggers=${triggers.length} policies=${policies.length}`);
console.log(`→ ${path.relative(process.cwd(), outPath)}`);
