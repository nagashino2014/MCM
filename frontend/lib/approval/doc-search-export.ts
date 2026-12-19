/** 문서 상세 조회 '목록 다운로드' 엑셀 — 검색 결과 한 행이 문서 한 건. */
import ExcelJS from "exceljs";
import { kstDate } from "@/lib/kst-time";
import type { DocSearchRow } from "@/lib/approval/doc-search-query";

const COLUMNS = [
  { header: "문서번호", width: 22 },
  { header: "상태", width: 9 },
  { header: "기안일", width: 12 },
  { header: "완료일", width: 12 },
  { header: "결재양식", width: 24 },
  { header: "긴급", width: 7 },
  { header: "제목", width: 50 },
  { header: "기안자", width: 11 },
  { header: "기안부서", width: 20 },
  { header: "결재선", width: 44 },
  { header: "첨부 수", width: 9 },
];
/** 화면(ApprovalDocModal DOC_STATUS_LABEL)과 같은 표기 — 클라이언트 모듈이라 여기서 import 하지 않는다. */
const STATUS_LABEL: Record<string, string> = { in_progress: "결재중", approved: "승인", rejected: "반려", canceled: "취소" };

export function docSearchFileName(now = new Date()): string {
  return `문서 상세 조회_${kstDate(now.toISOString()).replace(/-/g, "")}.xlsx`;
}

export async function createDocSearchWorkbook(rows: DocSearchRow[], lines: Map<string, string>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "MCM";
  const ws = wb.addWorksheet("문서 목록", { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = COLUMNS.map(({ header, width }) => ({ header, width }));
  ws.getRow(1).font = { bold: true };
  ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF2F4F8" } };
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLUMNS.length } };
  for (const r of rows) {
    ws.addRow([
      r.docNo ?? (r.canceledDocNo ? `${r.canceledDocNo} (취소)` : ""),
      STATUS_LABEL[r.status] ?? r.status,
      kstDate(r.submittedAt),
      kstDate(r.completedAt),
      r.formName,
      r.urgent ? "긴급" : "",
      r.title,
      r.drafterName ?? "",
      r.deptName ?? "",
      lines.get(r.docId) ?? "",
      r.attachmentCount,
    ]);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
