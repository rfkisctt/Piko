Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$out = Join-Path (Get-Location) ".glass-shot.png"

# Hover the collapsed notch so the panel expands.
[System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(960, 18)
Start-Sleep -Milliseconds 1400

$w = 1000
$h = 470
$x = 460
$y = 0

$bmp = New-Object System.Drawing.Bitmap $w, $h
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($x, $y, 0, 0, (New-Object System.Drawing.Size($w, $h)))
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$bmp.Dispose()
"wrote $out"
