import assert from "node:assert/strict";
import test from "node:test";
import { getDb, invalidateDb, rowsToObjects, withDbWrite } from "../lib/db";
import { facilityListingLabel } from "../lib/facilities/listing-label";
import { moveQuickRegistrations } from "../lib/facilities/merge-refs";
import { fillFacilityBlanks, findSameNameFacilities, type ContinueValues } from "../lib/facilities/same-name";

// 같은 이름 업체 확인(2026-12-09 ㈜네오 중복 등록).

test("검색 목록 표시 — 번호 없는 간이 등록, 기타 업체, 사업장 마스터", () => {
  assert.equal(facilityListingLabel({ source: "quick-register", businessRegistrationNo: null, isOther: true }), "간이 등록");
  assert.equal(facilityListingLabel({ source: "mobile-quick", businessRegistrationNo: null, isOther: false }), "간이 등록");
  assert.equal(facilityListingLabel({ source: "quick-register", businessRegistrationNo: "812-81-01037", isOther: true }), "기타 업체");
  assert.equal(facilityListingLabel({ source: "contact-import", businessRegistrationNo: null, isOther: true }), "기타 업체");
  assert.equal(facilityListingLabel({ source: "manual", businessRegistrationNo: "812-81-01037", isOther: false }), null);
});

const url = process.env.FACILITY_SAME_NAME_TEST_DATABASE_URL;

test("일회용 PostgreSQL: 같은 이름 찾기·이어서 등록·병합 이전", { skip: !url && "FACILITY_SAME_NAME_TEST_DATABASE_URL 없음" }, async (t) => {
  assert(["127.0.0.1", "localhost"].includes(new URL(url!).hostname), "로컬 DB 에서만 돈다");
  Object.assign(process.env, { DATABASE_URL: url, PGSSL: "disable" });
  delete process.env.MCM_DB_EXPECTED_ROLE;
  delete process.env.MCM_DB_ROLE_REQUIRED;
  t.after(() => invalidateDb());
  const run = Date.now().toString(36);
  const now = new Date().toISOString();
  const id = (name: string) => `sn_${name}_${run}`;
  const q = async (sql: string, params: unknown[] = []) => rowsToObjects(await (await getDb()).exec(sql, params));
  const add = (name: string, company: string, extra: { source?: string; listing?: string | null; brn?: string | null; phone?: string | null } = {}) =>
    withDbWrite((db) =>
      db.run(
        `INSERT INTO facilities (facility_id, company_name, normalized_company_name, source, listing, business_registration_no, phone_number, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
        [id(name), company, company.replace(/[\s()]/g, ""), extra.source ?? "manual", extra.listing ?? null, extra.brn ?? null, extra.phone ?? null, now]
      )
    );
  const addQuick = (name: string, kind: "facility" | "person", personId: number | null) =>
    withDbWrite((db) =>
      db.run(`INSERT INTO contact_quick_registrations (kind, facility_id, person_id, registered_by, registered_at) VALUES ($1, $2, $3, 'u', $4)`, [kind, id(name), personId, now])
    );

  await t.test("기타 업체·법인격이 이름 중간에 있는 업체까지 찾는다", async () => {
    await add("quick", `㈜네오${run}`, { source: "quick-register", listing: "other", phone: "02-1" });
    await add("full", `네오${run} 주식회사`, { brn: "812-81-01037" });
    await add("near", `효성네오${run}켐㈜`);
    await add("mid", `효성${run}(주) 용연2공장`);
    const db = await getDb();
    const found = await findSameNameFacilities(db, `(주) 네오${run}`);
    assert.deepEqual(
      found.map((f) => [f.facilityId, f.isOther, f.continuable]).sort(),
      [[id("full"), false, false], [id("quick"), true, true]]
    );
    assert.deepEqual((await findSameNameFacilities(db, `효성${run}㈜ 용연2공장`)).map((f) => f.facilityId), [id("mid")]);
    assert.deepEqual(await findSameNameFacilities(db, "(주)"), []);
  });

  await t.test("이어서 등록은 빈 칸만 채우고 사업장 마스터로 올린다", async () => {
    const values: ContinueValues = {
      single: { business_registration_no: "812-81-01038", phone_number: "055-351-0583", representative_name: "홍길동", memo: null },
      industry: { industry_code: "20129", industry_name: "기타 기초 무기 화학물질 제조업" },
      address: { site_address: "경상남도 밀양시 1", normalized_address: "경상남도 밀양시 1", region_sido: "경상남도", region_sigungu: "밀양시", additional_site_addresses: null },
    };
    const filled = await withDbWrite((db) => fillFacilityBlanks(db, id("quick"), values, { keepOther: false, now }));
    assert.equal(filled.before.source, "quick-register");
    const [row] = await q(`SELECT * FROM facilities WHERE facility_id = $1`, [id("quick")]);
    assert.equal(row.phone_number, "02-1", "이미 적힌 전화는 그대로");
    assert.deepEqual(
      [row.business_registration_no, row.representative_name, row.industry_code, row.site_address, row.region_sigungu, row.source, row.listing],
      ["812-81-01038", "홍길동", "20129", "경상남도 밀양시 1", "밀양시", "manual", null]
    );
    const [after] = (await findSameNameFacilities(await getDb(), `네오${run}`)).filter((f) => f.facilityId === id("quick"));
    assert.deepEqual([after.isOther, after.continuable], [false, false]);

    await add("other", `기타${run}`, { source: "contact-import", listing: "other" });
    await withDbWrite((db) => fillFacilityBlanks(db, id("other"), values, { keepOther: true, now }));
    assert.equal((await q(`SELECT listing FROM facilities WHERE facility_id = $1`, [id("other")]))[0].listing, "other");
    await assert.rejects(() => withDbWrite((db) => fillFacilityBlanks(db, id("none"), values, { keepOther: false, now })), /찾을 수 없습니다/);
  });

  await t.test("병합하면 간이 등록 기록이 남는 사업장으로 옮겨지고 업체 행은 하나만 남는다", async () => {
    const base = Date.now();
    await addQuick("s1", "facility", null);
    await addQuick("s1", "person", base);
    await addQuick("s2", "facility", null);
    await addQuick("s2", "person", base + 1);
    assert.equal(await withDbWrite((db) => moveQuickRegistrations(db, id("t1"), [id("s1"), id("s2")])), 3);
    const kinds = async (name: string) => (await q(`SELECT kind FROM contact_quick_registrations WHERE facility_id = $1 ORDER BY kind`, [id(name)])).map((r) => r.kind);
    assert.deepEqual(await kinds("t1"), ["facility", "person", "person"]);
    assert.deepEqual([...(await kinds("s1")), ...(await kinds("s2"))], []);
    // 남길 사업장에 이미 업체 행이 있으면 원본 업체 행은 버린다.
    await addQuick("s3", "facility", null);
    assert.equal(await withDbWrite((db) => moveQuickRegistrations(db, id("t1"), [id("s3")])), 0);
    assert.deepEqual(await kinds("t1"), ["facility", "person", "person"]);
  });
});
