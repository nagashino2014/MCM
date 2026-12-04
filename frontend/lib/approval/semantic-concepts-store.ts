import { getDb, rowsToObjects, withDbWrite } from "@/lib/db";
import type { SemanticConceptItem } from "@/lib/approval/semantic-concepts";

/*
 * 시맨틱 개념 사전 DB 접근(서버 전용) — 조회/저장. 타입·시드·순수 조회는 semantic-concepts.ts.
 * ⚠ 클라이언트 컴포넌트에서 이 파일을 import 하지 말 것(pg 가 번들에 끌려 들어감).
 */

function mapRow(r: Record<string, unknown>): SemanticConceptItem {
  return {
    key: String(r.key ?? ""),
    label: String(r.label ?? ""),
    group: String(r.group_name ?? ""),
    appliesTo: String(r.applies_to ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    auto: Number(r.auto ?? 0) === 1,
    sortOrder: Number(r.sort_order ?? 0),
    active: Number(r.active ?? 1) === 1,
  };
}

/** 전체 카탈로그 조회(정렬순). activeOnly = 빌더 드롭다운용(비활성 제외). */
export async function listSemanticConcepts(activeOnly = false): Promise<SemanticConceptItem[]> {
  const db = await getDb();
  const rows = rowsToObjects(
    await db.exec(`SELECT * FROM semantic_concepts ${activeOnly ? "WHERE active = 1" : ""} ORDER BY sort_order, key`)
  );
  return rows.map(mapRow);
}

/** 카탈로그 전체 교체 저장(admin) — 받은 목록으로 upsert 후 빠진 key 삭제. */
export async function saveSemanticConcepts(items: SemanticConceptItem[], _actorUserId: string): Promise<number> {
  // 부적격 항목을 조용히 버리면 아래 '목록 밖 key 삭제'가 그 개념을 지운다 — 하나라도 있으면 저장 전체를 거부한다.
  const seen = new Set<string>();
  const problems: string[] = [];
  items.forEach((it, i) => {
    const k = it.key.trim();
    const label = `${i + 1}번째 항목${k ? `(${k})` : ""}`;
    if (!k || !/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)?$/.test(k)) problems.push(`${label}: 키는 영문 소문자로 시작하는 소문자·숫자·_ (그룹.이름 가능)`);
    else if (seen.has(k)) problems.push(`${label}: 키 중복`);
    if (!it.label.trim()) problems.push(`${label}: 라벨 없음`);
    if (!it.group.trim()) problems.push(`${label}: 그룹 없음`);
    if (k) seen.add(k);
  });
  if (problems.length) throw Object.assign(new Error(`저장하지 않았습니다 — ${problems.slice(0, 5).join(" / ")}${problems.length > 5 ? ` 외 ${problems.length - 5}건` : ""}`), { status: 400 });
  const valid = items;
  if (!valid.length) throw new Error("저장할 유효한 항목이 없습니다.");
  const now = new Date().toISOString();
  await withDbWrite(async (txn) => {
    for (let i = 0; i < valid.length; i++) {
      const it = valid[i];
      await txn.run(
        `INSERT INTO semantic_concepts (key, label, group_name, applies_to, auto, sort_order, active, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
         ON CONFLICT (tenant_id, key) DO UPDATE SET
           label = EXCLUDED.label, group_name = EXCLUDED.group_name, applies_to = EXCLUDED.applies_to,
           auto = EXCLUDED.auto, sort_order = EXCLUDED.sort_order, active = EXCLUDED.active, updated_at = EXCLUDED.updated_at`,
        [it.key.trim(), it.label.trim(), it.group.trim(), it.appliesTo.join(","), it.auto ? 1 : 0, i, it.active ? 1 : 0, now]
      );
    }
    await txn.run(`DELETE FROM semantic_concepts WHERE key <> ALL($1::text[])`, [valid.map((it) => it.key.trim())]);
  });
  return valid.length;
}
