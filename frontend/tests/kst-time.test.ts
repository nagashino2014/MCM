import { test } from "node:test";
import assert from "node:assert/strict";
import { kstDate, kstDateTime, kstParts, toKstWall } from "../lib/kst-time";

test("UTC ISO(Z) 는 KST 로 바뀐다 — 9시간 늦게 찍히던 결함", () => {
  assert.equal(kstDateTime("2026-12-01T00:30:12.345Z"), "2026-12-01 09:30");
  assert.equal(kstDateTime("2026-12-01T15:05:00Z"), "2026-12-02 00:05");
});

test("KST 00~09시 기록은 날짜가 하루 전으로 보이지 않는다", () => {
  assert.equal(kstDate("2026-11-30T23:10:00.000Z"), "2026-12-01");
  assert.equal(kstDate("2026-12-01T14:59:59.999Z"), "2026-12-01");
  assert.equal(kstDate("2026-12-01T15:00:00.000Z"), "2026-12-02");
});

test("여러 오프셋 표기", () => {
  assert.equal(kstDateTime("2026-12-01T09:30:00+09:00"), "2026-12-01 09:30");
  assert.equal(kstDateTime("2026-12-01 00:30:00+00"), "2026-12-01 09:30");
  assert.equal(kstDateTime("2026-12-01T00:30:00+0000"), "2026-12-01 09:30");
  assert.equal(kstDateTime("2026-12-01T00:30:00-01:00"), "2026-12-01 10:30");
});

test("오프셋 없는 값(이미 KST 벽시계·날짜만)은 그대로", () => {
  assert.equal(kstDateTime("2026-12-01T09:30:00"), "2026-12-01 09:30");
  assert.equal(kstDateTime("2026-12-01 09:30"), "2026-12-01 09:30");
  assert.equal(kstDate("2026-12-01"), "2026-12-01");
  assert.equal(toKstWall("2026-12-01"), "2026-12-01");
});

test("빈 값·잘못된 값", () => {
  assert.equal(kstDateTime(null), "");
  assert.equal(kstDate(undefined), "");
  assert.equal(kstDateTime("abc"), "abc");
});

test("kstParts — 실행 환경 시간대와 무관", () => {
  assert.deepEqual(kstParts(new Date("2026-11-30T23:10:00Z")), { year: 2026, month: 12, day: 1, hour: 8, minute: 10 });
});
