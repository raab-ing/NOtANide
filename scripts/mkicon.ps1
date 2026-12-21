# Generates NOtANide\app.ico — rounded dark tile with a 2x2 pane grid
# (the app's signature docking layout), accent cell top-right.
Add-Type -AssemblyName System.Drawing

function RoundRect([float]$x,[float]$y,[float]$w,[float]$h,[float]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $p.AddArc($x,$y,$d,$d,180,90); $p.AddArc($x+$w-$d,$y,$d,$d,270,90)
  $p.AddArc($x+$w-$d,$y+$h-$d,$d,$d,0,90); $p.AddArc($x,$y+$h-$d,$d,$d,90,90)
  $p.CloseFigure(); $p
}

function Draw-Logo([int]$sz) {
  $bmp = New-Object System.Drawing.Bitmap($sz,$sz)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear([System.Drawing.Color]::Transparent)
  $u = $sz / 24.0   # scale from 24px design grid

  $tile = RoundRect (1.0*$u) (1.0*$u) (22*$u) (22*$u) (5.5*$u)
  $g.FillPath((New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255,18,21,29))), $tile)
  $g.DrawPath((New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255,44,58,85), [math]::Max(1,1.2*$u))), $tile)

  function Cell($x,$y,$w,$h,$r,$c) {
    $p = RoundRect ($x*$u) ($y*$u) ($w*$u) ($h*$u) ($r*$u)
    $g.FillPath((New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255,$c[0],$c[1],$c[2]))), $p)
  }
  $dim = @(36,43,60); $acc = @(91,141,217); $mid = @(57,65,90)
  Cell 5 5 8 8 1.8 $dim
  Cell 14 5 5 8 1.6 $acc
  Cell 5 14 8 5 1.6 $dim
  Cell 14 14 5 5 1.6 $mid

  $g.Dispose()
  $bmp
}

$pngs = @()
foreach ($sz in 16,24,32,48,64,128,256) {
  $bmp = Draw-Logo $sz
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $pngs += ,@{ size = $sz; data = $ms.ToArray() }
  $bmp.Dispose(); $ms.Dispose()
}

# ICO: 6-byte dir + 16-byte entries + PNG payloads (Vista+ supports PNG in ICO)
$fs = [System.IO.File]::Create("F:\.dev\DevinSucks\NOtANide\app.ico")
$bw = New-Object System.IO.BinaryWriter($fs)
$bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$pngs.Count)
$off = 6 + 16 * $pngs.Count
foreach ($p in $pngs) {
  $b = if ($p.size -ge 256) { 0 } else { $p.size }
  $bw.Write([byte]$b); $bw.Write([byte]$b); $bw.Write([byte]0); $bw.Write([byte]0)
  $bw.Write([uint16]1); $bw.Write([uint16]32)
  $bw.Write([uint32]$p.data.Length); $bw.Write([uint32]$off)
  $off += $p.data.Length
}
foreach ($p in $pngs) { $bw.Write($p.data) }
$bw.Close(); $fs.Close()
"app.ico written: " + (Get-Item "F:\.dev\DevinSucks\NOtANide\app.ico").Length + " bytes"
