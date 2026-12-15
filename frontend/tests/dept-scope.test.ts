import assert from "node:assert/strict";
import test from "node:test";
import { allowedDeptIds, canClaimUnassignedContract, checkPermission, resolveDeptScope, type UserAccess, type ScopeKind } from "../lib/auth/rbac";
import { contractScopeWhere } from "../lib/auth/contract-scope";

// 겸직(복수 부서 보직, 300) 판정 — docs/concurrent-dept-post-design-2026-10-20.md §4·§6.
// 한도경 사례: 주 소속 통합환경2(env2) + 화학안전(chem) 겸직 부서장.

function grant(permissionKey: string, scopeKind: ScopeKind, scopeDeptId: string | null = null) {
  return { permissionKey, scopeKind, scopeDeptId, effect: "allow" as const };
}

function access(partial: Partial<UserAccess>): UserAccess {
  return {
    userId: "u-han",
    role: "member",
    deptId: "env2",
    employeeId: "e-han",
    postDeptIds: ["env2"],
    headDeptIds: new Set(),
    participantContractIds: new Set(),
    participantProjectIds: new Set(),
    deptIds: new Set(),
    deptContractIds: new Set(),
    deptProjectIds: new Set(),
    deptContractsByDept: new Map(),
    deptProjectsByDept: new Map(),
    typeViewContractIds: new Set(),
    grants: [],
    ...partial,
  };
}

const concurrentHead = access({
  postDeptIds: ["env2", "chem"],
  headDeptIds: new Set(["env2", "chem"]),
  deptIds: new Set(["env2", "chem", "ulsan"]),
  deptContractsByDept: new Map([
    ["env2", new Set(["c-env2"])],
    ["chem", new Set(["c-chem"])],
    ["ulsan", new Set(["c-ulsan"])],
  ]),
  deptContractIds: new Set(["c-env2", "c-chem", "c-ulsan"]),
  grants: [
    grant("work_plan.view", "self_dept"),
    grant("billing.dept.view", "self_dept"),
    // 다른 키로 받은 지정 부서(울산) — L-1: 이 범위가 self_dept 키에 섞이면 안 된다
    grant("staffing.record.view", "specific_dept", "ulsan"),
  ],
});

test("self_dept = 주 소속 + 겸직 부서 모두", () => {
  assert.equal(checkPermission(concurrentHead, "work_plan.view", { deptId: "env2" }), true);
  assert.equal(checkPermission(concurrentHead, "work_plan.view", { deptId: "chem" }), true);
  assert.equal(checkPermission(concurrentHead, "work_plan.view", { deptId: "env1" }), false);
  assert.deepEqual(resolveDeptScope(concurrentHead, "billing.dept.view"), { kind: "dept", deptIds: ["env2", "chem"] });
});

test("L-1: 다른 키의 지정 부서 계약이 self_dept 키에 통과하지 않는다", () => {
  assert.equal(checkPermission(concurrentHead, "work_plan.view", { contractId: "c-chem" }), true);
  assert.equal(checkPermission(concurrentHead, "work_plan.view", { contractId: "c-ulsan" }), false);
  assert.equal(checkPermission(concurrentHead, "staffing.record.view", { contractId: "c-ulsan" }), true);
  assert.equal(checkPermission(concurrentHead, "staffing.record.view", { contractId: "c-chem" }), false);
});

test("계약·부서 target 은 같은 부서에서 함께 만족해야 한다", () => {
  assert.equal(checkPermission(concurrentHead, "work_plan.view", { contractId: "c-chem", deptId: "chem" }), true);
  assert.equal(checkPermission(concurrentHead, "work_plan.view", { contractId: "c-chem", deptId: "env2" }), false);
});

test("allowedDeptIds: 주 소속이 첫 번째, 전사는 null, 범위 없음은 빈 배열", () => {
  assert.deepEqual(allowedDeptIds(concurrentHead, "work_plan.view"), ["env2", "chem"]);
  const admin = access({ grants: [grant("work_plan.view", "all")] });
  assert.equal(allowedDeptIds(admin, "work_plan.view"), null);
  const staff = access({ grants: [grant("work_plan.view", "self")] });
  assert.deepEqual(allowedDeptIds(staff, "work_plan.view"), []);
});

test("겸직 없는 부서장은 종전과 같다(주 소속만)", () => {
  const lead = access({
    deptIds: new Set(["env1"]),
    deptId: "env1",
    postDeptIds: ["env1"],
    deptContractsByDept: new Map([["env1", new Set(["c-env1"])]]),
    grants: [grant("work_plan.view", "self_dept")],
  });
  assert.equal(checkPermission(lead, "work_plan.view", { deptId: "env1" }), true);
  assert.equal(checkPermission(lead, "work_plan.view", { deptId: "env2" }), false);
  assert.equal(checkPermission(lead, "work_plan.view", { contractId: "c-env1" }), true);
  assert.equal(checkPermission(lead, "work_plan.view", { contractId: "c-chem" }), false);
  assert.equal(checkPermission(lead, "work_plan.view"), true); // target 없음 = 목록 필터가 처리
});

test("보직이 하나도 없으면 self_dept 는 target 이 있을 때 불통과", () => {
  const noDept = access({ deptId: null, postDeptIds: [], grants: [grant("work_plan.view", "self_dept")] });
  assert.equal(checkPermission(noDept, "work_plan.view", { deptId: "env2" }), false);
  assert.deepEqual(resolveDeptScope(noDept, "work_plan.view"), { kind: "none" });
});

// 용역 유형별 계약 열람 부여(377) — 이근형 차장 사례: 사원 템플릿(참여 용역)인데 화관법 계약 전체 열람을 받았다.
const typeViewer = access({
  userId: "u-lee",
  deptId: "chem",
  employeeId: "e-lee",
  postDeptIds: ["chem"],
  participantContractIds: new Set(["c-mine"]),
  typeViewContractIds: new Set(["c-chem-1", "c-chem-2"]),
  grants: [grant("contract.view", "participant"), grant("contract.edit", "participant")],
});

test("유형별 열람 부여: 부여된 유형의 계약은 참여하지 않아도 열람된다", () => {
  assert.equal(checkPermission(typeViewer, "contract.view", { contractId: "c-mine" }), true);
  assert.equal(checkPermission(typeViewer, "contract.view", { contractId: "c-chem-1" }), true);
  assert.equal(checkPermission(typeViewer, "contract.view", { contractId: "c-haps" }), false);
});

test("유형별 열람 부여: 수정 권한은 넓어지지 않는다", () => {
  assert.equal(checkPermission(typeViewer, "contract.edit", { contractId: "c-mine" }), true);
  assert.equal(checkPermission(typeViewer, "contract.edit", { contractId: "c-chem-1" }), false);
});

test("유형별 열람 부여: 열람 키가 없는 계정·deny 에는 효력이 없다", () => {
  const noKey = access({ typeViewContractIds: new Set(["c-chem-1"]), grants: [] });
  assert.equal(checkPermission(noKey, "contract.view", { contractId: "c-chem-1" }), false);
  const denied = access({
    typeViewContractIds: new Set(["c-chem-1"]),
    grants: [grant("contract.view", "participant"), { ...grant("contract.view", "all"), effect: "deny" as const }],
  });
  assert.equal(checkPermission(denied, "contract.view", { contractId: "c-chem-1" }), false);
});

test("유형별 열람 부여: 목록 WHERE 는 범위 조건과 부여 계약을 OR 로 묶는다", () => {
  const params: unknown[] = [];
  const addParam = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  const sql = contractScopeWhere({ kind: "participant", employeeId: "e-lee", extraContractIds: ["c-chem-1"] }, "c", addParam);
  assert.match(String(sql), /^\(EXISTS \([\s\S]*\) OR c\.contract_id = ANY\(\$2\)\)$/);
  assert.deepEqual(params, ["e-lee", ["c-chem-1"]]);
  // 부여가 없으면 종전 조건 그대로
  const plain = contractScopeWhere({ kind: "participant", employeeId: "e-lee" }, "c", addParam);
  assert.match(String(plain), /^EXISTS \(/);
});

// 미배정 계약 지정(2026-12-15) — 부서장은 345 로 전 계약을 열람하지만 contract.edit 는 self_dept 라, 수행 부서·수행인력이
// 모두 비어 있는 계약의 공정표/수행인력 모달 저장이 403 이었다. 자기 범위 부서로 지정하는 저장만 허용한다.
test("미배정 계약 지정: 부서장은 주 소속·겸직 부서로만 지정할 수 있다", () => {
  const head = access({
    postDeptIds: ["env2", "chem"],
    headDeptIds: new Set(["env2", "chem"]),
    grants: [grant("contract.view", "all"), grant("contract.edit", "self_dept")],
  });
  // 미배정 계약은 어느 부서 집합에도 없으므로 일반 판정은 불통과(보고된 증상)
  assert.equal(checkPermission(head, "contract.edit", { contractId: "c-unassigned" }), false);
  assert.equal(canClaimUnassignedContract(head, ["env2"]), true);
  assert.equal(canClaimUnassignedContract(head, ["chem"]), true);
  assert.equal(canClaimUnassignedContract(head, ["env1"]), false);
  assert.equal(canClaimUnassignedContract(head, ["env1", "chem"]), true); // 자기 부서원이 한 명이라도 들어가면 자기 부서 계약
  assert.equal(canClaimUnassignedContract(head, []), false);
});

test("미배정 계약 지정: 지정 부서 grant 는 그 부서만", () => {
  const ulsanEditor = access({ grants: [grant("contract.edit", "specific_dept", "ulsan")] });
  assert.equal(canClaimUnassignedContract(ulsanEditor, ["ulsan"]), true);
  assert.equal(canClaimUnassignedContract(ulsanEditor, ["env2"]), false);
});

test("미배정 계약 지정: 참여·본인 범위, 다른 키, deny 는 넓히지 않는다", () => {
  // participant/self 범위는 부서 target 을 통과하지만 지정 예외에는 쓰지 않는다
  assert.equal(canClaimUnassignedContract(typeViewer, ["chem"]), false);
  const selfOnly = access({ grants: [grant("contract.edit", "self")] });
  assert.equal(canClaimUnassignedContract(selfOnly, ["env2"]), false);
  const otherKey = access({ grants: [grant("contract.view", "all"), grant("work_plan.view", "self_dept")] });
  assert.equal(canClaimUnassignedContract(otherKey, ["env2"]), false);
  const denied = access({
    grants: [grant("contract.edit", "self_dept"), { ...grant("contract.edit", "all"), effect: "deny" as const }],
  });
  assert.equal(canClaimUnassignedContract(denied, ["env2"]), false);
});
