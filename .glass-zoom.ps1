Add-Type -AssemblyName System.Drawing
$root = Get-Location
$src = [System.Drawing.Image]::FromFile((Join-Path $root ".glass-shot.png"))
$w = 260
$h = 160
$s = 3
$crop = New-Object System.Drawing.Bitmap ($w * $s), ($h * $s)
$g = [System.Drawing.Graphics]::FromImage($crop)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$dest = New-Object System.Drawing.Rectangle 0, 0, ($w * $s), ($h * $s)
$from = New-Object System.Drawing.Rectangle 230, 70, $w, $h
$g.DrawImage($src, $dest, $from, [System.Drawing.GraphicsUnit]::Pixel)
$crop.Save((Join-Path $root ".glass-zoom.png"), [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$crop.Dispose()
$src.Dispose()
"ok"
