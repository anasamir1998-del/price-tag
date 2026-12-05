$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent $scriptDir
$sourceCs = Join-Path $scriptDir 'PriceTagPrintAgent.cs'
$distDir = Join-Path $scriptDir 'dist'
$stageDir = Join-Path $scriptDir 'stage'
$publicDownloadsDir = Join-Path $repoRoot 'public\downloads'
$exeOut = Join-Path $distDir 'PriceTagPrintAgent.exe'
$zipOut = Join-Path $publicDownloadsDir 'PriceTagPrintAgent.zip'
$publicExeOut = Join-Path $publicDownloadsDir 'PriceTagPrintAgent.exe'

$runtimeDir = [System.Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()
$cscPath = Join-Path $runtimeDir 'csc.exe'

if (-not (Test-Path -LiteralPath $cscPath)) {
  Write-Error "C# compiler (csc.exe) not found at: $cscPath"
  exit 1
}

New-Item -ItemType Directory -Force -Path $distDir | Out-Null
New-Item -ItemType Directory -Force -Path $publicDownloadsDir | Out-Null

if (Test-Path -LiteralPath $stageDir) {
  Remove-Item -LiteralPath $stageDir -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $stageDir | Out-Null

Write-Host "Compiling PriceTagPrintAgent.exe using $cscPath..."
& $cscPath `
  /nologo `
  /target:winexe `
  /optimize+ `
  /platform:anycpu `
  /r:System.dll `
  /r:System.Web.Extensions.dll `
  /r:System.Windows.Forms.dll `
  /r:System.Drawing.dll `
  "/out:$exeOut" `
  $sourceCs

if ($LASTEXITCODE -ne 0) {
  Write-Error "Compilation failed with exit code $LASTEXITCODE"
  exit $LASTEXITCODE
}

Copy-Item -LiteralPath $exeOut -Destination (Join-Path $stageDir 'PriceTagPrintAgent.exe') -Force
Copy-Item -LiteralPath $exeOut -Destination $publicExeOut -Force

$uninstallBatContent = @'
@echo off
chcp 65001 >nul
if exist "%LocalAppData%\PriceTagPrintAgent\PriceTagPrintAgent.exe" (
  "%LocalAppData%\PriceTagPrintAgent\PriceTagPrintAgent.exe" --uninstall
) else (
  echo البرنامج المساعد غير مثبت حالياً على هذا الجهاز.
  pause
)
'@
Set-Content -LiteralPath (Join-Path $stageDir 'إزالة_برنامج_الطباعة.bat') -Value $uninstallBatContent -Encoding UTF8

$readmeContent = @'
برنامج الطباعة المساعد الصامت — PriceTag Pro
===========================================

طريقة التثبيت (مرة واحدة فقط):
1. فك الضغط أو افتح الملف PriceTagPrintAgent.exe بنقرتين.
2. إذا ظهرت رسالة حماية ويندوز (SmartScreen) أول مرة فقط، اختر:
   "معلومات إضافية (More info)" ثم "التشغيل على أي حال (Run anyway)".
3. ستظهر رسالة تأكيد واحدة، وبعدها يعمل البرنامج في الخلفية بصمت تام:
   - بدون أي نافذة أو أيقونة مزعجة
   - يبدأ تلقائياً مع تشغيل ويندوز
   - لا يحتاج صلاحيات مدير (Admin)
   - يدعم طابعات ZPL II (مثل BIXOLON / Zebra) و TSPL (مثل Xprinter / TSC)
   - يعمل مع الموقع محلياً أو عند رفعه أونلاين (Hostinger)

لإزالة البرنامج في أي وقت:
شغّل ملف "إزالة_برنامج_الطباعة.bat" أو من إعدادات التطبيقات في ويندوز:
"PriceTag Pro - Print Agent".
'@
Set-Content -LiteralPath (Join-Path $stageDir 'اقرأني.txt') -Value $readmeContent -Encoding UTF8

if (Test-Path -LiteralPath $zipOut) {
  Remove-Item -LiteralPath $zipOut -Force
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($stageDir, $zipOut, [System.IO.Compression.CompressionLevel]::Optimal, $false)
Remove-Item -LiteralPath $stageDir -Recurse -Force

$exeSizeKb = [Math]::Round((Get-Item -LiteralPath $exeOut).Length / 1KB, 1)
$zipSizeKb = [Math]::Round((Get-Item -LiteralPath $zipOut).Length / 1KB, 1)
Write-Host "Build succeeded: PriceTagPrintAgent.exe (${exeSizeKb} KB), PriceTagPrintAgent.zip (${zipSizeKb} KB)"
