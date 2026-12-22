# 작업 스케줄러와 방화벽을 설정한다. 관리자 권한이 필요해 권한을 묻는 창을 띄운다. service.mjs 가 부른다.
param(
  [Parameter(Mandatory)][ValidateSet('register', 'start', 'stop', 'unregister')][string]$Action,
  [Parameter(Mandatory)][string]$Dir,
  [Parameter(Mandatory)][string]$Node,
  [Parameter(Mandatory)][int]$Port,
  [string]$User
)
$ErrorActionPreference = 'Stop'
$Name = 'revix-server'
$ErrorFile = Join-Path $Dir 'service-error.txt'
$Me = [Security.Principal.WindowsIdentity]::GetCurrent()
# 관리자 계정이 따로 있는 PC에서도 서버는 설치한 사람의 계정으로 돌린다.
if (-not $User) { $User = $Me.Name }

if (-not ([Security.Principal.WindowsPrincipal]$Me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Remove-Item -LiteralPath $ErrorFile -Force -ErrorAction SilentlyContinue
  $Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" -Action {1} -Dir "{2}" -Node "{3}" -Port {4} -User "{5}"' -f $PSCommandPath, $Action, $Dir, $Node, $Port, $User
  try { $Process = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList $Arguments } catch { exit 1 }
  if (Test-Path -LiteralPath $ErrorFile) { Get-Content -LiteralPath $ErrorFile -Encoding UTF8 | Write-Host }
  exit $Process.ExitCode
}

try {
  switch ($Action) {
    'register' {
      $Run = New-ScheduledTaskAction -Execute $Node -Argument ('--disable-warning=ExperimentalWarning "{0}" run' -f (Join-Path $Dir 'server\service.mjs')) -WorkingDirectory $Dir
      $Options = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
      try {
        # 로그인하지 않아도 PC가 켜지면 실행한다. 비밀번호는 저장하지 않는다.
        $Principal = New-ScheduledTaskPrincipal -UserId $User -LogonType S4U -RunLevel Limited
        Register-ScheduledTask -TaskName $Name -Action $Run -Trigger (New-ScheduledTaskTrigger -AtStartup) -Principal $Principal -Settings $Options -Force | Out-Null
      } catch {
        # 회사 계정 정책이 막으면 로그인할 때 실행하는 방식으로 바꾼다.
        $Principal = New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Limited
        Register-ScheduledTask -TaskName $Name -Action $Run -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $User) -Principal $Principal -Settings $Options -Force | Out-Null
        $Notice = '이 계정은 로그인한 뒤에만 자동 실행할 수 있습니다. 로그인 시 서버 창이 열리며, 해당 창을 닫으면 서버가 종료됩니다.'
        Set-Content -LiteralPath $ErrorFile -Encoding UTF8 -Value $Notice
        Write-Host $Notice
      }
      Get-NetFirewallRule -Group $Name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
      New-NetFirewallRule -Group $Name -DisplayName 'revix (사내망)' -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow -Profile Domain, Private | Out-Null
      # 회사 네트워크가 '공용'으로 잡힌 PC가 많다. 이때는 같은 네트워크에서 온 접속만 받는다.
      New-NetFirewallRule -Group $Name -DisplayName 'revix (같은 네트워크)' -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow -Profile Public -RemoteAddress LocalSubnet | Out-Null
      Start-ScheduledTask -TaskName $Name
    }
    'start' { Start-ScheduledTask -TaskName $Name }
    'stop' { Stop-ScheduledTask -TaskName $Name }
    'unregister' {
      Stop-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
      Unregister-ScheduledTask -TaskName $Name -Confirm:$false
      Get-NetFirewallRule -Group $Name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    }
  }
  exit 0
} catch {
  Set-Content -LiteralPath $ErrorFile -Encoding UTF8 -Value $_.Exception.Message
  Write-Host $_.Exception.Message
  exit 1
}
