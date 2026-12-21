param([int]$px=1558,[int]$py=413,[int]$dx=72,[int]$dy=96)
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
Add-Type '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern void mouse_event(uint f,uint x,uint y,uint d,int i);' -Name U32 -Namespace W
[System.Windows.Forms.Cursor]::Position=[System.Drawing.Point]::new($px,$py)
Start-Sleep -Milliseconds 250
[W.U32]::mouse_event(2,0,0,0,0)
Start-Sleep -Milliseconds 700
foreach($i in 1..12){ [System.Windows.Forms.Cursor]::Position=[System.Drawing.Point]::new($px+($dx*$i/12),$py+($dy*$i/12)); Start-Sleep -Milliseconds 30 }
Start-Sleep -Milliseconds 400
[W.U32]::mouse_event(4,0,0,0,0)
"done"
