Add-Type -AssemblyName System.Drawing
$root = Get-Location
$src = [System.Drawing.Image]::FromFile((Join-Path $root ".glass-shot.png"))
$crop = New-Object System.Drawing.Bitmap 560, 230
$g = [System.Drawing.Graphics]::FromImage($crop)
$dest = New-Object System.Drawing.Rectangle 0, 0, 560, 230
$from = New-Object System.Drawing.Rectangle 220, 0, 560, 230
$g.DrawImage($src, $dest, $from, [System.Drawing.GraphicsUnit]::Pixel)
$crop.Save((Join-Path $root ".glass-crop.png"), [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$crop.Dispose()
$src.Dispose()
"ok"
