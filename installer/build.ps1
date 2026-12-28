# DocGraph 一键打包：前端构建 → Go 编译（前端 embed 进 exe）→ 生成 app.ico → Inno Setup 出安装包
# 用法：powershell -ExecutionPolicy Bypass -File installer\build.ps1            （默认 1.1.0）
#       powershell -ExecutionPolicy Bypass -File installer\build.ps1 -Version 1.1.1
#       powershell -ExecutionPolicy Bypass -File installer\build.ps1 -Console   （调试：保留控制台窗口）
param(
    [string]$Version = '1.1.0',
    [switch]$SkipWeb,  # 前端没改动时可以跳过 npm build
    [switch]$Console   # 默认编 GUI 子系统（无黑窗、用内置 WebView2 窗口）
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot          # 仓库根目录
$dist = Join-Path $root 'dist\build'
$iscc = 'C:\Users\Administrator\AppData\Local\Programs\Inno Setup 6\ISCC.exe'

# 1. 定位 go：PATH 里没有就用 D:\Tools\go
$go = (Get-Command go -ErrorAction SilentlyContinue).Source
if (-not $go) { $go = 'D:\Tools\go\bin\go.exe' }
if (-not (Test-Path $go)) { throw "找不到 go，请修改本脚本里的 `$go 路径" }

# 2. 前端
if (-not $SkipWeb) {
    Write-Host '==> 构建前端 (web → web/dist)' -ForegroundColor Cyan
    Push-Location (Join-Path $root 'web')
    try { npm run build } finally { Pop-Location }
}

# 3. 后端：把 web/dist 通过 go:embed 打进单个 exe
#    -H windowsgui 让程序没有黑色控制台窗口，界面走内置 WebView2 窗口
$subsystem = if ($Console) { '' } else { '-H windowsgui ' }
Write-Host "==> 编译 docgraph.exe (version=$Version, subsystem=$(if ($Console) {'console'} else {'gui'}))" -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $dist | Out-Null
Push-Location $root
try {
    & $go build -trimpath -ldflags "$subsystem-s -w -X main.version=$Version" -o (Join-Path $dist 'docgraph.exe') .\cmd\docgraph
    if ($LASTEXITCODE -ne 0) { throw "go build 失败（exit=$LASTEXITCODE）" }
} finally { Pop-Location }

# 4. PNG → 多尺寸 ICO（安装程序图标、开始菜单图标）
Write-Host '==> 生成 installer\app.ico' -ForegroundColor Cyan
Add-Type -AssemblyName System.Drawing
$pngPath = Join-Path $root 'cmd\docgraph\icon.png'
$icoPath = Join-Path $PSScriptRoot 'app.ico'
$sizes = 16, 24, 32, 48, 64, 128, 256
$src = [System.Drawing.Image]::FromFile($pngPath)
$pngs = @()
foreach ($s in $sizes) {
    $bmp = New-Object System.Drawing.Bitmap($s, $s)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.DrawImage($src, 0, 0, $s, $s)
    $g.Dispose()
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $pngs += , $ms.ToArray()
    $bmp.Dispose(); $ms.Dispose()
}
$src.Dispose()
$fs = [System.IO.File]::Create($icoPath)
$bw = New-Object System.IO.BinaryWriter($fs)
$bw.Write([UInt16]0); $bw.Write([UInt16]1); $bw.Write([UInt16]$sizes.Count)   # ICONDIR
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $dim = if ($sizes[$i] -ge 256) { 0 } else { $sizes[$i] }                       # 256 记作 0
    $bw.Write([Byte]$dim); $bw.Write([Byte]$dim)                                   # 宽、高
    $bw.Write([Byte]0); $bw.Write([Byte]0)                                         # 调色板、保留
    $bw.Write([UInt16]1); $bw.Write([UInt16]32)                                    # 平面数、位深
    $bw.Write([UInt32]$pngs[$i].Length); $bw.Write([UInt32]$offset)                # 数据长度、偏移
    $offset += $pngs[$i].Length
}
foreach ($p in $pngs) { $bw.Write($p) }
$bw.Flush(); $bw.Dispose(); $fs.Dispose()

# 5. 安装包
Write-Host '==> 编译安装包 (Inno Setup)' -ForegroundColor Cyan
if (-not (Test-Path $iscc)) { throw "找不到 ISCC.exe，请先安装 Inno Setup 6 并修改脚本里的 `$iscc 路径" }
& $iscc "/DAppVersion=$Version" (Join-Path $PSScriptRoot 'docgraph.iss')
if ($LASTEXITCODE -ne 0) { throw "ISCC 编译失败（exit=$LASTEXITCODE）" }

$setup = Join-Path $root "dist\DocGraph-Setup-$Version.exe"
Get-Item $setup | ForEach-Object { Write-Host ("完成：{0}  ({1:N1} MB)" -f $_.FullName, ($_.Length / 1MB)) -ForegroundColor Green }