import { test } from "node:test";
import assert from "node:assert/strict";
import { facilityContractRefs, facilityDeleteBlockedMessage } from "@/lib/facilities/contract-refs";
import { ORDERING_SUBJECT_CONSIGNED_OPERATOR, ORDERING_SUBJECT_PARENT_CORP, resolveSiteDirectTarget, siteDirectMissMessage, validateOrderingTargetFacility } from "@/lib/ieps/ordering-subject";
import type { FacilityOperatingEntityInfo } from "@/lib/ieps/facility-operating-entity";

/** db.exec 흉내 — 이 회사 계약 한 행 + 다른 그룹사 함수(389) 결과 */
const fakeDb = (row: Record<string, unknown>, others: Array<[string, number]> | null = []) => ({
  exec: async (sql: string, params: unknown[]) => {
    const one = (r: Record<string, unknown>) => [{ columns: Object.keys(r), values: [Object.values(r)] }];
    if (sql.includes("to_regprocedure")) return one({ ok: others !== null });
    if (sql.includes("facility_group_references($1)")) {
      assert.deepEqual(params, ["facl_x"]);
      assert.match(sql, /IS DISTINCT FROM current_setting\('app\.tenant_id', true\)/);
      return [{ columns: ["tenant_name", "n"], values: (others ?? []).map(([n, c]) => [n, c]) }];
    }
    assert.match(sql, /counterparty_facility_id = \$1/);
    assert.match(sql, /contract_facilities/);
    assert.match(sql, /purchase_contracts/);
    assert.match(sql, /c\.tenant_id = current_setting\('app\.tenant_id', true\)/);
    assert.match(sql, /p\.tenant_id = current_setting\('app\.tenant_id', true\)/);
    assert.deepEqual(params, ["facl_x"]);
    return one(row);
  },
});

test("사업장 삭제 막기 — 계약이 걸리면 안내, 없으면 null", async () => {
  const refs = await facilityContractRefs(fakeDb({ sales_n: 4, purchase_n: 1, titles: "A 용역\nB 용역\nC 용역" }) as never, "facl_x");
  assert.deepEqual(refs, { sales: 4, purchase: 1, titles: ["A 용역", "B 용역", "C 용역"], otherTenants: [] });
  const msg = facilityDeleteBlockedMessage(refs)!;
  assert.match(msg, /매출 계약 4건·매입 계약 1건/);
  assert.match(msg, /예: A 용역, B 용역, C 용역 등/);
  assert.match(msg, /\[중복 병합\]/);
  assert.equal(facilityDeleteBlockedMessage({ sales: 0, purchase: 0, titles: [] }), null);
  assert.match(facilityDeleteBlockedMessage({ sales: 1, purchase: 0, titles: ["A"] })!, /매출 계약 1건 \(예: A\)\./);
});

test("사업장 삭제 막기 — 다른 그룹사 계약은 회사 이름·건수만(389), 함수가 없으면 건너뜀", async () => {
  const refs = await facilityContractRefs(fakeDb({ sales_n: 0, purchase_n: 0, titles: null }, [["에코씨앤엠", 2]]) as never, "facl_x");
  assert.deepEqual(refs.otherTenants, [{ tenantName: "에코씨앤엠", count: 2 }]);
  const msg = facilityDeleteBlockedMessage(refs)!;
  assert.match(msg, /지울 수 없습니다 — 에코씨앤엠 계약 2건\. /);
  assert.doesNotMatch(msg, /예:/);
  const mixed = facilityDeleteBlockedMessage({ sales: 1, purchase: 0, titles: ["A"], otherTenants: [{ tenantName: "에코씨앤엠", count: 3 }] })!;
  assert.match(mixed, /매출 계약 1건·에코씨앤엠 계약 3건 \(예: A\)/);
  const noFn = await facilityContractRefs(fakeDb({ sales_n: 0, purchase_n: 0, titles: null }, null) as never, "facl_x");
  assert.deepEqual(noFn.otherTenants, []);
  assert.equal(facilityDeleteBlockedMessage(noFn), null);
});

type FetchFn = typeof fetch;
function withFetch(handler: (url: string) => { status: number; body: unknown }, fn: () => Promise<void>) {
  const prev = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const r = handler(url);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } });
  }) as FetchFn;
  return fn().then(() => calls).finally(() => (globalThis.fetch = prev));
}

test("대상사업장 본인 — 계약상대 사업장이 살아 있으면 사업자번호 검색 없이 그대로", async () => {
  let got: Awaited<ReturnType<typeof resolveSiteDirectTarget>> | null = null;
  const calls = await withFetch(
    (url) =>
      url.startsWith("/api/facilities/69226-01")
        ? { status: 200, body: { facilityId: "69226-01", companyName: "씨제이제일제당㈜ 진천공장", businessRegistrationNo: "142-85-26432", siteAddress: "충북 진천군" } }
        : { status: 500, body: {} },
    async () => {
      got = await resolveSiteDirectTarget("69226-01", "301-85-32590", "씨제이제일제당㈜ 진천공장");
    }
  );
  assert.equal(calls.length, 1, "검색 API 를 부르지 않음");
  assert.equal(got!.match?.facilityId, "69226-01");
  assert.equal(got!.counterpartyDeleted, false);
});

test("대상사업장 본인 — 계약상대가 지워졌으면 사업자번호로 찾고, 못 찾으면 지워졌다고 안내", async () => {
  let got: Awaited<ReturnType<typeof resolveSiteDirectTarget>> | null = null;
  const calls = await withFetch(
    (url) => (url.startsWith("/api/facilities/facl_dead") ? { status: 404, body: { error: "not found" } } : { status: 200, body: { items: [] } }),
    async () => {
      got = await resolveSiteDirectTarget("facl_dead", "301-85-32590", "씨제이제일제당㈜ 진천공장");
    }
  );
  assert.ok(calls.some((u) => u.startsWith("/api/facilities?")), "사업자번호 검색으로 폴백");
  assert.equal(got!.match, null);
  assert.equal(got!.counterpartyDeleted, true);
  assert.match(siteDirectMissMessage(true), /삭제돼/);
  assert.match(siteDirectMissMessage(false), /사업자번호/);
});

test("소속 법인·모회사 — 연결 법인 또는 같은 그룹의 회사면 통과(2026-11-18 이웰·웰크론한텍)", () => {
  const ewell = {
    groupInfo: {
      company: { businessRegistrationNo: "607-86-06323" },
      groupCompanies: [{ businessRegistrationNo: "126-81-23094" }, { businessRegistrationNo: "607-86-06323" }],
    },
  };
  // 그룹 대표 ㈜웰크론한텍이 계열사 ㈜이웰 사업장을 발주
  assert.deepEqual(validateOrderingTargetFacility(ORDERING_SUBJECT_PARENT_CORP, ewell, "1268123094"), { ok: true });
  // 연결 법인 자신
  assert.deepEqual(validateOrderingTargetFacility(ORDERING_SUBJECT_PARENT_CORP, ewell, "607-86-06323"), { ok: true });
  // 같은 그룹이 아닌 회사
  const r = validateOrderingTargetFacility(ORDERING_SUBJECT_PARENT_CORP, ewell, "111-11-11111");
  assert.equal(r.ok, false);
  assert.match(r.message!, /그룹 관리/);
  // 그룹 회사 목록이 없으면 연결 법인만
  assert.equal(validateOrderingTargetFacility(ORDERING_SUBJECT_PARENT_CORP, { groupInfo: { company: { businessRegistrationNo: "607-86-06323" } } }, "1268123094").ok, false);
  // 그룹 정보 없음
  assert.equal(validateOrderingTargetFacility(ORDERING_SUBJECT_PARENT_CORP, { groupInfo: null }, "1268123094").ok, false);
});

test("소속 법인·모회사 — 계열사가 그룹 대표 사업장 용역을 발주해도 통과, 관계 없는 회사는 사유와 함께 거절(2026-12-29 제이오·제이씨케미칼)", () => {
  // 대상사업장 = 그룹 대표 제이씨케미칼㈜, 계약상대 = 같은 그룹 소속 법인 ㈜제이오
  const jcChemical = {
    groupInfo: {
      group: { groupName: "제이씨케미칼" },
      company: { businessRegistrationNo: "135-81-85115" },
      groupCompanies: [{ businessRegistrationNo: "136-81-12653" }, { businessRegistrationNo: "135-81-85115" }, { businessRegistrationNo: null }],
    },
  };
  assert.deepEqual(validateOrderingTargetFacility(ORDERING_SUBJECT_PARENT_CORP, jcChemical, "136-81-12653"), { ok: true });
  // 같은 두 회사의 반대 방향(제이씨케미칼 계약 → 제이오 사업장)
  const jeio = { groupInfo: { ...jcChemical.groupInfo, company: { businessRegistrationNo: "136-81-12653" } } };
  assert.deepEqual(validateOrderingTargetFacility(ORDERING_SUBJECT_PARENT_CORP, jeio, "135-81-85115"), { ok: true });
  const other = validateOrderingTargetFacility(ORDERING_SUBJECT_PARENT_CORP, jcChemical, "135-81-09475");
  assert.equal(other.ok, false);
  assert.match(other.message!, /그룹\(제이씨케미칼\)에 등록되어 있지 않습니다/);
  // 번호 없는 그룹 회사가 있어도 번호 없는 계약상대를 통과시키지 않는다
  assert.equal(validateOrderingTargetFacility(ORDERING_SUBJECT_PARENT_CORP, jcChemical, "").ok, false);
  const noGroup = validateOrderingTargetFacility(ORDERING_SUBJECT_PARENT_CORP, { groupInfo: null }, "136-81-12653");
  assert.equal(noGroup.ok, false);
  assert.match(noGroup.message!, /그룹에 연결되어 있지 않습니다/);
});

test("위탁운영사 — 사업장 상세의 운영 주체(counterparty) 번호로 판정(2026-11-18 한솔제지·평택에코센터)", () => {
  // getFacilityDetail 이 돌려주는 모양 그대로(예전 검증은 없는 entity 키를 읽어 늘 실패했다)
  const op = (relationType: FacilityOperatingEntityInfo["relation"]["relationType"]): { operatingEntityInfo: FacilityOperatingEntityInfo } => ({
    operatingEntityInfo: {
      counterparty: { facilityId: "facm_aec9d2e21425ca", companyName: "한솔제지㈜", businessRegistrationNo: "104-86-58322", siteAddress: null, phoneNumber: null, memo: null, createdAt: "", updatedAt: "" },
      relation: { id: 1, facilityId: "35028-00", relatedFacilityId: "facm_aec9d2e21425ca", relationType, startedAt: null, endedAt: null, isPrimary: true, memo: null, createdAt: "", updatedAt: "" },
    },
  });
  assert.deepEqual(validateOrderingTargetFacility(ORDERING_SUBJECT_CONSIGNED_OPERATOR, op("operating_entity"), "1048658322"), { ok: true });
  assert.equal(validateOrderingTargetFacility(ORDERING_SUBJECT_CONSIGNED_OPERATOR, op("operating_entity"), "111-11-11111").ok, false, "다른 회사");
  assert.equal(validateOrderingTargetFacility(ORDERING_SUBJECT_CONSIGNED_OPERATOR, op("owner_entity"), "1048658322").ok, false, "소유 주체는 위탁운영이 아님");
  assert.equal(validateOrderingTargetFacility(ORDERING_SUBJECT_CONSIGNED_OPERATOR, { operatingEntityInfo: null }, "1048658322").ok, false, "운영 관계 없음");
});
