"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, Eye, FileText, ScanLine, Trash2, X } from "lucide-react";
import { useToast } from "@/components/ui/Toast";
import { CdHelp } from "@/components/cdash/CdHelp";
import { FileDropZone } from "@/components/ui/FileDropZone";
import { kstDateTime } from "@/lib/kst-time";
import type { ContractScanFields } from "@/lib/contracts/contract-scan-llm";

/**
 * 신규 계약 모달의 [스캔·PDF에서 불러오기](2026-12-09).
 * 복합기가 내 스캔 주소로 보낸 계약서(스캔 수신함) 또는 PC 의 PDF 를 골라 계약서 내용을 읽는다.
 * 읽은 값은 호출부가 양식에 미리 채울 뿐이다 — 저장은 사용자가 원본과 대조한 뒤에 한다.
 */

export interface ContractScanImportResult {
  file: File;
  /** 스캔 수신함에서 골랐으면 그 ID(계약 등록 뒤 '사용됨'으로 닫는다). PC 파일이면 null. */
  scanId: string | null;
  /** 내용을 못 읽었으면 null — 파일만 계약서 PDF 칸에 넣는다. */
  fields: ContractScanFields | null;
}

/** 모달 위쪽 띠에 보여 줄 불러오기 결과. */
export interface ContractScanSummary {
  fileName: string;
  /** 채운 항목 이름들. 비어 있으면 파일만 첨부한 것. */
  filled: string[];
  kindReason: string;
  /** 용역분류를 고를 때 가장 비슷했던 등록 계약명. */
  serviceBasis?: string;
  notes: string[];
}

interface ScanItem {
  scanId: string;
  filename: string;
  byteSize: number;
  pageCount: number | null;
  receivedAt: string;
}

function sizeText(bytes: number): string {
  return bytes >= 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + "MB" : Math.max(1, Math.round(bytes / 1024)) + "KB";
}

/** 신규 계약 모달 탭 아래에 놓는 띠 — 불러오기 버튼과, 불러온 뒤의 확인 안내. */
export function ContractScanBar({
  summary,
  onOpen,
  onViewOriginal,
}: {
  summary: ContractScanSummary | null;
  onOpen: () => void;
  onViewOriginal: () => void;
}) {
  return (
    <div className="px-5 pt-4">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onOpen}
          className="cd-btn cd-btn-ghost inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold cd-text-primary"
        >
          <ScanLine className="w-4 h-4" />
          스캔·PDF에서 불러오기
        </button>
        <CdHelp topic="contracts.scan-import" />
        {summary && (
          <button type="button" onClick={onViewOriginal} className="cd-btn cd-btn-ghost inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs cd-text-muted">
            <FileText className="w-4 h-4" />
            원본 보기
          </button>
        )}
      </div>
      {summary && (
        <div className="mt-2 rounded-lg border cd-border-c p-3 text-xs cd-text-muted grid gap-1">
          {summary.filled.length > 0 ? (
            <>
              <p className="cd-text">
                <b>{summary.fileName}</b> 에서 읽은 값을 채웠습니다. 저장하기 전에 원본과 대조해 주세요.
              </p>
              <p>채운 항목: {summary.filled.join(" · ")}</p>
            </>
          ) : (
            <p className="cd-text">
              <b>{summary.fileName}</b> 의 내용을 읽지 못해 계약서 PDF 로만 첨부했습니다. 항목은 직접 입력해 주세요.
            </p>
          )}
          {summary.serviceBasis && <p>용역분류 판정: 비슷한 등록 계약 ‘{summary.serviceBasis}’</p>}
          {summary.kindReason && <p>계약 종류 판정: {summary.kindReason}</p>}
          {summary.notes.length > 0 && (
            <ul className="list-disc pl-4 max-h-24 overflow-y-auto">
              {summary.notes.map((note, i) => (
                <li key={i}>{note}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function ContractScanImportDialog({
  onImported,
  onClose,
}: {
  onImported: (result: ContractScanImportResult) => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const [items, setItems] = useState<ScanItem[] | null>(null);
  const [scanAddress, setScanAddress] = useState("");
  const [retentionDays, setRetentionDays] = useState(30);
  const [localFile, setLocalFile] = useState<File | null>(null);
  /** 읽는 중인 대상(스캔 ID 또는 "local"). */
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/contracts/scans", { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const json = (await res.json()) as { items?: ScanItem[]; scanAddress?: string; retentionDays?: number };
      setItems(json.items ?? []);
      setScanAddress(json.scanAddress ?? "");
      if (json.retentionDays) setRetentionDays(json.retentionDays);
    } catch (err) {
      setItems([]);
      setError("스캔 목록을 불러오지 못했습니다: " + (err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const extract = async (file: File, scanId: string | null) => {
    setBusy(scanId ?? "local");
    setError("");
    try {
      const form = new FormData();
      form.set("file", file);
      const res = await fetch("/api/contracts/scans/extract", { method: "POST", body: form });
      const body = (await res.json().catch(() => ({}))) as { fields?: ContractScanFields; error?: string };
      if (res.ok && body.fields) {
        onImported({ file, scanId, fields: body.fields });
        return;
      }
      // 판독 실패(502)는 파일만 첨부하고 직접 입력하게 한다. 그 밖의 오류(형식·용량·권한)는 여기서 알린다.
      if (res.status === 502) {
        onImported({ file, scanId, fields: null });
        return;
      }
      setError(body.error ?? "계약서를 읽지 못했습니다(HTTP " + res.status + ").");
    } catch (err) {
      setError("계약서를 읽지 못했습니다: " + (err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const importScan = async (item: ScanItem) => {
    setBusy(item.scanId);
    setError("");
    try {
      const res = await fetch(`/api/contracts/scans/${encodeURIComponent(item.scanId)}`, { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const file = new File([await res.blob()], item.filename, { type: "application/pdf" });
      await extract(file, item.scanId);
    } catch (err) {
      setError("스캔 파일을 받지 못했습니다: " + (err as Error).message);
      setBusy(null);
    }
  };

  /** 불러오기 전에 어떤 계약서인지 확인 — 새 창의 PDF 뷰어로 연다. 창은 누른 즉시 열어 팝업 차단을 피한다. */
  const previewScan = async (item: ScanItem) => {
    const win = window.open("", "_blank");
    try {
      const res = await fetch(`/api/contracts/scans/${encodeURIComponent(item.scanId)}`, { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const url = URL.createObjectURL(new Blob([await res.blob()], { type: "application/pdf" }));
      if (win) win.location.href = url;
      else window.open(url, "_blank");
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      win?.close();
      toast.show("미리보기를 열지 못했습니다: " + (err as Error).message, "error");
    }
  };

  const discard = async (item: ScanItem) => {
    if (!window.confirm(`'${item.filename}' 스캔을 버립니다. 되돌릴 수 없습니다.`)) return;
    try {
      const res = await fetch(`/api/contracts/scans/${encodeURIComponent(item.scanId)}`, { method: "DELETE" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      setItems((prev) => (prev ?? []).filter((it) => it.scanId !== item.scanId));
    } catch (err) {
      toast.show("버리지 못했습니다: " + (err as Error).message, "error");
    }
  };

  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(scanAddress);
      toast.show("스캔 주소를 복사했습니다.", "success");
    } catch {
      toast.show("복사하지 못했습니다. 주소를 직접 선택해 복사해 주세요.", "error");
    }
  };

  return (
    <div className="fixed inset-0 z-[60] bg-[color:var(--cd-overlay)] flex items-center justify-center p-4">
      <div className="cd-card rounded-lg w-[min(640px,calc(100vw-32px))] max-h-[min(760px,calc(100vh-32px))] shadow-[var(--cd-shadow-dialog)] overflow-hidden flex flex-col">
        <div className="p-5 border-b cd-border-c flex items-start justify-between gap-3">
          <h3 className="text-base font-semibold cd-text inline-flex items-center gap-1">
            스캔·PDF에서 불러오기
            <CdHelp topic="contracts.scan-import" />
          </h3>
          <button type="button" onClick={onClose} disabled={busy != null} className="cd-text-faint hover:opacity-70 disabled:opacity-40" aria-label="닫기">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="overflow-y-auto p-5 grid gap-5">
          {busy != null && (
            <p className="rounded-lg border border-[color:var(--cd-primary)] cd-tint-primary p-3 text-sm cd-text-primary" role="status">
              계약서를 읽는 중입니다. 보통 20~50초 걸립니다. 창을 닫지 말고 기다려 주세요.
            </p>
          )}
          {error && (
            <p className="rounded-lg border border-[color:var(--cd-error)] p-3 text-sm text-[color:var(--cd-error)]" role="alert">
              {error}
            </p>
          )}

          <section className="grid gap-2">
            <p className="cd-label-text">복합기에서 보낸 스캔</p>
            {scanAddress && (
              <div className="flex flex-wrap items-center gap-2 text-xs cd-text-muted">
                <span>내 스캔 주소</span>
                <code className="rounded-md border cd-border-c px-2 py-1 cd-text select-all">{scanAddress}</code>
                <button type="button" onClick={() => void copyAddress()} className="cd-btn cd-btn-ghost inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs cd-text-muted">
                  <Copy className="w-3.5 h-3.5" />
                  주소 복사
                </button>
              </div>
            )}
            {items == null ? (
              <p className="text-sm cd-text-faint">불러오는 중…</p>
            ) : items.length === 0 ? (
              <p className="rounded-lg border cd-border-c p-3 text-sm cd-text-faint">
                받은 스캔이 없습니다. 복합기에서 스캔 주소로 보내면 1~2분 안에 여기에 나타납니다.
              </p>
            ) : (
              <ul className="rounded-lg border cd-border-c divide-y divide-[color:var(--cd-border)]">
                {items.map((item) => (
                  <li key={item.scanId} className="flex items-center gap-3 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm cd-text truncate">{item.filename}</p>
                      <p className="cd-hint">
                        {kstDateTime(item.receivedAt)} · {item.pageCount != null ? item.pageCount + "쪽 · " : ""}
                        {sizeText(item.byteSize)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void previewScan(item)}
                      className="cd-btn cd-btn-ghost rounded-lg p-2 cd-text-muted"
                      title="미리보기"
                      aria-label={`${item.filename} 미리보기`}
                    >
                      <Eye className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={busy != null}
                      onClick={() => void importScan(item)}
                      className="rounded-lg px-3 py-2 text-xs font-semibold text-white cd-fill-primary disabled:opacity-60 whitespace-nowrap"
                    >
                      {busy === item.scanId ? "읽는 중…" : "불러오기"}
                    </button>
                    <button
                      type="button"
                      disabled={busy != null}
                      onClick={() => void discard(item)}
                      className="cd-btn cd-btn-ghost rounded-lg p-2 cd-text-faint disabled:opacity-40"
                      title="스캔 버리기"
                      aria-label={`${item.filename} 스캔 버리기`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="cd-hint">쓰지 않은 스캔은 {retentionDays}일 뒤 자동으로 지워집니다.</p>
          </section>

          <section className="grid gap-2">
            <p className="cd-label-text">PC에 있는 계약서 PDF</p>
            <FileDropZone value={localFile} onChange={setLocalFile} hint="계약서 PDF 1개 · 30MB 이하" disabled={busy != null} />
            <div className="flex justify-end">
              <button
                type="button"
                disabled={!localFile || busy != null}
                onClick={() => localFile && void extract(localFile, null)}
                className="rounded-lg px-4 py-2 text-sm font-semibold text-white cd-fill-primary disabled:opacity-60"
              >
                {busy === "local" ? "읽는 중…" : "이 파일 읽기"}
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
