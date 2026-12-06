#Requires -Version 5.1
<#
.SYNOPSIS
  스테이징에 새 회사(테넌트)를 개설한다 — infra/aws/ops/tenant/provision-tenant.mjs 실행기(멀티 테넌트 MT-5 2차).
.DESCRIPTION
  기본은 미리보기(같은 작업을 끝까지 해 보고 ROLLBACK — 복사 건수만 출력, 변경 없음). -Apply 일 때만 COMMIT 한다.
  - 시드 복사 대상·회사별 시드·관리자 계정 규칙은 provision-tenant.mjs 머리말 참고. 회사 상태(status·login_visible)는
    -OpenHidden 일 때만 개설 중 → active·로그인 목록 숨김(지정 링크 /login?tenant=<id> 로만 로그인)으로 바꾼다.
  - -AdminPosition: 새 회사에 그 이름의 직급을 만들어(이미 있으면 그대로) 관리자 계정에 연결. 순위는 -AdminPositionRank.
  - 접속: bastion SSM 터널(scripts/db-tunnel.ps1, localhost:15432) + RDS 매니지드 마스터 시크릿(파일에 저장하지 않음).
    터널이 이미 열려 있으면 그대로 쓰고, 이 스크립트가 연 터널만 끝에서 닫는다.
  - 선행: 393·394(단일 행 설정 표 회사 키). 394 전에는 미리보기만 되고 -Apply 는 거부된다.
  - 관리자 임시 비밀번호는 -Apply 성공 뒤 이 창에 한 번만 출력된다(첫 로그인 때 본인이 바꾼다). 로그·채팅에 붙여 넣지 않는다.
.EXAMPLE
  & .\infra\aws\ops\staging-provision-tenant.ps1 -TenantId ecocnm                                              # 미리보기
  & .\infra\aws\ops\staging-provision-tenant.ps1 -TenantId ecocnm -AdminLoginId <로그인 ID> -AdminName <이름>   # 관리자 포함 미리보기
  & .\infra\aws\ops\staging-provision-tenant.ps1 -TenantId ecocnm -AdminLoginId <로그인 ID> -AdminName <이름> -Apply
  & .\infra\aws\ops\staging-provision-tenant.ps1 -TenantId ecocnm -AdminLoginId <로그인 ID> -AdminName <이름> -AdminPosition <직급> -AdminPositionRank 95 -OpenHidden -Apply
#>
param(
  [Parameter(Mandatory = $true)][ValidatePattern('^[a-z][a-z0-9-]{1,31}$')][string]$TenantId,
  [ValidatePattern('^[a-z][a-z0-9-]{1,31}$')][string]$FromTenantId = "kesi",
  [string]$AdminLoginId,
  [string]$AdminName,
  [string]$AdminPosition,
  [ValidateRange(-1, 999)][int]$AdminPositionRank = -1,
  [switch]$OpenHidden,
  [switch]$Apply,
  [string]$AwsProfile = "mcm-kesi-staging",
  [string]$Region     = "ap-northeast-2",
  [string]$ClusterId  = "mcm-ieps-staging",
  [int]$LocalPort     = 15432,
  [switch]$KeepTunnel
)
# aws cli 는 정상 흐름에서도 stderr 를 내므로 Stop 을 쓰지 않고 $LASTEXITCODE 로 판정한다(PS 5.1 NativeCommandError 함정).
$ErrorActionPreference = "Continue"
$env:AWS_PROFILE = $AwsProfile
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path
function Log($m)  { Write-Host "[provision] $m" }
function Fail($m) { Write-Host "[provision] 실패: $m" -ForegroundColor Red; exit 1 }

if ([bool]$AdminLoginId -ne [bool]$AdminName) { Fail "-AdminLoginId 와 -AdminName 은 함께 준다" }
if (-not (Test-Path (Join-Path $repoRoot "frontend\node_modules\pg"))) { Fail "frontend\node_modules 가 없다 — cd frontend; npm ci 먼저" }

# 1) RDS 엔드포인트 + 마스터 시크릿
$clusterJson = (aws rds describe-db-clusters --db-cluster-identifier $ClusterId --region $Region `
  --query "DBClusters[0].{SecretArn:MasterUserSecret.SecretArn,DatabaseName:DatabaseName}" --output json)
if ($LASTEXITCODE -ne 0 -or -not $clusterJson) { Fail "RDS 조회 — aws sso login --profile $AwsProfile 먼저" }
$cluster = $clusterJson | ConvertFrom-Json
if (-not $cluster.SecretArn) { Fail "매니지드 마스터 시크릿이 없다" }
$dbName = if ($cluster.DatabaseName) { [string]$cluster.DatabaseName } else { "mcm" }
$secretString = (aws secretsmanager get-secret-value --secret-id $cluster.SecretArn --version-stage AWSCURRENT `
  --region $Region --query "SecretString" --output text)
if ($LASTEXITCODE -ne 0 -or -not $secretString) { Fail "시크릿 조회" }
$secret = $secretString | ConvertFrom-Json

# 2) 터널 — 이미 열려 있으면 그대로(닫지 않음), 없으면 db-tunnel.ps1 로 열고 끝에서 닫는다
function Test-Port([int]$port) {
  $tcp = New-Object System.Net.Sockets.TcpClient
  try { $iar = $tcp.BeginConnect("127.0.0.1", $port, $null, $null); return ($iar.AsyncWaitHandle.WaitOne(500) -and $tcp.Connected) }
  catch { return $false } finally { $tcp.Close() }
}
$openedTunnel = $false
if (-not (Test-Port $LocalPort)) {
  & powershell -ExecutionPolicy Bypass -File (Join-Path $repoRoot "scripts\db-tunnel.ps1") -AwsProfile $AwsProfile -Region $Region -LocalPort $LocalPort
  if ($LASTEXITCODE -ne 0 -or -not (Test-Port $LocalPort)) { Fail "터널을 열지 못했다" }
  $openedTunnel = $true
}

# 3) 개설 스크립트 — 회사 문맥은 스크립트가 표마다 넣는다(PGOPTIONS 불필요)
$exitCode = 1
try {
  $env:PGHOST = "127.0.0.1"; $env:PGPORT = [string]$LocalPort; $env:PGDATABASE = $dbName
  $env:PGUSER = [string]$secret.username; $env:PGPASSWORD = [string]$secret.password
  $env:PGSSLMODE = "require"; $env:PGCLIENTENCODING = "UTF8"
  $nodeArgs = @((Join-Path $repoRoot "infra\aws\ops\tenant\provision-tenant.mjs"), "--tenant", $TenantId, "--from", $FromTenantId)
  if ($AdminLoginId) { $nodeArgs += @("--admin-login", $AdminLoginId, "--admin-name", $AdminName) }
  if ($AdminPosition) { $nodeArgs += @("--admin-position", $AdminPosition) }
  if ($AdminPosition -and $AdminPositionRank -ge 0) { $nodeArgs += @("--admin-position-rank", [string]$AdminPositionRank) }
  if ($OpenHidden) { $nodeArgs += "--open-hidden" }
  if ($Apply) { $nodeArgs += "--apply" }
  Log ("실행: node provision-tenant.mjs --tenant $TenantId --from $FromTenantId" + $(if ($AdminLoginId) { " --admin-login $AdminLoginId" } else { "" }) + $(if ($AdminPosition) { " --admin-position" } else { "" }) + $(if ($OpenHidden) { " --open-hidden" } else { "" }) + $(if ($Apply) { " --apply" } else { " (미리보기)" }))
  & node @nodeArgs
  $exitCode = $LASTEXITCODE
} finally {
  $env:PGPASSWORD = $null
  if ($openedTunnel -and -not $KeepTunnel) {
    & powershell -ExecutionPolicy Bypass -File (Join-Path $repoRoot "scripts\db-tunnel.ps1") -Stop -LocalPort $LocalPort | Out-Null
  }
}
if ($exitCode -ne 0) { Fail "provision-tenant.mjs 종료 코드 $exitCode" }
