<#
.SYNOPSIS
  Porphyrio の補助アプリをビルドし、Chrome に登録する。-Uninstall で取り除く。
.DESCRIPTION
  Windows 標準の C# コンパイラーでビルドし、今のユーザーの Chrome にだけ登録する（管理者権限は不要）。
  もう一度実行すると、保存先の設定を残したまま更新する。
.PARAMETER Destination
  インストール先のフォルダ。なければ作成する。
.PARAMETER Uninstall
  登録と補助アプリを取り除く。保存した画像は消さない。
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\install-native-host.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\install-native-host.ps1 -Uninstall
#>
[CmdletBinding()]
param(
    [ValidateNotNullOrEmpty()]
    [string]$Destination = 'D:\Porphyrio\native-host',
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'

$hostName = 'com.github.ppoi.porphyrio' # src/scripts/native.js の HOST_NAME とそろえる
$exeName = 'PorphyrioHost.exe'
$hostManifestName = "$hostName.json"
$configName = 'config.json'
$registryKey = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$hostName"

function Stop-Install([string]$Message) {
    Write-Host "[porphyrio] 中止しました: $Message" -ForegroundColor Red
    exit 1
}

# --- アンインストール ---

if ($Uninstall) {
    if (-not (Test-Path -LiteralPath $registryKey)) {
        Stop-Install '補助アプリは登録されていません'
    }
    # 登録されている場所から取り除く
    $installed = Split-Path -Parent (Get-Item -LiteralPath $registryKey).GetValue('')
    Remove-Item -LiteralPath $registryKey
    foreach ($name in $exeName, $hostManifestName, $configName) {
        $path = Join-Path $installed $name
        if (Test-Path -LiteralPath $path) {
            try {
                Remove-Item -LiteralPath $path -Force
            } catch {
                Stop-Install "登録は取り除きましたが、$path を削除できません。Chrome を閉じてから手動で削除してください"
            }
        }
    }
    # ほかのファイルがあるフォルダは残す
    if ((Test-Path -LiteralPath $installed) -and -not (Get-ChildItem -LiteralPath $installed -Force)) {
        Remove-Item -LiteralPath $installed
    }
    Write-Host "[porphyrio] 補助アプリをアンインストールしました: $installed" -ForegroundColor Green
    Write-Host '保存先を設定していた場合は、保存履歴ページの「保存先」で「Downloads に戻す」を押してください。'
    exit 0
}

# --- インストール・更新 ---

$repository = Split-Path -Parent $PSScriptRoot
$source = Join-Path $repository 'native-host'
$target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination.TrimEnd('"'))
$target = [IO.Path]::GetFullPath($target).TrimEnd('\')

$compiler = @('Framework64', 'Framework') |
    ForEach-Object { Join-Path $env:WINDIR "Microsoft.NET\$_\v4.0.30319\csc.exe" } |
    Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $compiler) { Stop-Install 'C# コンパイラー（.NET Framework 4 の csc.exe）が見つかりません' }

# 接続を許可する拡張機能の ID を、manifest.json の key から求める（SHA-256 の先頭 16 バイトを a〜p で表したもの）
$key = (Get-Content -LiteralPath (Join-Path $repository 'src\manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json).key
if (-not $key) { Stop-Install 'src\manifest.json に key がありません' }
$hash = [Security.Cryptography.SHA256]::Create().ComputeHash([Convert]::FromBase64String($key))
$extensionId = -join ($hash[0..15] | ForEach-Object { [char](97 + ($_ -shr 4)); [char](97 + ($_ -band 15)) })

$exe = Join-Path $target $exeName
if ((Test-Path -LiteralPath $target) -and (Get-ChildItem -LiteralPath $target -Force) -and -not (Test-Path -LiteralPath $exe)) {
    Stop-Install "インストール先が空でも補助アプリのフォルダでもありません: $target"
}
New-Item -ItemType Directory -Path $target -Force | Out-Null

# ビルドに失敗したときに今のアプリを壊さないよう、別名で作ってから置き換える
$newExe = "$exe.new"
$log = & $compiler /nologo /utf8output /codepage:65001 /optimize+ /target:winexe "/out:$newExe" `
    "/win32manifest:$(Join-Path $source 'app.manifest')" `
    /reference:System.Web.Extensions.dll /reference:System.Windows.Forms.dll /reference:System.Drawing.dll `
    (Join-Path $source 'PorphyrioHost.cs')
if ($LASTEXITCODE -ne 0) {
    $log | Write-Host
    Stop-Install '補助アプリをビルドできませんでした'
}
try {
    Move-Item -LiteralPath $newExe -Destination $exe -Force
} catch {
    Remove-Item -LiteralPath $newExe -Force
    Stop-Install "$exe を置き換えられません。画像の保存やファイルの移動が終わってから、もう一度実行してください"
}

$hostManifest = [ordered]@{
    name            = $hostName
    description     = 'Porphyrio Native Host'
    path            = $exe
    type            = 'stdio'
    allowed_origins = @("chrome-extension://$extensionId/")
} | ConvertTo-Json
$hostManifestPath = Join-Path $target $hostManifestName
# Set-Content -Encoding utf8 は BOM が付くため使わない
[IO.File]::WriteAllText($hostManifestPath, $hostManifest, (New-Object Text.UTF8Encoding $false))

New-Item -Path $registryKey -Force | Out-Null
Set-Item -LiteralPath $registryKey -Value $hostManifestPath

Write-Host "[porphyrio] 補助アプリをインストールしました: $target" -ForegroundColor Green
Write-Host "  接続を許可した拡張機能の ID: $extensionId"
Write-Host '保存履歴ページの「保存先」で、画像の保存先を選んでください。'
exit 0
