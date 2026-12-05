# infra/aws/ops — 스테이징 비용 절감 운영 스크립트

개발자 1인용 staging 환경이 프로덕션급 리소스를 24/7 상시 가동해 **월 ~$380(≈50만원)** 이 나오던 것을,
"쓸 때만 켜는" on-demand 토글로 낮추기 위한 스크립트.

## 사용법 (PowerShell)

repo 루트에서 실행한다. `pwsh`(PowerShell 7)가 아니라 **Windows 기본 PowerShell 5.1** 로 돈다
(스크립트가 `#Requires -Version 5.1`). 실행 파일 이름이 `powershell.exe` 라 `pwsh` 는 없는 게 정상.

```powershell
# 하루 작업 끝 / 당분간 안 씀 → 내리기
.\infra\aws\ops\staging-stop.ps1

# 다시 작업 → 올리기 (기본: Aurora + next 웹만)
.\infra\aws\ops\staging-start.ps1

# OCR/파싱 필요 시 백엔드도
.\infra\aws\ops\staging-start.ps1 -Backend

# DB 직접접속(SSM 포워딩) 필요 시 bastion 도
.\infra\aws\ops\staging-start.ps1 -Backend -Bastion
```

전제: `AWS_PROFILE=mcm-kesi-staging` SSO 로그인 상태(`aws sso login --profile mcm-kesi-staging`).

- 실행 정책에 막히면: `powershell -ExecutionPolicy Bypass -File .\infra\aws\ops\<스크립트>.ps1`
- `aws scheduler` 서브커맨드는 **AWS CLI v2** 에 있다(`aws --version` 확인).
- ⚠ `.ps1` 은 **UTF-8 BOM 으로 저장**한다. PS 5.1 은 BOM 없는 UTF-8 을 CP949 로 해석해 한글 로그가 깨진다.

## DB 마이그레이션 적용

```powershell
.\infra\aws\ops\staging-apply-migrations.ps1                     # 기본: 200~204(근태 이벤트·식대)
.\infra\aws\ops\staging-apply-migrations.ps1 -Files 205_foo.sql  # 특정 파일만
.\infra\aws\ops\staging-apply-migrations.ps1 -KeepTunnel         # 적용 후 터널 유지
```

bastion SSM 포트포워딩(localhost:15432)을 통해 psql 로 `infra/aws/NNN_*.sql` 을 적용한다.
터널이 없으면 bastion 기동(stopped 면 start)부터 터널까지 자동으로 열고, 끝나면 자동
기동분만 정리한다. 접속 정보는 RDS 매니지드 마스터 시크릿에서 받는다(파일 저장 없음).
전제: psql 클라이언트 + Session Manager plugin 설치, SSO 로그인 상태.

## next(웹) 재배포

**R0B IR-1 후속 배포 경계(2026-09-22, 임시 중지 해제):** P0가 main에 통합됐고 스테이징 plan에서
ADT·intel 두 `aws_cloudwatch_event_target`의 변경이 각각 0건(618→618)임을 확인해 Next 배포를 재개한다.
배포는 아래 `-AcknowledgePinnedScheduleLag -Wait` 경로로만 하며, ADT·intel이 쓰는 표의 스키마 변경이
포함되면 이 경로를 쓰지 않고 스케줄 동반 전환을 준비한다. 같은 plan에는 메일 수신 MX 삭제
(`enable_mail_inbound_mx` 기본값 false)·SES/Route53 교체·bastion 교체가 섞여 있으므로 **스테이징 전체
`terraform apply`는 금지**한다. `-target` apply는 검토한 리소스에 한하고, 적용 직전 plan에서 그 주소 외
변경이 없는지 확인한다.

두 target은 숫자 revision ARN을 필수 변수 `scheduled_next_task_definition_arn`으로 받는다.
스테이징 확인에는 당시 승인된 ARN `arn:aws:ecs:ap-northeast-2:195748745315:task-definition/mcm-ieps-staging-next:618`을
`-var`로 명시한다. 기본값이나 저장소 tfvars에 숨겨 두지 않는다. 다른 Terraform 변경이 plan에
섞여 있어도 수용 기준은 **이 두 target의 변경 0건**이다. 적용 전에 현재 target을 다시 읽고
plan의 계정·revision을 확인한다. 기존에 저장한 Terraform plan 파일은 재사용하지 않는다.

이 패치가 통합된 뒤에도 일반 Next 배포는 기본 차단이다. 프론트만 긴급 배포하면서 배치가 기존
revision에 남는 것을 의도적으로 수용할 때에만 `-AcknowledgePinnedScheduleLag -Wait`를 함께
지정한다. `-Force`와 `-SkipBuild`는 스케줄 고정 검사를 우회하지 않는다. 배치까지 새 revision으로
옮기는 절차는 R0B 전체 전환 작업의 별도 범위다.
**고정 이미지 보호(2026-10-30):** 09-24에 고정한 revision 627의 이미지가 10-01 ECR 수명주기 규칙
(당시 "최근 10개" — 푸시당 항목 3개라 배포 약 3회분)으로 만료돼, 10-02부터 ADT·intel 배치가
`CannotPullContainerError`로 매번 실패했다(EventBridge `FailedInvocations`는 0이라 경보 없음).
두 target을 745로 다시 고정하고(같은 날 16시 next:748 배포와 함께 748로 재고정·보호 태그) next 리포 정책을 "`schedule-pin-*` 태그 보호 + 최근 30개"로 바꿨다(ecr.tf).
2026-11-01 13시 RAG 영업 발굴 마이그레이션 319~323 적용·next:751 배포와 함께 두 target을 751로 동반 전환하고 `schedule-pin-751`을 붙였다(절차: `docs/sales-intelligence-phase1-staging-runbook.md` §5).
2026-11-02 09시 통합허가 업종 일원화(마이그레이션 325~330, 11-01 적용)가 든 next:754 배포 뒤 두 target을 754로 옮기고 `schedule-pin-754`를 붙였다.
2026-12-05 12시 멀티 테넌트 MT-3 고유 키 수축(387: 배치 표의 옛 키 삭제)에 앞서 두 target을 next:872(871과 같은 이미지, 시설 품질 worker:8 연결)로 옮기고 `schedule-pin-872`를 붙였다.
스케줄을 새 revision으로 고정할 때마다 그 이미지(묶음·하위 매니페스트 모두)에 보호 태그를 붙인다.
배포 가드(`staging-assert-next-schedules-pinned.ps1`)는 고정 이미지가 없거나 보호 태그가 없으면 배포를 막는다.

```powershell
.\infra\aws\ops\staging-protect-pinned-image.ps1 -Revision 872   # 멱등
```

이 고정 검사는 `staging-deploy-next.ps1` 경로의 새 revision 등록을 막는다. 콘솔 수동 등록,
다른 등록 도구, Terraform의 Next task definition 변경은 이 스크립트 밖이므로 같은 검사로
보호된 것으로 간주하지 않는다.

2026-09-21에 승인받아 실행한 revision 618 고정의 원복 기록은 그때의 계약 해시에 묶여 있다.
`staging-pin-next-schedules.mjs`와 배포 고정 검사기는 바이트가 보존된
`runtime-db-schedule-pin-contract-20260921.json`을 읽는다. 이 파일은 원복 기록을 유지하는
동결 입력이며 갱신하지 않는다. 반면 R0B 읽기 수집·계획·전송용
`runtime-db-transition-contract.json`은 실제 SSO 권한 세트 역할
`AWSReservedSSO_AdministratorAccess_b2a94913dfd435bd`를 허용한다. SSO 권한 세트의 역할 이름이
바뀌면 전환 계획은 안전하게 거절되므로 실제 STS ARN을 다시 확인한 뒤 계약을 갱신한다.
이 허용 목록은 R0B 전체 실행기나 수동 복구의 운영자 인증을 대신하지 않는다.

```powershell
# 임시 중지 해제 후에도 기본 배포는 차단된다. 배치 지연을 승인한 긴급 배포만 아래 명령을 쓴다.
.\infra\aws\ops\staging-deploy-next.ps1 -AcknowledgePinnedScheduleLag -Wait
```

태스크 정의가 `:latest` 가 아니라 **고정 태그**를 가리켜서 `force-new-deployment` 만으로는 반영되지
않는다(옛 태그로 재시작될 뿐). 스크립트가 CLAUDE.md 의 절차(빌드 → 푸시 → image 만 바꾼 새 리비전
등록 → update-service)를 그대로 수행한다. 프론트 전용 변경은 next 이미지만 재배포하면 된다.

**메일 게이트웨이 동반 갱신(2026-10-21):** 외부 메일 프로그램 게이트웨이(ECS `mcm-ieps-staging-mail-gateway`)는
next 이미지 안의 번들을 명령만 바꿔 실행하는 별도 서비스라 next 만 바꾸면 옛 코드로 남는다. 그래서 next 서비스
안정화가 끝난 뒤 게이트웨이 서비스가 `ACTIVE` 이면 스크립트가 `staging-deploy-mail-gateway.ps1 -Wait` 를
불러 같은 이미지로 맞추고, 게이트웨이 태스크 정의의 이미지가 방금 배포한 이미지와 같은지 확인한다. 위 가드
(스케줄 고정·미커밋/미통합 차단·갈라진 배포)는 모두 next 등록 전에 그대로 돈다.
- 서비스가 없으면(`enable_mail_gateway` 미적용) 건너뛴다.
- 실패해도 next 배포는 되돌리지 않고 노란 경고와 재실행 명령을 남긴다 → 원인 확인 후
  `.\infra\aws\ops\staging-deploy-mail-gateway.ps1 -Wait` 를 따로 실행한다.
- 게이트웨이를 이전 이미지에 두려면 `-SkipMailGateway`. 게이트웨이 태스크가 바뀌면 아웃룩 연결이 한 번 끊긴다.
- 게이트웨이 배포는 서비스의 desired 를 바꾸지 않는다(앱의 [외부 메일 프로그램 연결 허용] 스위치가 꺼져 있으면
  0 유지). 꺼져 있어도 태스크 정의는 새 이미지로 갱신되므로 다시 켜면 새 코드로 뜬다.

태스크 정의에 **새 app 시크릿 키**를 주입해야 할 때(예: ESG 플랫폼 조직도 연동용 `ORG_SYNC_SECRET`)는
`-EnsureAppSecretKeys <키>`를 함께 준다. Terraform 은 Next 태스크 정의의 `container_definitions` 를
`ignore_changes` 하므로 `ecs.tf` 만 고쳐서는 실제 태스크에 반영되지 않는다. 스크립트는 허용 목록
(`$allowedAppSecretKeys`, ecs.tf 의 secrets 목록과 동일)에 있는 키만 받고, `mcm-ieps-staging/app`
시크릿 JSON 에 그 키가 먼저 있는지 확인한 뒤(없으면 중단 — 새 태스크가 주입 실패로 기동하지 못한다)
같은 이름의 secrets 항목을 추가해 새 리비전을 등록한다. 이미 있는 키는 그대로 둔다.

```powershell
.\infra\aws\ops\staging-deploy-next.ps1 -EnsureAppSecretKeys ORG_SYNC_SECRET -AcknowledgePinnedScheduleLag -Wait
```

## 자동 스케줄 → **해제됨** (2026-08-14 설치, 같은 날 해제)

next 는 현재 **24/7 상시 가동**한다. 자동 정지 스케줄은 삭제했다:

```powershell
.\infra\aws\ops\staging-schedule-setup.ps1 -Remove
```

**왜 껐나** — 평일 22:00 정지가 야간 작업을 끊었다(첫날 바로 503). 그런데 상시 가동의 비용
대부분은 Fargate(월 ~$20)가 아니라 **Aurora ACU** 였다. next 안의 주기 틱(`instrumentation.ts`)이
5분마다 설정 테이블을 조회해 **auto-pause(유휴 300초)가 영영 발동하지 못하던 것**이 원인.
틱이 캐시된 설정으로 "할 일 없음" 을 먼저 판정하게 고쳐(`frontend/lib/tick-cache.ts`) 유휴
시간대 auto-pause 를 되살렸고, 상시 가동 추가 비용이 **월 ~$34 → ~$10 대**로 내려갔다.

- 되돌리려면(다시 자동 정지) 인자 없이 재실행: `.\infra\aws\ops\staging-schedule-setup.ps1`
  → 매일 08:00 기동 / 평일 22:00·주말 20:00 정지 (Asia/Seoul).
- 그룹 `mcm-ieps-staging-ops` 와 IAM 롤 `mcm-ieps-staging-scheduler` 는 남겨뒀다(재설치 편의).
- 당분간 안 쓸 때 수동으로 내리는 건 종전대로 `staging-stop.ps1`.

### ⚠ 틱을 새로 추가할 때
`instrumentation.ts` 에 주기 타이머를 추가하면 **매 틱마다 DB 를 열지 않도록** 사전 판정을
캐시로 처리해야 한다(`lib/tick-cache.ts` 규칙 참고). 안 그러면 Aurora 가 24시간 깨어 있어
월 ~$50 이 조용히 붙는다. ALB 헬스체크(`/api/health`)가 DB 를 안 건드리는 것과 같은 이유다.

## 무엇을 끄고 켜나

| 리소스 | stop | start | 절감(월, 대략) |
|---|---|---|---|
| ECS `next` (0.5vCPU/1GB) | desired 0 | desired 1 | ~$18 |
| ECS `backend` OCR (2vCPU/8GB) | desired 0 | `-Backend` 시 1 | ~$85 |
| bastion t3.micro | stop | `-Bastion` 시 start | ~$18 |
| Aurora Serverless v2 (min 0 ACU) | 커넥션 끊기면 자동 pause | 첫 커넥션에 자동 재개 | ~$50 |

## Aurora auto-pause (min 0 ACU)
클러스터가 `min_capacity=0` + `seconds_until_auto_pause=300` 으로 설정돼 있다(infra/aws/main.tf).
- ECS 가 내려가 **DB 커넥션이 0** 이 되면 300초 뒤 자동 일시정지 → ACU 컴퓨트 과금 **$0**.
- 커넥션이 다시 들어오면 **수 초 내 자동 재개**. 별도 stop/start 명령·7일 재시작 제약 없음.
- 그래서 스크립트는 Aurora 를 직접 건드리지 않는다(ECS 를 내리면 자동으로 pause 됨).

## 네트워크 구성 (NAT 제거됨)
NAT Gateway 는 비용 절감을 위해 **제거**했다(2026-07-02). 대신:
- ECS(next/backend)·bastion 은 **public subnet + public IP** 로 IGW 직결 아웃바운드를 쓴다.
  인바운드는 SG 로 차단(ecs=ALB/self, bastion=egress only)되어 안전.
- private subnet 에는 RDS 만 남고 아웃바운드 경로 없음.
- ⚠ **worker 를 `aws ecs run-task` 로 띄울 때는 반드시 public subnet + `assignPublicIp=ENABLED`** 로 지정해야
  외부 IEPS 사이트 스크래핑(Playwright) 아웃바운드가 된다(과거엔 NAT 로 나갔음).

## 주의
- **완전 중단이 아니다.** 아래 고정 리소스는 stop 후에도 계속 과금된다(합계 월 ~$25):
  - ALB(~$16), 유휴 태스크 없으면 public IPv4 과금도 없음, EBS/S3 스토리지·Route53 등.
- `start` 후 next 태스크 기동 + ALB 헬스체크 통과까지 1~3분 걸린다.

## 참고: 이미 정리한 것
- 도쿄(ap-northeast-1) `futureops-proxy-aws` t3.micro(방치된 코인거래앱 마이그레이션 잔재) **종료 + EIP 해제 완료**
  (2026-07-02). 월 ~$14 절감. futureops 재마이그레이션은 차후 서울 리전으로 진행 예정.

## 재무 정의 SQL 적용 경계

재무 SQL 226~264와 R0B1 역할 SQL 265는 `accounting-definition-migrations.json`에 등록되어 있다. 해당 SQL은 `staging-apply-migrations.ps1 -AccountingMaintenance -Files <검토한 파일>` 경로에서만 적용한다. 이 절차가 스케줄 정지, 앱 연결 배출, 단일 세션 적용과 복구 표식을 함께 관리한다. 중단 표식이 남았으면 새 SQL을 적용하지 말고 `-RecoverAccountingMaintenance` 절차로 먼저 복구한다.

2026-09-23 기준 재무 SQL 226~265는 스테이징에 적용됐다. 265 적용 뒤 master 세션에서 런타임 권한 증명과 재무 정의 검사 7개가 모두 통과했다. 역할별 비밀 발급과 앱·worker의 `mcm_*` 전환은 아직 수행하지 않았다. Next 추가 배포 금지와 스테이징 전체 Terraform apply 금지는 그대로 유지한다.

### R0B1 DB 역할·권한 경계

`265_runtime_database_roles.sql`은 `runtime-database-privileges.json` 계약의 역할과 권한을 설치한다. 비밀번호나 Secrets Manager 값을 만들지 않으며, 재적용해도 기존 비밀번호 해시를 바꾸지 않는다.

- `mcm_owner`: 비로그인 소유자 후보. 실제 객체 소유권 이전은 후속 운영 전환 범위다.
- `mcm_app`: 현재 Next 단일 앱의 데이터·시퀀스·승인된 루틴 권한만 받는다. DDL·TRUNCATE·TEMP·역할 전환 권한은 주지 않는다.
- `mcm_worker`: `facility-enrich`에 필요한 일곱 표와 `facility_quality_snapshot` 함수의 명시 권한만 받는다. Aurora가 `public`에 설치한 `rdsadmin` 소유 `vector` 확장 함수는 설치 주체가 PUBLIC 실행 권한을 회수할 수 없어, 해당 확장 소속에 한정해 상속된 실행 권한을 증명에서 허용한다. 그 밖의 업무 함수 실행은 거절한다.
- `mcm_collector`: 수집이 Next 안에 있는 동안 만들지 않는다.

265는 맨 앞에서 `(607003, 265)` 트랜잭션 advisory lock을 잡는다. 런타임 역할의 `search_path`는 `public`만 명시해 `pg_catalog`가 암묵적으로 앞서게 하고, 설치 주체의 전역 기본 함수 권한에서 PUBLIC 실행 권한을 회수한다. 설치 마지막의 `mcm_assert_runtime_privileges()`가 두 설정을 포함한 권한을 확인한다. 이후 다른 설치 주체가 새 표를 만들면 권한이 자동 부여되지 않으므로 같은 승인 설치 주체에서 265를 재적용하고 증명을 확인해야 한다. 역할별 비밀 발급, 실제 Aurora 연결, ECS 전환과 소유권 이전은 이 SQL의 완료 범위가 아니다.

### R0A 런타임 역할 경계

Next와 facility quality worker는 운영 기동 시 `MCM_DB_EXPECTED_ROLE`을 필수로 읽고, 최초 DB 연결에서 `current_user`와 `session_user`가 각각 `mcm_app`·`mcm_worker`인지 확인한다. 불일치한 pool은 닫고 재사용하지 않으며, worker는 SQS polling보다 먼저 검사를 끝낸다. collect·parse job은 로컬 sql.js와 backend HTTP 경로를 사용하므로 이 직접 PostgreSQL 역할 경계의 대상이 아니다.

Terraform에는 앱·worker DB secret 컨테이너와 Next·worker의 분리된 실행 역할/태스크 역할을 선언하지만 secret **값**은 저장하지 않는다. 2026-09-23 현재 이 선언은 소스 통합 후보일 뿐 실제 스테이징에는 적용하지 않았고, `mcm_app`·`mcm_worker` 비밀번호도 발급하지 않았다. 실제 전환은 다음 항목을 갖춘 별도 R0B 절차가 소유한다.

- `r0b_transition_allow_legacy_roles=true`인 전환 plan에서 기존 `ecs_task_execution_secrets` 정책을 state 이동으로 보존하고, legacy 실행 역할의 app·Aurora master secret 읽기 권한이 유지되는지 확인한다. 정책 삭제나 권한 공백이 보이면 적용하지 않는다.
- `r0b_transition_allow_legacy_roles=false`는 legacy 실행 역할로 secret을 주입받는 Next 서비스·ADT·intel 스케줄·기존 worker RunTask·618 원복 경로가 모두 퇴역한 뒤에만 적용한다. backend·converter는 이 실행 역할을 계속 쓰므로, `ignore_changes`로 HCL과 다를 수 있는 실제 task definition의 모든 컨테이너에 `secrets`와 secret 기반 `repositoryCredentials`가 없는지도 먼저 확인한다. 이 단계에서 기존 secret 정책과 legacy PassRole을 함께 제거한다. R0B 실행기는 정책 삭제 plan을 이 퇴역·실제 정의 확인 증거와 결박해야 한다.
- secret 값 생성·기록과 직후 실제 역할 로그인 검증
- 승인된 숫자 task revision 등록, 서비스 안정화와 ADT·intel target의 동반 전환
- 전환 단계별 재조회·원복·감사 기록

따라서 전체 Terraform apply와 일반 Next 배포 금지는 계속 유지한다. 현재 master 자격증명을 쓰는 태스크 정의는 새 배포 사전검사에서 이미지 빌드 전에 거절되는 것이 정상이다.
