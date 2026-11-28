param(
  [Parameter(Mandatory = $true)]
  [string]$PrinterName,

  [Parameter(Mandatory = $true)]
  [string]$FilePath
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $FilePath)) {
  Write-Error "Print payload file not found: $FilePath"
  exit 2
}

$code = @"
using System;
using System.Runtime.InteropServices;

public class RawPrinterHelper {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFOW {
    [MarshalAs(UnmanagedType.LPWStr)]
    public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)]
    public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)]
    public string pDataType;
  }

  [DllImport("winspool.Drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);

  [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool ClosePrinter(IntPtr hPrinter);

  [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool StartDocPrinter(IntPtr hPrinter, Int32 level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOW di);

  [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool EndDocPrinter(IntPtr hPrinter);

  [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool StartPagePrinter(IntPtr hPrinter);

  [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool EndPagePrinter(IntPtr hPrinter);

  [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, Int32 dwCount, out Int32 dwWritten);

  public static bool SendBytesToPrinter(string szPrinterName, byte[] bytes, out int lastError, out int bytesWritten) {
    lastError = 0;
    bytesWritten = 0;
    IntPtr hPrinter = IntPtr.Zero;
    IntPtr pUnmanagedBytes = IntPtr.Zero;
    DOCINFOW di = new DOCINFOW();
    di.pDocName = "PriceTagPro RAW ZPL Label";
    di.pDataType = "RAW";

    try {
      if (!OpenPrinter(szPrinterName, out hPrinter, IntPtr.Zero)) {
        lastError = Marshal.GetLastWin32Error();
        return false;
      }
      if (!StartDocPrinter(hPrinter, 1, di)) {
        lastError = Marshal.GetLastWin32Error();
        return false;
      }
      if (!StartPagePrinter(hPrinter)) {
        lastError = Marshal.GetLastWin32Error();
        EndDocPrinter(hPrinter);
        return false;
      }

      pUnmanagedBytes = Marshal.AllocCoTaskMem(bytes.Length);
      Marshal.Copy(bytes, 0, pUnmanagedBytes, bytes.Length);

      bool success = WritePrinter(hPrinter, pUnmanagedBytes, bytes.Length, out bytesWritten);
      if (!success) {
        lastError = Marshal.GetLastWin32Error();
      }

      EndPagePrinter(hPrinter);
      EndDocPrinter(hPrinter);
      return success;
    } finally {
      if (pUnmanagedBytes != IntPtr.Zero) {
        Marshal.FreeCoTaskMem(pUnmanagedBytes);
      }
      if (hPrinter != IntPtr.Zero) {
        ClosePrinter(hPrinter);
      }
    }
  }
}
"@

Add-Type -TypeDefinition $code -Language CSharp

$bytes = [System.IO.File]::ReadAllBytes($FilePath)
$errCode = 0
$written = 0
$ok = [RawPrinterHelper]::SendBytesToPrinter($PrinterName, $bytes, [ref]$errCode, [ref]$written)

if (-not $ok) {
  Write-Error "Failed to send RAW print job to '$PrinterName' (Win32 error $errCode)."
  exit 1
}

Write-Output "Sent $written bytes to '$PrinterName'"
