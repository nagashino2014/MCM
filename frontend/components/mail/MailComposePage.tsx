"use client";

// 메일 쓰기 — 별도 페이지(G2-8, 모달 폐지: 편집 도구가 많아 전용 페이지가 적합 · 네이버 메일 방식).
// 진입: /mail/compose (새 메일) · ?mode=reply|replyall|forward&id=<messageId> (인용) · ?draft=<draftId> (이어쓰기)
//   · ?mode=resend&id=<messageId> (보낸메일 다시보내기 — 받는 사람·참조·숨은참조·제목·본문·첨부를 그대로 채움, 2026-11-12).
// 첨부: [내 PC](탐색기) + [문서함](개인문서함 파일 선택 창, F-13 2026-10-21) + 상시 드래그 앤 드롭 존.
//   드래그 앤 드롭은 파일당 30MB, 탐색기 선택은 파일당 2GB(2026-09-17 사용자 요청).
//   일반 첨부(메일 원문)는 총 25MB 까지 — 넘치는 파일은 대용량 첨부(S3 업로드 + 본문 다운로드 링크, 30일)로 보낸다.
// 인라인 이미지: blob 미리보기 → 발송 시 cid: 첨부(MIME inline)로 치환 — 외부 수신측에서도 표시.
// 서명 자동삽입·드래프트 3초 자동저장. 발송 성공 시 /mail 복귀.

import { kstDate } from "@/lib/kst-time";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, ChevronDown, ChevronUp, FolderOpen, HardDrive, Paperclip, PenLine, Save, Send, Settings2, UploadCloud, X } from "lucide-react";
import { useCdashTheme } from "@/components/cdash/useCdashTheme";
import { CdHelp } from "@/components/cdash/CdHelp";
import { CdPageHeader } from "@/components/cdash/CdPageHeader";
import { CdButton } from "@/components/cdash/CdButton";
import { CdModal } from "@/components/cdash/CdModal";
import { useCdToast } from "@/components/cdash/CdToast";
import { MailEditor } from "@/components/mail/MailEditor";
import { MailSignatureManager } from "@/components/mail/MailSignatureManager";
import { RecipientInput } from "@/components/mail/RecipientInput";
import type { MailMessageDetail } from "@/lib/mail/messages";
import type { MailSignature } from "@/lib/mail/signatures";
import { resendSeed } from "@/lib/mail/compose-layout";
import "@/components/cdash/cdash.css";

/** 일반 첨부(메일 원문) 총량 — SES·수신 측 한도(api/mail/send 와 동일). */
const MAX_TOTAL_ATTACH_BYTES = 25 * 1024 * 1024;
/** 드래그 앤 드롭 파일당 상한. */
const MAX_DROP_FILE_BYTES = 30 * 1024 * 1024;
/** 탐색기 선택 파일당 상한(대용량 첨부 — lib/mail/large-attachments 와 동일). */
const MAX_PICK_FILE_BYTES = 2 * 1024 * 1024 * 1024;

/** 개인문서함 목록 행(/api/personal-docs — lib/files/personal PersonalDocRow). */
interface PersonalDocItem {
  documentId: string;
  fileName: string;
  contentType: string | null;
  byteSize: number;
  createdAt: string;
}

const sizeText = (bytes: number) =>
  bytes >= 1024 * 1024 * 1024
    ? `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
    : bytes >= 1024 * 1024
      ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
      : `${Math.ceil(bytes / 1024)} KB`;

/**
 * 발송 방식 계획 — 목록 순서대로 일반 첨부 예산(25MB − 인라인 이미지)에 담고, 넘치는 파일은 대용량 첨부.
 * 한 번 넘친 뒤에도 뒤의 작은 파일은 남은 예산에 들어갈 수 있다.
 */
function planAttachments(files: File[], inlineBytes: number): Array<"mime" | "large"> {
  let budget = MAX_TOTAL_ATTACH_BYTES - inlineBytes;
  return files.map((f) => {
    if (f.size <= budget) {
      budget -= f.size;
      return "mime";
    }
    return "large";
  });
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 인용 본문 — 원문 cid 이미지는 앱 첨부 URL 로 치환(앱 내 표시용. 외부 재전송 시 원 첨부 재포함은 후속). */
function buildQuote(d: MailMessageDetail): string {
  let body = d.bodyHtml ?? `<div style="white-space:pre-wrap">${escapeHtml(d.bodyText ?? "")}</div>`;
  for (const a of d.attachments) {
    if (a.contentId) body = body.split(`cid:${a.contentId}`).join(`/api/mail/attachments?id=${encodeURIComponent(a.attachmentId)}`);
  }
  const when = d.receivedAt ?? d.sentAt ?? d.createdAt;
  return (
    `<div><br></div><div><br></div>` +
    `<div style="color:#888;font-size:12px">-------- 원본 메일 --------<br>` +
    `보낸사람: ${escapeHtml(d.fromAddr ?? "-")}<br>` +
    `날짜: ${escapeHtml(when)}<br>` +
    `제목: ${escapeHtml(d.subject)}</div>` +
    `<blockquote style="margin:8px 0 0;padding-left:12px;border-left:3px solid #ccc">${body}</blockquote>`
  );
}

function prefixSubject(prefix: "Re" | "Fwd", subject: string): string {
  const re = new RegExp(`^${prefix}:\\s*`, "i");
  return re.test(subject) ? subject : `${prefix}: ${subject}`;
}

/**
 * 제목의 사명 표시([한국환경안전연구원] 등) 적용 — 서명에 지정된 값으로 교체한다.
 * 맨 앞의 기존 대괄호 표시는 걷어내므로 서명을 바꿔도 이전 사명이 남지 않는다.
 */
function applySubjectPrefix(subject: string, prefix: string | null | undefined): string {
  const stripped = subject.replace(/^\s*\[[^\]]*\]\s*/, "");
  const name = prefix?.trim();
  return name ? `[${name}] ${stripped}` : stripped;
}

interface InlineImage {
  cid: string;
  file: File;
  blobUrl: string;
}

export function MailComposePage() {
  const { theme } = useCdashTheme();
  const { toast } = useCdToast();
  const router = useRouter();
  const searchParams = useSearchParams();

  const [loadingSeed, setLoadingSeed] = useState(true);
  const [myAddress, setMyAddress] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [showCc, setShowCc] = useState(false);
  const [bcc, setBcc] = useState("");
  const [showBcc, setShowBcc] = useState(false);
  // 개인별 보내기(2026-11-12 직원 요청 2) — 받는 사람마다 따로 발송(각자 자기 주소만 보임). 참조·숨은참조는 쓰지 않는다.
  const [individual, setIndividual] = useState(false);
  // 파일첨부 끌어 놓기 칸 접기(2026-11-12 사용자 요청) — 이 브라우저에 기억한다(저장소가 막혀도 기본은 펼침).
  const [attachOpen, setAttachOpen] = useState(true);
  useEffect(() => {
    try {
      if (window.localStorage.getItem("mail-compose-attach-open") === "0") setAttachOpen(false);
    } catch {
      /* 무시 */
    }
  }, []);
  const changeAttachOpen = (open: boolean) => {
    setAttachOpen(open);
    try {
      window.localStorage.setItem("mail-compose-attach-open", open ? "1" : "0");
    } catch {
      /* 무시 */
    }
  };
  const [subject, setSubject] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  // 대용량 첨부 업로드 캐시(File → uploadId) — 발송 실패 후 재시도 시 같은 파일을 다시 올리지 않는다.
  const largeUploads = useRef(new WeakMap<File, string>());
  const [uploadNote, setUploadNote] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [draftState, setDraftState] = useState<"idle" | "saving" | "saved">("idle");
  const [dragging, setDragging] = useState(false);
  const [signatureOpen, setSignatureOpen] = useState(false); // 서명 관리 모달
  const [sigMenuOpen, setSigMenuOpen] = useState(false); // 서명 드롭다운(G2-10)
  const [signatures, setSignatures] = useState<MailSignature[]>([]);
  const dragDepth = useRef(0);
  const editorRef = useRef<HTMLDivElement>(null);
  // 본문 창 기본 높이(2026-11-12 사용자 요청) — 위쪽을 줄여 확보한 높이를 본문에 준다. 본문 창 아래 끝을 화면(=좌측 메뉴)
  // 아래 끝에 맞추는 최소 높이를 잰다. 셸이 h-dvh 라 이 화면의 보이는 아래 끝이 좌측 메뉴 아래 끝과 같다.
  // 내용이 많으면 종전처럼 더 늘어난다(최소 높이일 뿐). 위쪽 칸(받는 사람 칩 줄바꿈·참조·첨부 접기)이 바뀌면 다시 잰다.
  const rootRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const [editorMinPx, setEditorMinPx] = useState<number | undefined>(undefined);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const idemRef = useRef("");
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const threadRef = useRef<{ inReplyTo: string | null; references: string[] }>({ inReplyTo: null, references: [] });
  const inlineImages = useRef<InlineImage[]>([]);

  // ── 시드 로딩(모드별) ─────────────────────────────
  useEffect(() => {
    idemRef.current = globalThis.crypto?.randomUUID?.() ?? String(Date.now() + Math.random());
    const mode = searchParams.get("mode");
    const id = searchParams.get("id");
    const draftParam = searchParams.get("draft");
    // 주소록(G6-A) 등에서 받는 사람을 지정해 진입(/mail/compose?to=...).
    const toParam = searchParams.get("to");
    if (toParam) setTo(toParam);
    // 매뉴얼 [틀린 내용 알리기] 등에서 제목·본문(평문)을 채워 진입(/mail/compose?subject=...&body=...) — 새 메일일 때만.
    const prefillNew = !draftParam && !(id && mode);
    const subjectParam = prefillNew ? searchParams.get("subject") : null;
    const bodyParam = prefillNew ? searchParams.get("body") : null;
    if (subjectParam) setSubject(subjectParam.slice(0, 200));

    const load = async () => {
      try {
        // 내 메일함(발신 표시) + 기본 서명(서명 템플릿 → 없으면 구 mailbox.signature_html 폴백).
        let signature: string | null = null;
        // 전체답장에서 뺄 내 주소 전부(.app·.com) — state 는 이 effect 안에서 아직 갱신 전이라 지역 변수로 둔다.
        let myAddrs: string[] = [];
        try {
          const r = await fetch("/api/mail/mailbox");
          if (r.ok) {
            const d = await r.json();
            setMyAddress(String(d.address ?? ""));
            myAddrs = [String(d.address ?? ""), ...(Array.isArray(d.addresses) ? d.addresses.map(String) : [])]
              .map((a) => a.toLowerCase())
              .filter(Boolean);
            setDisplayName(String(d.displayName ?? ""));
            signature = d.signatureHtml != null ? String(d.signatureHtml) : null;
          }
        } catch {
          /* noop */
        }
        let defaultPrefix: string | null = null;
        try {
          const r = await fetch("/api/mail/signatures");
          if (r.ok) {
            const d = await r.json();
            const list = Array.isArray(d.signatures) ? (d.signatures as MailSignature[]) : [];
            setSignatures(list);
            const def = list.find((s) => s.isDefault);
            if (def) {
              signature = def.bodyHtml;
              defaultPrefix = def.subjectPrefix;
            }
          }
        } catch {
          /* noop */
        }
        // 서명 앞 "--" 구분선은 넣지 않는다(2026-11-12 직원 요청 7 — 입력하지 않은 글자로 보임. 서명 드롭다운·모바일 앱 경로와 같게).
        const sig = signature ? `<br><br><div>${signature}</div>` : "";

        const prefillHtml = bodyParam
          ? `<div>${bodyParam.slice(0, 4000).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string).replace(/\n/g, "<br>")}</div>`
          : "";
        let initialHtml = `${prefillHtml}<div><br></div>${sig}`;
        if (draftParam) {
          const r = await fetch("/api/mail/drafts");
          if (r.ok) {
            const d = await r.json();
            const found = (Array.isArray(d.drafts) ? d.drafts : []).find(
              (x: { draftId: string }) => x.draftId === draftParam
            );
            if (found) {
              setTo(String(found.to ?? ""));
              setCc(String(found.cc ?? ""));
              setShowCc(!!found.cc);
              setBcc(String(found.bcc ?? ""));
              setShowBcc(!!found.bcc);
              setSubject(String(found.subject ?? ""));
              setDraftId(String(found.draftId));
              threadRef.current.inReplyTo = found.inReplyTo ?? null;
              initialHtml = String(found.bodyHtml ?? initialHtml);
            }
          }
        } else if (id && mode === "resend") {
          // 다시보내기 — 보낸 메일 그대로(제목 접두어·서명 추가 없음). 첨부·본문 그림은 원본을 내려받아 다시 싣는다.
          const r = await fetch(`/api/mail/messages/${encodeURIComponent(id)}?peek=1`);
          if (r.ok) {
            const d = (await r.json()) as MailMessageDetail;
            const seed = resendSeed(d);
            // 끝에 ", " 를 붙여 마지막 주소까지 확정 칩으로 보이게 한다(입력 중 글자로 남지 않게).
            const chips = (v: string) => (v ? `${v}, ` : "");
            setTo(chips(seed.to));
            setCc(chips(seed.cc));
            setShowCc(!!seed.cc);
            setBcc(chips(seed.bcc));
            setShowBcc(!!seed.bcc);
            setSubject(seed.subject);
            setIndividual(seed.individual);
            let html = seed.bodyHtml;
            const cidDomain = myAddrs[0]?.split("@")[1] || "koensain.app";
            const reattached: File[] = [];
            let failed = 0;
            for (const a of d.attachments) {
              const inline = !!a.contentId && html.includes(`cid:${a.contentId}`);
              if (a.contentId && !inline) continue; // 본문에서 쓰지 않는 인라인 조각은 다시 싣지 않는다
              try {
                const res = await fetch(`/api/mail/attachments?id=${encodeURIComponent(a.attachmentId)}`, { cache: "no-store" });
                if (!res.ok) throw new Error(String(res.status));
                const blob = await res.blob();
                const file = new File([blob], a.filename, { type: a.contentType || blob.type || "application/octet-stream" });
                if (inline) {
                  const cid = `${globalThis.crypto?.randomUUID?.() ?? Date.now()}@${cidDomain}`;
                  const blobUrl = URL.createObjectURL(file);
                  inlineImages.current.push({ cid, file, blobUrl });
                  html = html.split(`cid:${a.contentId}`).join(blobUrl);
                } else {
                  reattached.push(file);
                }
              } catch {
                failed += 1;
              }
            }
            if (reattached.length) setFiles(reattached);
            if (failed) toast(`원본 첨부 ${failed}개를 불러오지 못했습니다. 다시 첨부해 주세요.`, "warn");
            initialHtml = html;
          }
        } else if (id && (mode === "reply" || mode === "replyall" || mode === "forward")) {
          const r = await fetch(`/api/mail/messages/${id}`);
          if (r.ok) {
            const d = (await r.json()) as MailMessageDetail;
            const quote = buildQuote(d);
            initialHtml = `<div><br></div>${sig}${quote}`;
            if (mode === "forward") {
              setSubject(prefixSubject("Fwd", d.subject));
              threadRef.current.references = d.references;
            } else {
              setTo(d.fromAddr ?? "");
              if (mode === "replyall") {
                const ccList = [...d.toAddrs, ...d.ccAddrs].map((a) => a.address).filter((a) => a && !myAddrs.includes(a.toLowerCase()));
                if (ccList.length) {
                  setCc(ccList.join(", "));
                  setShowCc(true);
                }
              }
              setSubject(prefixSubject("Re", d.subject));
              threadRef.current.inReplyTo = d.rfcMessageId;
              threadRef.current.references = [...d.references, ...(d.rfcMessageId ? [d.rfcMessageId] : [])];
            }
          }
        }
        // 기본 서명에 사명 표시가 있으면 제목에도 반영(임시보관 복원은 저장된 제목을 그대로 둔다).
        if (!draftParam && mode !== "resend" && defaultPrefix) setSubject((prev) => applySubjectPrefix(prev, defaultPrefix));
        setTimeout(() => {
          if (editorRef.current) editorRef.current.innerHTML = initialHtml;
        }, 30);
      } finally {
        setLoadingSeed(false);
      }
    };
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── 드래프트 수동 저장(G2-12) — [임시 저장] 버튼을 눌렀을 때만 임시보관함에 저장(자동저장 폐지). ──
  const saveDraftNow = useCallback(async () => {
    setDraftState("saving");
    try {
      const r = await fetch("/api/mail/drafts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          draftId,
          to,
          cc: showCc ? cc : "",
          bcc: showBcc ? bcc : "",
          subject,
          bodyHtml: editorRef.current?.innerHTML ?? "",
          inReplyTo: threadRef.current.inReplyTo,
        }),
      });
      if (r.ok) {
        const d = await r.json();
        if (d.draftId) setDraftId(String(d.draftId));
        setDraftState("saved");
        toast("임시보관함에 저장했습니다.", "success");
      } else {
        setDraftState("idle");
        toast("임시 저장에 실패했습니다.", "error");
      }
    } catch {
      setDraftState("idle");
      toast("임시 저장 중 오류가 발생했습니다.", "error");
    }
  }, [draftId, to, cc, showCc, bcc, showBcc, subject, toast]);
  /** 입력 변경 콜백 — 자동저장 폐지로 저장 안 함(저장 상태 표시만 초기화). */
  const scheduleDraftSave = useCallback(() => {
    setDraftState("idle");
  }, []);

  useEffect(() => () => {
    if (draftTimer.current) clearTimeout(draftTimer.current);
    for (const im of inlineImages.current) URL.revokeObjectURL(im.blobUrl);
  }, []);

  // 서명 드롭다운 외부 클릭/ESC 닫기.
  useEffect(() => {
    if (!sigMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest?.("[data-sig-menu]")) setSigMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSigMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [sigMenuOpen]);

  /** 서명 블록 삽입(드롭다운·관리 모달 공용). */
  const insertSignature = (bodyHtml: string, subjectPrefix?: string | null) => {
    editorRef.current?.focus();
    // 서명 앞에 구분자를 넣지 않는다 — 메일 표준의 "-- " 관례로 넣었던 문자가
    // 본문에 그대로 찍혀 "입력하지 않은 글자"로 보였다(사용자 지적).
    document.execCommand("insertHTML", false, `<br><div>${bodyHtml}</div>`);
    // 서명에 사명 표시가 지정돼 있으면 제목 앞에 [사명] 을 반영한다(서명 교체 시 이전 표시는 대체).
    if (subjectPrefix !== undefined) setSubject((prev) => applySubjectPrefix(prev, subjectPrefix));
    scheduleDraftSave();
  };

  /** 서명 목록 재로드(관리 모달에서 추가/삭제 후). */
  const reloadSignatures = useCallback(async () => {
    try {
      const r = await fetch("/api/mail/signatures");
      if (r.ok) {
        const d = await r.json();
        setSignatures(Array.isArray(d.signatures) ? d.signatures : []);
      }
    } catch {
      /* noop */
    }
  }, []);

  // ── 첨부(버튼·DnD 공용) ───────────────────────────
  const totalAttachedBytes = () =>
    files.reduce((s, f) => s + f.size, 0) + inlineImages.current.reduce((s, i) => s + i.file.size, 0);

  /** 첨부 추가 — source 별 파일당 상한: drop 30MB · pick(탐색기·문서함) 2GB. 총량 제한은 없다(초과분은 대용량 첨부).
   *  확장자 정책(262)으로 차단된 형식은 추가 시점에 제외한다(최종 판정은 발송 API). */
  const addFiles = useCallback(
    (incoming: File[], source: "drop" | "pick" = "pick") => {
      if (!incoming.length) return;
      const limit = source === "drop" ? MAX_DROP_FILE_BYTES : MAX_PICK_FILE_BYTES;
      const accepted: File[] = [];
      for (const f of incoming) {
        const ext = f.name.trim().replace(/[.\s]+$/, "").split(".").pop()?.toLowerCase() ?? "";
        if (f.name.includes(".") && blockedExts.current.has(ext)) {
          toast(`'${f.name}' — 보안 정책상 .${ext} 파일은 보낼 수 없습니다. 필요하면 관리자에게 허용을 요청하세요.`, "warn");
          continue;
        }
        if (f.size > limit) {
          toast(
            source === "drop"
              ? `'${f.name}'(${sizeText(f.size)}) — 끌어다 놓기는 파일당 30MB 까지입니다. 큰 파일은 [내 PC]로 첨부해 주세요.`
              : `'${f.name}'(${sizeText(f.size)}) — 파일당 2GB 까지 첨부할 수 있습니다.`,
            "warn"
          );
          continue;
        }
        accepted.push(f);
      }
      if (accepted.length) setFiles((prev) => [...prev, ...accepted]);
    },
    [toast]
  );

  // 첨부 확장자 정책 — 본인 차단 목록(사전 안내용)
  const blockedExts = useRef<Set<string>>(new Set());
  useEffect(() => {
    fetch("/api/attachment-policy/me", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && Array.isArray(d.blocked)) blockedExts.current = new Set(d.blocked.map(String));
      })
      .catch(() => undefined);
  }, []);

  const onPickFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) addFiles(Array.from(e.target.files), "pick");
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  /** 개인문서함 파일을 받아 첨부 목록에 넣는다 — 탐색기 선택과 같은 기준(pick: 파일당 2GB, 초과분은 대용량 첨부). */
  const attachPersonalDocs = useCallback(
    async (ids: string[], docs: PersonalDocItem[]) => {
      const byId = new Map(docs.map((d) => [d.documentId, d]));
      const loaded: File[] = [];
      let failed = 0;
      for (const id of ids) {
        const info = byId.get(id);
        if (!info) {
          failed += 1;
          continue;
        }
        const res = await fetch(`/api/personal-docs/open?id=${encodeURIComponent(id)}`, { cache: "no-store" });
        if (!res.ok) {
          failed += 1;
          continue;
        }
        const blob = await res.blob();
        loaded.push(new File([blob], info.fileName, { type: info.contentType || blob.type || "application/octet-stream" }));
      }
      if (loaded.length) addFiles(loaded, "pick");
      if (failed) toast(`개인문서함 파일 ${failed}개를 불러오지 못했습니다.`, "warn");
    },
    [addFiles, toast]
  );

  // 개인문서함 전송(첨부 프리필) — /mail/compose?attach={documentId,...} 로 진입하면
  // 본인 개인문서함 파일을 받아 첨부 목록에 미리 삽입한다(탐색기 선택과 같은 기준 — 초과분은 대용량 첨부).
  const attachSeeded = useRef(false);
  useEffect(() => {
    const attachParam = searchParams.get("attach");
    if (!attachParam || attachSeeded.current) return;
    attachSeeded.current = true;
    const ids = attachParam.split(",").map((s) => s.trim()).filter(Boolean);
    if (!ids.length) return;
    (async () => {
      try {
        const metaRes = await fetch("/api/personal-docs", { cache: "no-store" });
        if (!metaRes.ok) return;
        const meta = await metaRes.json();
        await attachPersonalDocs(ids, Array.isArray(meta.docs) ? meta.docs : []);
      } catch {
        toast("개인문서함 첨부를 불러오지 못했습니다.", "warn");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attachPersonalDocs]);

  // [문서함] — 개인문서함 파일 선택 창(F-13). 고른 파일은 위 프리필과 같은 경로로 첨부된다.
  const [docPickerOpen, setDocPickerOpen] = useState(false);
  const [pickerDocs, setPickerDocs] = useState<PersonalDocItem[] | null>(null);
  const [pickerSelected, setPickerSelected] = useState<Set<string>>(new Set());
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerBusy, setPickerBusy] = useState(false);
  const openDocPicker = async () => {
    setDocPickerOpen(true);
    setPickerSelected(new Set());
    setPickerQuery("");
    setPickerDocs(null);
    try {
      const r = await fetch("/api/personal-docs", { cache: "no-store" });
      const d = r.ok ? await r.json() : null;
      setPickerDocs(Array.isArray(d?.docs) ? d.docs : []);
    } catch {
      setPickerDocs([]);
      toast("개인문서함 목록을 불러오지 못했습니다.", "warn");
    }
  };
  const confirmDocPicker = async () => {
    if (!pickerDocs || pickerSelected.size === 0) return;
    setPickerBusy(true);
    try {
      await attachPersonalDocs(Array.from(pickerSelected), pickerDocs);
      setDocPickerOpen(false);
    } catch {
      toast("개인문서함 첨부를 불러오지 못했습니다.", "warn");
    } finally {
      setPickerBusy(false);
    }
  };

  /** 인라인 이미지 삽입 — blob 미리보기, 발송 시 cid 치환. */
  const onPickImages = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files ? Array.from(e.target.files) : [];
    if (imageInputRef.current) imageInputRef.current.value = "";
    for (const f of picked) {
      if (!f.type.startsWith("image/")) continue;
      // 인라인 이미지는 본문에 박혀 대용량 링크로 바꿀 수 없다 — 인라인 이미지끼리 25MB 까지만.
      if (inlineImages.current.reduce((s, i) => s + i.file.size, 0) + f.size > MAX_TOTAL_ATTACH_BYTES) {
        toast(`'${f.name}' — 본문 삽입 이미지는 합계 25MB 까지입니다. 파일로 첨부해 주세요.`, "warn");
        continue;
      }
      const cid = `${globalThis.crypto?.randomUUID?.() ?? Date.now()}@${myAddress.split("@")[1] || "koensain.app"}`;
      const blobUrl = URL.createObjectURL(f);
      inlineImages.current.push({ cid, file: f, blobUrl });
      editorRef.current?.focus();
      // 그림은 제 문단(div)에 담는다(2026-11-12 직원 요청 13) — 그림 앞에 커서를 두고 띄어 쓰거나 들여 쓸 수 있고,
      // 그림 도구의 정렬·앞 띄우기가 이 문단의 text-align·margin-left 인라인 스타일로 걸린다.
      document.execCommand("insertHTML", false, `<div><img src="${blobUrl}" data-cid="${cid}" style="max-width:100%"></div><div><br></div>`);
    }
    scheduleDraftSave();
  };

  // 드래그 앤 드롭 — 첨부 목록 영역에 한정(페이지 전체 오버레이 폐지).
  // 드롭 가능 상태는 영역 테두리를 얇은 실선 강조로만 알린다(안내 오버레이 없음).
  const onDragEnter = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  };
  const onDragOver = (e: React.DragEvent) => {
    if (e.dataTransfer.types.includes("Files")) e.preventDefault();
  };
  const onDragLeave = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  };
  const onDrop = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    addFiles(Array.from(e.dataTransfer.files), "drop");
  };

  // ── 발송 ─────────────────────────────────────────
  const send = async () => {
    if (!to.trim()) {
      toast("받는 사람을 입력하세요.", "warn");
      return;
    }
    setSending(true);
    try {
      let html = editorRef.current?.innerHTML ?? "";
      const fd = new FormData();
      const usedCids: string[] = [];
      for (const im of inlineImages.current) {
        if (!html.includes(im.blobUrl)) continue; // 본문에서 지워진 이미지는 제외
        html = html.split(im.blobUrl).join(`cid:${im.cid}`);
        fd.append("inlineFiles", im.file);
        usedCids.push(im.cid);
      }
      // 붙여넣기·서명으로 들어온 data URL 이미지도 cid 첨부로 변환한다
      // (Outlook 등 다수 클라이언트가 data: 이미지를 차단 — 인라인 첨부가 표준).
      for (const m of Array.from(html.matchAll(/src="(data:image\/([a-zA-Z0-9.+-]+);base64,([^"]+))"/g))) {
        const [, dataUrl, subtype, b64] = m;
        try {
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const cid = `${globalThis.crypto?.randomUUID?.() ?? Date.now()}@${myAddress.split("@")[1] || "koensain.app"}`;
          const file = new File([bytes], `inline-${usedCids.length + 1}.${subtype.split("+")[0]}`, { type: `image/${subtype}` });
          html = html.split(dataUrl).join(`cid:${cid}`);
          fd.append("inlineFiles", file);
          usedCids.push(cid);
        } catch {
          // 디코딩 실패 시 원본 유지(최소한 웹메일에서는 보임)
        }
      }
      fd.append("inlineCids", JSON.stringify(usedCids));

      // 첨부 분배 — 일반 첨부 25MB 예산을 넘는 파일은 대용량 첨부로 S3 에 직접 올린다(재시도 시 같은 파일은 재업로드하지 않음).
      const inlineBytes = (fd.getAll("inlineFiles") as File[]).reduce((s, f) => s + f.size, 0);
      if (inlineBytes > MAX_TOTAL_ATTACH_BYTES) {
        toast("본문에 넣은 이미지가 25MB 를 넘습니다. 일부 이미지를 파일로 첨부해 주세요.", "warn");
        return;
      }
      const plan = planAttachments(files, inlineBytes);
      const largeFiles = files.filter((_, i) => plan[i] === "large");
      const largeIds: string[] = [];
      for (let i = 0; i < largeFiles.length; i++) {
        const f = largeFiles[i];
        const cached = largeUploads.current.get(f);
        if (cached) {
          largeIds.push(cached);
          continue;
        }
        setUploadNote(`대용량 첨부 올리는 중 ${i + 1}/${largeFiles.length} — ${f.name} (${sizeText(f.size)})`);
        const pr = await fetch("/api/mail/large-attachments", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fileName: f.name, contentType: f.type || "application/octet-stream", byteSize: f.size }),
        });
        const pd = await pr.json().catch(() => ({}));
        if (!pr.ok) throw new Error(String(pd.error ?? "대용량 첨부 준비에 실패했습니다."));
        const put = await fetch(String(pd.url), {
          method: "PUT",
          headers: { "Content-Type": f.type || "application/octet-stream" },
          body: f,
        });
        if (!put.ok) throw new Error(`'${f.name}' 업로드에 실패했습니다. (HTTP ${put.status})`);
        largeUploads.current.set(f, String(pd.uploadId));
        largeIds.push(String(pd.uploadId));
      }
      setUploadNote(null);
      if (largeIds.length) fd.append("largeUploadIds", JSON.stringify(largeIds));
      fd.append("to", to);
      if (individual) fd.append("individual", "1");
      else {
        if (showCc && cc.trim()) fd.append("cc", cc);
        if (showBcc && bcc.trim()) fd.append("bcc", bcc);
      }
      fd.append("subject", subject);
      fd.append("bodyHtml", html);
      fd.append("idempotencyKey", idemRef.current);
      if (draftId) fd.append("draftId", draftId);
      if (threadRef.current.inReplyTo) fd.append("inReplyTo", threadRef.current.inReplyTo);
      if (threadRef.current.references.length) fd.append("references", threadRef.current.references.join(" "));
      files.forEach((f, i) => {
        if (plan[i] === "mime") fd.append("files", f);
      });
      const r = await fetch("/api/mail/send", { method: "POST", body: fd });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        toast(String(d.error ?? "발송에 실패했습니다."), "error");
        return;
      }
      toast(d.duplicate ? "이미 발송된 메일입니다." : "메일을 발송했습니다.", "success");
      router.push("/mail");
    } catch (err) {
      toast(err instanceof Error ? err.message : "발송 중 오류가 발생했습니다.", "error");
    } finally {
      setSending(false);
      setUploadNote(null);
    }
  };

  const totalBytes = files.reduce((s, f) => s + f.size, 0);
  const attachPlan = planAttachments(files, inlineImages.current.reduce((s, i) => s + i.file.size, 0));
  const largeCount = attachPlan.filter((p) => p === "large").length;

  useLayoutEffect(() => {
    const root = rootRef.current;
    const form = formRef.current;
    if (!root || !form) return;
    const measure = () => {
      const ed = editorRef.current;
      if (!ed) return;
      const rr = root.getBoundingClientRect();
      // 스크롤 맨 위 기준 편집 창 위 끝 → 이 화면의 보이는 아래 끝(=좌측 메뉴 아래 끝)까지 남은 높이(테두리 포함, border-box).
      const topAtScroll0 = ed.getBoundingClientRect().top + root.scrollTop;
      const next = Math.max(320, Math.round(rr.bottom - topAtScroll0));
      setEditorMinPx((prev) => (prev === next ? prev : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    for (const el of Array.from(form.children)) if (el instanceof HTMLElement && !el.contains(editorRef.current)) ro.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [loadingSeed, attachOpen, showCc, showBcc, individual]);

  return (
    <div
      ref={rootRef}
      className="cdash cd-fields-white cd-mail-surface flex h-full min-h-0 flex-col p-4 md:p-5 rounded-3xl overflow-y-auto"
      data-theme={theme}
    >
      {/* 머리는 제목 한 줄 + 단추만(2026-11-12 사용자 요청 — 경로·보낸 사람 줄이 본문 높이를 잡아먹었다). */}
      <CdPageHeader
        title="메일 쓰기"
        actions={
          <div className="flex items-center gap-2">
            <CdHelp topic="mail.draft-save" />
            <span className="text-[11px] cd-text-faint">
              {draftState === "saving" ? "저장 중…" : draftState === "saved" ? "임시저장됨" : ""}
            </span>
            <CdButton icon={<Save className="w-4 h-4" />} onClick={saveDraftNow}>
              임시 저장
            </CdButton>
            {/* 메일 서명 — 드롭다운(목록 선택 삽입 + 관리 진입, G2-10) */}
            <span className="relative inline-flex" data-sig-menu>
              <CdButton icon={<PenLine className="w-4 h-4" />} onClick={() => setSigMenuOpen((v) => !v)}>
                메일 서명 <ChevronDown className="w-3.5 h-3.5 opacity-50" />
              </CdButton>
              {sigMenuOpen && (
                <div
                  className="absolute top-[calc(100%+6px)] right-0 z-50 w-60 rounded-xl overflow-hidden py-1.5 border cd-border-c cd-card-bg"
                  style={{ boxShadow: "var(--cd-shadow)" }}
                  role="menu"
                >
                  {signatures.length === 0 ? (
                    <p className="px-4 py-2.5 text-xs cd-text-faint">저장된 서명이 없습니다.</p>
                  ) : (
                    signatures.map((s) => (
                      <button
                        key={s.signatureId}
                        role="menuitem"
                        onClick={() => {
                          setSigMenuOpen(false);
                          insertSignature(s.bodyHtml, s.subjectPrefix);
                        }}
                        className="w-full text-left px-4 py-2.5 text-sm font-medium flex items-center gap-2 cd-text-muted hover:text-[color:var(--cd-text)] cd-row-hover"
                      >
                        <span className="flex-1 truncate">{s.name}</span>
                        {s.isDefault && <span className="text-[10px] cd-text-faint">기본</span>}
                      </button>
                    ))
                  )}
                  <div className="border-t cd-border-c mt-1 pt-1">
                    <button
                      role="menuitem"
                      onClick={() => {
                        setSigMenuOpen(false);
                        setSignatureOpen(true);
                      }}
                      className="w-full text-left px-4 py-2.5 text-sm font-medium flex items-center gap-2 cd-text-muted hover:text-[color:var(--cd-text)] cd-row-hover"
                    >
                      <Settings2 className="w-4 h-4" /> 서명 관리…
                    </button>
                  </div>
                </div>
              )}
            </span>
            <CdButton icon={<ArrowLeft className="w-4 h-4" />} onClick={() => router.push("/mail")}>
              메일함
            </CdButton>
            <CdButton variant="primary" loading={sending} icon={<Send className="w-4 h-4" />} onClick={send}>
              보내기
            </CdButton>
          </div>
        }
      />

      {loadingSeed ? (
        <p className="text-sm cd-text-faint p-4">불러오는 중입니다.</p>
      ) : (
        // 폭: 고정 max-w 없이 브라우저 폭 추종(네이버 메일 방식 — 셸의 울트라와이드 상한만 적용됨).
        // 가로 배치(2026-11-12 사용자 요청): sm 이상에서 받는 사람·참조·제목·파일첨부를 "왼쪽 이름표 | 오른쪽 입력란" 한 줄로.
        // 이름표 칸 폭은 --mail-row-label 하나로 맞춘다(RecipientInput inline 도 같은 변수를 쓴다). 12rem → 7.5rem(11-12, ? 아이콘을 빼고
        // 입력란을 왼쪽으로 넓힘 — 받는 사람의 [개인별]·[+ 참조]는 이름 아래 줄로 내려간다).
        <div ref={formRef} className="relative flex flex-col gap-2.5 w-full [--mail-row-label:7.5rem]">
          <RecipientInput
            inline
            label="받는 사람"
            required
            labelExtra={
              <span className="flex items-center gap-3">
                {/* 개인별 보내기(요청 2) — 받는 사람마다 따로 보내 각자 자기 주소만 보인다. 참조·숨은 참조 칸은 숨긴다. */}
                <label className="inline-flex items-center gap-1 text-[11px] cd-text-muted cursor-pointer select-none" title="개인별 보내기 — 받는 사람마다 따로 보냅니다">
                  <input
                    type="checkbox"
                    className="w-3.5 h-3.5 accent-[var(--cd-primary)]"
                    checked={individual}
                    onChange={(e) => {
                      const on = e.target.checked;
                      setIndividual(on);
                      if (on && ((showCc && cc.trim()) || (showBcc && bcc.trim()))) {
                        toast("개인별 보내기에서는 참조·숨은 참조로 보내지 않습니다. 끄면 다시 보입니다.", "info");
                      }
                      scheduleDraftSave();
                    }}
                  />
                  개인별
                </label>
                {!showCc && !individual && (
                  <button onClick={() => setShowCc(true)} className="text-[11px]" style={{ color: "var(--cd-primary)" }} type="button">
                    + 참조(CC)
                  </button>
                )}
              </span>
            }
            hint={individual ? "받는 사람마다 따로 보냅니다. 받는 사람 칸에는 각자 자기 주소만 보입니다." : undefined}
            value={to}
            onChange={(next) => {
              setTo(next);
              scheduleDraftSave();
            }}
            placeholder="이름·주소를 입력하면 주소록에서 찾아줍니다"
          />
          {showCc && !individual && (
            <RecipientInput
              inline
              label="참조(CC)"
              labelExtra={
                <span className="flex items-center gap-2">
                  {!showBcc && (
                    <button onClick={() => setShowBcc(true)} className="text-[11px]" style={{ color: "var(--cd-primary)" }} type="button">
                      + 숨은 참조
                    </button>
                  )}
                  <button
                    type="button"
                    className="text-[11px] cd-text-faint hover:cd-error-text inline-flex items-center gap-0.5"
                    title="참조 입력란 제거"
                    onClick={() => {
                      setShowCc(false);
                      setCc("");
                      scheduleDraftSave();
                    }}
                  >
                    <X className="w-3 h-3" /> 제거
                  </button>
                </span>
              }
              value={cc}
              onChange={(next) => {
                setCc(next);
                scheduleDraftSave();
              }}
              placeholder="참조 수신자"
            />
          )}
          {showBcc && !individual && (
            <RecipientInput
              inline
              label="숨은 참조(BCC)"
              hint="숨은 참조 수신자는 다른 수신자에게 표시되지 않습니다."
              labelExtra={
                <button
                  type="button"
                  className="text-[11px] cd-text-faint hover:cd-error-text inline-flex items-center gap-0.5"
                  title="숨은 참조 입력란 제거"
                  onClick={() => {
                    setShowBcc(false);
                    setBcc("");
                    scheduleDraftSave();
                  }}
                >
                  <X className="w-3 h-3" /> 제거
                </button>
              }
              value={bcc}
              onChange={(next) => {
                setBcc(next);
                scheduleDraftSave();
              }}
              placeholder="숨은 참조 수신자"
            />
          )}
          <div className="flex flex-col gap-1 sm:grid sm:grid-cols-[var(--mail-row-label)_minmax(0,1fr)] sm:gap-x-3 sm:items-center">
            <label htmlFor="mail-compose-subject" className="cd-label sm:!mb-0">
              제목
            </label>
            <input
              id="mail-compose-subject"
              className="cd-input"
              value={subject}
              onChange={(e) => {
                setSubject(e.target.value);
                scheduleDraftSave();
              }}
              placeholder="제목"
            />
          </div>

          {/* 파일첨부 — 내 PC / 문서함 버튼 + 상시 드롭존(네이버 메일식).
              드롭존·버튼은 불투명 흰 배경 + 윤곽선으로 페이지 배경과 구분. */}
          <div
            className="flex flex-col gap-1.5 sm:grid sm:grid-cols-[var(--mail-row-label)_minmax(0,1fr)] sm:gap-x-3 sm:items-start"
            onDragEnter={() => !attachOpen && changeAttachOpen(true)}
          >
            <span className="cd-label !flex items-center gap-2 sm:!mb-0 sm:min-h-[2rem]">
              {/* 끌어 놓기 칸 접기·펼치기(2026-11-12 사용자 요청) — 접어도 파일을 끌어오면 다시 펼친다. 상태는 이 브라우저에 기억. */}
              <button
                type="button"
                className="inline-flex items-center gap-1 cd-text hover:text-[color:var(--cd-primary)]"
                aria-expanded={attachOpen}
                title={attachOpen ? "끌어 놓기 칸 접기" : "끌어 놓기 칸 펼치기"}
                onClick={() => changeAttachOpen(!attachOpen)}
              >
                <span>파일첨부{!attachOpen && files.length > 0 ? ` ${files.length}개` : ""}</span>
                {attachOpen ? <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" /> : <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />}
              </button>
            </span>
            <div className="flex flex-col gap-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <CdButton size="sm" className="cd-card-bg" icon={<HardDrive className="w-3.5 h-3.5" />} onClick={() => fileInputRef.current?.click()}>
                내 PC
              </CdButton>
              <CdButton
                size="sm"
                className="cd-card-bg"
                icon={<FolderOpen className="w-3.5 h-3.5" />}
                onClick={openDocPicker}
              >
                문서함
              </CdButton>
              {totalBytes > 0 && (
                <span className="text-[11px] cd-text-faint">
                  합계 {sizeText(totalBytes)}
                  {largeCount > 0 ? ` · 대용량 ${largeCount}개는 다운로드 링크로 발송` : ""}
                </span>
              )}
            </div>
            {/* 상시 드롭존 — 첨부 순서대로 위→아래 목록 표시. 드래그 중에는 테두리만 실선 강조. 높이 7rem → 4.5rem(11-12). */}
            {attachOpen && (
            <div
              className="cd-solid-bg rounded-xl border px-3 py-2 flex flex-col gap-1 min-h-[4.5rem] transition-colors"
              style={{
                borderColor: dragging ? "var(--cd-primary)" : "var(--cd-border)",
                borderStyle: dragging ? "solid" : "dashed",
              }}
              onClick={() => files.length === 0 && fileInputRef.current?.click()}
              onDragEnter={onDragEnter}
              onDragOver={onDragOver}
              onDragLeave={onDragLeave}
              onDrop={onDrop}
              role="button"
            >
              {files.length === 0 ? (
                <span className="text-xs cd-text-faint flex items-center gap-1.5 m-auto">
                  <UploadCloud className="w-4 h-4" /> 파일을 마우스로 끌어 오세요(파일당 30MB) · 클릭하면 대용량 파일도 선택 가능
                </span>
              ) : (
                <>
                  {files.map((f, i) => (
                    <div key={i} className="flex items-center gap-2 rounded-lg border cd-border-c px-2.5 py-1.5 text-xs text-black">
                      <Paperclip className="w-3.5 h-3.5 shrink-0 cd-text-faint" />
                      <span className="flex-1 truncate">{f.name}</span>
                      {attachPlan[i] === "large" && (
                        <span
                          className="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold"
                          style={{ color: "var(--cd-primary)", background: "var(--cd-primary-soft)" }}
                          title="일반 첨부 한도(25MB)를 넘어 S3 에 올린 뒤 본문에 다운로드 링크(30일)로 넣습니다."
                        >
                          대용량 · 링크
                        </span>
                      )}
                      <span className="cd-text-faint shrink-0">{sizeText(f.size)}</span>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setFiles((prev) => prev.filter((_, idx) => idx !== i));
                        }}
                        className="cd-text-faint hover:opacity-70 shrink-0"
                        aria-label="첨부 제거"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                  <span className="text-[11px] cd-text-faint pt-0.5">
                    여기에 파일을 더 끌어다 놓을 수 있습니다(파일당 30MB). 더 큰 파일은 [내 PC]로 첨부하세요.
                  </span>
                </>
              )}
            </div>
            )}
            </div>
          </div>

          <MailEditor
            ref={editorRef}
            onInput={scheduleDraftSave}
            mailCompose
            minHeightPx={editorMinPx}
            onPickImage={() => imageInputRef.current?.click()}
            onPasteImageFailed={(reasons) =>
              toast(
                `이미지 ${reasons.length}건은 원본 사이트(네이버 등)에 로그인해야만 열리는 주소라 가져올 수 없었습니다. 툴바의 '이미지 삽입'으로 파일을 넣거나, 원본에서 이미지를 우클릭 → '이미지 복사' 후 붙여넣어 주세요.`,
                "warn"
              )
            }
          />

          <input ref={fileInputRef} type="file" multiple hidden onChange={onPickFiles} />
          <input ref={imageInputRef} type="file" accept="image/*" multiple hidden onChange={onPickImages} />

          <div className="flex items-center gap-2 pb-6">
            <CdButton variant="primary" loading={sending} icon={<Send className="w-4 h-4" />} onClick={send}>
              보내기
            </CdButton>
            <CdButton onClick={() => router.push("/mail")}>취소</CdButton>
            {uploadNote && <span className="text-xs cd-text-faint">{uploadNote}</span>}
          </div>
        </div>
      )}

      <MailSignatureManager
        open={signatureOpen}
        onClose={() => {
          setSignatureOpen(false);
          reloadSignatures(); // 관리에서 추가/삭제/기본 변경 반영
        }}
        onInsert={insertSignature}
      />

      {/* [문서함] — 개인문서함 파일 선택 창. 첨부 기준은 [내 PC]와 같다(25MB 초과분은 대용량 첨부 링크). */}
      <CdModal
        open={docPickerOpen}
        onClose={() => !pickerBusy && setDocPickerOpen(false)}
        title="개인문서함에서 첨부"
        size="lg"
        footer={
          <>
            <CdButton onClick={() => setDocPickerOpen(false)} disabled={pickerBusy}>
              취소
            </CdButton>
            <CdButton
              variant="primary"
              icon={<Paperclip className="w-4 h-4" />}
              loading={pickerBusy}
              disabled={pickerSelected.size === 0}
              onClick={confirmDocPicker}
            >
              선택 파일 첨부{pickerSelected.size > 0 ? ` (${pickerSelected.size})` : ""}
            </CdButton>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <input
            className="cd-input"
            placeholder="파일 이름 검색"
            value={pickerQuery}
            onChange={(e) => setPickerQuery(e.target.value)}
          />
          {pickerDocs == null ? (
            <p className="text-sm cd-text-faint py-6 text-center">불러오는 중입니다.</p>
          ) : pickerDocs.length === 0 ? (
            <p className="text-sm cd-text-faint py-6 text-center">개인문서함에 파일이 없습니다.</p>
          ) : (
            <div className="max-h-[50vh] overflow-auto rounded-lg border cd-border-c">
              {pickerDocs
                .filter((d) => !pickerQuery.trim() || d.fileName.toLowerCase().includes(pickerQuery.trim().toLowerCase()))
                .map((d) => {
                  const checked = pickerSelected.has(d.documentId);
                  return (
                    <label
                      key={d.documentId}
                      className="flex items-center gap-2 px-3 py-2 text-xs cd-text border-b cd-border-c last:border-b-0 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        className="w-4 h-4 accent-[var(--cd-primary)]"
                        checked={checked}
                        onChange={() =>
                          setPickerSelected((prev) => {
                            const next = new Set(prev);
                            if (next.has(d.documentId)) next.delete(d.documentId);
                            else next.add(d.documentId);
                            return next;
                          })
                        }
                      />
                      <span className="flex-1 truncate">{d.fileName}</span>
                      <span className="cd-text-faint shrink-0 tabular-nums">{sizeText(d.byteSize)}</span>
                      <span className="cd-text-faint shrink-0 tabular-nums">{kstDate(d.createdAt)}</span>
                    </label>
                  );
                })}
            </div>
          )}
          <p className="text-[11px] cd-text-faint">
            고른 파일은 [내 PC]로 첨부한 것과 같이 처리됩니다. 일반 첨부 합계 25MB 를 넘는 파일은 대용량 첨부(다운로드 링크, 30일)로 보냅니다.
          </p>
        </div>
      </CdModal>
    </div>
  );
}
