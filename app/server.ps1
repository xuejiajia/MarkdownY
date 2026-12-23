param(
    [string]$InitialFile = "",
    [switch]$NoBrowser,
    [int]$Port = 0
)

$ErrorActionPreference = "Continue"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName Microsoft.VisualBasic

[System.Windows.Forms.Application]::EnableVisualStyles()

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ScriptDirFull = [System.IO.Path]::GetFullPath($ScriptDir)
$ScriptDirPrefix = $ScriptDirFull.TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
$AppRoot = Split-Path -Parent $ScriptDirFull
$ConfigDir = Join-Path $AppRoot "config"
$ConfigFile = Join-Path $ConfigDir "settings.json"
$DataDir = Join-Path $AppRoot "data"
$InstanceFile = Join-Path $DataDir "instance.json"
$ProfileDir = Join-Path $DataDir "edge-profile"
$DocsDir = Join-Path $AppRoot "docs"

foreach ($d in @($ConfigDir, $DataDir, $ProfileDir, $DocsDir)) {
    if (-not (Test-Path -LiteralPath $d)) {
        New-Item -ItemType Directory -Path $d -Force | Out-Null
    }
}

$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$Utf8Strict = New-Object System.Text.UTF8Encoding($false, $true)
$AllowedImageExts = @("png", "jpg", "jpeg", "gif", "webp", "bmp")
$IndexCache = @{}
$PendingExternalFiles = New-Object System.Collections.ArrayList

function New-SessionToken {
    $buf = New-Object byte[] 32
    $rng = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
    try {
        $rng.GetBytes($buf)
    } finally {
        $rng.Dispose()
    }
    return ([System.BitConverter]::ToString($buf) -replace '-', '').ToLowerInvariant()
}

function Test-FixedTimeEquals {
    param([string]$A, [string]$B)
    if ($null -eq $A -or $null -eq $B -or $A.Length -ne $B.Length) { return $false }
    $diff = 0
    for ($i = 0; $i -lt $A.Length; $i++) {
        $diff = $diff -bor ([int]$A[$i] -bxor [int]$B[$i])
    }
    return ($diff -eq 0)
}

function Test-SafeSingleName {
    param([string]$Name)
    if ([string]::IsNullOrWhiteSpace($Name)) { return $false }
    if ($Name -eq "." -or $Name -eq "..") { return $false }
    if ($Name.Contains("/") -or $Name.Contains("\")) { return $false }
    $invalid = [System.IO.Path]::GetInvalidFileNameChars()
    foreach ($ch in $invalid) {
        if ($Name.IndexOf($ch) -ge 0) { return $false }
    }
    return $true
}

function Read-FileWithEncoding {
    param([string]$FilePath)
    $bytes = [System.IO.File]::ReadAllBytes($FilePath)
    if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) {
        return @{
            encoding = "UTF-8 BOM"
            content = [System.Text.Encoding]::UTF8.GetString($bytes, 3, $bytes.Length - 3)
        }
    }
    if ($bytes.Length -ge 2 -and $bytes[0] -eq 0xFF -and $bytes[1] -eq 0xFE) {
        return @{
            encoding = "UTF-16 LE"
            content = [System.Text.Encoding]::Unicode.GetString($bytes, 2, $bytes.Length - 2)
        }
    }
    if ($bytes.Length -ge 2 -and $bytes[0] -eq 0xFE -and $bytes[1] -eq 0xFF) {
        return @{
            encoding = "UTF-16 BE"
            content = [System.Text.Encoding]::BigEndianUnicode.GetString($bytes, 2, $bytes.Length - 2)
        }
    }
    try {
        $txt = $Utf8Strict.GetString($bytes)
        return @{
            encoding = "UTF-8"
            content = $txt
        }
    } catch {
        try {
            $gb = [System.Text.Encoding]::GetEncoding(54936)
            return @{
                encoding = "GB18030"
                content = $gb.GetString($bytes)
            }
        } catch {
            return @{
                encoding = [System.Text.Encoding]::Default.WebName.ToUpperInvariant()
                content = [System.Text.Encoding]::Default.GetString($bytes)
            }
        }
    }
}

function Write-FileAtomic {
    param([string]$FilePath, [string]$Content)
    $full = [System.IO.Path]::GetFullPath($FilePath)
    $parent = [System.IO.Path]::GetDirectoryName($full)
    if (-not [string]::IsNullOrEmpty($parent) -and -not (Test-Path -LiteralPath $parent)) {
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
    }
    $tmpPath = $full + ".mdy_" + [Guid]::NewGuid().ToString("N") + ".tmp"
    [System.IO.File]::WriteAllText($tmpPath, $Content, $Utf8NoBom)
    try {
        if (Test-Path -LiteralPath $full) {
            try {
                [System.IO.File]::Replace($tmpPath, $full, $null)
                return
            } catch {
                [System.IO.File]::Copy($tmpPath, $full, $true)
                try { [System.IO.File]::Delete($tmpPath) } catch {}
                return
            }
        }
        [System.IO.File]::Move($tmpPath, $full)
    } catch {
        try { [System.IO.File]::Delete($tmpPath) } catch {}
        throw
    }
}

function Get-FreePort {
    $tcp = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
    $tcp.Start()
    $p = $tcp.LocalEndpoint.Port
    $tcp.Stop()
    return $p
}

function Add-SecurityHeaders {
    param([System.Net.HttpListenerResponse]$Resp)
    $Resp.Headers["Cache-Control"] = "no-store"
    $Resp.Headers["X-Content-Type-Options"] = "nosniff"
    $Resp.Headers["X-Frame-Options"] = "DENY"
}

function Send-Bytes {
    param(
        [System.Net.HttpListenerResponse]$Resp,
        [byte[]]$Bytes,
        [string]$ContentType = "application/octet-stream",
        [int]$StatusCode = 200
    )
    try {
        $Resp.StatusCode = $StatusCode
        $Resp.ContentType = $ContentType
        Add-SecurityHeaders -Resp $Resp
        $Resp.ContentLength64 = $Bytes.Length
        $Resp.OutputStream.Write($Bytes, 0, $Bytes.Length)
    } catch {
    } finally {
        try { $Resp.OutputStream.Close() } catch {}
    }
}

function Send-Json {
    param(
        [System.Net.HttpListenerResponse]$Resp,
        $Obj,
        [int]$StatusCode = 200
    )
    $json = ConvertTo-Json -InputObject $Obj -Depth 12 -Compress
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
    Send-Bytes -Resp $Resp -Bytes $bytes -ContentType "application/json; charset=utf-8" -StatusCode $StatusCode
}

function Get-QueryParam {
    param(
        [System.Net.HttpListenerRequest]$Req,
        [string]$Name
    )
    $rawQuery = $Req.Url.Query
    if (-not [string]::IsNullOrEmpty($rawQuery)) {
        $q = $rawQuery.TrimStart('?')
        foreach ($pair in $q.Split('&')) {
            if ([string]::IsNullOrEmpty($pair)) { continue }
            $eq = $pair.IndexOf('=')
            if ($eq -ge 0) {
                $k = [Uri]::UnescapeDataString($pair.Substring(0, $eq).Replace('+', ' '))
                $v = [Uri]::UnescapeDataString($pair.Substring($eq + 1).Replace('+', ' '))
            } else {
                $k = [Uri]::UnescapeDataString($pair.Replace('+', ' '))
                $v = ""
            }
            if ($k.Equals($Name, [System.StringComparison]::OrdinalIgnoreCase)) {
                return $v
            }
        }
    }
    return $Req.QueryString[$Name]
}

function Read-BodyJson {
    param([System.Net.HttpListenerRequest]$Req)
    $reader = New-Object System.IO.StreamReader($Req.InputStream, [System.Text.Encoding]::UTF8)
    $raw = $reader.ReadToEnd()
    $reader.Close()
    if ([string]::IsNullOrWhiteSpace($raw)) { return @{} }
    return ($raw | ConvertFrom-Json)
}

function Get-MimeType {
    param([string]$FilePath)
    $ext = [System.IO.Path]::GetExtension($FilePath).ToLowerInvariant()
    switch ($ext) {
        ".html" { return "text/html; charset=utf-8" }
        ".htm"  { return "text/html; charset=utf-8" }
        ".css"  { return "text/css; charset=utf-8" }
        ".js"   { return "application/javascript; charset=utf-8" }
        ".json" { return "application/json; charset=utf-8" }
        ".svg"  { return "image/svg+xml" }
        ".png"  { return "image/png" }
        ".jpg"  { return "image/jpeg" }
        ".jpeg" { return "image/jpeg" }
        ".gif"  { return "image/gif" }
        ".webp" { return "image/webp" }
        ".ico"  { return "image/x-icon" }
        ".bmp"  { return "image/bmp" }
        ".woff2" { return "font/woff2" }
        default { return "application/octet-stream" }
    }
}

function Test-AuthorizeRequest {
    param(
        [System.Net.HttpListenerRequest]$Req,
        [System.Net.HttpListenerResponse]$Resp,
        [string]$Method,
        [string]$ExpectedOrigin,
        [string]$SessionToken
    )
    if ($Method -ne "GET" -and $Method -ne "HEAD") {
        $origin = $Req.Headers["Origin"]
        if (-not [string]::IsNullOrEmpty($origin) -and $origin.ToLowerInvariant() -ne $ExpectedOrigin.ToLowerInvariant()) {
            Send-Json -Resp $Resp -Obj @{ ok = $false; error = "Forbidden origin" } -StatusCode 403
            return $false
        }
    }
    $token = $Req.Headers["X-MDY-Token"]
    if ([string]::IsNullOrEmpty($token)) {
        $token = Get-QueryParam -Req $Req -Name "token"
    }
    if (-not (Test-FixedTimeEquals -A $token -B $SessionToken)) {
        Send-Json -Resp $Resp -Obj @{ ok = $false; error = "Unauthorized" } -StatusCode 403
        return $false
    }
    return $true
}

function New-TopMostOwner {
    $f = New-Object System.Windows.Forms.Form
    $f.TopMost = $true
    $f.ShowInTaskbar = $false
    $f.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedToolWindow
    $f.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
    $f.Location = New-Object System.Drawing.Point(-32000, -32000)
    $f.Size = New-Object System.Drawing.Size(1, 1)
    $f.Show()
    $f.Activate()
    return $f
}

function Get-NoteFiles {
    param([string]$RootPath, [int]$MaxFiles = 1000)
    $results = New-Object System.Collections.Generic.List[string]
    if ([string]::IsNullOrWhiteSpace($RootPath) -or -not (Test-Path -LiteralPath $RootPath)) { return $results }
    $skipNames = @(".git", "node_modules", ".vs", ".vscode", "bin", "obj", "__pycache__", "edge-profile")
    $noteExts = @(".md", ".markdown", ".mdown", ".mkd", ".txt")
    $stack = New-Object System.Collections.Stack
    $stack.Push(@{ path = $RootPath; depth = 0 })

    while ($stack.Count -gt 0 -and $results.Count -lt $MaxFiles) {
        $cur = $stack.Pop()
        if ($cur.depth -gt 8) { continue }
        try {
            $files = Get-ChildItem -LiteralPath $cur.path -File -ErrorAction SilentlyContinue | Sort-Object Name
            foreach ($f in $files) {
                if ($results.Count -ge $MaxFiles) { break }
                if ($noteExts -contains $f.Extension.ToLowerInvariant()) {
                    $results.Add($f.FullName)
                }
            }
        } catch {}
        try {
            $dirs = Get-ChildItem -LiteralPath $cur.path -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending
            foreach ($d in $dirs) {
                if ($skipNames -contains $d.Name.ToLowerInvariant()) { continue }
                $stack.Push(@{ path = $d.FullName; depth = ($cur.depth + 1) })
            }
        } catch {}
    }
    return $results
}

function Get-RelativePathSafe {
    param([string]$BaseDir, [string]$FullPath)
    $normBase = [System.IO.Path]::GetFullPath($BaseDir).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    $normFull = [System.IO.Path]::GetFullPath($FullPath)
    if ($normFull.StartsWith($normBase, [System.StringComparison]::OrdinalIgnoreCase)) {
        return $normFull.Substring($normBase.Length).Replace('\', '/')
    }
    return [System.IO.Path]::GetFileName($normFull)
}

function Build-FileIndexEntry {
    param([string]$RootDir, [string]$FilePath)
    $fi = Get-Item -LiteralPath $FilePath
    $cacheKey = $fi.FullName.ToLowerInvariant()
    $ticks = $fi.LastWriteTimeUtc.Ticks
    $len = $fi.Length
    if ($IndexCache.ContainsKey($cacheKey)) {
        $cached = $IndexCache[$cacheKey]
        if ($cached.ticks -eq $ticks -and $cached.size -eq $len) {
            $copy = $cached.entry.Clone()
            $copy["relPath"] = (Get-RelativePathSafe -BaseDir $RootDir -FullPath $fi.FullName)
            return $copy
        }
    }

    $wikiLinks = New-Object System.Collections.ArrayList
    $mdLinks = New-Object System.Collections.ArrayList
    $tags = New-Object System.Collections.ArrayList
    $tagSet = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    $mdLinkSet = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    $headings = New-Object System.Collections.ArrayList

    if ($fi.Length -le 512 * 1024) {
        $rr = Read-FileWithEncoding -FilePath $fi.FullName
        $lines = ($rr.content -replace "`r`n", "`n" -replace "`r", "`n").Split("`n")
        $startIdx = 0

        if ($lines.Length -gt 0 -and $lines[0].Trim() -eq "---") {
            $endFm = -1
            $inTagsList = $false
            $fmTags = New-Object System.Collections.ArrayList
            $limit = [Math]::Min($lines.Length, 60)
            for ($i = 1; $i -lt $limit; $i++) {
                $l = $lines[$i]
                $lt = $l.Trim()
                if ($lt -eq "---" -or $lt -eq "...") {
                    $endFm = $i
                    break
                }
                if ($inTagsList) {
                    $lm = [regex]::Match($l, '^\s*-\s+(.+)$')
                    if ($lm.Success) {
                        $tv = $lm.Groups[1].Value.Trim().Trim([char[]]@('"', "'", '#'))
                        if ($tv) { [void]$fmTags.Add($tv) }
                        continue
                    }
                    $inTagsList = $false
                }
                $kv = [regex]::Match($l, '^([A-Za-z0-9_\u4e00-\u9fa5-]+)\s*:\s*(.*)$')
                if ($kv.Success -and $kv.Groups[1].Value -match '^(?i)tags?$') {
                    $val = $kv.Groups[2].Value.Trim()
                    if ([string]::IsNullOrEmpty($val)) {
                        $inTagsList = $true
                    } else {
                        $val = $val.Trim([char[]]@('[', ']'))
                        foreach ($p in ($val -split '[,\s]+')) {
                            $tv = $p.Trim().Trim([char[]]@('"', "'", '#'))
                            if ($tv) { [void]$fmTags.Add($tv) }
                        }
                    }
                }
            }
            if ($endFm -gt 0) {
                $startIdx = $endFm + 1
                foreach ($ft in $fmTags) {
                    if ($tagSet.Add($ft)) { [void]$tags.Add($ft) }
                }
            }
        }

        $inFence = $false
        $fenceChar = '`'
        $fenceLen = 0
        for ($i = $startIdx; $i -lt $lines.Length; $i++) {
            $line = $lines[$i]
            if (-not $inFence) {
                $fm = [regex]::Match($line, '^\s*(`{3,}|~{3,})')
                if ($fm.Success) {
                    $inFence = $true
                    $fenceChar = $fm.Groups[1].Value[0]
                    $fenceLen = $fm.Groups[1].Value.Length
                    continue
                }
            } else {
                $ts = $line.TrimStart()
                $cnt = 0
                while ($cnt -lt $ts.Length -and $ts[$cnt] -eq $fenceChar) { $cnt++ }
                if ($cnt -ge $fenceLen -and $ts.Substring($cnt).Trim().Length -eq 0) {
                    $inFence = $false
                }
                continue
            }

            $hm = [regex]::Match($line, '^#{1,6}\s+(.+?)\s*#*$')
            if ($hm.Success -and $headings.Count -lt 30) {
                [void]$headings.Add($hm.Groups[1].Value.Trim())
            }

            $cleaned = [regex]::Replace($line, '`+[^`]*`+', ' ')

            foreach ($wm in [regex]::Matches($cleaned, '!?\[\[([^\]\r\n]+)\]\]')) {
                $inner = $wm.Groups[1].Value
                $pipe = $inner.IndexOf('|')
                $tp = if ($pipe -ge 0) { $inner.Substring(0, $pipe).Trim() } else { $inner.Trim() }
                $hash = $tp.IndexOf('#')
                $target = if ($hash -ge 0) { $tp.Substring(0, $hash).Trim() } else { $tp.Trim() }
                if ([string]::IsNullOrEmpty($target)) { continue }
                if ($wm.Value.StartsWith("!") -and $target -match '(?i)\.(?:png|jpe?g|gif|webp|bmp|svg)$') { continue }
                $snippet = $line.Trim()
                if ($snippet.Length -gt 140) { $snippet = $snippet.Substring(0, 140) }
                [void]$wikiLinks.Add(@{ target = $target; line = ($i + 1); snippet = $snippet })
            }

            foreach ($mm in [regex]::Matches($cleaned, '\[[^\]]*\]\(([^)\s]+)')) {
                $href = $mm.Groups[1].Value.Trim()
                if ([string]::IsNullOrEmpty($href) -or $href.StartsWith("#") -or $href -match '^(?i)(?:https?|mailto):') { continue }
                $hash = $href.IndexOf('#')
                $bare = if ($hash -ge 0) { $href.Substring(0, $hash) } else { $href }
                if ($bare -match '(?i)\.(?:md|markdown|mdown|mkd|txt)$' -and $mdLinkSet.Add($bare)) {
                    [void]$mdLinks.Add($bare)
                }
            }

            foreach ($tm in [regex]::Matches($cleaned, '(?:^|[\s(\uff08\u3001\uff0c,;])#([A-Za-z\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5/-]*)')) {
                $tag = $tm.Groups[1].Value
                if ($tag -match '^(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$') { continue }
                if ($tagSet.Add($tag)) { [void]$tags.Add($tag) }
            }
        }
    }

    $entry = @{
        path = $fi.FullName
        name = $fi.Name
        stem = [System.IO.Path]::GetFileNameWithoutExtension($fi.Name)
        relPath = (Get-RelativePathSafe -BaseDir $RootDir -FullPath $fi.FullName)
        mtime = $fi.LastWriteTime.ToString("yyyy-MM-dd HH:mm:ss")
        size = $fi.Length
        wikiLinks = @($wikiLinks)
        mdLinks = @($mdLinks)
        tags = @($tags)
        headings = @($headings)
    }
    if ($IndexCache.Count -gt 2000) { $IndexCache.Clear() }
    $IndexCache[$cacheKey] = @{
        ticks = $ticks
        size = $len
        entry = $entry.Clone()
    }
    return $entry
}

function Get-DirectoryTree {
    param(
        [string]$RootPath,
        [int]$Depth = 0
    )
    if ($Depth -gt 8 -or -not (Test-Path -LiteralPath $RootPath)) {
        return @()
    }
    $skipNames = @(".git", "node_modules", ".vs", ".vscode", "bin", "obj", "__pycache__", "edge-profile")
    $allowedExts = @(".md", ".markdown", ".mdown", ".mkd", ".txt", ".json", ".yaml", ".yml")
    $items = New-Object System.Collections.ArrayList

    $dirs = $null
    try {
        $dirs = Get-ChildItem -LiteralPath $RootPath -Directory -ErrorAction SilentlyContinue | Sort-Object Name
    } catch {}
    if ($dirs) {
        foreach ($d in $dirs) {
            try {
                if ($skipNames -contains $d.Name.ToLowerInvariant()) { continue }
                $children = Get-DirectoryTree -RootPath $d.FullName -Depth ($Depth + 1)
                [void]$items.Add(@{
                    name = $d.Name
                    path = $d.FullName
                    type = "folder"
                    children = @($children)
                })
            } catch {}
        }
    }

    $files = $null
    try {
        $files = Get-ChildItem -LiteralPath $RootPath -File -ErrorAction SilentlyContinue | Sort-Object Name
    } catch {}
    if ($files) {
        foreach ($f in $files) {
            try {
                $ext = $f.Extension.ToLowerInvariant()
                if ($allowedExts -contains $ext) {
                    [void]$items.Add(@{
                        name = $f.Name
                        path = $f.FullName
                        type = "file"
                        ext = $ext
                        size = $f.Length
                    })
                }
            } catch {}
        }
    }
    return $items
}

function Find-DefaultDoc {
    $candidates = Get-ChildItem -LiteralPath $DocsDir -Filter "*.md" -ErrorAction SilentlyContinue | Sort-Object Name
    if ($candidates -and $candidates.Count -gt 0) {
        return $candidates[0].FullName
    }
    $readme = Join-Path $AppRoot "README.md"
    if (Test-Path -LiteralPath $readme) {
        return $readme
    }
    return ""
}

function Find-BrowserExe {
    $paths = @(
        (Join-Path ${env:ProgramFiles(x86)} "Microsoft\Edge\Application\msedge.exe"),
        (Join-Path $env:ProgramFiles "Microsoft\Edge\Application\msedge.exe"),
        (Join-Path $env:LocalAppData "Microsoft\Edge\Application\msedge.exe"),
        (Join-Path $env:ProgramFiles "Google\Chrome\Application\chrome.exe"),
        (Join-Path ${env:ProgramFiles(x86)} "Google\Chrome\Application\chrome.exe"),
        (Join-Path $env:LocalAppData "Google\Chrome\Application\chrome.exe")
    )
    foreach ($p in $paths) {
        if ($p -and (Test-Path -LiteralPath $p)) {
            return $p
        }
    }
    return $null
}

function Invoke-ForwardToExistingInstance {
    param([string]$FileToOpen)
    try {
        if (-not (Test-Path -LiteralPath $InstanceFile -PathType Leaf)) { return $false }
        $raw = [System.IO.File]::ReadAllText($InstanceFile, [System.Text.Encoding]::UTF8)
        $info = $raw | ConvertFrom-Json
        if (-not $info -or -not $info.port -or -not $info.token) { return $false }
        $initResolved = ""
        if (-not [string]::IsNullOrWhiteSpace($FileToOpen) -and (Test-Path -LiteralPath $FileToOpen)) {
            $initResolved = (Resolve-Path -LiteralPath $FileToOpen).Path
        }
        $url = "http://127.0.0.1:$($info.port)/api/external/open"
        $req = [System.Net.HttpWebRequest]::Create($url)
        $req.Method = "POST"
        $req.Timeout = 1200
        $req.ReadWriteTimeout = 1200
        $req.ContentType = "application/json; charset=utf-8"
        $req.Headers["X-MDY-Token"] = [string]$info.token
        $payload = ConvertTo-Json -InputObject @{ path = $initResolved } -Compress
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($payload)
        $req.ContentLength = $bytes.Length
        $stream = $req.GetRequestStream()
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Close()
        $resp = $req.GetResponse()
        $code = [int]$resp.StatusCode
        $resp.Close()
        return ($code -eq 200)
    } catch {
        return $false
    }
}

if (-not $NoBrowser -and (Invoke-ForwardToExistingInstance -FileToOpen $InitialFile)) {
    exit 0
}

$SessionToken = New-SessionToken
$ListenPort = if ($Port -gt 0) { $Port } else { Get-FreePort }
$Scheme = "http"
$LoopbackHost = "127.0.0.1"
$ExpectedOrigin = "{0}://{1}:{2}" -f $Scheme, $LoopbackHost, $ListenPort
$BaseUrl = "$ExpectedOrigin/"

$Listener = New-Object System.Net.HttpListener
$Listener.Prefixes.Add($BaseUrl)
$Listener.Start()

if ($NoBrowser) {
    [Console]::Out.WriteLine("MDY_READY port=$ListenPort token=$SessionToken")
    [Console]::Out.Flush()
} else {
    try {
        $instJson = ConvertTo-Json -InputObject @{ port = $ListenPort; token = $SessionToken; pid = $PID } -Compress
        Write-FileAtomic -FilePath $InstanceFile -Content $instJson
    } catch {}
    $BrowserExe = Find-BrowserExe
    if ($BrowserExe) {
        $argList = @(
            "--app=$BaseUrl",
            "--user-data-dir=`"$ProfileDir`"",
            "--window-size=1420,900",
            "--no-first-run",
            "--no-default-browser-check"
        )
        Start-Process -FilePath $BrowserExe -ArgumentList $argList | Out-Null
    } else {
        Start-Process $BaseUrl | Out-Null
    }
}

$Running = $true
$StartTime = Get-Date
$HasClient = $false
$LastHeartbeat = Get-Date
$ShutdownRequestedAt = $null

while ($Running -and $Listener.IsListening) {
    $async = $Listener.BeginGetContext($null, $null)
    while (-not $async.AsyncWaitHandle.WaitOne(1000)) {
        $now = Get-Date
        if ($ShutdownRequestedAt -ne $null -and ($now - $ShutdownRequestedAt).TotalSeconds -ge 2) {
            $Running = $false
            break
        }
        if ($HasClient -and ($now - $LastHeartbeat).TotalSeconds -ge 60) {
            $Running = $false
            break
        }
        if (-not $HasClient -and ($now - $StartTime).TotalSeconds -ge 60) {
            $Running = $false
            break
        }
    }
    if (-not $Running) { break }

    try {
        $ctx = $Listener.EndGetContext($async)
    } catch {
        break
    }

    $req = $ctx.Request
    $resp = $ctx.Response
    $path = $req.Url.AbsolutePath
    $method = $req.HttpMethod.ToUpperInvariant()

    try {
        if ($path.StartsWith("/api/", [System.StringComparison]::OrdinalIgnoreCase)) {
            if (-not (Test-AuthorizeRequest -Req $req -Resp $resp -Method $method -ExpectedOrigin $ExpectedOrigin -SessionToken $SessionToken)) {
                continue
            }
        }

        if ($path -eq "/api/heartbeat") {
            $HasClient = $true
            $LastHeartbeat = Get-Date
            $ShutdownRequestedAt = $null
            $pending = @($PendingExternalFiles.ToArray())
            $PendingExternalFiles.Clear()
            Send-Json -Resp $resp -Obj @{ ok = $true; pendingFiles = @($pending) }
            continue
        }

        if ($path -eq "/api/external/open" -and $method -eq "POST") {
            $body = Read-BodyJson -Req $req
            $extPath = [string]$body.path
            if (-not [string]::IsNullOrWhiteSpace($extPath) -and (Test-Path -LiteralPath $extPath -PathType Leaf)) {
                [void]$PendingExternalFiles.Add((Resolve-Path -LiteralPath $extPath).Path)
            }
            $ShutdownRequestedAt = $null
            Send-Json -Resp $resp -Obj @{ ok = $true }
            continue
        }

        if ($path -eq "/api/shutdown") {
            $ShutdownRequestedAt = Get-Date
            Send-Json -Resp $resp -Obj @{ ok = $true }
            continue
        }

        if ($path -eq "/api/init") {
            $HasClient = $true
            $LastHeartbeat = Get-Date
            $ShutdownRequestedAt = $null
            $settingsObj = $null
            if (Test-Path -LiteralPath $ConfigFile) {
                try {
                    $rawCfg = [System.IO.File]::ReadAllText($ConfigFile, [System.Text.Encoding]::UTF8)
                    $settingsObj = $rawCfg | ConvertFrom-Json
                } catch {}
            }
            $initFileResolved = ""
            if (-not [string]::IsNullOrWhiteSpace($InitialFile) -and (Test-Path -LiteralPath $InitialFile)) {
                $initFileResolved = (Resolve-Path -LiteralPath $InitialFile).Path
            }
            Send-Json -Resp $resp -Obj @{
                ok = $true
                appRoot = $AppRoot
                docsDir = $DocsDir
                defaultDoc = (Find-DefaultDoc)
                initialFile = $initFileResolved
                settings = $settingsObj
            }
            continue
        }

        if ($path -eq "/api/settings") {
            if ($method -eq "GET") {
                if (Test-Path -LiteralPath $ConfigFile) {
                    $rawCfg = [System.IO.File]::ReadAllBytes($ConfigFile)
                    Send-Bytes -Resp $resp -Bytes $rawCfg -ContentType "application/json; charset=utf-8"
                } else {
                    Send-Json -Resp $resp -Obj @{}
                }
            } elseif ($method -eq "POST") {
                $reader = New-Object System.IO.StreamReader($req.InputStream, [System.Text.Encoding]::UTF8)
                $rawBody = $reader.ReadToEnd()
                $reader.Close()
                Write-FileAtomic -FilePath $ConfigFile -Content $rawBody
                Send-Json -Resp $resp -Obj @{ ok = $true }
            }
            continue
        }

        if ($path -eq "/api/file" -and $method -eq "GET") {
            $filePath = Get-QueryParam -Req $req -Name "path"
            if ([string]::IsNullOrWhiteSpace($filePath) -or -not (Test-Path -LiteralPath $filePath -PathType Leaf)) {
                Send-Json -Resp $resp -Obj @{ ok = $false; error = "File not found" } -StatusCode 404
                continue
            }
            $fi = Get-Item -LiteralPath $filePath
            $readRes = Read-FileWithEncoding -FilePath $fi.FullName
            Send-Json -Resp $resp -Obj @{
                ok = $true
                path = $fi.FullName
                name = $fi.Name
                dir = $fi.DirectoryName
                size = $fi.Length
                encoding = $readRes.encoding
                mtime = $fi.LastWriteTime.ToString("yyyy-MM-dd HH:mm:ss")
                content = $readRes.content
            }
            continue
        }

        if ($path -eq "/api/file/save" -and $method -eq "POST") {
            $body = Read-BodyJson -Req $req
            $filePath = [string]$body.path
            $content = [string]$body.content
            if ([string]::IsNullOrWhiteSpace($filePath)) {
                Send-Json -Resp $resp -Obj @{ ok = $false; error = "Missing path" } -StatusCode 400
                continue
            }
            Write-FileAtomic -FilePath $filePath -Content $content
            $fi = Get-Item -LiteralPath $filePath
            Send-Json -Resp $resp -Obj @{
                ok = $true
                path = $fi.FullName
                name = $fi.Name
                dir = $fi.DirectoryName
                size = $fi.Length
                encoding = "UTF-8"
                mtime = $fi.LastWriteTime.ToString("yyyy-MM-dd HH:mm:ss")
            }
            continue
        }

        if ($path -eq "/api/file/create" -and $method -eq "POST") {
            $body = Read-BodyJson -Req $req
            $targetDir = [string]$body.dir
            $name = [string]$body.name
            $isFolder = [bool]$body.isFolder
            $content = if ($body.content) { [string]$body.content } else { "" }
            if ([string]::IsNullOrWhiteSpace($targetDir) -or -not (Test-SafeSingleName -Name $name)) {
                Send-Json -Resp $resp -Obj @{ ok = $false; error = "Invalid directory or name" } -StatusCode 400
                continue
            }
            $newPath = Join-Path $targetDir $name
            if (Test-Path -LiteralPath $newPath) {
                Send-Json -Resp $resp -Obj @{ ok = $false; error = "Target already exists" } -StatusCode 409
                continue
            }
            if ($isFolder) {
                New-Item -ItemType Directory -Path $newPath -Force | Out-Null
            } else {
                Write-FileAtomic -FilePath $newPath -Content $content
            }
            Send-Json -Resp $resp -Obj @{ ok = $true; path = $newPath; name = $name }
            continue
        }

        if ($path -eq "/api/file/rename" -and $method -eq "POST") {
            $body = Read-BodyJson -Req $req
            $oldPath = [string]$body.oldPath
            $newName = [string]$body.newName
            if ([string]::IsNullOrWhiteSpace($oldPath) -or -not (Test-SafeSingleName -Name $newName)) {
                Send-Json -Resp $resp -Obj @{ ok = $false; error = "Invalid rename parameters" } -StatusCode 400
                continue
            }
            if (-not (Test-Path -LiteralPath $oldPath)) {
                Send-Json -Resp $resp -Obj @{ ok = $false; error = "Not found" } -StatusCode 404
                continue
            }
            $parentDir = Split-Path -Parent $oldPath
            $newPath = Join-Path $parentDir $newName
            if (Test-Path -LiteralPath $newPath) {
                Send-Json -Resp $resp -Obj @{ ok = $false; error = "Name already exists" } -StatusCode 409
                continue
            }
            Rename-Item -LiteralPath $oldPath -NewName $newName
            Send-Json -Resp $resp -Obj @{ ok = $true; path = $newPath; name = $newName }
            continue
        }

        if ($path -eq "/api/file/delete" -and $method -eq "POST") {
            $body = Read-BodyJson -Req $req
            $targetPath = [string]$body.path
            if (-not (Test-Path -LiteralPath $targetPath)) {
                Send-Json -Resp $resp -Obj @{ ok = $false; error = "Path not found" } -StatusCode 404
                continue
            }
            if (Test-Path -LiteralPath $targetPath -PathType Container) {
                [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory(
                    $targetPath,
                    [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,
                    [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin
                )
            } else {
                [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile(
                    $targetPath,
                    [Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,
                    [Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin
                )
            }
            Send-Json -Resp $resp -Obj @{ ok = $true }
            continue
        }

        if ($path -eq "/api/file/reveal" -and $method -eq "POST") {
            $body = Read-BodyJson -Req $req
            $targetPath = [string]$body.path
            if (-not [string]::IsNullOrWhiteSpace($targetPath)) {
                $normalized = [System.IO.Path]::GetFullPath($targetPath)
                if ($normalized.IndexOf('"') -lt 0 -and (Test-Path -LiteralPath $normalized)) {
                    Start-Process "explorer.exe" -ArgumentList "/select,`"$normalized`""
                    Send-Json -Resp $resp -Obj @{ ok = $true }
                    continue
                }
            }
            Send-Json -Resp $resp -Obj @{ ok = $false; error = "Path not found" } -StatusCode 404
            continue
        }

        if ($path -eq "/api/file/stat" -and $method -eq "GET") {
            $filePath = Get-QueryParam -Req $req -Name "path"
            if ([string]::IsNullOrWhiteSpace($filePath)) {
                Send-Json -Resp $resp -Obj @{ ok = $false; error = "Missing path" } -StatusCode 400
                continue
            }
            if (-not (Test-Path -LiteralPath $filePath -PathType Leaf)) {
                Send-Json -Resp $resp -Obj @{ ok = $true; exists = $false; mtime = ""; size = 0 }
                continue
            }
            $fi = Get-Item -LiteralPath $filePath
            Send-Json -Resp $resp -Obj @{
                ok = $true
                exists = $true
                mtime = $fi.LastWriteTime.ToString("yyyy-MM-dd HH:mm:ss")
                size = $fi.Length
            }
            continue
        }

        if ($path -eq "/api/workspace/index" -and $method -eq "GET") {
            $dir = Get-QueryParam -Req $req -Name "dir"
            if ([string]::IsNullOrWhiteSpace($dir) -or -not (Test-Path -LiteralPath $dir -PathType Container)) {
                Send-Json -Resp $resp -Obj @{ ok = $false; error = "Folder not found" } -StatusCode 404
                continue
            }
            $noteFiles = Get-NoteFiles -RootPath $dir -MaxFiles 1000
            $entries = New-Object System.Collections.ArrayList
            foreach ($nf in $noteFiles) {
                try {
                    [void]$entries.Add((Build-FileIndexEntry -RootDir $dir -FilePath $nf))
                } catch {}
            }
            Send-Json -Resp $resp -Obj @{
                ok = $true
                dir = $dir
                count = $entries.Count
                files = @($entries)
            }
            continue
        }

        if ($path -eq "/api/workspace/search" -and $method -eq "POST") {
            $body = Read-BodyJson -Req $req
            $dir = [string]$body.dir
            $query = [string]$body.query
            $caseSensitive = [bool]$body.caseSensitive
            $useRegex = [bool]$body.regex
            $maxResults = 200
            if ($body.maxResults) {
                try { $maxResults = [Math]::Max(1, [Math]::Min(1000, [int]$body.maxResults)) } catch {}
            }
            if ([string]::IsNullOrWhiteSpace($dir) -or -not (Test-Path -LiteralPath $dir -PathType Container)) {
                Send-Json -Resp $resp -Obj @{ ok = $false; error = "Folder not found" } -StatusCode 404
                continue
            }
            if ([string]::IsNullOrEmpty($query)) {
                Send-Json -Resp $resp -Obj @{ ok = $false; error = "Missing query" } -StatusCode 400
                continue
            }
            $rx = $null
            if ($useRegex) {
                try {
                    $opts = if ($caseSensitive) { [System.Text.RegularExpressions.RegexOptions]::None } else { [System.Text.RegularExpressions.RegexOptions]::IgnoreCase }
                    $rx = New-Object System.Text.RegularExpressions.Regex($query, $opts)
                } catch {
                    Send-Json -Resp $resp -Obj @{ ok = $false; error = "Invalid regex: " + $_.Exception.Message } -StatusCode 400
                    continue
                }
            }
            $cmp = if ($caseSensitive) { [System.StringComparison]::Ordinal } else { [System.StringComparison]::OrdinalIgnoreCase }
            $noteFiles = Get-NoteFiles -RootPath $dir -MaxFiles 1000
            $fileResults = New-Object System.Collections.ArrayList
            $totalMatches = 0

            foreach ($nf in $noteFiles) {
                if ($totalMatches -ge $maxResults) { break }
                try {
                    $fi = Get-Item -LiteralPath $nf
                    if ($fi.Length -gt 2 * 1024 * 1024) { continue }
                    $rr = Read-FileWithEncoding -FilePath $fi.FullName
                    $lines = ($rr.content -replace "`r`n", "`n" -replace "`r", "`n").Split("`n")
                    $lineMatches = New-Object System.Collections.ArrayList
                    for ($ln = 0; $ln -lt $lines.Length -and $totalMatches -lt $maxResults; $ln++) {
                        $cur = $lines[$ln]
                        $hit = if ($useRegex) { $rx.IsMatch($cur) } else { $cur.IndexOf($query, $cmp) -ge 0 }
                        if ($hit) {
                            $excerpt = $cur.Trim()
                            if ($excerpt.Length -gt 240) { $excerpt = $excerpt.Substring(0, 240) }
                            [void]$lineMatches.Add(@{ line = ($ln + 1); text = $excerpt })
                            $totalMatches++
                        }
                    }
                    if ($lineMatches.Count -gt 0) {
                        [void]$fileResults.Add(@{
                            path = $fi.FullName
                            name = $fi.Name
                            relPath = (Get-RelativePathSafe -BaseDir $dir -FullPath $fi.FullName)
                            matches = @($lineMatches)
                        })
                    }
                } catch {}
            }

            Send-Json -Resp $resp -Obj @{
                ok = $true
                totalMatches = $totalMatches
                results = @($fileResults)
            }
            continue
        }

        if ($path -eq "/api/tree" -and $method -eq "GET") {
            $dir = Get-QueryParam -Req $req -Name "dir"
            if ([string]::IsNullOrWhiteSpace($dir) -or -not (Test-Path -LiteralPath $dir -PathType Container)) {
                Send-Json -Resp $resp -Obj @{ ok = $false; error = "Folder not found" } -StatusCode 404
                continue
            }
            $tree = Get-DirectoryTree -RootPath $dir
            Send-Json -Resp $resp -Obj @{
                ok = $true
                dir = $dir
                name = (Split-Path -Leaf $dir)
                items = @($tree)
            }
            continue
        }

        if ($path -eq "/api/dialog/open" -and $method -eq "POST") {
            $body = Read-BodyJson -Req $req
            $owner = New-TopMostOwner
            try {
                $dlg = New-Object System.Windows.Forms.OpenFileDialog
                $dlg.Filter = "Markdown Files (*.md;*.markdown;*.txt)|*.md;*.markdown;*.mdown;*.mkd;*.txt|All Files (*.*)|*.*"
                $dlg.Multiselect = $true
                if ($body.initialDir -and (Test-Path -LiteralPath $body.initialDir)) {
                    $dlg.InitialDirectory = $body.initialDir
                }
                $res = $dlg.ShowDialog($owner)
                if ($res -eq [System.Windows.Forms.DialogResult]::OK) {
                    Send-Json -Resp $resp -Obj @{ ok = $true; canceled = $false; paths = @($dlg.FileNames) }
                } else {
                    Send-Json -Resp $resp -Obj @{ ok = $true; canceled = $true; paths = @() }
                }
            } finally {
                $owner.Dispose()
                $LastHeartbeat = Get-Date
            }
            continue
        }

        if ($path -eq "/api/dialog/save" -and $method -eq "POST") {
            $body = Read-BodyJson -Req $req
            $owner = New-TopMostOwner
            try {
                $dlg = New-Object System.Windows.Forms.SaveFileDialog
                if ($body.filter) {
                    $dlg.Filter = $body.filter
                } else {
                    $dlg.Filter = "Markdown Files (*.md)|*.md|Text Files (*.txt)|*.txt|All Files (*.*)|*.*"
                }
                if ($body.defaultName) { $dlg.FileName = $body.defaultName }
                if ($body.initialDir -and (Test-Path -LiteralPath $body.initialDir)) {
                    $dlg.InitialDirectory = $body.initialDir
                }
                $res = $dlg.ShowDialog($owner)
                if ($res -eq [System.Windows.Forms.DialogResult]::OK) {
                    Send-Json -Resp $resp -Obj @{ ok = $true; canceled = $false; path = $dlg.FileName }
                } else {
                    Send-Json -Resp $resp -Obj @{ ok = $true; canceled = $true; path = "" }
                }
            } finally {
                $owner.Dispose()
                $LastHeartbeat = Get-Date
            }
            continue
        }

        if ($path -eq "/api/dialog/folder" -and $method -eq "POST") {
            $body = Read-BodyJson -Req $req
            $owner = New-TopMostOwner
            try {
                $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
                $dlg.ShowNewFolderButton = $true
                if ($body.initialDir -and (Test-Path -LiteralPath $body.initialDir)) {
                    $dlg.SelectedPath = $body.initialDir
                }
                $res = $dlg.ShowDialog($owner)
                if ($res -eq [System.Windows.Forms.DialogResult]::OK) {
                    Send-Json -Resp $resp -Obj @{ ok = $true; canceled = $false; path = $dlg.SelectedPath }
                } else {
                    Send-Json -Resp $resp -Obj @{ ok = $true; canceled = $true; path = "" }
                }
            } finally {
                $owner.Dispose()
                $LastHeartbeat = Get-Date
            }
            continue
        }

        if ($path -eq "/api/dialog/image" -and $method -eq "POST") {
            $body = Read-BodyJson -Req $req
            $owner = New-TopMostOwner
            try {
                $dlg = New-Object System.Windows.Forms.OpenFileDialog
                $dlg.Filter = "Images (*.png;*.jpg;*.jpeg;*.gif;*.webp;*.svg;*.bmp)|*.png;*.jpg;*.jpeg;*.gif;*.webp;*.svg;*.bmp|All Files (*.*)|*.*"
                if ($body.initialDir -and (Test-Path -LiteralPath $body.initialDir)) {
                    $dlg.InitialDirectory = $body.initialDir
                }
                $res = $dlg.ShowDialog($owner)
                if ($res -eq [System.Windows.Forms.DialogResult]::OK) {
                    Send-Json -Resp $resp -Obj @{ ok = $true; canceled = $false; path = $dlg.FileName }
                } else {
                    Send-Json -Resp $resp -Obj @{ ok = $true; canceled = $true; path = "" }
                }
            } finally {
                $owner.Dispose()
                $LastHeartbeat = Get-Date
            }
            continue
        }

        if ($path -eq "/api/image/save" -and $method -eq "POST") {
            $body = Read-BodyJson -Req $req
            $rawExt = [string]$body.ext
            $ext = $rawExt.Trim().TrimStart('.').ToLowerInvariant()
            if ([string]::IsNullOrEmpty($ext)) { $ext = "png" }
            if ($AllowedImageExts -notcontains $ext) {
                Send-Json -Resp $resp -Obj @{ ok = $false; error = "Unsupported image extension" } -StatusCode 400
                continue
            }
            $baseDir = if ($body.docDir -and (Test-Path -LiteralPath $body.docDir)) { [string]$body.docDir } else { $DocsDir }
            $assetsDir = Join-Path $baseDir "assets"
            if (-not (Test-Path -LiteralPath $assetsDir)) {
                New-Item -ItemType Directory -Path $assetsDir -Force | Out-Null
            }
            $fileName = "img_" + (Get-Date -Format "yyyyMMdd_HHmmss_fff") + "." + $ext
            $outPath = Join-Path $assetsDir $fileName
            $rawB64 = [string]$body.base64
            if ($rawB64.Contains(",")) {
                $rawB64 = $rawB64.Substring($rawB64.IndexOf(",") + 1)
            }
            $imgBytes = [Convert]::FromBase64String($rawB64)
            [System.IO.File]::WriteAllBytes($outPath, $imgBytes)
            Send-Json -Resp $resp -Obj @{
                ok = $true
                fullPath = $outPath
                relativePath = "assets/$fileName"
            }
            continue
        }

        if ($path -eq "/api/asset" -and $method -eq "GET") {
            $assetPath = Get-QueryParam -Req $req -Name "path"
            $baseDir = Get-QueryParam -Req $req -Name "baseDir"
            if ([string]::IsNullOrWhiteSpace($assetPath)) {
                Send-Bytes -Resp $resp -Bytes ([byte[]]@()) -StatusCode 404
                continue
            }
            $resolved = $assetPath
            if (-not [System.IO.Path]::IsPathRooted($resolved) -and -not [string]::IsNullOrWhiteSpace($baseDir)) {
                $resolved = Join-Path $baseDir $resolved
            }
            if (Test-Path -LiteralPath $resolved -PathType Leaf) {
                $fileBytes = [System.IO.File]::ReadAllBytes($resolved)
                Send-Bytes -Resp $resp -Bytes $fileBytes -ContentType (Get-MimeType -FilePath $resolved)
            } else {
                Send-Bytes -Resp $resp -Bytes ([byte[]]@()) -StatusCode 404
            }
            continue
        }

        $relPath = if ($path -eq "/") { "index.html" } else { $path.TrimStart('/') }
        $relPath = $relPath -replace '/', '\'
        if ($relPath.Contains("..")) {
            Send-Bytes -Resp $resp -Bytes ([byte[]]@()) -ContentType "text/plain" -StatusCode 403
            continue
        }
        $staticFile = [System.IO.Path]::GetFullPath((Join-Path $ScriptDirFull $relPath))
        if (-not $staticFile.StartsWith($ScriptDirPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
            Send-Bytes -Resp $resp -Bytes ([byte[]]@()) -ContentType "text/plain" -StatusCode 403
            continue
        }
        if (Test-Path -LiteralPath $staticFile -PathType Leaf) {
            if ($relPath.Equals("index.html", [System.StringComparison]::OrdinalIgnoreCase)) {
                $html = [System.IO.File]::ReadAllText($staticFile, [System.Text.Encoding]::UTF8).Replace("__MDY_TOKEN__", $SessionToken)
                $htmlBytes = [System.Text.Encoding]::UTF8.GetBytes($html)
                Send-Bytes -Resp $resp -Bytes $htmlBytes -ContentType "text/html; charset=utf-8"
            } else {
                $fileBytes = [System.IO.File]::ReadAllBytes($staticFile)
                Send-Bytes -Resp $resp -Bytes $fileBytes -ContentType (Get-MimeType -FilePath $staticFile)
            }
        } else {
            Send-Json -Resp $resp -Obj @{ ok = $false; error = "Not Found" } -StatusCode 404
        }
    } catch {
        Send-Json -Resp $resp -Obj @{ ok = $false; error = $_.Exception.Message } -StatusCode 500
    }
}

if (-not $NoBrowser) {
    try {
        if (Test-Path -LiteralPath $InstanceFile -PathType Leaf) {
            $info = ([System.IO.File]::ReadAllText($InstanceFile, [System.Text.Encoding]::UTF8)) | ConvertFrom-Json
            if ($info -and [int]$info.port -eq $ListenPort) {
                Remove-Item -LiteralPath $InstanceFile -Force -ErrorAction SilentlyContinue
            }
        }
    } catch {}
}
try { $Listener.Stop() } catch {}
try { $Listener.Close() } catch {}
