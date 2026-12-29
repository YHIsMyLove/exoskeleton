# 生成 Windows x64 免安装离线包（单进程 gateway，一个端口 4097）。
# 用法（pwsh）：pwsh -File tools\pack-offline.ps1 [-SkipBuild] [-OutRoot dist-offline]
#              [-NodeExe <node.exe>] [-OpenCodeBinDir <opencode bin 目录>]
# -SkipBuild 只跳过编译；打包前的 pnpm -r test 与 check:capabilities 永远会跑。
param(
  [switch]$SkipBuild,
  [string]$OutRoot = "dist-offline",
  # 空 = 自动探测 PATH 里的 node.exe；找不到就失败并提示用 -NodeExe 指定。
  [string]$NodeExe = "",
  # 空 = 使用仓库内 runtime\opencode\bin；必须包含 opencode.exe 且版本为 1.19.x。
  [string]$OpenCodeBinDir = ""
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

# 离线包必须内置的 workspace 包：与 gateway / map-chat-server 运行时的 dist import 保持一致。
# 漏掉 voice-core / voice-qwen 会导致离线启动 ERR_MODULE_NOT_FOUND（/voice 与旧 /api/voice/* 都依赖它们）；
# tianditu-mcp 是可选聚合 MCP（EXO_MCP_AGGREGATE_CONFIG 指向 mcp-aggregate.example.json 时用到）。
$WorkspacePackages = @(
  "capability-core",
  "capability-mcp",
  "capability-spec",
  "agent-server",
  "voice-core",
  "voice-qwen",
  "voice-runtime",
  "tianditu-mcp"
)

# ---- 前置：node / opencode / pnpm 都显式解析，找不到就给出可操作的提示 ----
if (-not $NodeExe) {
  $nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $nodeCmd) {
    throw "找不到 node.exe：把 Node 加入 PATH，或用 -NodeExe 指定绝对路径（例如 C:\Program Files\nodejs\node.exe）。"
  }
  $NodeExe = $nodeCmd.Source
}
if (-not (Test-Path $NodeExe)) {
  throw "Node 可执行文件不存在：$NodeExe。用 -NodeExe 指定正确的 node.exe。"
}
if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
  throw "找不到 pnpm：先安装 pnpm（corepack enable）并确认在 PATH 里。"
}
if (-not $OpenCodeBinDir) {
  $OpenCodeBinDir = Join-Path $Root "runtime\opencode\bin"
}
if (-not (Test-Path $OpenCodeBinDir)) {
  throw "找不到 opencode bin 目录：$OpenCodeBinDir。先执行 npm i opencode-ai@1.19.3 --prefix <目录>，再用 -OpenCodeBinDir 指向 <目录>\node_modules\opencode-ai\bin。"
}
$OpenCodeExe = Join-Path $OpenCodeBinDir "opencode.exe"
if (-not (Test-Path $OpenCodeExe)) {
  throw "opencode bin 目录里没有 opencode.exe：$OpenCodeBinDir。用 -OpenCodeBinDir 指向 opencode-ai@1.19.x 的 bin 目录。"
}
$versionText = (& $OpenCodeExe --version 2>&1 | Out-String).Trim()
if ($LASTEXITCODE -ne 0) {
  throw "opencode --version 失败（exit $LASTEXITCODE）：$versionText"
}
$versionMatch = [regex]::Match($versionText, '\d+\.\d+\.\d+')
$OpenCodeVersion = if ($versionMatch.Success) { $versionMatch.Value } else { "" }
if ($OpenCodeVersion -notmatch '^1\.19\.\d+$') {
  throw "opencode 版本是 '$versionText'，不在 1.19.x。当前 @opencode-ai/sdk 1.3.2 只兼容 1.19.x：装 opencode-ai@1.19.3 后用 -OpenCodeBinDir 指向其 bin 目录。"
}
Write-Host "前置检查通过：node=$NodeExe，opencode=$OpenCodeVersion（$OpenCodeExe）"

Write-Host "[0/8] 回归与能力校验（不可跳过）"
pnpm -r test
if ($LASTEXITCODE -ne 0) { throw "pnpm -r test 失败，拒绝打包" }
pnpm check:capabilities
if ($LASTEXITCODE -ne 0) { throw "pnpm check:capabilities 失败，拒绝打包" }

$stamp = Get-Date -Format "yyyyMMdd"
$Name = "exoskeleton-demo-$stamp"
$Out = Join-Path (Join-Path $Root $OutRoot) $Name
if (Test-Path $Out) { Remove-Item $Out -Recurse -Force }
New-Item -ItemType Directory -Force $Out | Out-Null

Write-Host "[1/8] 构建（前端静态 + 后端 dist）"
if (-not $SkipBuild) {
  pnpm -r build
  if ($LASTEXITCODE -ne 0) { throw "全仓构建失败" }
}

Write-Host "[2/8] 复制代码与页面（单端口 gateway 布局）"
Copy-Item exo.config.json, .env.example, start.bat, README.md, LICENSE $Out -Recurse -Force
Copy-Item docs\deployment.md (Join-Path $Out "部署说明.md") -Force
Copy-Item tools\mcp-aggregate.example.json "$Out\mcp-aggregate.example.json" -Force
New-Item -ItemType Directory -Force "$Out\tools" | Out-Null
Copy-Item tools\start.mjs "$Out\tools\" -Force
New-Item -ItemType Directory -Force `
  "$Out\apps\gateway", "$Out\apps\map-chat-server", "$Out\apps\demo", "$Out\packages" | Out-Null
Copy-Item apps\gateway\dist "$Out\apps\gateway\dist" -Recurse -Force
Copy-Item apps\gateway\package.json "$Out\apps\gateway\"
Copy-Item apps\map-chat-server\dist "$Out\apps\map-chat-server\dist" -Recurse -Force
Copy-Item apps\map-chat-server\package.json "$Out\apps\map-chat-server\"
# 外置系统提示词在 dist 之外，opencode 模块加载时即读取；漏拷会导致离线启动直接 ENOENT
Copy-Item apps\map-chat-server\system-prompt.md "$Out\apps\map-chat-server\"
Copy-Item apps\demo\capabilities "$Out\apps\demo\capabilities" -Recurse -Force
Copy-Item apps\demo\dist "$Out\apps\demo\dist" -Recurse -Force
foreach ($p in $WorkspacePackages) {
  New-Item -ItemType Directory -Force "$Out\packages\$p" | Out-Null
  Copy-Item "packages\$p\package.json" "$Out\packages\$p\"
  Copy-Item "packages\$p\dist" "$Out\packages\$p\dist" -Recurse -Force
  # 可选能力声明（如 tianditu-mcp）：聚合 MCP 用它生成中文目录与风险元数据
  if (Test-Path "packages\$p\capabilities.json") {
    Copy-Item "packages\$p\capabilities.json" "$Out\packages\$p\"
  }
}

Write-Host "[3/8] 安装运行时依赖（hoisted，仅 dependencies）"
# 依赖清单 = gateway + 后端 + capability 包 + agent-server 的第三方依赖合并。
# 只取 gateway 的 dependencies 会漏掉 map-chat-server 的 @opencode-ai/sdk 等。
$deps = [ordered]@{}
foreach ($pkgDir in @(
    "apps\gateway",
    "apps\map-chat-server",
    "packages\capability-mcp",
    "packages\capability-core",
    "packages\capability-spec",
    "packages\agent-server",
    "packages\voice-core",
    "packages\voice-qwen",
    "packages\voice-runtime",
    "packages\tianditu-mcp"
  )) {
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
foreach ($p in $WorkspacePackages) {
  Copy-Item "$Out\packages\$p" "$Out\node_modules\@exoskeleton\$p" -Recurse -Force
}
# gateway 的 dist 用包名导入 map-chat-server 的 ./app 与 ./opencode 子路径
Copy-Item "$Out\apps\map-chat-server" "$Out\node_modules\@exoskeleton\map-chat-server" -Recurse -Force

Write-Host "[4/8] 依赖自检"
$missing = @()
foreach ($depName in $deps.Keys) {
  if (-not (Test-Path "$Out\node_modules\$depName")) { $missing += $depName }
}
foreach ($p in $WorkspacePackages) {
  if (-not (Test-Path "$Out\node_modules\@exoskeleton\$p\dist")) { $missing += "@exoskeleton/$p" }
}
if (-not (Test-Path "$Out\node_modules\@exoskeleton\map-chat-server\dist")) { $missing += "@exoskeleton/map-chat-server" }
if ($missing.Count -gt 0) { throw "离线包缺依赖：$($missing -join ', ')" }
foreach ($required in @(
    "apps\gateway\dist\index.js",
    "apps\map-chat-server\dist\index.js",
    "apps\map-chat-server\system-prompt.md",
    "apps\demo\dist\index.html",
    "apps\demo\dist\cesium\Widgets\widgets.css",
    "packages\capability-core\dist\cli.js",
    "node_modules\@exoskeleton\map-chat-server\dist\app.js",
    "node_modules\@exoskeleton\tianditu-mcp\dist\index.js",
    "node_modules\@exoskeleton\tianditu-mcp\capabilities.json",
    "node_modules\@modelcontextprotocol\sdk\package.json",
    "mcp-aggregate.example.json"
  )) {
  if (-not (Test-Path (Join-Path $Out $required))) { throw "离线包缺构建产物：$required" }
}

Write-Host "[5/8] 生成能力 wiki（registry.files -> .cap-wiki，与网关启动口径一致）"
$wikiScript = @'
import fs from "node:fs";
import path from "node:path";
const root = process.argv[1];
const cfg = JSON.parse(fs.readFileSync(path.join(root, "exo.config.json"), "utf8"));
const fileUrl = (p) => "file://" + p.replace(/\\/g, "/");
const spec = await import(fileUrl(path.join(root, "node_modules/@exoskeleton/capability-spec/dist/index.js")));
const core = await import(fileUrl(path.join(root, "node_modules/@exoskeleton/capability-core/dist/index.js")));
const files = cfg.registry?.files ?? [];
if (files.length === 0) throw new Error("exo.config.json 的 registry.files 为空");
const descriptors = files.map((f) => {
  const loaded = spec.loadDescriptor(path.join(root, f), {
    sourceId: path.basename(path.dirname(f)),
    sourceType: "frontend",
    origin: f,
  });
  if (!loaded.ok) throw new Error(f + ": " + loaded.errors.join("; "));
  return loaded.descriptor;
});
const merged = core.mergeDescriptors(descriptors);
if (!merged.ok) throw new Error(merged.errors.join("; "));
const out = path.join(root, cfg.capabilities?.wikiDir || "apps/map-chat-server/.cap-wiki");
const result = await core.generateFromRegistry(merged.registry, out);
console.log("生成 " + result.domainCount + " 个域 / " + result.capabilityCount + " 个能力 → " + out);
'@
& $NodeExe --input-type=module -e $wikiScript $Out
if ($LASTEXITCODE -ne 0) { throw "能力 wiki 生成失败" }

Write-Host "[6/8] 内置 Node 与 opencode $OpenCodeVersion"
New-Item -ItemType Directory -Force "$Out\runtime\opencode\bin" | Out-Null
Copy-Item $NodeExe "$Out\runtime\node.exe" -Force
Copy-Item "$OpenCodeBinDir\*" "$Out\runtime\opencode\bin\" -Recurse -Force
# 复制后再验一次：保证打进包里的就是 1.19.x，而不是打包机 PATH 上的 v2。
$packedVersion = (& "$Out\runtime\opencode\bin\opencode.exe" --version 2>&1 | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $packedVersion -notmatch '^1\.19\.\d+') {
  throw "包内 opencode 版本异常：'$packedVersion'（要求 1.19.x）"
}
Write-Host "       包内 opencode = $packedVersion"

Write-Host "[7/8] 改写包内配置（指向 runtime）"
$cfg = Get-Content "$Out\exo.config.json" -Raw | ConvertFrom-Json
$cfg.opencode.binDir = "runtime/opencode/bin"
$cfg.opencode.dataDir = ""
$cfg.opencode.configDir = ""
# 离线包内静态页统一放在 web/demo
$cfg.gateway.webMapDir = "web/demo"
$cfg.gateway.webChatDir = "web/demo"
$cfg | ConvertTo-Json -Depth 8 | Set-Content "$Out\exo.config.json" -Encoding utf8
New-Item -ItemType Directory -Force "$Out\web" | Out-Null
Copy-Item "$Out\apps\demo\dist" "$Out\web\demo" -Recurse -Force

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

$hash = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  $(Split-Path -Leaf $zip)" | Set-Content "$zip.sha256" -Encoding ascii

$size = [math]::Round((Get-ChildItem $Out -Recurse -File | Measure-Object Length -Sum).Sum / 1MB, 1)
Write-Host ""
Write-Host "完成：$Out（$size MB，zip 条目 $entries）"
Write-Host "压缩包：$zip（$([math]::Round((Get-Item $zip).Length / 1MB, 1)) MB）"
Write-Host "SHA256：$hash"
Write-Host "校验值：$zip.sha256"
Write-Host "目标机解压后双击 start.bat 即可（opencode 1.19.x 已内置）。"
