#Requires -Version 5.1
<#
.SYNOPSIS
  스테이징에서 직원 계정을 다른 회사로 옮긴다 — infra/aws/ops/tenant/transfer-user-tenant.mjs 실행기(멀티 테넌트 MT-5, 계획서 §6-2).
.DESCRIPTION
  기본은 미리보기(같은 작업을 끝까지 해 보고 ROLLBACK — 차단 항목·이동/정리/남김 건수만 출력, 변경 없음). -Apply 일 때만 COMMIT 한다.
  - 차단 항목(출발 회사의 살아 있는 역할 — 고정 결재선·위임·보직·결재 대기 등)이 하나라도 있으면 -Apply 는 거부된다.
    출발 회사 화면에서 다른 사람으로 바꾼 뒤 다시 미리보기 → 적용.
  - -KeepCatalog: 출발 회사 회사소개서에 지금처럼 계속 싣는다(이동 시점 인사 스냅숏, 396).
  - 파일: 옮긴 메일·인사 파일을 앱 데이터 버킷 안에서 도착 회사 키로 복사한다(원본은 남김). 버킷 이름은 next 서비스의
    현재 태스크 정의 환경변수(MCM_STORAGE_BUCKET)에서 읽는다. 복사가 실패하면 DB 도 되돌린다.
  - 접속: bastion SSM 터널(scripts/db-tunnel.ps1, localhost:15432) + RDS 매니지드 마스터 시크릿(파일에 저장하지 않음 — 표 소유자라
    두 회사 행을 함께 본다). 터널이 이미 열려 있으면 그대로 쓰고, 이 스크립트가 연 터널만 끝에서 닫는다.
  - 선행: 395(메일 판정)·396(이동 기록·회사소개서 유지 표) 적용, 그 표를 읽는 next 배포.
.EXAMPLE
  & .\infra\aws\ops\staging-transfer-user-tenant.ps1 -User <로그인 ID|사번> -ToTenantId ecocnm                                       # 미리보기
  & .\infra\aws\ops\staging-transfer-user-tenant.ps1 -User <로그인 ID|사번> -ToTenantId ecocnm -KeepCatalog -Operator <이름> -Apply
#>
param(
  [Parameter(Mandatory = $true)][string]$User,
  [Parameter(Mandatory = $true)][ValidatePattern('^[a-z][a-z0-9-]{1,31}$')][string]$ToTenantId,
  [ValidatePattern('^[a-z][a-z0-9-]{1,31}$')][string]$FromTenantId = "kesi",
  [switch]$KeepCatalog,
  [string]$Operator,
  [switch]$Apply,
  [string]$AwsProfile  = "mcm-kesi-staging",
  [string]$Region      = "ap-northeast-2",
  [string]$ClusterId   = "mcm-ieps-staging",
  [string]$EcsCluster  = "mcm-ieps-staging",
  [string]$NextService = "mcm-ieps-staging-next",
  [int]$LocalPort      = 15432,
  [switch]$KeepTunnel
)
# aws cli 는 정상 흐름에서도 stderr 를 내므로 Stop 을 쓰지 않고 $LASTEXITCODE 로 판정한다(PS 5.1 NativeCommandError 함정).
$ErrorActionPreference = "Continue"
$env:AWS_PROFILE = $AwsProfile
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path
function Log($m)  { Write-Host "[transfer] $m" }
function Fail($m) { Write-Host "[transfer] 실패: $m" -ForegroundColor Red; exit 1 }

if (-not (Test-Path (Join-Path $repoRoot "frontend\node_modules\pg"))) { Fail "frontend\node_modules 가 없다 — cd frontend; npm ci 먼저" }
if (-not (Test-Path (Join-Path $repoRoot "frontend\node_modules\@aws-sdk\client-s3"))) { Fail "frontend\node_modules\@aws-sdk\client-s3 가 없다 — cd frontend; npm ci 먼저" }

# 0) 앱 데이터 버킷 — next 서비스 현재 태스크 정의의 환경변수
$taskDef = (aws ecs describe-services --cluster $EcsCluster --services $NextService --region $Region --query "services[0].taskDefinition" --output text)
if ($LASTEXITCODE -ne 0 -or -not $taskDef -or $taskDef -eq "None") { Fail "next 서비스 조회 — aws sso login --profile $AwsProfile 먼저" }
$bucket = (aws ecs describe-task-definition --task-definition $taskDef --region $Region `
  --query "taskDefinition.containerDefinitions[0].environment[?name=='MCM_STORAGE_BUCKET'].value | [0]" --output text)
if ($LASTEXITCODE -ne 0 -or -not $bucket -or $bucket -eq "None") { Fail "태스크 정의에 MCM_STORAGE_BUCKET 이 없다($taskDef)" }
Log "앱 데이터 버킷: $bucket ($taskDef)"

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

# 3) 이동 스크립트
$exitCode = 1
try {
  $env:PGHOST = "127.0.0.1"; $env:PGPORT = [string]$LocalPort; $env:PGDATABASE = $dbName
  $env:PGUSER = [string]$secret.username; $env:PGPASSWORD = [string]$secret.password
  $env:PGSSLMODE = "require"; $env:PGCLIENTENCODING = "UTF8"
  $env:MCM_STORAGE_BUCKET = [string]$bucket; $env:AWS_REGION = $Region
  $nodeArgs = @((Join-Path $repoRoot "infra\aws\ops\tenant\transfer-user-tenant.mjs"), "--user", $User, "--from", $FromTenantId, "--to", $ToTenantId)
  if ($KeepCatalog) { $nodeArgs += "--keep-catalog" }
  if ($Operator) { $nodeArgs += @("--operator", $Operator) }
  if ($Apply) { $nodeArgs += "--apply" }
  Log ("실행: node transfer-user-tenant.mjs --user $User --from $FromTenantId --to $ToTenantId" + $(if ($KeepCatalog) { " --keep-catalog" } else { "" }) + $(if ($Apply) { " --apply" } else { " (미리보기)" }))
  & node @nodeArgs
  $exitCode = $LASTEXITCODE
} finally {
  $env:PGPASSWORD = $null
  if ($openedTunnel -and -not $KeepTunnel) {
    & powershell -ExecutionPolicy Bypass -File (Join-Path $repoRoot "scripts\db-tunnel.ps1") -Stop -LocalPort $LocalPort | Out-Null
  }
}
if ($exitCode -ne 0) { Fail "transfer-user-tenant.mjs 종료 코드 $exitCode" }
