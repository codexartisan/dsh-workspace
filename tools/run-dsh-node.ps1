# Run the ASAR-aware runtime (Electron as Node) and wait for it.
# Usage: run-dsh-node.ps1 -ScriptFile <path.mjs|path.cjs> [-Arguments a,b,c]
param(
  [Parameter(Mandatory = $true)][string]$ScriptFile,
  [string[]]$Arguments = @()
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
if (-not (Test-Path $ScriptFile)) { throw "script not found: $ScriptFile" }
$ScriptFile = (Resolve-Path $ScriptFile).Path
$start = [System.Diagnostics.ProcessStartInfo]::new($env:DSH_NODE_EXECUTABLE)
$allArgs = @($ScriptFile) + $Arguments
foreach ($argument in $allArgs) { $start.ArgumentList.Add($argument) }
$start.Environment['ELECTRON_RUN_AS_NODE'] = '1'
$start.UseShellExecute = $false
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$start.StandardOutputEncoding = [System.Text.Encoding]::UTF8
$start.StandardErrorEncoding = [System.Text.Encoding]::UTF8
$process = [System.Diagnostics.Process]::Start($start)
$stderrTask = $process.StandardError.ReadToEndAsync()
$stdout = $process.StandardOutput.ReadToEnd()
$process.WaitForExit()
[Console]::Out.Write($stdout)
$stderr = $stderrTask.Result
if ($stderr) { [Console]::Error.Write($stderr) }
exit $process.ExitCode
