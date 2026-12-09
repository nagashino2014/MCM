import test from "node:test";
import assert from "node:assert/strict";
import { contractScanPrompt, normalizeContractScan } from "@/lib/contracts/contract-scan-llm";
import { isAllowedScanSender, parseScanAddress, scanAddressFor, splitScanDestinations } from "@/lib/contracts/scan-inbox";

// 계약서 스캔 수신함·자동 입력(397, 2026-12-09) — DB 없이 도는 순수 로직 시험.
// 수신·저장 통합 시험은 tests/contract-scan-inbox.test.ts(CONTRACT_SCAN_TEST_DATABASE_URL 이 있을 때만).

test("스캔 주소 — scan.<앞자리>@도메인(옛 scan+ 포함)만 스캔으로 보고 나머지는 일반 메일", () => {
  assert.deepEqual(parseScanAddress("Scan+Hong@Koensain.com"), {
    address: "scan+hong@koensain.com",
    ownerLocal: "hong",
    baseAddress: "hong@koensain.com",
  });
  assert.deepEqual(parseScanAddress("scan.jy.hong@koensain.com"), {
    address: "scan.jy.hong@koensain.com",
    ownerLocal: "jy.hong",
    baseAddress: "jy.hong@koensain.com",
  });
  assert.equal(parseScanAddress("scan.@koensain.com"), null);
  assert.equal(parseScanAddress("hong@koensain.com"), null);
  assert.equal(parseScanAddress("scan@koensain.com"), null, "앞자리 없는 scan@ 은 일반 주소");
  assert.equal(parseScanAddress("scan+@koensain.com"), null);
  assert.equal(parseScanAddress("scan+a+b@koensain.com"), null, "+ 가 또 있으면 받지 않는다");
  assert.equal(parseScanAddress("scanner+hong@koensain.com"), null);

  const split = splitScanDestinations(["scan+hong@koensain.com", "kim@koensain.com", "SCAN+hong@koensain.com"]);
  assert.deepEqual(split.scan.map((s) => s.ownerLocal), ["hong"], "같은 스캔 주소는 한 번만");
  assert.deepEqual(split.rest, ["kim@koensain.com"]);

  assert.equal(scanAddressFor("Hong@koensain.com"), "scan.hong@koensain.com");
  assert.equal(scanAddressFor("주소아님"), "");
});

test("발신 제한 — 복합기 주소만 받는다", () => {
  const prev = process.env.CONTRACT_SCAN_SENDERS;
  delete process.env.CONTRACT_SCAN_SENDERS;
  try {
    assert.equal(isAllowedScanSender("scan@sindoscan.co.kr"), true);
    assert.equal(isAllowedScanSender("SCAN@SindoScan.co.kr"), true);
    assert.equal(isAllowedScanSender("someone@example.com"), false);
    assert.equal(isAllowedScanSender(null), false);
    process.env.CONTRACT_SCAN_SENDERS = "a@x.com, b@y.com";
    assert.equal(isAllowedScanSender("b@y.com"), true);
    assert.equal(isAllowedScanSender("scan@sindoscan.co.kr"), false, "env 를 주면 기본값을 대체한다");
  } finally {
    if (prev == null) delete process.env.CONTRACT_SCAN_SENDERS;
    else process.env.CONTRACT_SCAN_SENDERS = prev;
  }
});

test("일반 계약 — 비율만 있으면 공급가 × 비율, 합계는 계약금액과 같다", () => {
  const out = normalizeContractScan({
    contractTitle: "㈜코리아써키트 1공장 통합환경 변경 추진 용역",
    suggestedTitle: "코리아써키트 1공장 통합환경 변경 추진 용역(2026년)",
    counterpartyName: "㈜코리아써키트",
    counterpartyBusinessRegistrationNo: "",
    contractKind: "standard",
    supplyAmount: 16000000,
    vatAmount: "1,600,000",
    contractDate: "",
    periodText: "계약일 부터 통합 환경 변경 완료시 까지",
    paymentMethod: "현금",
    milestones: [
      { label: "계약금", ratioPct: 30, amount: null, terms: "계약시" },
      { label: "중도금", ratioPct: 40, amount: null, terms: "서류 제출시" },
      { label: "잔금", ratioPct: 30, amount: null, terms: "완료시" },
    ],
    notes: ["체결일의 일자가 비어 있음"],
  });
  assert.equal(out.contractKind, "standard");
  assert.deepEqual(out.milestones.map((m) => m.amount), [4800000, 6400000, 4800000]);
  assert.equal(out.vatAmount, 1600000);
  assert.equal(out.contractDate, "");
  assert.equal(out.paymentMethod, "현금");
  assert.equal(out.notes.length, 1, "합계가 맞으면 경고를 덧붙이지 않는다");
});

test("끝수 — 비율 합 100% 인데 반올림으로 1원 어긋나면 마지막 단계에서 맞춘다", () => {
  const out = normalizeContractScan({
    contractKind: "standard",
    supplyAmount: 10000001,
    milestones: [
      { label: "선급금", ratioPct: 33.3 },
      { label: "중도금", ratioPct: 33.3 },
      { label: "준공금", ratioPct: 33.4 },
    ],
  });
  assert.equal(out.milestones.reduce((a, m) => a + (m.amount ?? 0), 0), 10000001);
});

test("문서에 적힌 단계 금액은 그대로 두고, 합계가 다르면 확인할 점에 남긴다", () => {
  const out = normalizeContractScan({
    contractKind: "standard",
    supplyAmount: 200000000,
    milestones: [
      { label: "기성금1", ratioPct: 20, amount: 40000000 },
      { label: "준공금", ratioPct: 46, amount: 92000000 },
    ],
  });
  assert.deepEqual(out.milestones.map((m) => m.amount), [40000000, 92000000]);
  assert.ok(out.notes.some((n) => n.includes("합계")), "132,000,000 ≠ 200,000,000");
});

test("단가 계약 — 모델이 단계를 돌려줘도 비운다", () => {
  const out = normalizeContractScan({
    contractKind: "unit_price",
    supplyAmount: 120900000,
    hasRateTable: true,
    contractDate: "2026. 01. 05",
    startedAt: "2026.01.01",
    endedAt: "2026년 12월 31일",
    milestones: [{ label: "선급금", ratioPct: 30 }],
  });
  assert.equal(out.contractKind, "unit_price");
  assert.deepEqual(out.milestones, []);
  assert.equal(out.hasRateTable, true);
  assert.equal(out.contractDate, "2026-01-05");
  assert.equal(out.startedAt, "2026-01-01");
  assert.equal(out.endedAt, "2026-12-31");
});

test("값 정리 — 사업자번호 형식·잘못된 날짜·알 수 없는 종류·제안 계약명 없음", () => {
  const out = normalizeContractScan({
    contractTitle: "용역 계약서",
    counterpartyBusinessRegistrationNo: "5578600306",
    contractKind: "기타",
    contractDate: "2026년 10월 일",
    endedAt: "완료 시까지",
    paymentMethod: "60일 어음",
    supplyAmount: "null",
  });
  assert.equal(out.counterpartyBusinessRegistrationNo, "557-86-00306");
  assert.equal(out.contractKind, "standard");
  assert.equal(out.contractDate, "");
  assert.equal(out.endedAt, "");
  assert.equal(out.paymentMethod, "어음");
  assert.equal(out.supplyAmount, null);
  assert.equal(out.suggestedTitle, "용역 계약서", "제안이 없으면 문서의 계약명");
  assert.equal(normalizeContractScan({ counterpartyBusinessRegistrationNo: "123-45" }).counterpartyBusinessRegistrationNo, "");
});

test("프롬프트 — 우리 회사 이름을 알려 준다", () => {
  const prompt = contractScanPrompt(["한국환경안전연구원", "(주)한국환경안전연구원"]);
  assert.ok(prompt.includes("한국환경안전연구원 / (주)한국환경안전연구원"));
  assert.ok(prompt.includes("unit_price"));
});
