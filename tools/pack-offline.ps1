# 生成 Windows x64 免安装离线包。
# 用法（pwsh）：pwsh -File tools\pack-offline.ps1 [-SkipBuild] [-OutRoot dist-offline]
param(
  [switch]$SkipBuild,
  [string]$OutRoot = "dist-offline",
  [string]$OpenCodeSrc = "$env:TEMP\oc1193\node_modules\opencode-ai\bin",
  [string]$NodeExe = (Join-Path $env:ProgramFiles "nodejs\node.exe")
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$stamp = Get-Date -Format "yyyyMMdd"
$Name = "exoskeleton-openlayers-$stamp"
$Out = Join-Path (Join-Path $Root $OutRoot) $Name
if (Test-Path $Out) { Remove-Item $Out -Recurse -Force }
New-Item -ItemType Directory -Force $Out | Out-Null

Write-Host "[1/8] 构建（前端静态 + 后端 dist）"
if (-not $SkipBuild) {
  pnpm --filter @exoskeleton/capability-core --filter @exoskeleton/capability-mcp build
  if ($LASTEXITCODE -ne 0) { throw "capability 构建失败" }
  pnpm --filter @exoskeleton/map-chat-server build
  if ($LASTEXITCODE -ne 0) { throw "后端构建失败" }
  pnpm --filter @exoskeleton/map --filter @exoskeleton/map-chat build
  if ($LASTEXITCODE -ne 0) { throw "前端构建失败" }
}

Write-Host "[2/8] 复制代码与页面"
Copy-Item exo.config.json, .env.example, tools, start.bat $Out -Recurse -Force
Copy-Item "$Root\交付说明.md" $Out -Force
New-Item -ItemType Directory -Force "$Out\apps\map-chat-server", "$Out\apps\map", "$Out\web\map", "$Out\web\chat", "$Out\packages" | Out-Null
Copy-Item apps\map-chat-server\dist "$Out\apps\map-chat-server\dist" -Recurse -Force
Copy-Item apps\map-chat-server\package.json "$Out\apps\map-chat-server\"
Copy-Item apps\map\capabilities.json "$Out\apps\map\"
Copy-Item apps\map\dist\* "$Out\web\map\" -Recurse -Force
Copy-Item apps\map-chat\dist\* "$Out\web\chat\" -Recurse -Force
foreach ($p in @("capability-core", "capability-mcp", "capability-spec", "agent-server")) {
  New-Item -ItemType Directory -Force "$Out\packages\$p" | Out-Null
  Copy-Item "packages\$p\package.json" "$Out\packages\$p\"
  Copy-Item "packages\$p\dist" "$Out\packages\$p\dist" -Recurse -Force
}

Write-Host "[3/8] 安装运行时依赖（hoisted，仅 dependencies）"
# 依赖清单 = 后端 + 三个 capability 包的第三方依赖合并。
# 只取 map-chat-server 的 dependencies 会漏掉 capability-mcp 的 ws 等传递依赖。
$deps = [ordered]@{}
foreach ($pkgDir in @("apps\map-chat-server", "packages\capability-mcp", "packages\capability-core", "packages\capability-spec")) {
  $pkg = Get-Content "$pkgDir\package.json" -Raw | ConvertFrom-Json
  if (-not $pkg.dependencies) { continue }
  foreach ($prop in $pkg.dependencies.PSObject.Properties) {
    if ($prop.Name -like "@exoskeleton/*") { continue }
    $deps[$prop.Name] = $prop.Value
  }
}
$pkgForInstall = [ordered]@{ name = "exoskeleton-offline"; version = "0.0.0"; private = $true; type = "module"; dependencies = $deps }
$pkgForInstall | ConvertTo-Json -Depth 6 | Set-Content "$Out\package.json" -Encoding utf8
# 让 pnpm 把包目录当 workspace 根，绝不能向上找到源码仓库（否则会改动开发树的 node_modules）
@('packages:', '  - "."') | Set-Content "$Out\pnpm-workspace.yaml" -Encoding utf8
$env:CI = "true"
Push-Location $Out
if (Test-Path node_modules) { Remove-Item node_modules -Recurse -Force }
pnpm install --prod --node-linker=hoisted --ignore-scripts
if ($LASTEXITCODE -ne 0) { throw "依赖安装失败" }
Pop-Location
New-Item -ItemType Directory -Force "$Out\node_modules\@exoskeleton" | Out-Null
foreach ($p in @("capability-core", "capability-mcp", "capability-spec", "agent-server")) {
  Copy-Item "$Out\packages\$p" "$Out\node_modules\@exoskeleton\$p" -Recurse -Force
}

Write-Host "[4/8] 依赖自检"
$missing = @()
foreach ($depName in $deps.Keys) {
  if (-not (Test-Path "$Out\node_modules\$depName")) { $missing += $depName }
}
if ($missing.Count -gt 0) { throw "离线包缺依赖：$($missing -join ', ')" }

Write-Host "[5/8] 生成能力 wiki（capabilities.json -> .cap-wiki）"
node "$Out\packages\capability-core\dist\cli.js" --spec "$Out\apps\map\capabilities.json" --out "$Out\apps\map-chat-server\.cap-wiki"
if ($LASTEXITCODE -ne 0) { throw "能力 wiki 生成失败" }

Write-Host "[6/8] 内置 Node 与 opencode v1.19.3"
New-Item -ItemType Directory -Force "$Out\runtime\opencode\bin" | Out-Null
Copy-Item $NodeExe "$Out\runtime\node.exe" -Force
if (-not (Test-Path $OpenCodeSrc)) {
  throw "找不到 opencode v1.19.3：$OpenCodeSrc。先在打包机执行 npm i opencode-ai@1.19.3 到临时目录，或用 -OpenCodeSrc 指定。"
}
Copy-Item "$OpenCodeSrc\*" "$Out\runtime\opencode\bin\" -Recurse -Force

Write-Host "[7/8] 改写包内配置（指向 runtime）"
$cfg = Get-Content "$Out\exo.config.json" -Raw | ConvertFrom-Json
$cfg.opencode.binDir = "runtime/opencode/bin"
$cfg.opencode.dataDir = ""
$cfg.opencode.configDir = ""
$cfg | ConvertTo-Json -Depth 8 | Set-Content "$Out\exo.config.json" -Encoding utf8

Write-Host "[8/8] 打 zip"
$zip = Join-Path (Join-Path $Root $OutRoot) "$Name.zip"
if (Test-Path $zip) { Remove-Item $zip -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory(
  $Out,
  $zip,
  [System.IO.Compression.CompressionLevel]::Optimal,
  $true
)
$entries = ([System.IO.Compression.ZipFile]::OpenRead($zip)).Entries.Count
if ($entries -lt 100) { throw "zip 条目数异常：$entries" }

$size = [math]::Round((Get-ChildItem $Out -Recurse -File | Measure-Object Length -Sum).Sum / 1MB, 1)
Write-Host ""
Write-Host "完成：$Out（$size MB，zip 条目 $entries）"
Write-Host "压缩包：$zip（$([math]::Round((Get-Item $zip).Length / 1MB, 1)) MB）"
Write-Host "目标机解压后双击 start.bat 即可。"
