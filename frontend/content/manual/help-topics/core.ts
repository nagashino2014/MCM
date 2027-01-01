import type { HelpTopic } from "../types";

/**
 * 화면 안 ? 도움말(<CdHelp topic="id" />). 3~6줄로 짧게 쓰고 자세한 설명은 more 로 매뉴얼에 연결한다.
 * sources[0] 파일에 topic="id" 가 있어야 한다(test:manual).
 * 경고·필수 조건·실행 영향은 ? 안에 숨기지 말고 화면에도 남긴다(ui-precision-standard §3).
 */
export const HELP_TOPIC_LIST: HelpTopic[] = [
  // ── 전자결재 ──
  {
    id: "doc.stage",
    label: "초안·최종안 도움말",
    blocks: [
      { kind: "list", items: [
        "계약서·견적서에만 있는 단계입니다.",
        "**초안**: 결재 없이 발주처에 보내 검토받습니다. 송부한 버전은 잠기고, 고칠 때는 [[새 버전 만들기]]로 다음 버전을 만듭니다.",
        "**최종안**: 결재선(부서장 → 임원 → 대표이사)으로 상신합니다. 작성자가 부서장이면 임원부터, 임원이면 대표이사만 결재합니다. 승인된 뒤에 발송합니다.",
        "송부한 초안을 그대로 확정하려면 [[최종안으로 확정]]을 누릅니다.",
      ] },
    ],
    more: { article: "contracts.agreements", section: "flow" },
    sources: ["components/approval/DocStagePanel.tsx"],
    reviewedAt: "2026-11-03",
  },
  {
    id: "approval.inbox-boxes",
    label: "결재 대기·예정 도움말",
    blocks: [
      { kind: "list", items: [
        "**결재 대기**: 지금 내 차례인 문서입니다. 바로 승인·반려할 수 있습니다.",
        "**결재 예정**: 결재선에 내가 있지만 앞 순번이 아직 처리하지 않은 문서입니다. 앞 사람이 승인하면 결재 대기로 옮겨집니다.",
        "내가 부재로 등록돼 있으면 내 차례 문서가 대결자에게 넘어갈 수 있습니다(최종 결재 제외).",
        "**참조·열람**: 결재하지 않고 함께 보는 문서입니다. 열어 보지 않은 문서가 위에 굵게 나옵니다.",
      ] },
    ],
    more: { article: "approval.home", section: "boxes" },
    sources: ["components/approval/ApprovalHomeBoard.tsx"],
    reviewedAt: "2026-11-20",
  },
  {
    id: "approval.cancel-request",
    label: "반려 요청 도움말",
    blocks: [
      { kind: "p", text: "휴가·출장·교육 신청서를 고치거나 취소하려면 반려 요청을 보냅니다. 일반 결재 문서에는 회수 버튼이 없습니다." },
      { kind: "list", items: [
        "결재 중: 지금 차례인 결재자에게 반려 요청 알림이 갑니다. 반려되면 고쳐서 재상신합니다.",
        "승인 후: 관리자에게 결재 취소 요청이 갑니다. 취소되면 휴가로 차감된 연차가 돌아오고 문서번호는 반납됩니다.",
        "관리자가 취소하지 않고 요청만 닫으면 문서는 그대로이고, 사유가 알림으로 옵니다. 필요하면 다시 요청할 수 있습니다.",
      ] },
    ],
    more: { article: "approval.home", section: "fix" },
    sources: ["components/approval/ApprovalDocModal.tsx"],
    reviewedAt: "2026-12-07",
  },
  {
    id: "approval.cancel-request-box",
    label: "반려 요청 상자 도움말",
    blocks: [
      { kind: "list", items: [
        "결재 운영 권한이 있는 관리자에게만 보이는 상자입니다.",
        "**처리 대기**: 승인 완료된 휴가·출장·교육 문서의 취소 요청과, 결재 중 문서 가운데 지금 내 차례인 반려 요청입니다. 상자 옆 숫자는 처리 대기 건수입니다.",
        "문서를 열어 승인 완료 문서는 [[결재 취소(연차 대장 회수 포함)]], 결재 중 문서는 [[반려]]로 처리합니다.",
        "취소하지 않기로 했거나 [[값 수정]]으로 해결했으면 [[요청 마감]]을 누릅니다. 문서는 그대로이고 적은 사유가 기안자에게 알림으로 갑니다.",
        "**취소 완료·반려 완료·요청 마감**: 처리가 끝난 요청입니다.",
      ] },
    ],
    more: { article: "approval.home", section: "admin" },
    sources: ["components/approval/ApprovalHomeBoard.tsx", "components/approval/ApprovalDocModal.tsx", "components/approval/ApprovalDocAdminPanel.tsx"],
    reviewedAt: "2026-12-07",
  },
  {
    id: "approval.admin-actions",
    label: "관리자 조치 도움말",
    blocks: [
      { kind: "list", items: [
        "결재 운영 권한이 있는 관리자에게만 보이고, 승인 완료 문서에만 씁니다.",
        "**값 수정**: 일자·시각·기간·글·선택 항목 하나를 사유와 함께 고칩니다. 전후 값과 사유는 문서의 ‘관리자 수정 이력’에 남아 문서를 보는 사람 모두가 봅니다.",
        "**결재 취소**: 삭제하지 않고 ‘취소’로 남깁니다. 사유는 기안자에게 알림으로 갑니다. 문서번호는 반납되어 다음 문서가 이어받습니다.",
        "금액·표·첨부·사람 선택이 틀렸다면 결재 취소 후 다시 기안합니다.",
      ] },
    ],
    more: { article: "approval.home", section: "admin" },
    sources: ["components/approval/ApprovalDocAdminPanel.tsx"],
    reviewedAt: "2026-11-09",
  },
  {
    id: "approval.delete-resubmit",
    label: "삭제·재상신 도움말",
    blocks: [
      { kind: "list", items: [
        "**상신 취소**: 아직 아무도 결재하지 않은 결재 중 문서를 작성중으로 되돌립니다. 문서번호는 그대로이고, 고쳐서 다시 상신하면 결재선이 처음부터 진행합니다.",
        "**수정 후 재상신**: 문서번호는 그대로이고 결재선은 처음 단계부터 다시 진행합니다.",
        "**이어 작성**: 임시 저장한 문서를 계속 씁니다.",
        "**삭제**: 결재선·참조 기록까지 지워지고 되돌릴 수 없습니다. 휴가 문서면 차감된 연차가 복원됩니다.",
      ] },
    ],
    more: { article: "approval.home", section: "fix" },
    sources: ["components/approval/ApprovalDocModal.tsx"],
    reviewedAt: "2026-11-27",
  },
  {
    id: "approval.draft-line",
    label: "결재선 도움말",
    blocks: [
      { kind: "list", items: [
        "위에서 아래 순서대로 한 사람씩 결재합니다. 앞 사람이 승인해야 다음 사람 차례가 됩니다.",
        "줄마다 합의(의견 확인) 또는 승인(결재 권한)을 고릅니다.",
        "결재자가 부재 중이면 그 사람이 정해 둔 대결자가 대신 결재하거나 다음 결재자로 넘어갑니다. 마지막 결재자는 넘어가지 않습니다.",
        "로그인 계정이 없는 직원은 지정할 수 없습니다. 자주 쓰는 결재선은 [[프리셋 저장]]해 두세요.",
        "결재선이 정해진 양식은 내 소속에 맞는 결재자가 자동으로 채워지고 바꿀 수 없습니다. 결재자를 찾지 못하면 이유가 빨갛게 표시되고 상신이 막힙니다.",
        "휴가신청서는 출산(여성 본인)처럼 결재선이 따로 정해진 휴가 종류를 고르면 결재선이 바로 바뀝니다.",
      ] },
    ],
    more: { article: "approval.draft", section: "line" },
    sources: ["components/approval/ApprovalDraftBoard.tsx"],
    reviewedAt: "2026-12-28",
  },
  {
    id: "approval.draft-watchers",
    label: "참조·열람 도움말",
    blocks: [
      { kind: "list", items: [
        "참조·열람에 넣은 사람은 결재하지 않고 문서만 봅니다.",
        "상신한 뒤부터 결재가 진행 중일 때도 볼 수 있고, 그 사람의 문서함 [참조·열람] 탭에 나타납니다.",
        "참조와 열람은 문서에 표시되는 이름만 다릅니다.",
        "자주 넣는 참조·열람자는 [[참조/열람 저장]]으로 묶어 두고 [[불러오기]]로 더합니다.",
      ] },
    ],
    more: { article: "approval.draft", section: "line" },
    sources: ["components/approval/ApprovalDraftBoard.tsx"],
    reviewedAt: "2026-10-30",
  },
  {
    id: "approval.draft-expense",
    label: "지출 내역 작성 도움말",
    blocks: [
      { kind: "list", items: [
        "지출 내역은 불러오기 버튼으로만 담습니다. 사용일·상호·금액은 증빙 값 그대로이며 고칠 수 없습니다(잘못 담았으면 행을 지우고 다시 불러오기).",
        "계좌이체 확인증·수기 영수증은 [[기타 개인 지출증빙]]으로 올립니다(지출결의서(개인)·출장보고서).",
        "모든 행에 지출 목적을 목록에서 골라야 상신됩니다.",
        "출장 경비, 초과근무 식대, 인쇄/제본비는 연관 용역/사업장도 골라야 합니다.",
        "출장보고서는 출장 기간을 먼저 넣어야 하며, 기간 밖이거나 사용일을 모르는 카드·영수증 내역은 불러오지 않습니다.",
      ] },
    ],
    more: { article: "approval.draft", section: "expense" },
    sources: ["components/approval/ApprovalDraftBoard.tsx"],
    reviewedAt: "2026-10-20",
  },
  {
    id: "approval.draft-overtime",
    label: "초과근무 신청 도움말",
    blocks: [
      { kind: "list", items: [
        "평일 초과근무는 내 출퇴근 유형의 퇴근 시각부터 인정됩니다(예: 8시 출근이면 17:00부터). 저녁 식사 시간도 빼지 않고 신청한 시간 전부를 인정합니다.",
        "초과근무 식대는 평일에 그 날 신청이 2시간 이상일 때만 쓸 수 있습니다. 휴일(토·일·공휴일) 근무는 시간을 모두 인정하는 대신 식대를 지급하지 않습니다(양식 맨 아래 안내 참고).",
        "최근 식대 결제 후 사무실 복귀까지 오래 걸린 날이 반복되면 양식 위에 경고가 뜹니다. 상신은 그대로 할 수 있습니다.",
        "자정을 넘겨 다음 날까지 일하는 경우에만 근무일 옆 [[익일 야간]]을 체크합니다. 부서장의 사전 동의와 승인 결재가 필요합니다.",
        "기사용시간은 근무일이 속한 주에 이미 올린(결재 중·승인) 신청 시간과 출퇴근 기록의 연장근로 중 큰 값입니다.",
        "그 주 연장근로가 한도(기본 주 12시간)를 넘게 되면 상신할 때 ‘보상휴가 전환 동의서’가 뜹니다. 전자서명해야 올라갑니다.",
        "동의는 주 단위입니다. 다른 주로 다시 올리면 새로 동의합니다.",
        "승인된 초과근무는 실제 출퇴근 기록과 대조해 주 12시간까지는 수당, 넘는 시간은 수당 대신 대체휴가로 산정됩니다.",
      ] },
    ],
    more: { article: "approval.draft", section: "overtime" },
    sources: ["components/approval/ApprovalDraftBoard.tsx"],
    reviewedAt: "2026-11-26",
  },
  {
    id: "approval.draft-reduced-hours",
    label: "단축근무신청 도움말",
    blocks: [
      { kind: "list", items: [
        "임신기(근로기준법 제74조): 임신 12주 이내 또는 32주 이후, 유산·조산 위험 질환을 진단받으면 임신 전 기간. 1일 2시간 단축이며 임금은 줄지 않습니다. 시작 3일 전까지 의사 진단서를 붙여 신청합니다.",
        "육아기(남녀고용평등법 제19조의2): 만 12세 이하 또는 초등학교 6학년 이하 자녀. 단축 후 주 15~35시간, 1년까지(쓰지 않은 육아휴직 기간의 2배를 더 쓸 수 있음), 한 번에 1개월 이상. 시작 30일 전까지 신청합니다.",
        "가족돌봄 등(같은 법 제22조의3): 가족 돌봄·본인 건강·55세 이상 은퇴 준비·학업. 단축 후 주 15~30시간, 1년 이내이고 학업이 아닌 사유는 2년 범위에서 한 번 연장할 수 있습니다. 시작 30일 전까지 신청합니다.",
        "육아기·가족돌봄 단축의 임금은 줄어든 근로시간에 비례합니다. 임신기 단축으로 줄어든 시간은 연차 계산에서 출근한 것으로 봅니다.",
        "경고는 안내입니다. 단축 후 시간이 기존보다 길거나 기간이 거꾸로면 상신되지 않고, 나머지는 확인 후 상신할 수 있습니다.",
      ] },
    ],
    more: { article: "approval.draft", section: "reduced-hours" },
    sources: ["components/approval/ApprovalDraftBoard.tsx"],
    reviewedAt: "2026-12-15",
  },
  {
    id: "approval.draft-save",
    label: "임시저장 도움말",
    blocks: [
      { kind: "p", text: "기안 화면은 내용이 바뀌면 5분마다 자동 저장됩니다. 화면 오른쪽 위 저장이나 결재선 아래 임시저장으로 바로 저장할 수도 있습니다. 저장한 문서는 결재함 [작성중 · 반려]에서 이어 씁니다." },
      { kind: "p", text: "공문·내부고시·견적서·계약서·착수계 화면도 같은 방식으로 자동 저장됩니다." },
    ],
    more: { article: "approval.draft", section: "submit" },
    sources: ["components/approval/ApprovalDraftBoard.tsx"],
    reviewedAt: "2026-11-23",
  },
  {
    id: "approval.card-audit",
    label: "법인카드 소명 도움말",
    blocks: [
      { kind: "p", text: "증빙이 없는 법인카드 사용 건입니다. 누가 어떤 용도로 썼는지 적어 회신하세요. 출장 경비라면 출장보고서에 담아 올리면 증빙 완료로 바뀝니다." },
      { kind: "p", text: "함께 보이는 출장은 날짜와 지역으로 추정한 것이라 틀릴 수 있습니다." },
    ],
    more: { article: "approval.card-audit", section: "reply" },
    sources: ["components/approval/CardAuditReplyBoard.tsx"],
    reviewedAt: "2026-11-11",
  },
  {
    id: "approval.contact-request",
    label: "접견인 명함 등록 도움말",
    blocks: [
      { kind: "p", text: "미계약 업체로 올린 문서의 접견인 연락처를 운영자가 요청한 건입니다. 명함 사진을 올리면 읽은 내용이 칸에 들어가고, 직접 적어도 됩니다. 성명만 필수입니다." },
      { kind: "p", text: "등록한 내용은 운영자가 확인한 뒤 업체와 담당자로 반영합니다." },
    ],
    more: { article: "approval.contact-request", section: "respond" },
    sources: ["components/approval/ApprovalContactRequestBoard.tsx"],
    reviewedAt: "2026-11-11",
  },
  {
    id: "letter.recipients",
    label: "공문 수신처·참조 도움말",
    blocks: [
      { kind: "table", head: ["입력란", "실제 메일"], rows: [
        ["수신처(업체)", "공문 ‘수신’ 줄에만 적힘"],
        ["참조(담당자)", "받는 사람(To)"],
        ["외부 참조", "참조(Cc) — 공문 지면에는 안 적힘"],
        ["사내 참조", "참조(Cc)"],
      ] },
      { kind: "p", text: "수신처 1곳 이상, 메일 주소가 있는 참조 담당자 1명 이상이 있어야 상신됩니다." },
    ],
    more: { article: "approval.letter", section: "recipients" },
    sources: ["components/approval/ApprovalLetterBoard.tsx"],
    reviewedAt: "2026-10-20",
  },
  {
    id: "letter.number",
    label: "공문번호 도움말",
    blocks: [
      { kind: "list", items: [
        "보이는 번호는 예정 번호입니다. 상신할 때 확정되며, 다른 공문이 먼저 상신되면 그 번호를 가져갈 수 있습니다.",
        "삭제된 공문의 번호는 다음 상신 공문이 이어받습니다.",
        "결재 관리자는 번호를 직접 지정할 수 있고, 그때 건너뛴 번호는 ‘결번’으로 표시됩니다.",
      ] },
    ],
    more: { article: "approval.letter", section: "number" },
    sources: ["components/approval/ApprovalLetterBoard.tsx"],
    reviewedAt: "2026-10-20",
  },
  {
    id: "notice.number",
    label: "내부고시 번호 도움말",
    blocks: [
      { kind: "list", items: [
        "‘내부고시-N호’는 연도와 관계없이 이어지는 통산 번호입니다.",
        "상신할 때 확정되며, 다른 고시가 먼저 상신되면 그 번호를 가져갈 수 있습니다.",
        "승인 뒤 회수 후 수정해도 번호는 유지됩니다.",
      ] },
    ],
    more: { article: "approval.notice", section: "write" },
    sources: ["components/approval/ApprovalNoticeBoard.tsx"],
    reviewedAt: "2026-10-20",
  },
  // ── 메일 ──
  {
    id: "mail.draft-save",
    label: "메일 임시 저장 도움말",
    blocks: [
      { kind: "p", text: "메일 쓰기는 자동 저장되지 않습니다. 쓰다가 자리를 비울 때는 임시 저장을 누르세요. 저장한 메일은 임시보관함에서 이어 씁니다." },
    ],
    more: { article: "mail.compose", section: "draft" },
    sources: ["components/mail/MailComposePage.tsx"],
    reviewedAt: "2026-10-20",
  },
  {
    id: "mail.external-client",
    label: "외부 메일 프로그램 도움말",
    blocks: [
      { kind: "list", items: [
        "아웃룩·휴대폰 메일 앱에서 계정을 ‘IMAP’ 수동 설정으로 추가하고, 이 칸의 서버·포트·사용자 이름을 넣습니다(보안 SSL/TLS).",
        "비밀번호는 [[앱 비밀번호 만들기]]로 만든 16자 앱 비밀번호를 씁니다. 앱 로그인 비밀번호는 쓰지 않습니다.",
        "앱 비밀번호는 만든 직후에만 보입니다. 잃어버리면 [[폐기]]하고 새로 만드세요.",
      ] },
    ],
    more: { article: "mail.box", section: "external-client" },
    sources: ["components/mail/MailExternalClientSection.tsx"],
    reviewedAt: "2026-10-21",
  },
  {
    id: "mail.desktop-notify",
    label: "PC 알림 도움말",
    blocks: [
      { kind: "list", items: [
        "켜면 앱 탭이 열려 있는 동안 새 메일·내 차례 결재·내 문서 결과·메신저 새 메시지가 화면 오른쪽 아래 알림으로 뜹니다. 누르면 그 건이 열립니다.",
        "처음 켤 때 브라우저가 알림 허용을 묻습니다. [허용]을 눌러야 합니다. 브라우저마다 따로 켭니다.",
        "데스크탑 위젯(1.6.0 이상)은 따로 켜지 않아도 알립니다. 위젯이 켜져 있으면 브라우저는 기본으로 양보합니다.",
        "탭을 모두 닫으면 브라우저 알림은 오지 않습니다. 탭이 여러 개여도 알림은 한 번만 뜹니다.",
      ] },
    ],
    more: { article: "mail.box", section: "desktop-notify" },
    sources: ["components/notify/PcNotifySection.tsx"],
    reviewedAt: "2026-11-12",
  },
  // ── 할 일·일정 ──
  {
    id: "todo.scope",
    label: "할 일 범위·공유 도움말",
    blocks: [
      { kind: "list", items: [
        "**내 할 일**: 내가 만들었거나 내가 담당인 할 일.",
        "**공유받음**: 다른 사람이 만들고 나를 담당·공유로 넣었거나, 내가 멤버인 보드의 할 일.",
        "**맡긴 일**: 내가 만들어 다른 사람에게 담당을 맡긴 할 일.",
        "개인 할 일은 만든 사람만 봅니다. 함께 보려면 담당을 지정하거나 상세의 ‘공유’에 사람을 넣거나 프로젝트 보드로 옮기세요.",
      ] },
    ],
    more: { article: "todo.main", section: "scope" },
    sources: ["components/todo/TodoBoardPage.tsx", "lib/todo/visibility.ts"],
    reviewedAt: "2026-10-20",
  },
  {
    id: "todo.quick-add",
    label: "빠른 입력 도움말",
    blocks: [
      { kind: "p", text: "예: **내일 오후 3시 한빛제지 협의 !높음 @김민수 10/30까지**" },
      { kind: "list", items: [
        "날짜(오늘·내일·다음주 화요일·10/30) · 시각(오후 3시·14:30) · 마감(…까지)",
        "반복(매일·평일·매주 월수·매월 말일) · !우선순위 · @담당 · #열(또는 보드) · //메모",
        "‘출장’·‘초과근무’로 시작하면 전자결재로 안내합니다.",
      ] },
    ],
    more: { article: "todo.main", section: "quick" },
    sources: ["components/todo/QuickAddBar.tsx", "lib/todo/quick-parse.ts"],
    reviewedAt: "2026-10-20",
  },
  {
    id: "todo.complete-rules",
    label: "완료 조건 도움말",
    blocks: [
      { kind: "list", items: [
        "하위 작업 모두 완료 / 완료 메모 입력 / 검토 단계 경유 / 선행 작업 모두 완료 — 켜진 조건을 채워야 완료됩니다.",
        "선행 작업 조건을 켜지 않았다면 선행이 남아 있어도 경고만 하고 완료할 수 있습니다.",
        "완료 후 30일이 지나면 보관함으로 옮겨집니다.",
      ] },
    ],
    more: { article: "todo.main", section: "complete" },
    sources: ["components/todo/CompleteConfirmModal.tsx", "lib/todo/types.ts"],
    reviewedAt: "2026-10-20",
  },
  {
    id: "calendar.day-action",
    label: "일정 추가 도움말",
    blocks: [
      { kind: "list", items: [
        "출장·휴가·교육은 달력에 직접 넣지 않고 전자결재 기안으로 신청합니다. 버튼을 누르면 날짜가 채워진 기안 화면이 열리고, 승인되면 달력에 표시됩니다.",
        "회의는 관리자·임원, 면접은 면접 관리자, 미팅은 누구나 등록합니다. 등록하면 참석자에게 알림이 갑니다.",
      ] },
    ],
    more: { article: "calendar.main", section: "add" },
    sources: ["components/calendar/DayActionModal.tsx"],
    reviewedAt: "2026-10-20",
  },
  // ── 근태·급여 ──
  {
    id: "hr.my-leave",
    label: "내 휴가 도움말",
    blocks: [
      { kind: "list", items: [
        "발생 연차: 올해 부여된 연차(조정 포함). ‘규정 발생’은 법 기준 참고값입니다.",
        "연차 발생일은 회사 기준에 따라 회계연도(1/1) 또는 입사일 기준입니다.",
        "연차·반차(0.5일)만 차감되고, 경조사·공가 같은 비연차 휴가는 차감되지 않습니다.",
        "휴가신청서가 승인되면 여기에 자동으로 반영됩니다.",
      ] },
    ],
    more: { article: "hr.my", section: "leave" },
    sources: ["components/approval/MyLeaveBoard.tsx"],
    reviewedAt: "2026-10-20",
  },
  {
    id: "hr.my-attendance",
    label: "내 근태·초과근무 도움말",
    blocks: [
      { kind: "list", items: [
        "연장·야간 수당 배율은 회사 설정을 따르며 기본 1.5배·2.0배입니다.",
        "‘12h 초과 주’는 연장근로가 주 한도(기본 12시간)를 넘은 주입니다. 넘은 시간은 실제 급여에서 수당 대신 대체휴가로 부여됩니다.",
        "수당은 통상시급(통상임금 ÷ 209) 기준 예상치이며, 실제 지급은 확정된 급여대장을 따릅니다.",
      ] },
    ],
    more: { article: "hr.my", section: "attendance" },
    sources: ["components/approval/MyAttendanceBoard.tsx"],
    reviewedAt: "2026-10-20",
  },
  {
    id: "payroll.my-monthly",
    label: "월별 명세서 도움말",
    blocks: [
      { kind: "list", items: [
        "회사가 확정한 급여대장만 보입니다.",
        "발행된 명세서를 처음 열면 열람 시각이 ‘수신 확인’으로 회사에 기록됩니다. 발행 전 달은 ‘발행 대기’입니다.",
      ] },
    ],
    more: { article: "payroll.my", section: "monthly" },
    sources: ["components/payroll/MyPayrollBoard.tsx"],
    reviewedAt: "2026-10-20",
  },
  // ── 업무추진계획 ──
  {
    id: "work-plan.report-lock",
    label: "제출·수정 도움말",
    blocks: [
      { kind: "list", items: [
        "저장한 보고를 다시 열면 잠긴 상태입니다. [[수정]]을 누르면 풀리고, 고친 뒤 [[수정 제출]]합니다.",
        "제출한 보고는 부서장이 검토합니다. 반려되면 [재보고 대상]에 부서장 의견과 함께 나타납니다.",
      ] },
    ],
    more: { article: "work-plan.report", section: "lock" },
    sources: ["components/work-plan/ReportEditor.tsx"],
    reviewedAt: "2026-10-20",
  },
  {
    id: "work-plan.stages",
    label: "공정표 도움말",
    blocks: [
      { kind: "list", items: [
        "단계를 눌러 상태·착수일·완료일·진행률을 입력합니다. 보고에는 이번에 바꾼 단계만 기록되고, 색이 칠해진 단계가 이번 보고분입니다.",
        "진행률은 상태가 ‘진행 중’일 때만, 단계별 단위(기본 10%)로 입력합니다.",
      ] },
    ],
    more: { article: "work-plan.report", section: "stages" },
    sources: ["components/work-plan/ReportEditor.tsx"],
    reviewedAt: "2026-10-20",
  },
  // ── 계약 ──
  {
    id: "contracts.tax-invoice",
    label: "전자세금계산서 발행 도움말",
    blocks: [
      { kind: "list", items: [
        "발행을 누르면 바로 발급됩니다. 잘못 발행했으면 국세청 전송 전에 단계 [[수정]] 창의 [[계산서 발행 취소]]로 취소할 수 있습니다.",
        "국세청 전송은 보통 다음 영업일 오후 2시에 일괄 처리됩니다. 전송된 뒤에는 수정세금계산서로 정정합니다(회계 담당자에게 요청).",
        "입력 금액 기준: 공급가액(부가세 별도)을 고르면 세액은 그 10%, 합계금액(부가세 포함)을 고르면 입력액 ÷ 1.1이 공급가액이 됩니다. 면세는 세액 0원.",
        "발행 전에 공급받는자·금액·작성일자·수신 메일을 꼭 확인하세요.",
        "종사업장: 지점·공장 앞으로 받는 계산서면 종사업장 번호 4자리(예: 0003)를 넣습니다. 본점이면 비워 둡니다. 사업장 상세에 저장해 두면 다음부터 자동으로 채워집니다.",
        "수신처 후보에는 계약 상대 사업장 담당자와 함께, 대상 사업장·운영 주체·같은 연결 법인(사업장 그룹)으로 연결된 사업장 담당자도 사업장 이름과 함께 나옵니다.",
        "전송 대상자: 발행하면 메일이 나가는 사람 전부가 소속 사업장과 함께 보입니다. 대표 수신처는 바로빌의 계산서 원본 메일을, 추가 수신처는 발행 안내 메일을 받습니다. 받을 필요가 없는 사람은 X로 빼고 발행하세요.",
        "전송 대상자의 소속 사업장이 서로 다르면 경고가 보이고, 발행을 누를 때 한 번 더 확인합니다.",
      ] },
    ],
    more: { article: "contracts.manage", section: "e-invoice" },
    sources: ["components/contracts/TaxInvoiceIssueModal.tsx"],
    reviewedAt: "2026-12-31",
  },
  // ── 파일함 ──
  {
    id: "files.delete",
    label: "파일 삭제 도움말",
    blocks: [
      { kind: "list", items: [
        "여기서 지운 파일은 원래 있던 곳(결재 문서 첨부·메신저·사업장 자료·게시판·업무추진 이슈)에서도 사라지며 복구할 수 없습니다.",
        "[[일괄 삭제]]는 현재 필터에 걸린 파일 전체가 대상입니다. 필터를 먼저 확인하세요.",
      ] },
    ],
    more: { article: "files.library", section: "delete" },
    sources: ["components/files/FileLibraryBoard.tsx"],
    reviewedAt: "2026-10-20",
  },
  {
    id: "files.retention",
    label: "파일 저장 정책 도움말",
    blocks: [
      { kind: "list", items: [
        "파일 크기 구간마다 보존 기간(6개월·1년·5년·영구)을 정합니다.",
        "보존 기간이 지난 파일은 ‘보존기간 경과’로 표시되고, 매일 한 번 자동 삭제 작업에서 지워집니다(한 번에 최대 1,000건).",
        "모든 구간이 ‘영구’면 자동 삭제는 하지 않습니다.",
      ] },
    ],
    more: { article: "files.library", section: "delete" },
    sources: ["components/files/FileLibraryBoard.tsx"],
    reviewedAt: "2026-10-20",
  },
];
