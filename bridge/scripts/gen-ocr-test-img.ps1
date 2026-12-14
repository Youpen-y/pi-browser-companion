Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap(1000, 300)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::White)
$font1 = New-Object System.Drawing.Font("Consolas", 32)
$font2 = New-Object System.Drawing.Font("Arial", 22)
$brush = [System.Drawing.Brushes]::Black
$g.DrawString("Invoice No: 2026-0417", $font1, $brush, 30, 60)
$g.DrawString("Total Amount: $1,337.00 USD", $font2, $brush, 30, 150)
$g.DrawString("OCR integration test page", $font2, $brush, 30, 210)
$g.Dispose()
$bmp.Save("$PSScriptRoot\ocr-test.png", [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Host "saved"
