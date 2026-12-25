<#
.SYNOPSIS
  src/ の内容を、Chrome に読み込ませるフォルダ（デプロイ先）に反映する。
.DESCRIPTION
  src/ からなくなったファイルはデプロイ先からも削除する。
  デプロイ先が空でも Porphyrio の拡張機能でもないときは、何も変えずに中止する。
  反映後の chrome://extensions での再読み込みは人が行う。
.PARAMETER Destination
  デプロイ先のフォルダ。なければ作成する。
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\deploy.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\deploy.ps1 -Destination C:\path\to\folder
#>
[CmdletBinding()]
param(
    [ValidateNotNullOrEmpty()]
    [string]$Destination = 'D:\Porphyrio\chrome-extension'
)

$ErrorActionPreference = 'Stop'

function Stop-Deploy([string]$Message) {
    Write-Host "[porphyrio] 中止しました: $Message" -ForegroundColor Red
    exit 1
}

function Read-Manifest([string]$Folder) {
    $path = Join-Path $Folder 'manifest.json'
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return $null }
    try {
        return Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json
    } catch {
        return $null
    }
}

# 反映するコミットの表示。git が使えなくてもデプロイは続ける
function Get-CommitLabel([string]$Repository) {
    $ErrorActionPreference = 'Continue'
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) { return '不明（git が見つかりません）' }
    $hash = git -C $Repository rev-parse --short HEAD 2>$null
    if ($LASTEXITCODE -ne 0) { return '不明' }
    $branch = git -C $Repository rev-parse --abbrev-ref HEAD 2>$null
    $label = "$hash ($branch)"
    if (git -C $Repository status --porcelain -- src 2>$null) { $label += ' + src/ に未コミットの変更あり' }
    return $label
}

$repository = Split-Path -Parent $PSScriptRoot
$source = Join-Path $repository 'src'
# 空白を含むパスを「\」で終えると、powershell.exe -File では末尾に「"」が残る
$target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination.TrimEnd('"'))
$target = [IO.Path]::GetFullPath($target).TrimEnd('\')

# --- 確認（ここではデプロイ先を変更しない） ---

$manifest = Read-Manifest $source
if (-not $manifest) { Stop-Deploy "$source の manifest.json を読み取れません" }
# key がないと、拡張機能の ID が変わって保存履歴を開けなくなる
if (-not $manifest.key) { Stop-Deploy "$source の manifest.json に key がありません" }

if ($target -match '^[A-Za-z]:$') { Stop-Deploy "ドライブの直下にはデプロイできません: $target\" }

# 開発用のワークスペース（このリポジトリや別の clone）の src/ を上書きしない
for ($folder = $target; $folder; $folder = Split-Path -Parent $folder) {
    if (Test-Path -LiteralPath (Join-Path $folder '.git')) {
        Stop-Deploy "デプロイ先が Git のワークスペースの中にあります: $target"
    }
}

if (Test-Path -LiteralPath $target) {
    $item = Get-Item -LiteralPath $target -Force
    if (-not $item.PSIsContainer) { Stop-Deploy "デプロイ先がフォルダではありません: $target" }

    if (Get-ChildItem -LiteralPath $target -Force | Select-Object -First 1) {
        $deployed = Read-Manifest $target
        if (-not $deployed -or $deployed.name -cne $manifest.name -or $deployed.key -cne $manifest.key) {
            Stop-Deploy "デプロイ先が空でも Porphyrio の拡張機能でもありません: $target"
        }
    }

    # リンクの先にある無関係なファイルを消さない
    $links = @($item) + @(Get-ChildItem -LiteralPath $target -Recurse -Force) |
        Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }
    if ($links) { Stop-Deploy "デプロイ先にリンクが含まれています: $(@($links)[0].FullName)" }
}

# --- 反映 ---

# 途中で失敗しても次の実行で Porphyrio と判定できるように、manifest.json を先に置く
New-Item -ItemType Directory -Path $target -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $source 'manifest.json') -Destination $target -Force

# /MIR: src/ にないファイルを削除する
$log = robocopy $source $target /MIR /R:2 /W:1 /NP /NJH /NJS
if ($LASTEXITCODE -ge 8) {
    $log | Write-Host
    Stop-Deploy "ファイルを反映できませんでした（robocopy の終了コード: $LASTEXITCODE）。一部だけ反映されている可能性があります"
}

# robocopy は日時とサイズが同じファイルを飛ばすので、内容が違うものをコピーし直す
foreach ($file in Get-ChildItem -LiteralPath $source -Recurse -File -Force) {
    $copy = $target + $file.FullName.Substring($source.Length)
    if ((Get-FileHash -LiteralPath $file.FullName).Hash -ne (Get-FileHash -LiteralPath $copy).Hash) {
        Copy-Item -LiteralPath $file.FullName -Destination $copy -Force
    }
}

Write-Host "[porphyrio] デプロイしました: $target" -ForegroundColor Green
Write-Host "  バージョン: $($manifest.version)"
Write-Host "  コミット:   $(Get-CommitLabel $repository)"
Write-Host 'chrome://extensions を開き、Porphyrio の再読み込みボタンを押してください。'
Write-Host "（初回は「パッケージ化されていない拡張機能を読み込む」で $target を選びます）"
exit 0
