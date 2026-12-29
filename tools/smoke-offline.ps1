# 离线包冒烟：发布前验证 zip 能在干净目录解压、启动并对外服务。
# 用法（pwsh 7）：pwsh -File tools\smoke-offline.ps1 [-Zip dist-offline\exoskeleton-demo-xxxx.zip] [-TimeoutSec 90] [-KeepTemp]
# 校验项：
#   1) zip 存在且与同名 .sha256 一致
#   2) 解压后关键文件齐全（gateway / map-chat-server / demo 静态页 / voice / tianditu-mcp / 系统提示词）
#   3) 内置 runtime\node.exe 启动 gateway：/ 返回页面、/api/voice/health 可读、/voice 提示 upgrade
#   4) 等待 /api/health ready=true，且 GET /agui/threads 不再 403（本地线程列表放开）
#   5) 天地图 MCP（stdio）握手 + tools/list 能返回工具（验证打包的 @modelcontextprotocol/sdk 依赖完整）
param(
  [string]$Zip = "",
  [int]$TimeoutSec = 90,
  [switch]$KeepTemp
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot

function Fail([string]$Message) {
  throw "[smoke] $Message"
}

if (-not $Zip) {
  $candidate = Get-ChildItem (Join-Path $Root "dist-offline\exoskeleton-demo-*.zip") -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
  if (-not $candidate) { Fail "找不到离线 zip：请用 -Zip 指定，或先运行 tools\pack-offline.ps1" }
  $Zip = $candidate.FullName
}
if (-not (Test-Path $Zip)) { Fail "zip 不存在：$Zip" }
$Zip = (Resolve-Path $Zip).Path

# 1) 校验和
$shaFile = "$Zip.sha256"
if (Test-Path $shaFile) {
  $expected = ((Get-Content $shaFile -Raw).Trim() -split "\s+")[0].ToLowerInvariant()
  $actual = (Get-FileHash $Zip -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($expected -ne $actual) { Fail "SHA256 不一致：期望 $expected，实际 $actual" }
  Write-Host "[smoke] SHA256 校验通过"
} else {
  Write-Host "[smoke] 未找到 $shaFile，跳过校验和比对"
}

# 2) 解压到临时目录
$temp = Join-Path ([System.IO.Path]::GetTempPath()) ("exo-smoke-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force $temp | Out-Null
$gateway = $null
$exitCode = 0

try {
  Expand-Archive -Path $Zip -DestinationPath $temp -Force
  $roots = @(Get-ChildItem $temp -Directory)
  if ($roots.Count -ne 1) { Fail "解压后应只有一个顶层目录，实际 $($roots.Count) 个" }
  $pkgRoot = $roots[0].FullName
  Write-Host "[smoke] 解压目录：$pkgRoot"

  foreach ($required in @(
      "exo.config.json",
      "start.bat",
      "tools\start.mjs",
      "mcp-aggregate.example.json",
      "runtime\node.exe",
      "runtime\opencode\bin\opencode.exe",
      "apps\gateway\dist\index.js",
      "apps\map-chat-server\dist\index.js",
      "apps\map-chat-server\system-prompt.md",
      "apps\map-chat-server\.cap-wiki\index.md",
      "web\demo\index.html",
      "web\demo\cesium\Widgets\widgets.css",
      "node_modules\@exoskeleton\map-chat-server\dist\app.js",
      "node_modules\@exoskeleton\voice-core\dist\index.js",
      "node_modules\@exoskeleton\voice-qwen\dist\index.js",
      "node_modules\@exoskeleton\tianditu-mcp\dist\index.js",
      "node_modules\@exoskeleton\tianditu-mcp\capabilities.json",
      "node_modules\@modelcontextprotocol\sdk\package.json"
    )) {
    if (-not (Test-Path (Join-Path $pkgRoot $required))) { Fail "离线包缺少关键文件：$required" }
  }
  $nodeExe = Join-Path $pkgRoot "runtime\node.exe"
  Write-Host "[smoke] 关键文件齐全"

  # 3) 启动 gateway（随机空闲端口）
  $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
  $listener.Start()
  $port = ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
  $listener.Stop()
  $base = "http://127.0.0.1:$port"

  $outLog = Join-Path $temp "gateway.out.log"
  $errLog = Join-Path $temp "gateway.err.log"
  $saved = @{
    EXO_PORT = $env:EXO_PORT; EXO_HOST = $env:EXO_HOST
    EXO_CONFIG_FILE = $env:EXO_CONFIG_FILE; EXO_START_TIMEOUT_MS = $env:EXO_START_TIMEOUT_MS
  }
  $env:EXO_PORT = "$port"
  $env:EXO_HOST = "127.0.0.1"
  $env:EXO_CONFIG_FILE = Join-Path $pkgRoot "exo.config.json"
  $env:EXO_START_TIMEOUT_MS = "$($TimeoutSec * 1000)"
  try {
    $gateway = Start-Process -FilePath $nodeExe -ArgumentList @("apps/gateway/dist/index.js") `
      -WorkingDirectory $pkgRoot -PassThru -RedirectStandardOutput $outLog -RedirectStandardError $errLog `
      -WindowStyle Hidden
  } finally {
    foreach ($key in $saved.Keys) {
      if ($null -eq $saved[$key]) { Remove-Item "Env:$key" -ErrorAction SilentlyContinue } else { Set-Item "Env:$key" $saved[$key] }
    }
  }
  Write-Host "[smoke] gateway 已启动（pid=$($gateway.Id)，port=$port）"

  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  $ready = $false
  $demoOk = $false
  $lastHealth = "无响应"
  while ((Get-Date) -lt $deadline) {
    if ($gateway.HasExited) { Fail "gateway 提前退出（exit $($gateway.ExitCode)）" }
    try {
      if (-not $demoOk) {
        $demo = Invoke-WebRequest -Uri "$base/" -SkipHttpErrorCheck -TimeoutSec 5
        if ($demo.StatusCode -eq 200 -and $demo.Content -match "<html") { $demoOk = $true }
      }
      $health = Invoke-WebRequest -Uri "$base/api/health" -SkipHttpErrorCheck -TimeoutSec 5
      $lastHealth = "HTTP $($health.StatusCode) $($health.Content)"
      if ($health.StatusCode -eq 200) {
        $json = $health.Content | ConvertFrom-Json
        if ($json.ready -eq $true) { $ready = $true; break }
      }
    } catch {
      $lastHealth = $_.Exception.Message
    }
    Start-Sleep -Milliseconds 700
  }
  if (-not $ready) { Fail "等待 /api/health 就绪超时（${TimeoutSec}s，最后状态：$lastHealth）" }
  if (-not $demoOk) { Fail "静态首页 / 未返回 HTML" }
  Write-Host "[smoke] 静态首页 OK，/api/health ready=true"

  # 4) 独立语音 HTTP 路由与 /voice WS 入口
  $voice = Invoke-WebRequest -Uri "$base/api/voice/health" -SkipHttpErrorCheck -TimeoutSec 5
  if ($voice.StatusCode -ne 200) { Fail "/api/voice/health 返回 HTTP $($voice.StatusCode)" }
  $null = $voice.Content | ConvertFrom-Json
  $wsPlain = Invoke-WebRequest -Uri "$base/voice" -SkipHttpErrorCheck -TimeoutSec 5
  if ($wsPlain.StatusCode -ne 426) { Fail "/voice 普通 HTTP 应返回 426，实际 $($wsPlain.StatusCode)" }
  Write-Host "[smoke] /api/voice/health OK，/voice upgrade 入口 OK"

  # 5) CopilotKit 线程列表（threads.access=open 后不应再 403）
  $threads = Invoke-WebRequest -Uri "$base/agui/threads" -SkipHttpErrorCheck -TimeoutSec 5
  if ($threads.StatusCode -ne 200) {
    Fail "GET /agui/threads 返回 HTTP $($threads.StatusCode)：$($threads.Content)"
  }
  $threadsJson = $threads.Content | ConvertFrom-Json
  if ($null -eq $threadsJson.threads) { Fail "GET /agui/threads 响应缺少 threads 字段：$($threads.Content)" }
  Write-Host "[smoke] GET /agui/threads OK（HTTP 200）"

  # 6) 天地图 MCP（stdio）握手与工具列表
  $tdtScript = @'
import { spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";

const entry = path.resolve("node_modules/@exoskeleton/tianditu-mcp/dist/index.js");
const child = spawn(process.execPath, [entry], {
  stdio: ["pipe", "pipe", "pipe"],
  env: { ...process.env, TIANDITU_API_KEY: "smoke-test-key" },
});
let stderr = "";
child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
let done = false;
const fail = (message) => {
  if (done) return;
  done = true;
  process.stderr.write(message + (stderr ? "\n" + stderr : "") + "\n");
  child.kill();
  process.exit(1);
};
const timer = setTimeout(() => fail("tianditu-mcp 握手超时"), 15000);
const send = (message) => child.stdin.write(JSON.stringify(message) + "\n");
const rl = readline.createInterface({ input: child.stdout });
rl.on("line", (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.id === 1) {
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  } else if (message.id === 2) {
    const tools = message.result?.tools ?? [];
    if (tools.length < 1) return fail("tianditu-mcp tools/list 返回为空");
    done = true;
    clearTimeout(timer);
    console.log("tianditu-mcp tools=" + tools.length);
    child.kill();
    process.exit(0);
  }
});
child.on("error", (error) => fail("启动 tianditu-mcp 失败：" + error.message));
send({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "exo-smoke", version: "0.0.0" },
  },
});
'@
  $tdtFile = Join-Path $temp "smoke-tdt.mjs"
  Set-Content -Path $tdtFile -Value $tdtScript -Encoding utf8
  Push-Location $pkgRoot
  try {
    & $nodeExe $tdtFile
    if ($LASTEXITCODE -ne 0) { Fail "天地图 MCP 冒烟失败（exit $LASTEXITCODE）" }
  } finally {
    Pop-Location
  }
  Write-Host "[smoke] 天地图 MCP stdio 握手 OK"
  Write-Host "[smoke] 全部检查通过"
} catch {
  $exitCode = 1
  $message = $_.Exception.Message
  Write-Host "[smoke] 失败：$message"
} finally {
  if ($gateway -and -not $gateway.HasExited) {
    if ($IsWindows -or $env:OS -eq "Windows_NT") {
      & taskkill /PID $gateway.Id /T /F *> $null
    } else {
      Stop-Process -Id $gateway.Id -Force -ErrorAction SilentlyContinue
    }
  }
  if ($exitCode -ne 0 -and $temp) {
    foreach ($log in @("gateway.err.log", "gateway.out.log")) {
      $file = Join-Path $temp $log
      if (Test-Path $file) {
        Write-Host "---- $log（末尾 40 行）----"
        Get-Content $file -Tail 40 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host $_ }
      }
    }
  }
  if (-not $KeepTemp -and $temp -and (Test-Path $temp)) {
    Remove-Item $temp -Recurse -Force -ErrorAction SilentlyContinue
  } elseif ($KeepTemp) {
    Write-Host "[smoke] 保留临时目录：$temp"
  }
}
exit $exitCode
