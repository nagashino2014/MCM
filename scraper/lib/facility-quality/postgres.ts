import { Pool } from "pg";
import type { Database, Transaction } from "./store";

function requiredDatabaseRole(): string | null {
  const expected = process.env.MCM_DB_EXPECTED_ROLE?.trim() ?? "";
  const required = process.env.NODE_ENV === "production" || process.env.MCM_DB_ROLE_REQUIRED === "true";
  if (!expected) {
    if (required) throw new Error("MCM_DB_EXPECTED_ROLE is required for this database client.");
    return null;
  }
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(expected)) throw new Error("MCM_DB_EXPECTED_ROLE is invalid.");
  return expected;
}

export async function assertQualityDatabaseRole(client: {
  query(sql: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}): Promise<void> {
  const expected = requiredDatabaseRole();
  if (!expected) return;
  const result = await client.query("SELECT current_user::text AS current_user, session_user::text AS session_user");
  const row = result.rows[0];
  if (row?.current_user !== expected || row?.session_user !== expected) {
    throw new Error(`Database role mismatch: expected ${expected}.`);
  }
}

/**
 * 멀티 테넌트(MT-4, 390·392): 워커 연결도 앱처럼 회사·그룹 세션 값(app.tenant_id·app.group_id)을 맞춘다.
 *   392(엄격 전환) 뒤에는 값이 없는 연결이 그룹 공유 표를 한 줄도 못 읽고 쓰지도 못한다.
 *   작업 메시지에 실린 회사(next 가 요청한 회사)로 맞추고, 없으면 MCM_TENANT_ID·MCM_GROUP_ID 또는 기존 회사(kesi).
 *   워커 역할은 tenants 표를 읽을 수 없어 그룹도 메시지·환경에서 받는다.
 */
export interface QualityTenant { tenantId: string; groupId: string }

/** tenants.tenant_id·group_id CHECK 제약(383)과 같은 규칙. */
const TENANT_ID_RE = /^[a-z][a-z0-9-]{1,31}$/;

export function qualityTenant(tenantId?: unknown, groupId?: unknown): QualityTenant {
  // 메시지에 회사가 있으면 그룹도 메시지 값만 쓴다(환경 값과 섞지 않는다).
  const fromMessage = tenantId != null;
  const t = fromMessage ? tenantId : (process.env.MCM_TENANT_ID?.trim() || "kesi");
  const g = (fromMessage ? groupId : process.env.MCM_GROUP_ID?.trim()) || (t === "kesi" ? "kesi-group" : "");
  if (typeof t !== "string" || !TENANT_ID_RE.test(t)) throw new Error("Invalid tenant ID.");
  if (typeof g !== "string" || !TENANT_ID_RE.test(g)) throw new Error("Invalid group ID.");
  return { tenantId: t, groupId: g };
}

type PoolClientLike = { query(sql: string, values?: unknown[]): Promise<any>; release(err?: Error | boolean): void };

export function connectQualityDb(tenant: QualityTenant = qualityTenant()) {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4,
    application_name: process.env.PGAPPNAME || "mcm-quality-worker",
    ssl: process.env.PGSSL === "disable" ? false : { rejectUnauthorized: process.env.PGSSL_REJECT_UNAUTHORIZED === "true" } });
  const ready = assertQualityDatabaseRole(pool);
  // 연결마다 한 번(세션 범위 set_config — 트랜잭션 밖에서 맞춘다).
  const applied = new WeakSet<object>();
  const borrow = async (): Promise<PoolClientLike> => {
    await ready;
    const client = await pool.connect();
    if (!applied.has(client)) {
      try { await client.query("SELECT set_config('app.tenant_id', $1, false), set_config('app.group_id', $2, false)", [tenant.tenantId, tenant.groupId]); }
      catch (e) { client.release(e as Error); throw e; }
      applied.add(client);
    }
    return client;
  };
  const wrap = (client: { query(sql: string, values?: unknown[]): Promise<any> }): Database => ({
    async exec(sql, params = []) { const r = await client.query(sql, params); return r.fields?.length ? [{ columns: r.fields.map((f: any) => f.name), values: r.rows.map((row: any) => r.fields.map((f: any) => row[f.name])) }] : []; },
    async run(sql, params = []) { await client.query(sql, params); },
  });
  // 트랜잭션 밖 한 문장 — pool.query 처럼 빌려 쓰고 돌려준다(오류 난 연결은 폐기).
  const pooled = { async query(sql: string, values?: unknown[]) {
    const client = await borrow();
    try { const r = await client.query(sql, values); client.release(); return r; }
    catch (e) { client.release(e as Error); throw e; }
  } };
  const tx: Transaction = async fn => { const client = await borrow(); try { await client.query("BEGIN"); const r = await fn(wrap(client)); await client.query("COMMIT"); client.release(); return r; } catch(e) { try { await client.query("ROLLBACK"); client.release(); } catch (re) { client.release(re as Error); } throw e; } };
  return { db: wrap(pooled), tx, ready, tenant, close: () => pool.end() };
}
