$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

$OutDir = 'E:\Documents\deepseek-harness\default-workspace\cscan'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$sw = [System.Diagnostics.Stopwatch]::StartNew()

# ---- full read-only traversal of C:\ ----
$direct     = @{}                       # dir -> bytes of files directly inside
$bigFiles   = [System.Collections.Generic.List[object]]::new()
$bigMin     = 100MB
$totalBytes = 0L
$totalFiles = 0
$dirs       = 0
$errors     = 0

$stack = [System.Collections.Generic.Stack[System.IO.DirectoryInfo]]::new()
try { $stack.Push([System.IO.DirectoryInfo]::new('C:\')) } catch { $errors++ }

while ($stack.Count -gt 0) {
    $cur  = $stack.Pop()
    $dirs++
    $path = $cur.FullName

    $subs = @()
    try { $subs = $cur.GetDirectories() } catch { $errors++ }
    foreach ($d in $subs) {
        if ($d.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { continue }   # skip junctions/symlinks
        $stack.Push($d)
    }

    $files = @()
    try { $files = $cur.GetFiles() } catch { $errors++ }
    $dsum = 0L
    foreach ($f in $files) {
        $len = $f.Length
        $totalBytes += $len
        $totalFiles++
        $dsum += $len
        if ($len -ge $bigMin) {
            $bigFiles.Add([pscustomobject]@{ Path = $f.FullName; Bytes = $len })
        }
    }
    if ($dsum -gt 0) { $direct[$path] = $dsum }
}

# ---- aggregate: dir -> total bytes of everything underneath ----
$agg = @{}
foreach ($kv in $direct.GetEnumerator()) {
    $p = $kv.Key
    while ($true) {
        if ($agg.ContainsKey($p)) { $agg[$p] += $kv.Value } else { $agg[$p] = $kv.Value }
        $i = $p.LastIndexOf('\')
        if ($i -le 2) { break }
        $p = $p.Substring(0, $i)
    }
}

$sw.Stop()

# ---- reports ----
$rows = foreach ($kv in $agg.GetEnumerator()) {
    [pscustomobject]@{ Path = $kv.Key; MB = [math]::Round($kv.Value / 1MB, 1) }
}
$rows | Sort-Object MB -Descending | Where-Object { $_.MB -ge 30 } |
    Export-Csv -LiteralPath (Join-Path $OutDir 'dirs_over_30mb.csv') -NoTypeInformation -Encoding UTF8

$rows2 = foreach ($kv in $agg.GetEnumerator()) {
    [pscustomobject]@{ Path = $kv.Key; MB = [math]::Round($kv.Value / 1MB, 1) }
}
$rows2 | Sort-Object MB -Descending | Select-Object -First 400 |
    Export-Csv -LiteralPath (Join-Path $OutDir 'dirs_top400.csv') -NoTypeInformation -Encoding UTF8

$bigFiles | Sort-Object Bytes -Descending | ForEach-Object {
    [pscustomobject]@{ Path = $_.Path; MB = [math]::Round($_.Bytes / 1MB, 1) }
} | Select-Object -First 200 |
    Export-Csv -LiteralPath (Join-Path $OutDir 'big_files.csv') -NoTypeInformation -Encoding UTF8

$meta = [pscustomobject]@{
    TotalBytes   = $totalBytes
    TotalFiles   = $totalFiles
    DirsVisited  = $dirs
    EnumErrors   = $errors
    ElapsedSec   = [math]::Round($sw.Elapsed.TotalSeconds, 1)
    CompletedAt  = (Get-Date).ToString('o')
}
$meta | Export-Csv -LiteralPath (Join-Path $OutDir 'meta.csv') -NoTypeInformation -Encoding UTF8

# ---- console summary ----
"SCAN DONE in {0}s : dirs={1} files={2} total={3:N1} GB errors={4}" -f $meta.ElapsedSec, $dirs, $totalFiles, ($totalBytes / 1GB), $errors
"---- top 30 directories on C:\ (aggregate size) ----"
$rows | Sort-Object MB -Descending | Select-Object -First 30 | ForEach-Object {
    "{0,10:N0} MB  {1}" -f $_.MB, $_.Path
}
