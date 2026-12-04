#!/usr/bin/env node
// MT-0 멀티 테넌트 인벤토리 — 앱 코드 정적 점검(docs/multi-tenant-ecocnm-blueprint.md §4 MT-0 2~4·§6-1).
//
// frontend/{lib,app,components} + instrumentation.ts + scraper/lib 를 읽어
//   1) ON CONFLICT 대상 → 등록부(tenant-table-registry.json)의 키 처리와 대조(MT-3 에서 고칠 곳)
//   2) 회사 데이터를 모듈 전역에 캐시하는 곳(MT-2 에서 테넌트별 키로)
//   3) 풀 직접 사용(getPgPool·pool.query) — getDb 관문 우회
//   4) 회사명·고정 ID(frm-*, tpl-*, KESI 부서 ID) 하드코딩
//   5) 계약 대분류 이름 분기(§6-1)
//   6) 세션 없이 도는 내부 틱
// 을 모은다. 파일만 읽는다.
//
// 사용: node infra/aws/ops/tenant/scan-code.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..", "..", "..", "..");
const registry = JSON.parse(fs.readFileSync(path.resolve(here, "..", "tenant-table-registry.json"), "utf8")).tables;
const outPath = path.join(here, "code-inventory.json");

const roots = ["frontend/lib", "frontend/app", "frontend/components", "frontend/instrumentation.ts", "scraper/lib"];
const files = [];
function walk(p) {
  const abs = path.join(repo, p);
  if (!fs.existsSync(abs)) return;
  const st = fs.statSync(abs);
  if (st.isFile()) { if (/\.(ts|tsx|mjs|js)$/.test(p)) files.push(p); return; }
  for (const name of fs.readdirSync(abs)) {
    if (name === "node_modules" || name === ".next" || name === "dist") continue;
    walk(path.posix.join(p, name));
  }
}
roots.forEach(walk);

const rel = (f) => f.replace(/\\/g, "/");
const lineOf = (text, idx) => text.slice(0, idx).split("\n").length;

const onConflict = [];
const caches = [];
const rawPool = [];
const hardcoded = { companyName: [], fixedIds: {}, kesiDeptIds: [] };
const categoryLabelBranches = [];
const ticks = [];

const KESI_CATEGORY_LABELS = ["통합허가", "장외&화관법", "HAPs", "ESG탄소중립"];
const KESI_DEPT_IDS = ["integrated-env-1", "integrated-env-2", "ulsan-branch", "chemical-safety", "carbon-neutral-lab", "sales-management"];

for (const f of files) {
  const text = fs.readFileSync(path.join(repo, f), "utf8");
  const usesDb = /from\s+["']@\/lib\/db["']|getDb\(|withDbWrite\(|withDbRead\(/.test(text);

  // 1) ON CONFLICT
  const re = /ON\s+CONFLICT\s*(?:\(([^)]*(?:\([^)]*\)[^)]*)*)\)|ON\s+CONSTRAINT\s+(\w+))?/gi;
  let m;
  while ((m = re.exec(text))) {
    const before = text.slice(Math.max(0, m.index - 4000), m.index);
    const ins = [...before.matchAll(/INSERT\s+INTO\s+(?:public\.)?"?(\w+)"?/gi)].pop();
    const table = ins ? ins[1].toLowerCase() : null;
    const target = m[1] ? m[1].split(",").map((c) => c.trim().toLowerCase().replace(/\s+/g, " ")) : m[2] ? [`constraint:${m[2]}`] : [];
    const reg = table ? registry[table] : null;
    let action = "unknown-table";
    if (reg) {
      const joined = target.join("+");
      const key = reg.naturalKeys.find((k) => k.columns.join("+") === joined);
      // MT-3 에서 이미 회사·그룹 열을 붙인 대상: 범위화된 고유 키 또는 복합 PK 와 같으면 "scoped".
      const scopeCol = reg.class === "P" ? "group_id" : "tenant_id";
      const scopedKey = target[0] === scopeCol && (
        reg.naturalKeys.some((k) => k.action === "scope" && k.to.join("+") === joined) ||
        (reg.pkAction.startsWith("composite") && [scopeCol, ...reg.pk].join("+") === joined));
      if (reg.class === "G" || reg.class === "S") action = `class-${reg.class}`;
      else if (scopedKey) action = "scoped";
      else if (key) action = key.action === "scope" ? `change → (${key.to.join(", ")})` : key.action;
      else if (target.length && target.join(",") === reg.pk.join(",")) action = reg.pkAction.startsWith("composite") ? `change → ${reg.pkAction.split(" — ")[0].replace("composite ", "")}` : "pk-safe";
      else if (!target.length) action = "no-target (DO NOTHING 전체) — 검토";
      else action = "target-not-in-registry — 검토";
    }
    onConflict.push({ file: rel(f), line: lineOf(text, m.index), table, target, action });
  }

  // 2) 모듈 전역 캐시(DB 를 쓰는 파일만 — 회사 데이터 후보)
  if (usesDb) {
    const cre = /^(?:let|const)\s+(\w*(?:[cC]ache|[sS]napshot|[mM]emo)\w*)\b[^\n]*/gm;
    while ((m = cre.exec(text))) caches.push({ file: rel(f), line: lineOf(text, m.index), name: m[1], decl: m[0].slice(0, 140) });
    if (/set\w*Snapshot\(/.test(text)) caches.push({ file: rel(f), line: 0, name: "(set…Snapshot 호출)", decl: "전역 스냅샷 갱신" });
  }

  // 3) 풀 직접 사용
  if (!/frontend\/lib\/db(-postgres)?\.ts$/.test(rel(f))) {
    const pre = /getPgPool\(|new\s+Pool\(|\bpool\.query\(/g;
    while ((m = pre.exec(text))) rawPool.push({ file: rel(f), line: lineOf(text, m.index), what: m[0] });
  }

  // 4) 하드코딩
  for (const mm of text.matchAll(/한국환경안전연구원/g)) hardcoded.companyName.push({ file: rel(f), line: lineOf(text, mm.index) });
  for (const mm of text.matchAll(/["'`]((?:frm|tpl)-[a-z0-9-]+)["'`]/g)) {
    (hardcoded.fixedIds[mm[1]] ||= new Set()).add(rel(f));
  }
  for (const id of KESI_DEPT_IDS) {
    for (const mm of text.matchAll(new RegExp(`["'\`]${id}["'\`]`, "g"))) hardcoded.kesiDeptIds.push({ file: rel(f), line: lineOf(text, mm.index), id });
  }

  // 5) 계약 대분류 이름 분기 — 맵 키·비교·배열에 KESI 대분류 이름이 문자열로 등장
  if (!/lib\/contracts\/service-(options|categories)\.ts$/.test(rel(f))) {
    for (const label of KESI_CATEGORY_LABELS) {
      const esc = label.replace(/[&]/g, "\\&");
      const lre = new RegExp(`(?:["'\`]${esc}["'\`]|\\b${esc}\\s*:)`, "g");
      for (const mm of text.matchAll(lre)) categoryLabelBranches.push({ file: rel(f), line: lineOf(text, mm.index), label });
    }
  }

  // 6) 내부 틱
  if (/frontend\/app\/api\/internal\/[^/]+\/route\.ts$/.test(rel(f))) ticks.push({ file: rel(f), usesDb, crossTenantLoopNeeded: usesDb });
}

const groupByFile = (rows) => {
  const g = {};
  for (const r of rows) (g[r.file] ||= []).push(r.line);
  return Object.fromEntries(Object.entries(g).sort((a, b) => b[1].length - a[1].length));
};

const ocSummary = {};
for (const o of onConflict) {
  const k = o.action.startsWith("change") ? "change" : o.action;
  ocSummary[k] = (ocSummary[k] || 0) + 1;
}

const out = {
  generatedAt: new Date().toISOString(),
  filesScanned: files.length,
  onConflict: { summary: ocSummary, needChange: onConflict.filter((o) => o.action.startsWith("change")), review: onConflict.filter((o) => /검토|unknown/.test(o.action)) },
  moduleCaches: caches,
  rawPoolUsage: rawPool,
  hardcoded: {
    companyName: groupByFile(hardcoded.companyName),
    fixedIds: Object.fromEntries(Object.entries(hardcoded.fixedIds).map(([k, v]) => [k, [...v].sort()])),
    kesiDeptIds: groupByFile(hardcoded.kesiDeptIds),
  },
  contractCategoryLabelBranches: groupByFile(categoryLabelBranches),
  internalTicks: ticks,
};
fs.writeFileSync(outPath, JSON.stringify(out, null, 2) + "\n");
console.log(`files=${files.length} onConflict=${onConflict.length} ${JSON.stringify(ocSummary)}`);
console.log(`moduleCaches=${caches.length} rawPool=${rawPool.length} companyName=${hardcoded.companyName.length}(${Object.keys(out.hardcoded.companyName).length} files) fixedIds=${Object.keys(out.hardcoded.fixedIds).length} kesiDeptIds=${hardcoded.kesiDeptIds.length} categoryLabels=${categoryLabelBranches.length}(${Object.keys(out.contractCategoryLabelBranches).length} files) ticks=${ticks.length}`);
console.log(`→ ${path.relative(process.cwd(), outPath)}`);
