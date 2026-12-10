import type { HelpTopic } from "../types";

/** 사업 운영 — 사업장·계약 화면의 ? 도움말. sources[0] 파일에 topic="id" 가 있어야 한다(test:manual). */
export const FACILITIES_CONTRACTS_HELP: HelpTopic[] = [
  // ── 기타 업체·기관 ──
  {
    id: "external-parties.list",
    label: "기타 업체·기관 도움말",
    blocks: [
      { kind: "list", items: [
        "사업장 마스터에 두지 않는 기관과 거래 없는 업체입니다. 입력 항목은 사업장과 같고 용역 분류·허가·수주만 없습니다.",
        "거래가 시작되면 매출·매입을 고르고 [[거래처로 승격]]을 누릅니다. 계약을 등록해도 자동으로 사업장 마스터로 넘어갑니다.",
        "잘못 분류됐으면 [[사업장 마스터로]]를 누릅니다.",
      ] },
    ],
    more: { article: "external-parties.main" },
    sources: ["components/external-parties/ExternalPartyBoard.tsx"],
    reviewedAt: "2026-11-06",
  },
  {
    id: "external-parties.import",
    label: "연락처 가져오기 도움말",
    blocks: [
      { kind: "list", items: [
        "아마란스10 연락처에서 받은 엑셀을 [[엑셀 올리기]]로 올리면 대기 명단에 들어갑니다. 올리는 것만으로는 다른 직원에게 공개되지 않습니다.",
        "관리자가 회사마다 [[사업장에 연결]]·[[거래처로 등록]]·[[기타 목록으로]]·[[제외]] 중 하나를 고르면 담당자가 옮겨집니다.",
        "사업자번호는 회사명으로만 검색합니다. 담당자 이름과 번호는 외부로 보내지 않습니다.",
      ] },
    ],
    more: { article: "external-parties.import" },
    sources: ["components/external-parties/ContactImportPanel.tsx"],
    reviewedAt: "2026-11-08",
  },
  {
    id: "external-parties.quick",
    label: "간이 등록 도움말",
    blocks: [
      { kind: "list", items: [
        "메일 주소에서 주소록 추가로 만든 간이 업체·담당자입니다. 주소록에는 이미 나옵니다.",
        "관리자는 업체 정보를 넣어 [[확정]]하거나, 담당자를 등록한 직원에게 [[상세정보 요청]]을 보냅니다.",
        "직원은 자기가 등록한 담당자를 [[보완]]으로 채웁니다.",
      ] },
    ],
    more: { article: "external-parties.quick" },
    sources: ["components/external-parties/QuickRegistrationBoard.tsx"],
    reviewedAt: "2026-11-12",
  },
  {
    id: "directory.quick-register",
    label: "주소록 추가 도움말",
    blocks: [
      { kind: "list", items: [
        "주소록 담당자는 업체에 속합니다. 업체를 먼저 고르고 담당자를 적습니다.",
        "찾는 업체가 없으면 [[새 업체로 간이 등록]]으로 업체명만 적어 만듭니다. 관리자가 나중에 상세 정보를 넣습니다.",
        "등록하면 주소록과 메일 받는 사람 검색에 바로 나옵니다.",
      ] },
    ],
    more: { article: "external-parties.quick", section: "register" },
    sources: ["components/directory/QuickContactModal.tsx"],
    reviewedAt: "2026-11-12",
  },
  // ── 사업장 ──
  {
    id: "facilities.contacts",
    label: "사업장 담당자 도움말",
    blocks: [
      { kind: "list", items: [
        "담당자마다 업무 분류 태그(계약부서·환경부서·계산서)를 여러 개 붙일 수 있습니다.",
        "**계산서** 태그가 있고 이메일이 있는 재직 담당자는 이 사업장 계약의 전자세금계산서 기본 수신처가 됩니다. 여러 명이면 첫 사람이 대표 수신처, 나머지는 추가 수신처입니다. 계약 상대나 계약 대상 사업장에 계산서 담당자가 있으면 연결된 다른 사업장의 담당자는 자동으로 들어가지 않습니다.",
        "태그가 없으면 이메일이 있는 첫 담당자가 기본 수신처가 되며, 발행 창에서 바꿀 수 있습니다.",
        "연락처 구분은 담당자가 아니라 사업장 단위 속성(주소록 분류)입니다.",
      ] },
    ],
    more: { article: "facilities.main", section: "contacts" },
    sources: ["components/facilities/FacilityDetailPanel.tsx", "lib/barobill/invoicing.ts", "components/contracts/TaxInvoiceIssueModal.tsx"],
    reviewedAt: "2026-11-23",
  },
  {
    id: "facilities.bizcert",
    label: "사업자등록증 도움말",
    blocks: [
      { kind: "list", items: [
        "PDF를 올리면 새 파일이 현재본이 되고, 업태·종목·법인등록번호·대표자명을 읽어 사업장 정보에 반영합니다.",
        "**재분석**: 현재본이면 인식된 값으로 사업장 정보를 덮어씁니다(읽지 못한 항목은 기존 값 유지). 과거본이면 그 파일 기록만 고칩니다.",
        "과거본 삭제는 되돌릴 수 없습니다. 현재본은 삭제할 수 없으니 갱신본을 먼저 올리세요.",
      ] },
    ],
    more: { article: "facilities.main", section: "bizcert" },
    sources: ["components/facilities/FacilityDetailPanel.tsx", "app/api/facilities/[id]/business-certificates/[certificateId]/route.ts"],
    reviewedAt: "2026-10-20",
  },
  {
    id: "facilities.merge",
    label: "중복 병합 도움말",
    blocks: [
      { kind: "list", items: [
        "라디오로 고른 사업장(TARGET)이 남고, 나머지는 허가·계약·담당자·사업자등록증 등을 TARGET으로 넘긴 뒤 삭제됩니다.",
        "필드별 우선순위를 고르지 않은 항목은 TARGET의 현재 값을 유지합니다.",
        "병합은 되돌릴 수 없습니다.",
        "[[개별 업체 제외]]·[[전체 업체 제외]]한 후보는 자동 후보에 다시 나오지 않고 이 화면에서 되돌릴 수 없습니다.",
      ] },
    ],
    more: { article: "facilities.merge", section: "steps" },
    sources: ["app/(app)/facilities/merge/page.tsx", "app/api/facilities/merge/route.ts"],
    reviewedAt: "2026-10-20",
  },
  // ── 계약 관리 ──
  {
    id: "contracts.ledger",
    label: "계약 관리 권한 도움말",
    blocks: [
      { kind: "table", head: ["역할", "볼 수 있는 계약"], rows: [
        ["사원", "본인이 참여한 계약"],
        ["용역 유형별 열람을 받은 직원", "본인이 참여한 계약 + 부여받은 용역 유형의 계약 전체(열람만)"],
        ["부서장", "소속 부서가 수행부서이거나 부서원이 참여한 계약"],
        ["임원·관리자", "전체 계약"],
      ] },
      { kind: "p", text: "신규 계약·변경계약 입력은 계약 편집 권한(부서장·관리자), 계약 삭제는 계약 삭제 권한이 있는 사람에게만 버튼이 보입니다. 단계 입력도 계약 편집 권한이 있어야 저장됩니다." },
    ],
    more: { article: "contracts.manage", section: "roles" },
    sources: ["app/(app)/contracts/page.tsx", "lib/auth/contract-scope.ts"],
    reviewedAt: "2026-11-23",
  },
  {
    id: "contracts.scan-import",
    label: "계약서 스캔 불러오기 도움말",
    blocks: [
      { kind: "list", items: [
        "복합기에서 내 스캔 주소로 보낸 계약서나 PC의 PDF를 읽어 계약명·용역분류·계약 종류·계약일·청구·수금 단계를 미리 채웁니다.",
        "용역분류·용역세분류는 이름이 비슷한 등록 계약의 분류를 따릅니다. 처음 쓰는 이름이면 직접 고릅니다.",
        "스캔 목록의 눈 모양 단추로 불러오기 전에 계약서를 미리 봅니다.",
        "스캔 목록은 계약을 입력할 수 있는 사람이 함께 봅니다. 누군가 등록에 쓰거나 버린 스캔은 목록에서 사라집니다.",
        "계약상대 업체는 검색만 해 둡니다. 목록에서 직접 고릅니다.",
        "단가표로 정산하는 계약은 단가 계약으로 판정하고 청구·수금 단계를 비워 둡니다.",
        "채운 값은 틀릴 수 있습니다. [[원본 보기]]로 대조한 뒤 등록하세요. 등록 전에는 저장되지 않습니다.",
      ] },
    ],
    more: { article: "contracts.manage", section: "scan-import" },
    sources: ["components/contracts/ContractScanImport.tsx"],
    reviewedAt: "2026-12-10",
  },
  {
    id: "contracts.stages",
    label: "청구·수금 단계 도움말",
    blocks: [
      { kind: "list", items: [
        "계약금액은 단계 청구금액의 합계로 자동 맞춰집니다. 단계를 추가·수정·삭제하면 계약금액도 바뀝니다.",
        "[[발행/수금]]은 이미 발행한 계산서 PDF와 수금을 기록하고, [[전자발행]]은 바로빌로 계산서를 실제로 발행합니다.",
        "실적 정산 열은 마지막 단계가 준공금·잔금·준공 기성금일 때만 나옵니다. 행을 끌어 순서를 바꿀 수 있습니다.",
        "단계를 삭제하면 그 단계의 세금계산서 파일이 휴지통 없이 즉시 지워집니다. 이미 전자발행한 계산서는 국세청·바로빌에 그대로 남습니다.",
      ] },
    ],
    more: { article: "contracts.manage", section: "stages" },
    sources: ["app/(app)/contracts/page.tsx", "lib/contracts/contract-amount.ts"],
    reviewedAt: "2026-10-20",
  },
  {
    id: "contracts.invoice-entry",
    label: "발행/수금 입력 도움말",
    blocks: [
      { kind: "list", items: [
        "**복수 등록**: 계산서 한 장을 여러 단계에 함께 등록합니다. 발행금액은 각 단계 금액이고, 수금 정보는 이 창을 연 단계에만 들어갑니다. 이미 계산서가 있는 단계는 파일이 교체됩니다.",
        "**실적 정산**: 정산한 실제 청구액을 넣으면 발행금액·누적 수금금액이 같은 값으로 바뀌고 차감액이 자동 계산됩니다.",
        "**누적 수금금액**에는 이 단계에서 지금까지 받은 합계를 적습니다. 발행금액보다 적으면 부분입금으로 남아 미수금 현황에 잔액이 보입니다.",
        "부분입금 사유는 기록용 메모입니다.",
      ] },
    ],
    more: { article: "contracts.manage", section: "invoice" },
    sources: ["app/(app)/contracts/page.tsx", "app/api/contracts/[contractId]/invoices/route.ts"],
    reviewedAt: "2026-10-20",
  },
  {
    id: "contracts.change-mode",
    label: "변경 구분 도움말",
    blocks: [
      { kind: "list", items: [
        "**새 변경계약(N차)**: 변경계약서를 새로 맺은 경우. [[준공일 및 기타]] 탭에서 변경계약서 PDF를 첨부해야 저장됩니다.",
        "**기존 차수 보완**: 이미 등록한 차수에 빠진 내용을 더합니다.",
        "**정보 정정**: 변경계약서 없이 잘못 입력한 값을 고칩니다. 차수가 생기지 않고 대행 실적 변경 보고 대상도 아닙니다.",
        "입력한 항목만 반영되고, 비워 둔 항목은 기존 값이 유지됩니다.",
      ] },
    ],
    more: { article: "contracts.manage", section: "change" },
    sources: ["components/contracts/ContractChangeModal.tsx"],
    reviewedAt: "2026-10-20",
  },
  {
    id: "contracts.rate-card",
    label: "단가 계약 도움말",
    blocks: [
      { kind: "steps", items: [
        "① 단가 기준표에 발주처 단가표의 항목·단위·단가만 옮겨 적습니다.",
        "② 차수표에서 [[차수 추가]] 후 수량을 넣으면 금액이 단가×수량으로 계산됩니다. 감소율은 소수 수량(예: 16.7)이나 금액 칸 직접 수정으로 반영합니다(직접 고친 금액은 주황색).",
        "차수 소계는 지급 단위 비율(기본 선급금 30%·준공금 70%)로 나뉘어 청구·수금 단계 후보가 됩니다. 마지막 단위는 잔액으로 맞춰집니다.",
      ] },
      { kind: "p", text: "차수가 1개이고 지급 단위를 모두 지우면 구분별 소계가 단계가 됩니다. 추가 발주는 차수를 늘려 ‘1차 변경, 2차 변경…’으로 입력합니다." },
    ],
    more: { article: "contracts.manage", section: "unit-price" },
    sources: ["components/contracts/RateCardEditor.tsx"],
    reviewedAt: "2026-10-20",
  },
  // ── 계약 하위 화면 ──
  {
    id: "contracts.agreements",
    label: "계약서 작성 도움말",
    blocks: [
      { kind: "list", items: [
        "흐름: [[새 계약서]] 작성 → 초안 [[초안 송부]](결재 없음) → 의견 반영은 [[새 버전]] → 최종안 [[상신]] → 승인 → 목록의 [[발주처 발송]]. 승인돼도 자동으로 발송되지 않습니다.",
        "결재: 초안은 초안 작성 중 · 초안 송부, 최종안은 작성 중 · 결재 진행 · 승인 · 반려. 발송: 발송 대기 · 발송 중 · 발송 완료 · 발송 실패([[재발송]]).",
        "발송 메일은 기안자 계정으로 나가고 참조/열람자가 Cc로 받습니다. 초안 협의용 HWPX가 기본 첨부입니다.",
        "작성 화면은 5분마다 자동 저장됩니다. 송부한 초안과 결재 중·승인된 최종안은 잠겨 있습니다.",
      ] },
    ],
    more: { article: "contracts.agreements", section: "flow" },
    sources: ["components/contracts/agreements/AgreementBoard.tsx", "lib/agreement/types.ts"],
    reviewedAt: "2026-11-03",
  },
  {
    id: "contracts.agreement-versions",
    label: "계약서 버전 이력 도움말",
    blocks: [
      { kind: "list", items: [
        "같은 계약서의 모든 버전입니다. 송부한 초안과 결재한 최종안은 그대로 보존되고, 고칠 때마다 새 버전이 생깁니다.",
        "송부 횟수·마지막 송부 일시를 보여 주며, PDF로 그 버전의 지면을 열 수 있습니다.",
        "두 버전에 체크하고 [[버전 비교]]를 누르면 갑지 항목과 조문별 차이를 봅니다.",
      ] },
    ],
    more: { article: "contracts.agreements", section: "versions" },
    sources: ["components/contracts/agreements/AgreementVersions.tsx"],
    reviewedAt: "2026-11-03",
  },
  {
    id: "contracts.deliverables",
    label: "착수계·준공계 도움말",
    blocks: [
      { kind: "table", head: ["VAT 표기", "계산"], rows: [
        ["VAT 별도(기본)", "계약금액 = 공급가액, 부가세 10% 가산"],
        ["VAT 별도(금액에 미포함)", "부가세 없이 공급가액만"],
        ["VAT 포함", "계약금액에서 ÷1.1로 공급가액 역산"],
      ] },
      { kind: "list", items: [
        "준공계의 금회 회차는 기본이 마지막(준공) 단계입니다. 중간 기성 청구면 해당 단계를 고릅니다.",
        "[[공문으로 발송]]은 저장 후 공문 작성 화면에 이 문서를 첨부해 엽니다. 공문 결재가 승인돼야 발송됩니다.",
        "기재 사항은 5분마다 자동 저장됩니다.",
      ] },
    ],
    more: { article: "contracts.deliverables", section: "vat" },
    sources: ["components/contracts/deliverables/DeliverableBoard.tsx", "lib/deliverable/format.ts"],
    reviewedAt: "2026-10-20",
  },
  {
    id: "contracts.billing",
    label: "수주/수금/발행 현황 도움말",
    blocks: [
      { kind: "table", head: ["탭", "기준"], rows: [
        ["수주 현황", "계약일 기준 수주 계약(지도에서 시도 선택)"],
        ["미수금 현황", "계산서는 발행했지만 수금 완료되지 않은 단계의 잔액"],
        ["미발행 현황", "세금계산서를 아직 발행하지 않은 단계"],
        ["수금 현황", "수금된 단계(연도는 계약일 기준)"],
        ["어음 현황", "기간별 어음 발행·만기 도래 건"],
        ["완료 현황", "허가일 또는 마지막 단계 발행일이 있는 계약"],
      ] },
      { kind: "p", text: "미수금 리스트의 행을 누르면 수금을 입력합니다. 수금금액은 이번에 들어온 금액이고 기존 수금에 더해집니다. 잔액을 받지 않기로 했을 때만 ‘잔액이 남아도 수금 완료 처리’를 체크합니다." },
    ],
    more: { article: "contracts.billing", section: "tabs" },
    sources: ["components/contracts/billing/BillingShell.tsx", "components/contracts/billing/CollectionEntryModal.tsx"],
    reviewedAt: "2026-10-20",
  },
  {
    id: "contracts.receivable-actions",
    label: "장기 미수금 대응 조치 도움말",
    blocks: [
      { kind: "list", items: [
        "3개월 이상 장기 미수금 리스트에서 건을 고르면 이 카드에 대응 이력을 남깁니다. 이력이 없는 건은 ‘미대응’으로 표시됩니다.",
        "조치: 구두 독촉 · 내용 증명 발송 · 채권 추심 진행(가압류 신청~공탁금 반환 결정 단계별 일자) · 회생 절차 진행 · 채권 포기.",
        "**채권 포기**는 이력 기록일 뿐, 미수금 목록·금액에서 자동으로 빠지지 않습니다.",
        "입력·수정은 미수 관리 권한이 있는 회계 담당자만 저장할 수 있습니다. 증빙 서류는 20MB 이하입니다.",
      ] },
    ],
    more: { article: "contracts.billing", section: "receivables" },
    sources: ["components/contracts/billing/ReceivableActionsCard.tsx", "lib/ieps/receivables.ts"],
    reviewedAt: "2026-10-20",
  },
  // ── 매입 계약 관리(331) ──
  {
    id: "purchase.ledger",
    label: "매입 계약 원장 도움말",
    blocks: [
      { kind: "list", items: [
        "부모 노드는 계약 유형 4가지(외주 계약·정기 구독·임대 계약·관리 계약)이고, 한 번에 한 유형만 펼쳐집니다.",
        "계약 금액은 청구·수금 단계 금액 합계입니다. 모든 단계가 지급 완료된 계약에는 제목 옆에 작은 점이 찍힙니다.",
        "연도 선택은 계약일 기준이고, 검색은 계약명·업체·분류를 봅니다.",
        "매입 계약은 매출 계약 원장과 별도 표에 저장되어 매출 통계·수주 현황에 섞이지 않습니다.",
      ] },
    ],
    more: { article: "contracts.purchase", section: "ledger" },
    sources: ["components/contracts/purchase/PurchaseContractsBoard.tsx", "lib/contracts/purchase/queries.ts"],
    reviewedAt: "2026-11-02",
  },
  {
    id: "purchase.stages",
    label: "매입 청구·수금 단계 도움말",
    blocks: [
      { kind: "list", items: [
        "단계마다 **세금계산서 수취**(수취일·계산서 금액)와 **대금 지급**(지급일·지급액)을 따로 기록합니다. 지급액을 비우면 청구금액 전액으로 기록됩니다.",
        "**후보 계산서 찾기**는 홈택스에서 수집한 매입 계산서 중 계약상대 사업자번호가 같은 건을 단계 금액에 가까운 순으로 보여 줍니다. 연결하면 수취 정보가 채워지고, 한 계산서는 한 단계에만 연결됩니다.",
        "단계 금액을 바꾸면 계약금액이 합계로 다시 계산됩니다. 순서는 화살표로 바꿉니다.",
      ] },
    ],
    more: { article: "contracts.purchase", section: "stages" },
    sources: ["components/contracts/purchase/PurchaseContractDetailPanel.tsx", "components/contracts/purchase/PurchaseStageModal.tsx"],
    reviewedAt: "2026-11-02",
  },
  // ── 매입 계약 2차(333) — 월별 금액·관리비 명세서 ──
  {
    id: "purchase.monthly",
    label: "월별 금액 도움말",
    blocks: [
      { kind: "list", items: [
        "정기 구독의 **추가 지출**, 복합기·비데·정수기 렌트의 **종량제 요금**은 달마다 금액이 달라 월별 표로 적습니다. 우상단에서 연도를 고르고 칸을 채우면 잠시 뒤 자동 저장됩니다.",
        "추가 지출은 지출 목적(예: LLM 분석량 증가)을 함께 적습니다. 종량제는 **분개장으로 이동**으로 재무 분개장을 열어 청구 자료와 맞춰 봅니다.",
        "우하단은 그 해 총액, 아래 그래프는 연도별 추이입니다. 비어 있는 달은 집계에서 빠집니다.",
      ] },
    ],
    more: { article: "contracts.purchase", section: "type-tabs" },
    sources: ["components/contracts/purchase/PurchaseMonthlySection.tsx", "components/contracts/purchase/PurchaseMonthlyPanel.tsx"],
    reviewedAt: "2026-11-03",
  },
  {
    id: "purchase.fee-statement",
    label: "관리비 납부 현황 도움말",
    blocks: [
      { kind: "list", items: [
        "관리 계약(사무실 관리비)은 계약서 대신 **매월 관리비 명세서 PDF**를 올려 청구 내역을 쌓습니다. **관리비 명세서 PDF 업로드**로 올리면 AI가 부과 연·월, 납기내 금액, 공급가액·부가세, 납부기한, 항목별 금액(과세·비과세·면세)을 읽어 확인 창에 보여 줍니다.",
        "확인 창에서 틀린 값을 고친 뒤 **월별 표에 반영**하면 그 달 칸에 납기내 금액이 들어가고 명세서 아이콘으로 PDF 를 다시 볼 수 있습니다. 같은 달을 다시 반영하면 덮어씁니다.",
        "자동 인식이 실패하면(AI 키 미설정·양식 불일치) 빈 확인 창이 열려 직접 적습니다. 항목 없이 총액만 저장해도 됩니다.",
        "읽은 항목은 재무 분개에 자동으로 넘어가지 않습니다(계정과목 분배는 후속).",
      ] },
    ],
    more: { article: "contracts.purchase", section: "type-tabs" },
    sources: ["components/contracts/purchase/PurchaseMonthlySection.tsx", "components/contracts/purchase/FeeStatementPreviewModal.tsx", "lib/contracts/purchase/fee-statement-llm.ts"],
    reviewedAt: "2026-11-03",
  },
];
