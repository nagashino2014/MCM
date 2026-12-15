import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isFieldVisible, parseFields, validateFields, visibleFields } from "../lib/approval/fields";
import {
  RH_FAMILY_KIND,
  RH_HIGH_RISK_OPTION,
  RH_REASON,
  ageOn,
  gestationDays,
  inElementaryOrYounger,
  periodLengthText,
  reducedHoursIssues,
  reducedHoursSummary,
} from "../lib/approval/reduced-hours";

// 단축근무신청(399, 2026-12-15) — 법정 사유를 고르면 그 사유의 칸만 보이고(showWhen), 사유별 법정 요건을 검사한다.

const sql = readFileSync(join(__dirname, "..", "..", "infra", "aws", "399_reduced_hours_form.sql"), "utf8");
const fieldsJson = /'(\[[\s\S]*?\])'::jsonb/.exec(sql)?.[1];
assert.ok(fieldsJson, "399 에서 fields JSON 을 찾지 못함");
const FIELDS = parseFields(JSON.parse(fieldsJson!));
const keysOf = (values: Record<string, unknown>) => visibleFields(FIELDS, values).map((f) => f.key);
const msgs = (v: Record<string, unknown>, opts?: { checkEvidence?: boolean }) => reducedHoursIssues(v, opts).map((i) => `${i.level}:${i.message}`);

test("399 양식 스키마는 검증을 통과하고 선택지 글자가 규칙 상수와 같다", () => {
  assert.equal(validateFields(FIELDS), null);
  const reason = FIELDS.find((f) => f.key === "rh_reason")!;
  assert.deepEqual(reason.options, Object.values(RH_REASON));
  const kind = FIELDS.find((f) => f.key === "family_kind")!;
  assert.deepEqual(kind.options, Object.values(RH_FAMILY_KIND));
  assert.deepEqual(FIELDS.find((f) => f.key === "high_risk")!.options, [RH_HIGH_RISK_OPTION]);
  // 모든 showWhen 값은 기준 필드의 선택지 안에 있다(오타면 그 칸이 영영 안 보인다).
  for (const f of FIELDS) {
    if (!f.showWhen) continue;
    const src = FIELDS.find((x) => x.key === f.showWhen!.key)!;
    for (const v of f.showWhen.values) assert.ok(src.options?.includes(v), `${f.key}: ${v}`);
  }
});

test("사유를 고르기 전에는 공통 칸만, 사유를 고르면 그 사유의 칸만 보인다", () => {
  assert.deepEqual(keysOf({}), ["rh_reason", "rh_period", "hours_before", "hours_after", "detail", "notice"]);
  assert.deepEqual(keysOf({ rh_reason: RH_REASON.pregnancy }), [
    "rh_reason", "basis_pregnancy", "pregnancy_confirmed_on", "due_date", "high_risk",
    "rh_period", "hours_before", "hours_after", "detail", "notice",
  ]);
  assert.deepEqual(keysOf({ rh_reason: RH_REASON.childcare }), [
    "rh_reason", "basis_childcare", "child_birth", "rh_period", "hours_before", "hours_after", "weekly_hours_after", "detail", "notice",
  ]);
  assert.ok(!keysOf({ rh_reason: RH_REASON.family }).includes("care_relation"));
  assert.ok(keysOf({ rh_reason: RH_REASON.family, family_kind: RH_FAMILY_KIND.care }).includes("care_relation"));
  assert.ok(keysOf({ rh_reason: RH_REASON.other }).includes("basis_other"));
});

test("기준 필드가 숨으면 이어진 칸도 숨는다(사유를 바꿔도 남은 세부 사유 값이 관계 칸을 살리지 않는다)", () => {
  const values = { rh_reason: RH_REASON.childcare, family_kind: RH_FAMILY_KIND.care };
  const care = FIELDS.find((f) => f.key === "care_relation")!;
  assert.equal(isFieldVisible(care, FIELDS, values), false);
});

test("parseFields 는 showWhen 을 보존하고, validateFields 는 없는 기준 필드를 거부한다", () => {
  const parsed = parseFields([
    { key: "a", label: "A", type: "select", options: ["x"], row: 1 },
    { key: "b", label: "B", type: "text", row: 2, showWhen: { key: "a", values: ["x"] } },
  ]);
  assert.deepEqual(parsed[1].showWhen, { key: "a", values: ["x"] });
  assert.equal(validateFields(parsed), null);
  const bad = parseFields([{ key: "b", label: "B", type: "text", row: 1, showWhen: { key: "zz", values: ["x"] } }]);
  assert.match(validateFields(bad) ?? "", /조건부 표시 기준 필드가 없습니다/);
});

test("임신기 — 12주 이내·32주 이후 밖이면 경고, 고위험 임신은 전 기간, 2시간 초과 단축은 경고", () => {
  const base = {
    rh_reason: RH_REASON.pregnancy,
    pregnancy_confirmed_on: "2026-11-02",
    due_date: "2027-07-01",
    hours_before: { start: "09:00", end: "18:00" },
    hours_after: { start: "10:00", end: "17:00" },
  };
  // 예정일 2027-07-01(280일) → 2026-12-01 은 임신 9주 5일, 2026-12-17 은 12주 0일, 2027-05-06 은 32주 0일
  assert.equal(gestationDays("2027-07-01", "2026-12-01"), 68);
  assert.equal(gestationDays("2027-07-01", "2027-05-06"), 224);
  const within = { ...base, rh_period: { from: "2026-12-01", to: "2026-12-17" } };
  assert.deepEqual(msgs(within), []);
  const spans = { ...base, rh_period: { from: "2026-12-01", to: "2027-01-31" } };
  assert.ok(msgs(spans).some((m) => m.startsWith("warn:") && m.includes("12주 이내·32주 이후")));
  assert.deepEqual(msgs({ ...spans, high_risk: [RH_HIGH_RISK_OPTION] }), []);
  const late = { ...base, rh_period: { from: "2027-05-06", to: "2027-06-30" } }; // 32주 0일~
  assert.deepEqual(msgs(late), []);
  const threeHours = { ...within, hours_after: { start: "10:00", end: "16:00" } };
  assert.ok(msgs(threeHours).some((m) => m.includes("1일 2시간")));
  assert.deepEqual(reducedHoursSummary(within), ["단축 기간 17일", "1일 2시간 단축", "임신 9주 5일 ~ 12주 0일"]);
});

test("신청 기한 — 임신기 3일·육아기 30일 전보다 늦으면 안내(today 를 줄 때만)", () => {
  const v = { rh_reason: RH_REASON.childcare, child_birth: "2022-01-01", rh_period: { from: "2027-01-10", to: "2027-03-31" }, weekly_hours_after: "30" };
  assert.ok(!msgs(v).some((m) => m.includes("30일 전")));
  assert.ok(reducedHoursIssues(v, { today: "2026-12-20" }).some((i) => i.message.includes("30일 전")));
  assert.ok(!reducedHoursIssues(v, { today: "2026-12-10" }).some((i) => i.message.includes("30일 전")));
  const preg = { rh_reason: RH_REASON.pregnancy, due_date: "2027-07-01", rh_period: { from: "2026-12-16", to: "2026-12-17" } };
  assert.ok(reducedHoursIssues(preg, { today: "2026-12-15" }).some((i) => i.message.includes("3일 전")));
});

test("공통 — 단축 후 시간이 기존보다 길거나 같으면, 종료일이 시작일보다 빠르면 상신을 막는다", () => {
  const v = {
    rh_reason: RH_REASON.other,
    detail: "<p>사유</p>",
    rh_period: { from: "2027-01-10", to: "2027-01-01" },
    hours_before: { start: "09:00", end: "18:00" },
    hours_after: { start: "09:00", end: "18:00" },
  };
  const out = msgs(v);
  assert.ok(out.includes("block:단축 기간의 종료일이 시작일보다 빠릅니다."));
  assert.ok(out.includes("block:단축 후 근무시간이 기존 근무시간보다 짧아야 합니다."));
  assert.ok(msgs({ ...v, detail: "<p><br></p>" }).includes("block:기타 사유는 상세 내용에 단축 사유를 적어 주세요."));
});

test("육아기 — 자녀 나이(만 12세·초6), 주 15~35시간, 1개월 이상, 1년 초과 안내", () => {
  assert.equal(ageOn("2014-05-10", "2027-05-09"), 12);
  assert.equal(inElementaryOrYounger("2014-05-10", "2027-02-28"), true); // 2021-03 입학 → 2027-02 졸업
  assert.equal(inElementaryOrYounger("2014-05-10", "2027-03-01"), false);
  const base = {
    rh_reason: RH_REASON.childcare,
    child_birth: "2020-03-01",
    rh_period: { from: "2027-01-01", to: "2027-06-30" },
    weekly_hours_after: "30",
  };
  assert.deepEqual(msgs(base), []);
  assert.ok(msgs({ ...base, weekly_hours_after: "36" }).some((m) => m.includes("주 15~35시간")));
  assert.ok(msgs({ ...base, child_birth: "2013-01-01" }).some((m) => m.includes("만 12세 이하")));
  assert.ok(msgs({ ...base, rh_period: { from: "2027-01-01", to: "2027-01-20" } }).some((m) => m.includes("1개월 이상")));
  assert.ok(msgs({ ...base, rh_period: { from: "2027-01-01", to: "2028-03-31" } }).some((m) => m.includes("1년을 넘는")));
  assert.equal(periodLengthText("2027-01-01", "2027-06-30"), "6개월");
});

test("가족돌봄 등 — 주 15~30시간, 1년 초과 안내, 증빙 누락은 서버 검사에서만 경고", () => {
  const base = {
    rh_reason: RH_REASON.family,
    family_kind: RH_FAMILY_KIND.care,
    care_relation: "모",
    rh_period: { from: "2027-01-01", to: "2027-03-31" },
    weekly_hours_after: "32",
  };
  assert.ok(msgs(base).some((m) => m.includes("주 15~30시간")));
  assert.ok(!msgs(base).some((m) => m.includes("증빙")));
  assert.ok(msgs(base, { checkEvidence: true }).some((m) => m.includes("증빙")));
  assert.ok(!msgs({ ...base, file_attachments: [{ key: "x" }] }, { checkEvidence: true }).some((m) => m.includes("증빙")));
  assert.ok(!msgs({ ...base, family_kind: RH_FAMILY_KIND.retire }, { checkEvidence: true }).some((m) => m.includes("증빙")));
  const long = { ...base, weekly_hours_after: "25", rh_period: { from: "2027-01-01", to: "2028-01-31" } };
  assert.ok(msgs(long).some((m) => m.includes("2년 범위")));
  assert.ok(msgs({ ...long, family_kind: RH_FAMILY_KIND.study }).some((m) => m.includes("연장할 수 없습니다")));
});
