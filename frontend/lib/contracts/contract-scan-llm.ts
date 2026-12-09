/**
 * 계약서 스캔 PDF → 신규 계약 입력값(2026-12-09, Claude 멀티모달 — permit-review-llm 과 같은 패턴).
 * 신규 계약 모달의 [스캔·PDF에서 불러오기]가 호출한다. 결과는 양식에 미리 채울 뿐이고 저장은 사용자가 검수한 뒤에 한다.
 *
 * 계약 종류 판정이 핵심이다.
 *  - 일반 계약: 대금 지급 단계(계약금·중도금·잔금, 선급금·준공금 등)가 계약서에 적혀 있다 → 청구·수금 단계를 채운다.
 *  - 단가 계약: 지급 단계 없이 단가표(Unit Price·Price Table)로 실적 정산한다 → 청구·수금 단계는 비운다.
 * 금액은 모두 부가세 제외(공급가) 기준이다 — 신규 계약 모달의 단계 금액 합계가 곧 계약금액이기 때문이다.
 * ANTHROPIC_API_KEY 미설정·호출 실패 시 null(호출부가 "직접 입력" 안내).
 */

import { PDFDocument } from "pdf-lib";
import { claudeMessages } from "@/lib/ai/claude-client";

const MODEL = process.env.CONTRACT_SCAN_MODEL || "claude-sonnet-5";
/** 단가표·보충계약이 뒤쪽 별첨에 붙는 일이 많아 넉넉히 보낸다(API 한도 100쪽). */
import type { ServiceSuggestion } from "@/lib/contracts/service-classifier";

export const CONTRACT_SCAN_MAX_PAGES = 60;
/** base64 로 1.33배가 되므로 요청 한도(32MB) 안쪽에 들도록 원본 기준으로 자른다. */
export const CONTRACT_SCAN_MAX_BYTES = 22 * 1024 * 1024;

export interface ContractScanMilestone {
  /** 문서 표기 그대로의 단계명(계약금·중도금·잔금 등). */
  label: string;
  /** 계약금액 대비 비율(%) — 문서에 없으면 null. */
  ratioPct: number | null;
  /** 부가세 제외 금액(원). 문서에 금액이 없고 비율만 있으면 공급가 × 비율로 계산한 값. */
  amount: number | null;
  /** 지급 시점·조건(예: "서류 제출 시 월말 계산서 발행 후 30일"). */
  terms: string;
}

export interface ContractScanFields {
  /** 문서에 적힌 계약명 그대로. */
  contractTitle: string;
  /** 사내 계약명 관례("상대 약칭 사업장 용역명(연도년)")로 다듬은 제안. 양식에는 이 값을 채운다. */
  suggestedTitle: string;
  counterpartyName: string;
  counterpartyBusinessRegistrationNo: string;
  counterpartyAddress: string;
  /** 대상 사업장 힌트(계약명·본문에 적힌 공장·사업장 이름). */
  siteName: string;
  contractKind: "standard" | "unit_price";
  /** 종류 판정 근거 한 줄(화면 표시용). */
  kindReason: string;
  /** 부가세 제외 계약금액(원). 단가 계약은 예상 총액이 적혀 있을 때만. */
  supplyAmount: number | null;
  vatAmount: number | null;
  /** 체결일 YYYY-MM-DD — 일자가 비어 있으면 "". */
  contractDate: string;
  startedAt: string;
  endedAt: string;
  /** 계약기간 원문(날짜로 못 바꾼 "완료 시까지" 등도 그대로). */
  periodText: string;
  /** "현금" | "어음" | "" */
  paymentMethod: string;
  milestones: ContractScanMilestone[];
  /** 단가표가 문서에 있는지. */
  hasRateTable: boolean;
  /** 사람이 확인해야 할 점(못 읽은 칸·모호한 조건). */
  notes: string[];
  /** 계약명으로 고른 용역분류·세분류(등록된 계약 기준, lib/contracts/service-classifier.ts). 추출 라우트가 채운다. */
  service?: ServiceSuggestion | null;
  pagesSent: number;
  pagesTotal: number;
  model: string;
}

const str = (v: unknown): string => {
  if (v == null) return "";
  const s = String(v).trim();
  return s === "null" ? "" : s;
};

const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const n = Number(String(v).replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) && String(v).match(/\d/) ? n : null;
};

/** "2026. 3. 15." / "2026-03-15" / "2026년 3월 15일" → YYYY-MM-DD. 일자가 없으면 "". */
function normalizeDate(v: unknown): string {
  const s = str(v);
  const m = s.match(/(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/);
  if (!m) return "";
  const mm = Number(m[2]);
  const dd = Number(m[3]);
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return "";
  return `${m[1]}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

function normalizeBizNo(v: unknown): string {
  const d = str(v).replace(/\D/g, "");
  return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}` : "";
}

export function contractScanPrompt(ourCompanyNames: string[]): string {
  const ours = ourCompanyNames.filter(Boolean).join(" / ") || "(이름 미상)";
  return (
    "이 파일은 한국의 용역·도급 계약서 스캔본입니다(표지, 계약 조건, 보충 계약서, 단가표·견적 별첨이 함께 있을 수 있음).\n" +
    `우리 회사(용역을 수행하는 쪽)는 다음 이름으로 적혀 있습니다: ${ours}. ` +
    "계약 상대(counterparty)는 우리 회사가 아닌 쪽 — 발주자·갑·도급인 — 입니다.\n" +
    "아래 필드를 추출해 JSON만 출력하세요(설명·코드블록 금지).\n" +
    "매우 중요: 문서에 실제로 인쇄·기재된 내용만 사용하세요. 없는 값은 지어내지 말고 빈 문자열·null·빈 배열로 두고, 그 사실을 notes에 적으세요.\n" +
    "- contractTitle: 계약명(용역명·건명). 문서 표기 그대로. 상대 회사명 접두(㈜○○)는 유지.\n" +
    "- suggestedTitle: 사내 계약 대장용 이름. 형식은 '{계약 상대 약칭} {사업장·공장명} {용역 내용}({체결 연도}년)'. " +
    "약칭은 ㈜·(주)·주식회사를 뺀 상호, 용역 내용은 문서의 계약명에서 '계약서' 같은 꼬리말과 상대 회사명을 뺀 것. " +
    "예: '코리아써키트 1공장 통합환경 변경 추진 용역(2026년)', '삼성전기 부산사업장 통합환경인허가 대행 도급 계약(2026년)'. " +
    "사업장명이 문서에 없으면 생략하고, 체결 연도를 모르면 계약기간 시작 연도를 쓰세요. 문서에 없는 용역 내용을 덧붙이지 마세요.\n" +
    "- counterpartyName: 계약 상대의 상호(법인명). ㈜/(주)/주식회사 표기 그대로.\n" +
    "- counterpartyBusinessRegistrationNo: 계약 상대의 사업자등록번호(000-00-00000). 우리 회사 번호를 넣지 마세요. 없으면 빈 문자열.\n" +
    "- counterpartyAddress: 계약 상대 주소.\n" +
    "- siteName: 용역 대상 사업장·공장 이름(계약명이나 본문에 적혀 있으면). 없으면 빈 문자열.\n" +
    "- contractKind: 'standard' 또는 'unit_price'.\n" +
    "  · 'unit_price'(단가 계약): 대금을 '단가 × 실적 수량'으로 정산하고, 계약금·중도금·잔금 같은 지급 단계가 정해져 있지 않으며, 단가표(Unit Price, Price Table, 단가 기준표)가 붙어 있는 계약.\n" +
    "  · 'standard'(일반 계약): 총액이 정해져 있고 지급 단계(계약금/선급금/중도금/기성금/잔금/준공금 등)나 일시 지급 조건이 적힌 계약.\n" +
    "- kindReason: 위 판정의 근거를 한 문장으로(어느 조항·표를 봤는지).\n" +
    "- supplyAmount: 부가세 제외 계약금액(원, 숫자). 합계만 있고 'VAT 포함'이면 포함 금액÷1.1 로 환산하지 말고 null 로 두고 notes에 적으세요. 단가 계약은 예상 총액이 적혀 있을 때만.\n" +
    "- vatAmount: 부가세액(원, 숫자). 없으면 null.\n" +
    "- contractDate: 계약 체결일(YYYY-MM-DD). 날인 면의 날짜. 연·월만 있고 일이 비어 있으면 빈 문자열로 두고 notes에 '체결일의 일자가 비어 있음'을 적으세요.\n" +
    "- startedAt / endedAt: 계약기간 시작·종료일(YYYY-MM-DD). '계약일부터', '완료 시까지'처럼 날짜가 아니면 빈 문자열.\n" +
    "- periodText: 계약기간 원문 그대로.\n" +
    "- paymentMethod: 대금 지급 수단이 '현금'이면 \"현금\", '어음'이면 \"어음\", 적혀 있지 않으면 빈 문자열.\n" +
    "- milestones: 대금 지급 단계 배열. 일반 계약에서만 채우고 단가 계약이면 빈 배열. 각 원소:\n" +
    "  · label: 단계명(문서 표기 그대로 — 계약금, 선급금, 중도금, 기성금1, 잔금, 준공금 등. '완료 후'처럼 마지막 단계만 이름이 없으면 앞 단계 이름에 맞춰 '잔금' 또는 '준공금'으로. " +
    "어느 단계에도 이름이 없고 비율·금액만 있으면 계약 체결 시 지급분은 '선급금', 중간 단계는 '기성금1', '기성금2'…, 마지막 단계는 '준공금'으로).\n" +
    "  · ratioPct: 계약금액 대비 비율(%) 숫자, 없으면 null.\n" +
    "  · amount: 그 단계의 부가세 제외 금액(원, 숫자). 문서에 금액이 직접 적혀 있을 때만, 없으면 null(비율로 계산하지 마세요).\n" +
    "  · terms: 지급 시점과 조건만 짧게(예: '서류 제출 시 월말 계산서 발행 후 30일 현금'). " +
    "금액·비율과 '지급한다' 같은 서술은 넣지 마세요 — '일금 ○○원정', '₩4,800,000', '계약금액의 30%를 지급한다'는 terms 가 아니라 amount·ratioPct 에 들어갑니다.\n" +
    "  표지와 본문 조항에 지급 조건이 둘 다 있으면 더 자세한 쪽을 쓰고, 서로 다르면 notes에 적으세요. 일시불이면 단계 1개.\n" +
    "- hasRateTable: 단가표가 문서에 있으면 true.\n" +
    "- notes: 사람이 확인해야 할 점의 배열(판독이 불확실한 글자·금액, 비어 있는 칸, 모순되는 조건). 없으면 빈 배열.\n" +
    '형식: {"contractTitle":"","suggestedTitle":"","counterpartyName":"","counterpartyBusinessRegistrationNo":"","counterpartyAddress":"","siteName":"",' +
    '"contractKind":"standard","kindReason":"","supplyAmount":null,"vatAmount":null,"contractDate":"","startedAt":"","endedAt":"","periodText":"",' +
    '"paymentMethod":"","milestones":[{"label":"","ratioPct":null,"amount":null,"terms":""}],"hasRateTable":false,"notes":[]}'
  );
}

/**
 * 지급 조건에서 금액 문구를 걷어 낸다 — 금액은 청구금액 칸에 따로 들어가므로 조건 칸에는 시점·조건만 남긴다.
 * 모델이 프롬프트를 어기고 '일금 사백팔십만원정(₩4,800,000)을 … 지급한다' 처럼 돌려줄 때의 안전망.
 */
export function cleanPaymentTerms(terms: string): string {
  return terms
    .replace(/(?<![가-힣])(?:일\s*금|금)\s*[가-힣0-9,\s]{1,40}?원\s*정?/g, " ") // '현금'·'잔금'의 금 은 건드리지 않는다
    .replace(/[₩￦\\]\s*[0-9][0-9,]*(?:\s*원)?(?:\s*-)?/g, " ")
    .replace(/[0-9][0-9,]*\s*(?:천|만|억)?\s*원\s*정?/g, " ")
    .replace(/(?:계약\s*금액|총\s*금액|용역\s*대금|용역비|대금)\s*의\s*[0-9.]+\s*(?:%|％|퍼센트)/g, " ")
    .replace(/\(\s*(?:VAT|V\.A\.T\.?|부가(?:가치)?세)[^)]*\)/gi, " ")
    .replace(/\(\s*\)|\[\s*\]/g, " ")
    .replace(/(?:을|를|은|는)?\s*(?:지급|지불)\s*(?:한다|하기로\s*한다|함|하며|하고)\s*\.?\s*$/g, " ")
    .replace(/^\s*(?:을|를|은|는|으로|로)\s+/, "")
    .replace(/\s+([,.])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s,.:;·-]+|[\s,:;·-]+$/g, "");
}

/**
 * 모델 응답(JSON) → 화면이 쓰는 값으로 정리.
 * 단계 금액: 문서에 금액이 없고 비율만 있으면 공급가 × 비율(원 단위 반올림)로 채우고,
 * 비율 합이 100%이면 마지막 단계에서 끝수를 맞춰 합계가 공급가와 같게 한다.
 */
export function normalizeContractScan(raw: Record<string, unknown>): Omit<ContractScanFields, "pagesSent" | "pagesTotal" | "model"> {
  const notes = Array.isArray(raw.notes) ? raw.notes.map(str).filter(Boolean) : [];
  const contractKind = str(raw.contractKind) === "unit_price" ? "unit_price" : "standard";
  const supplyAmount = num(raw.supplyAmount);

  let milestones: ContractScanMilestone[] = [];
  if (contractKind === "standard" && Array.isArray(raw.milestones)) {
    milestones = (raw.milestones as unknown[])
      .map((m) => {
        const o = (m && typeof m === "object" ? m : {}) as Record<string, unknown>;
        return { label: str(o.label), ratioPct: num(o.ratioPct), amount: num(o.amount), terms: cleanPaymentTerms(str(o.terms)) };
      })
      .filter((m) => m.label || m.amount != null || m.ratioPct != null);

    if (supplyAmount != null && supplyAmount > 0) {
      for (const m of milestones) {
        if (m.amount == null && m.ratioPct != null) m.amount = Math.round((supplyAmount * m.ratioPct) / 100);
      }
      const allRatio = milestones.length > 0 && milestones.every((m) => m.ratioPct != null);
      const ratioSum = milestones.reduce((a, m) => a + (m.ratioPct ?? 0), 0);
      if (allRatio && Math.abs(ratioSum - 100) < 0.01) {
        const sum = milestones.reduce((a, m) => a + (m.amount ?? 0), 0);
        const last = milestones[milestones.length - 1];
        if (sum !== supplyAmount && last.amount != null && Math.abs(sum - supplyAmount) <= milestones.length) {
          last.amount += supplyAmount - sum;
        }
      }
      const filled = milestones.filter((m) => m.amount != null);
      const sum = filled.reduce((a, m) => a + (m.amount ?? 0), 0);
      if (filled.length === milestones.length && milestones.length > 0 && sum !== supplyAmount) {
        notes.push(`지급 단계 금액 합계(${sum.toLocaleString("ko-KR")}원)가 계약금액(${supplyAmount.toLocaleString("ko-KR")}원)과 다릅니다.`);
      }
    }
  }

  const paymentMethodRaw = str(raw.paymentMethod);
  return {
    contractTitle: str(raw.contractTitle),
    suggestedTitle: str(raw.suggestedTitle) || str(raw.contractTitle),
    counterpartyName: str(raw.counterpartyName),
    counterpartyBusinessRegistrationNo: normalizeBizNo(raw.counterpartyBusinessRegistrationNo),
    counterpartyAddress: str(raw.counterpartyAddress),
    siteName: str(raw.siteName),
    contractKind,
    kindReason: str(raw.kindReason),
    supplyAmount,
    vatAmount: num(raw.vatAmount),
    contractDate: normalizeDate(raw.contractDate),
    startedAt: normalizeDate(raw.startedAt),
    endedAt: normalizeDate(raw.endedAt),
    periodText: str(raw.periodText),
    paymentMethod: paymentMethodRaw.includes("어음") ? "어음" : paymentMethodRaw.includes("현금") ? "현금" : "",
    milestones,
    hasRateTable: raw.hasRateTable === true || str(raw.hasRateTable) === "true",
    notes,
  };
}

/** 앞쪽 CONTRACT_SCAN_MAX_PAGES 쪽만 남긴 PDF. 암호화·손상 PDF 는 원본 그대로 보낸다. */
export async function trimContractPdf(buf: Buffer): Promise<{ data: Buffer; pagesSent: number; pagesTotal: number }> {
  try {
    const src = await PDFDocument.load(buf, { ignoreEncryption: true });
    const total = src.getPageCount();
    if (total <= CONTRACT_SCAN_MAX_PAGES) return { data: buf, pagesSent: total, pagesTotal: total };
    const out = await PDFDocument.create();
    const pages = await out.copyPages(src, Array.from({ length: CONTRACT_SCAN_MAX_PAGES }, (_, i) => i));
    for (const p of pages) out.addPage(p);
    return { data: Buffer.from(await out.save()), pagesSent: CONTRACT_SCAN_MAX_PAGES, pagesTotal: total };
  } catch {
    return { data: buf, pagesSent: 0, pagesTotal: 0 };
  }
}

export class ContractScanError extends Error {}

export async function extractContractFromPdf(
  buf: Buffer,
  opts: { ourCompanyNames: string[]; userId?: string | null }
): Promise<ContractScanFields | null> {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  const { data, pagesSent, pagesTotal } = await trimContractPdf(buf);
  if (data.length > CONTRACT_SCAN_MAX_BYTES) {
    throw new ContractScanError("파일이 너무 커서 분석할 수 없습니다(22MB 초과). 흑백·300dpi 로 다시 스캔해 주세요.");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180000);
  try {
    const r = await claudeMessages({
      feature: "contract.scan_extract",
      model: MODEL,
      max_tokens: 12000, // 추론 토큰이 같은 한도에서 나가므로 넉넉히(4000 이면 긴 계약서에서 JSON 이 잘렸다)
      messages: [
        {
          role: "user",
          content: [
            { type: "document", source: { type: "base64", media_type: "application/pdf", data: data.toString("base64") } },
            { type: "text", text: contractScanPrompt(opts.ourCompanyNames) },
          ],
        },
      ],
      signal: controller.signal,
      userId: opts.userId ?? null,
      meta: { pagesSent, pagesTotal, bytes: data.length },
    });
    if (!r.ok) {
      console.warn("[contract-scan-llm] HTTP", r.status, r.errorText ?? "");
      return null;
    }
    const jsonMatch = r.text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const raw = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
    return { ...normalizeContractScan(raw), pagesSent, pagesTotal, model: r.model };
  } catch (err) {
    console.warn("[contract-scan-llm] 실패", err instanceof Error ? err.message : err);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
