# Daily backup of the IT Asset Management database (Windows Server).
#
# - Writes a compressed dump (pg_dump custom format) to $BackupDir, named by date and time.
# - Checks that the dump can be read back (pg_restore --list) before calling it good.
# - Optionally copies it to a second place ($CopyTo, e.g. a NAS share), so one disk failure does not lose both.
# - Deletes dumps older than $KeepDays days.
# - Exits with code 1 on any failure, so Task Scheduler shows the run as failed.
#
# The password comes from pgpass.conf of the Windows account that runs this task
# (%APPDATA%\postgresql\pgpass.conf), never from this file. See docs/06-deployment.md.

param(
  [string]$PgBin     = "C:\Program Files\PostgreSQL\18\bin",
  [string]$DbHost    = "localhost",
  [int]   $DbPort    = 5432,
  [string]$DbName    = "IT_Asset_Management",
  [string]$DbUser    = "itasset_backup",
  [string]$BackupDir = "D:\itams-backups",
  [string]$CopyTo    = "",
  [int]   $KeepDays  = 30
)

$ErrorActionPreference = "Stop"
$stamp = Get-Date -Format "yyyy-MM-dd_HHmm"
$file  = Join-Path $BackupDir "itams_$stamp.dump"
$log   = Join-Path $BackupDir "backup.log"

function Write-Log($msg) {
  $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $msg"
  Add-Content -Path $log -Value $line
  Write-Output $line
}

try {
  New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null

  & "$PgBin\pg_dump.exe" -h $DbHost -p $DbPort -U $DbUser -d $DbName -Fc -Z 6 --no-password -f $file
  if ($LASTEXITCODE -ne 0) { throw "pg_dump failed with exit code $LASTEXITCODE" }

  & "$PgBin\pg_restore.exe" --list $file | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "The new dump cannot be read back: $file" }

  $sizeMb = [math]::Round((Get-Item $file).Length / 1MB, 2)
  Write-Log "OK  $file  ($sizeMb MB)"

  if ($CopyTo) {
    New-Item -ItemType Directory -Force -Path $CopyTo | Out-Null
    Copy-Item $file -Destination $CopyTo -Force
    Write-Log "Copied to $CopyTo"
    Get-ChildItem $CopyTo -Filter "itams_*.dump" |
      Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$KeepDays) } |
      Remove-Item -Force
  }

  Get-ChildItem $BackupDir -Filter "itams_*.dump" |
    Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$KeepDays) } |
    ForEach-Object { Remove-Item $_.FullName -Force; Write-Log "Removed old backup $($_.Name)" }

  exit 0
}
catch {
  Write-Log "FAILED  $($_.Exception.Message)"
  if (Test-Path $file) { Remove-Item $file -Force }
  exit 1
}
