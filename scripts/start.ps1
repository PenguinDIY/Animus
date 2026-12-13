# Animus 本地启动（Windows / PowerShell）
# 用法：./scripts/start.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Write-Host "未找到 Node.js。请安装 Node.js 20 或更高版本：https://nodejs.org/" -ForegroundColor Red
  exit 1
}

Write-Host "Node $(& node --version)" -ForegroundColor DarkGray

if (-not (Test-Path ".env")) {
  Copy-Item ".env.example" ".env"
  Write-Host "已创建 .env，请填入 LLM_API_KEY 后重新运行。" -ForegroundColor Yellow
  exit 1
}

if (-not (Select-String -Path ".env" -Pattern '^LLM_API_KEY=.+' -Quiet)) {
  Write-Host "请先在 .env 中填写 LLM_API_KEY。" -ForegroundColor Yellow
  exit 1
}

Write-Host "Animus 正在苏醒…" -ForegroundColor DarkYellow
& node "src/server.js"
