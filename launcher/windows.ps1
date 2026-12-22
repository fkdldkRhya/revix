# Windows에서 서버를 설치하고 켜고 끈다. 알맞은 Node.js가 없으면 공식 배포처에서 받아 이 서버만 쓰게 둔다.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$Dist = 'https://nodejs.org/dist/latest-v24.x'
$Runtime = Join-Path $env:USERPROFILE 'revix-server\runtime'

function Test-Node($Path) {
  if (-not $Path -or -not (Test-Path -LiteralPath $Path)) { return $false }
  try { return [version](& $Path -p process.versions.node) -ge [version]'22.13.0' } catch { return $false }
}

$Command = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$Node = if ($Command) { $Command.Source } else { $null }
if (-not (Test-Node $Node)) { $Node = Join-Path $Runtime 'node.exe' }
if (-not (Test-Node $Node)) {
  Write-Host 'Node.js 22.13 이상이 없어 공식 배포처에서 내려받습니다. 몇 분 정도 걸릴 수 있습니다.'
  $Cpu = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'win-arm64' } else { 'win-x64' }
  New-Item -ItemType Directory -Force -Path $Runtime | Out-Null
  $Part = Join-Path $Runtime 'node.part'
  $Sums = Join-Path $Runtime 'sums.txt'
  try {
    Invoke-WebRequest -UseBasicParsing "$Dist/SHASUMS256.txt" -OutFile $Sums
    Invoke-WebRequest -UseBasicParsing "$Dist/$Cpu/node.exe" -OutFile $Part
  } catch {
    Write-Host 'Node.js를 내려받지 못했습니다. https://nodejs.org 에서 LTS 버전을 직접 설치한 뒤 다시 실행하세요.' -ForegroundColor Red
    exit 1
  }
  $Line = Get-Content $Sums | Where-Object { $_.EndsWith(" $Cpu/node.exe") } | Select-Object -First 1
  if (-not $Line -or (Get-FileHash -Algorithm SHA256 -LiteralPath $Part).Hash -ne $Line.Split(' ')[0]) {
    Remove-Item -LiteralPath $Part, $Sums -Force
    Write-Host '내려받은 파일의 무결성 확인에 실패했습니다. 설치를 중단합니다.' -ForegroundColor Red
    exit 1
  }
  Move-Item -LiteralPath $Part -Destination $Node -Force
  Remove-Item -LiteralPath $Sums -Force
}
$Service = Join-Path (Split-Path -Parent $PSScriptRoot) 'server\service.mjs'
& $Node '--disable-warning=ExperimentalWarning' $Service @args
exit $LASTEXITCODE
