# 确认 dsh-prompt-polish 的宿主半部真的加载了。
#
# 端口每次重启都可能变（这次就 57492 → 52148），所以默认自动探测：
# 遍历所有 DeepSeek Harness 进程的监听端口，逐个试 /prompt-polish/health。
#
# 用法：.\verify.ps1
#       .\verify.ps1 -Base http://127.0.0.1:52148    # 指定端口，跳过探测
param([string]$Base = "")

$ErrorActionPreference = "Continue"

function Find-DshBase {
  $found = @()
  $procs = Get-Process "DeepSeek Harness" -ErrorAction SilentlyContinue
  foreach ($proc in $procs) {
    $ports = Get-NetTCPConnection -State Listen -OwningProcess $proc.Id -ErrorAction SilentlyContinue |
      Select-Object -ExpandProperty LocalPort -Unique
    foreach ($port in $ports) {
      if ($found -contains "http://127.0.0.1:$port") { continue }
      try {
        $null = Invoke-RestMethod -Uri "http://127.0.0.1:$port/prompt-polish/health" -TimeoutSec 2
        $found += "http://127.0.0.1:$port"
      } catch { }
    }
  }
  return $found
}

if (-not $Base) {
  Write-Host "探测运行中的 DSH 端口 ..."
  $candidates = @(Find-DshBase)
  if ($candidates.Count -gt 0) {
    $Base = $candidates[0]
    Write-Host "找到：$Base" -ForegroundColor DarkGray
  } else {
    Write-Host ""
    Write-Host "没找到暴露 /prompt-polish/health 的 DSH 进程。" -ForegroundColor Yellow
    Write-Host ""
    Write-Host "排查顺序："
    Write-Host "  1. 宿主是否已经重启过（关窗口再开）"
    Write-Host "  2. 端口从地址栏拿，然后 .\verify.ps1 -Base http://127.0.0.1:<端口>"
    Write-Host "  3. 看 dsh-home\logs 最近一次启动有没有 prompt-polish 相关报错"
    Write-Host "  4. 若日志出现 client-modules: duplicate factory registration，"
    Write-Host "     检查 lib\client.js 里 bundle id 是否等于 package.json 的 name"
    exit 1
  }
}

try {
  $h = Invoke-RestMethod -Uri "$Base/prompt-polish/health" -TimeoutSec 5
  Write-Host ""
  Write-Host "OK  宿主半部已加载" -ForegroundColor Green
  Write-Host "    插件      : $($h.plugin)"
  Write-Host "    默认模型  : $($h.provider) / $($h.model)"
  Write-Host "    草稿上限  : $($h.maxDraftChars) 字符"
  Write-Host ""
  Write-Host "再确认界面：输入框左下工具行「计划」右边应有「✦ 优化」按钮。" -ForegroundColor Cyan
} catch {
  Write-Host ""
  Write-Host "端点没响应：$($_.Exception.Message)" -ForegroundColor Yellow
  exit 1
}
