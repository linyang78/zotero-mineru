"""Run a Windows test profile on a private desktop that is never displayed."""

import ctypes as c
import os
import subprocess
import uuid
from ctypes import wintypes as w


class Startup(c.Structure):
    _fields_ = [
        ("cb", w.DWORD), ("lpReserved", w.LPWSTR), ("lpDesktop", w.LPWSTR),
        ("lpTitle", w.LPWSTR), ("positionAndSize", w.DWORD * 7), ("dwFlags", w.DWORD),
        ("wShowWindow", w.WORD), ("cbReserved2", w.WORD), ("lpReserved2", c.c_void_p),
        ("hStdInput", w.HANDLE), ("hStdOutput", w.HANDLE), ("hStdError", w.HANDLE),
    ]


class Process(c.Structure):
    _fields_ = [("process", w.HANDLE), ("thread", w.HANDLE), ("pid", w.DWORD), ("tid", w.DWORD)]


def run_headless(exe, root, timeout, *, real_home=False):
    # subprocess.STARTUPINFO does not expose lpDesktop. SW_HIDE alone can steal focus.
    user = c.WinDLL("user32", use_last_error=True)
    kernel = c.WinDLL("kernel32", use_last_error=True)
    user.CreateDesktopW.restype = kernel.CreateJobObjectW.restype = w.HANDLE

    def check(ok):
        if not ok:
            raise c.WinError(c.get_last_error())
        return ok

    args = [exe, "-headless", "-wait-for-browser", "-no-remote",
            "-profile", root / "profile", "-datadir", root / "data"]
    cmd = c.create_unicode_buffer(subprocess.list2cmdline(args))
    env = dict(os.environ, MOZ_HEADLESS="1", MOZ_NO_REMOTE="1", MOZ_CRASHREPORTER_DISABLE="1",
               MOZ_DISABLE_AUTO_SAFE_MODE="1")
    keys = ["TEMP", "TMP"]
    if not real_home:
        keys.extend(["APPDATA", "LOCALAPPDATA", "USERPROFILE", "HOME"])
    for key in keys:
        folder = root / key
        folder.mkdir(exist_ok=True)
        if folder.is_symlink() or folder.is_junction():
            raise ValueError("Test environment must stay inside the isolated directory")
        env[key] = str(root / key)
    block = c.create_unicode_buffer("\0".join(f"{k}={v}" for k, v in sorted(env.items())) + "\0")
    name = "ZoteroQA_" + uuid.uuid4().hex
    startup = Startup(cb=c.sizeof(Startup), lpDesktop=name, dwFlags=subprocess.STARTF_USESHOWWINDOW)
    process = Process()
    desktop = w.HANDLE(check(user.CreateDesktopW(name, None, None, 0, 0x000F01FF, None)))
    try:
        job = w.HANDLE(check(kernel.CreateJobObjectW(None, None)))
        try:
            # Start suspended so the job contains every child, including on timeout.
            flags = subprocess.CREATE_NO_WINDOW | 0x400 | 0x4
            check(kernel.CreateProcessW(str(exe), cmd, None, None, False, flags, block, str(root),
                                        c.byref(startup), c.byref(process)))
            handle, thread = w.HANDLE(process.process), w.HANDLE(process.thread)
            try:
                if not kernel.AssignProcessToJobObject(job, handle):
                    error = c.WinError(c.get_last_error())
                    kernel.TerminateProcess(handle, 1)
                    raise error
                check(kernel.ResumeThread(thread) != -1)
                if kernel.WaitForSingleObject(handle, timeout * 1000) != 0:
                    raise subprocess.TimeoutExpired(args, timeout)
                code = w.DWORD()
                check(kernel.GetExitCodeProcess(handle, c.byref(code)))
                if code.value:
                    raise subprocess.CalledProcessError(code.value, args)
            finally:
                kernel.TerminateJobObject(job, 1)
                kernel.WaitForSingleObject(handle, 3000)
                kernel.CloseHandle(thread)
                kernel.CloseHandle(handle)
        finally:
            kernel.CloseHandle(job)
    finally:
        user.CloseDesktop(desktop)
