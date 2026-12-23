param(
    [string]$OutPath
)

Add-Type -AssemblyName System.Drawing

function New-IconPngBytes {
    param([int]$Size)

    $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $g.Clear([System.Drawing.Color]::Transparent)

    $pad = if ($Size -le 24) { 1 } else { [int][Math]::Round($Size * 0.045) }
    $box = $Size - ($pad * 2)
    $rect = New-Object System.Drawing.Rectangle($pad, $pad, $box, $box)
    $diameter = [Math]::Max(4, [int][Math]::Round($box * 0.42))

    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc($rect.X, $rect.Y, $diameter, $diameter, 180, 90)
    $path.AddArc($rect.Right - $diameter, $rect.Y, $diameter, $diameter, 270, 90)
    $path.AddArc($rect.Right - $diameter, $rect.Bottom - $diameter, $diameter, $diameter, 0, 90)
    $path.AddArc($rect.X, $rect.Bottom - $diameter, $diameter, $diameter, 90, 90)
    $path.CloseFigure()

    $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        $rect,
        [System.Drawing.Color]::FromArgb(255, 37, 99, 235),
        [System.Drawing.Color]::FromArgb(255, 29, 78, 216),
        45
    )
    $g.FillPath($brush, $path)
    $brush.Dispose()
    $path.Dispose()

    $fontPx = [float]($box * 0.66)
    $font = New-Object System.Drawing.Font("Segoe UI", $fontPx, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
    $sf = New-Object System.Drawing.StringFormat([System.Drawing.StringFormat]::GenericTypographic)
    $sf.Alignment = [System.Drawing.StringAlignment]::Center
    $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
    $yOffset = [float]($Size * 0.02)
    $textRect = New-Object System.Drawing.RectangleF([float]$pad, ([float]$pad + $yOffset), [float]$box, [float]$box)
    $g.DrawString("M", $font, [System.Drawing.Brushes]::White, $textRect, $sf)

    $sf.Dispose()
    $font.Dispose()
    $g.Dispose()

    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $bytes = $ms.ToArray()
    $ms.Dispose()
    $bmp.Dispose()
    return ,$bytes
}

$sizes = @(16, 24, 32, 48, 64, 256)
$frames = New-Object System.Collections.ArrayList
foreach ($sz in $sizes) {
    $png = New-IconPngBytes -Size $sz
    [void]$frames.Add(@{ size = $sz; bytes = $png })
}

$parentDir = Split-Path -Parent $OutPath
if ($parentDir -and -not (Test-Path -LiteralPath $parentDir)) {
    New-Item -ItemType Directory -Path $parentDir -Force | Out-Null
}

$fs = [System.IO.File]::Create($OutPath)
$bw = New-Object System.IO.BinaryWriter($fs)

# ICONDIR header
$bw.Write([UInt16]0)
$bw.Write([UInt16]1)
$bw.Write([UInt16]$frames.Count)

$offset = 6 + (16 * $frames.Count)
foreach ($fr in $frames) {
    $dimByte = if ($fr.size -ge 256) { [Byte]0 } else { [Byte]$fr.size }
    $bw.Write($dimByte)
    $bw.Write($dimByte)
    $bw.Write([Byte]0)
    $bw.Write([Byte]0)
    $bw.Write([UInt16]1)
    $bw.Write([UInt16]32)
    $bw.Write([UInt32]$fr.bytes.Length)
    $bw.Write([UInt32]$offset)
    $offset += $fr.bytes.Length
}

foreach ($fr in $frames) {
    $bw.Write($fr.bytes)
}

$bw.Close()
$fs.Close()
