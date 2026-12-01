Add-Type -Namespace W -Name U -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr hWnd, EnumProc lpEnumFunc, IntPtr lParam);
public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
'@

$p = Get-Process piko -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $p) { "no piko"; exit }
$main = $p.MainWindowHandle
"main=$main"

$script:kids = @()
$cb = [W.U+EnumProc]{
  param($h, $l)
  $script:kids += $h
  return $true
}
[void][W.U]::EnumChildWindows($main, $cb, [IntPtr]::Zero)

foreach ($k in $script:kids) {
  $vis = [W.U]::IsWindowVisible($k)
  "child $k visible=$vis -> hiding"
  [void][W.U]::ShowWindow($k, 0)
}
