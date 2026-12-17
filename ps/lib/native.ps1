# native.ps1 - P/Invoke helpers (Add-Type C#). ASCII only. Nothing is written to disk by this code.
#   DcNative.RunPiped(...)   run a command line and capture stdout+stderr through an ANONYMOUS PIPE (no temp file).
#                            unelevated=true: duplicate the desktop shell's token and CreateProcessWithTokenW
#                            (used for winget 0x8A15007D "user-scope package" retries).
#   DcNative.Launch(cmd)     CreateProcessW with a raw command line, do not wait (old subprocess.Popen(str)).
#   DcNative.WhoUses(files)  Restart Manager: names of the programs that hold these files (reads only).
# Add-Type needs 1-2 s the first time in a process; Initialize-DcNative is idempotent and thread-safe.

$global:DcNativeSource = @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

public static class DcNative
{
    [StructLayout(LayoutKind.Sequential)]
    struct SECURITY_ATTRIBUTES { public int nLength; public IntPtr lpSecurityDescriptor; public int bInheritHandle; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO
    {
        public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }

    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CreatePipe(out IntPtr hRead, out IntPtr hWrite, ref SECURITY_ATTRIBUTES sa, int size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetHandleInformation(IntPtr h, int mask, int flags);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateFile(string name, uint access, uint share, ref SECURITY_ATTRIBUTES sa, uint disp, uint flags, IntPtr tmpl);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcess(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessWithTokenW(IntPtr token, int logon, string app, StringBuilder cmd, uint flags, IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr h, uint ms);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr h, uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr hProc, uint access, out IntPtr hTok);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool DuplicateTokenEx(IntPtr tok, uint access, IntPtr attrs, int impLevel, int type, out IntPtr dup);

    const uint CREATE_NO_WINDOW = 0x08000000, CREATE_UNICODE_ENVIRONMENT = 0x400;
    const int STARTF_USESHOWWINDOW = 1, STARTF_USESTDHANDLES = 0x100;
    const int HANDLE_FLAG_INHERIT = 1;

    // the desktop shell's token, duplicated into a primary token (IntPtr.Zero when it cannot be had)
    static IntPtr ShellToken()
    {
        IntPtr hwnd = GetShellWindow();
        if (hwnd == IntPtr.Zero) return IntPtr.Zero;
        int pid; GetWindowThreadProcessId(hwnd, out pid);
        IntPtr hp = OpenProcess(0x1000, false, pid);   // PROCESS_QUERY_LIMITED_INFORMATION
        if (hp == IntPtr.Zero) return IntPtr.Zero;
        try
        {
            IntPtr ht;
            if (!OpenProcessToken(hp, 0x2, out ht)) return IntPtr.Zero;   // TOKEN_DUPLICATE
            try
            {
                IntPtr dup;
                uint access = 0x8 | 0x1 | 0x2 | 0x80 | 0x100;   // QUERY | ASSIGN_PRIMARY | DUPLICATE | ADJUST_DEFAULT | ADJUST_SESSIONID
                if (!DuplicateTokenEx(ht, access, IntPtr.Zero, 2, 1, out dup)) return IntPtr.Zero;   // SecurityImpersonation, TokenPrimary
                return dup;
            }
            finally { CloseHandle(ht); }
        }
        finally { CloseHandle(hp); }
    }

    // Returns 0 = ran (exitCode/output valid), 1 = cannot get the shell token, 2 = CreateProcess failed (lastError set), 3 = pipe failure.
    public static int RunPiped(bool unelevated, string cmdLine, string workDir, int timeoutMs, out uint exitCode, out byte[] output, out int lastError)
    {
        exitCode = 0; output = new byte[0]; lastError = 0;
        IntPtr tok = IntPtr.Zero;
        if (unelevated) { tok = ShellToken(); if (tok == IntPtr.Zero) return 1; }
        SECURITY_ATTRIBUTES sa = new SECURITY_ATTRIBUTES();
        sa.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)); sa.bInheritHandle = 1;
        if (string.IsNullOrEmpty(workDir)) workDir = null;
        IntPtr rd, wr, nul = new IntPtr(-1);
        if (!CreatePipe(out rd, out wr, ref sa, 0)) { lastError = Marshal.GetLastWin32Error(); if (tok != IntPtr.Zero) CloseHandle(tok); return 3; }
        SetHandleInformation(rd, HANDLE_FLAG_INHERIT, 0);   // the read end must not leak into the child
        nul = CreateFile("NUL", 0x80000000, 3, ref sa, 3, 0, IntPtr.Zero);   // GENERIC_READ, share R|W, OPEN_EXISTING
        STARTUPINFO si = new STARTUPINFO();
        si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
        si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW; si.wShowWindow = 0;
        si.hStdInput = nul; si.hStdOutput = wr; si.hStdError = wr;
        PROCESS_INFORMATION pi;
        StringBuilder cl = new StringBuilder(cmdLine);
        bool ok;
        uint flags = CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT;
        if (unelevated) ok = CreateProcessWithTokenW(tok, 0, null, cl, flags, IntPtr.Zero, workDir, ref si, out pi);
        else ok = CreateProcess(null, cl, IntPtr.Zero, IntPtr.Zero, true, flags, IntPtr.Zero, workDir, ref si, out pi);
        if (!ok) lastError = Marshal.GetLastWin32Error();
        CloseHandle(wr);                       // the parent must close its copy or the reader never sees EOF
        if (nul != new IntPtr(-1)) CloseHandle(nul);
        if (tok != IntPtr.Zero) CloseHandle(tok);
        if (!ok) { CloseHandle(rd); return 2; }

        MemoryStream ms = new MemoryStream();
        SafeFileHandle sfh = new SafeFileHandle(rd, true);
        Thread t = new Thread(delegate ()
        {
            try
            {
                using (FileStream fs = new FileStream(sfh, FileAccess.Read, 4096, false))
                {
                    byte[] buf = new byte[8192]; int n;
                    while ((n = fs.Read(buf, 0, buf.Length)) > 0) { lock (ms) { if (ms.Length < 4 * 1024 * 1024) ms.Write(buf, 0, n); } }
                }
            }
            catch (Exception) { }
        });
        t.IsBackground = true; t.Start();
        uint w = WaitForSingleObject(pi.hProcess, timeoutMs <= 0 ? 0xFFFFFFFF : (uint)timeoutMs);
        if (w != 0) { TerminateProcess(pi.hProcess, 1); WaitForSingleObject(pi.hProcess, 5000); }
        GetExitCodeProcess(pi.hProcess, out exitCode);
        t.Join(5000);
        CloseHandle(pi.hProcess); CloseHandle(pi.hThread);
        lock (ms) { output = ms.ToArray(); }
        return 0;
    }

    // Start a raw command line and do not wait. Returns the pid (0 = failed; lastError set).
    public static int Launch(string cmdLine, string workDir, out int lastError)
    {
        lastError = 0;
        if (string.IsNullOrEmpty(workDir)) workDir = null;
        STARTUPINFO si = new STARTUPINFO(); si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
        PROCESS_INFORMATION pi;
        StringBuilder cl = new StringBuilder(cmdLine);
        if (!CreateProcess(null, cl, IntPtr.Zero, IntPtr.Zero, false, CREATE_UNICODE_ENVIRONMENT, IntPtr.Zero, workDir, ref si, out pi))
        { lastError = Marshal.GetLastWin32Error(); return 0; }
        CloseHandle(pi.hProcess); CloseHandle(pi.hThread);
        return pi.dwProcessId;
    }

    // ---- Restart Manager (read only: nothing is stopped) ----
    [StructLayout(LayoutKind.Sequential)] struct RM_UNIQUE_PROCESS { public int dwProcessId; public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct RM_PROCESS_INFO
    {
        public RM_UNIQUE_PROCESS Process;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string strAppName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string strServiceShortName;
        public int ApplicationType; public uint AppStatus; public uint TSSessionId;
        [MarshalAs(UnmanagedType.Bool)] public bool bRestartable;
    }
    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint h, int flags, StringBuilder key);
    [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint h);
    [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
    static extern int RmRegisterResources(uint h, uint nFiles, string[] files, uint nApps, IntPtr apps, uint nSvc, string[] svc);
    [DllImport("rstrtmgr.dll")]
    static extern int RmGetList(uint h, out uint needed, ref uint count, [In, Out] RM_PROCESS_INFO[] info, out uint reasons);

    public static string[] WhoUses(string[] files)
    {
        List<string> names = new List<string>();
        if (files == null || files.Length == 0) return names.ToArray();
        uint h; StringBuilder key = new StringBuilder(64);
        if (RmStartSession(out h, 0, key) != 0) return names.ToArray();
        try
        {
            if (RmRegisterResources(h, (uint)files.Length, files, 0, IntPtr.Zero, 0, null) != 0) return names.ToArray();
            uint need = 0, n = 0, reasons;
            int rc = RmGetList(h, out need, ref n, null, out reasons);
            if ((rc != 0 && rc != 234) || need == 0) return names.ToArray();   // 234 = ERROR_MORE_DATA
            RM_PROCESS_INFO[] buf = new RM_PROCESS_INFO[need];
            n = need;
            if (RmGetList(h, out need, ref n, buf, out reasons) != 0) return names.ToArray();
            for (int i = 0; i < n; i++)
            {
                string nm = !string.IsNullOrEmpty(buf[i].strAppName) ? buf[i].strAppName : (!string.IsNullOrEmpty(buf[i].strServiceShortName) ? buf[i].strServiceShortName : "PID " + buf[i].Process.dwProcessId);
                if (!names.Contains(nm)) names.Add(nm);
            }
        }
        finally { RmEndSession(h); }
        return names.ToArray();
    }
}
'@

$global:DcNativeLock = New-Object object

function Initialize-DcNative {
    if ('DcNative' -as [type]) { return }
    [System.Threading.Monitor]::Enter($global:DcNativeLock)
    try {
        if ('DcNative' -as [type]) { return }
        try { Add-Type -TypeDefinition $global:DcNativeSource -Language CSharp -ErrorAction Stop }
        catch { if (-not ('DcNative' -as [type])) { throw } }   # another runspace won the race
    } finally { [System.Threading.Monitor]::Exit($global:DcNativeLock) }
}

# Run a command line through an anonymous pipe. Returns @{ rc; out(bytes); status } ; status: ok | no-shell-token | create-failed | pipe-failed
function Invoke-DcPiped {
    param([string]$CmdLine, [switch]$Unelevated, [int]$TimeoutSec = 3600, [string]$WorkDir = $null)
    Initialize-DcNative
    [uint32]$rc = 0; $bytes = $null; [int]$le = 0
    $st = [DcNative]::RunPiped([bool]$Unelevated, $CmdLine, $WorkDir, ($TimeoutSec * 1000), [ref]$rc, [ref]$bytes, [ref]$le)
    $status = switch ($st) { 0 { 'ok' } 1 { 'no-shell-token' } 2 { 'create-failed' } default { 'pipe-failed' } }
    return @{ rc = [int64]$rc; out = $bytes; status = $status; lastError = $le }
}

function Get-DcWhoUses {
    param([string[]]$Files)
    Initialize-DcNative
    try { return @([DcNative]::WhoUses($Files)) } catch { return @() }
}
