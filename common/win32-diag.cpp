#ifdef _WIN32

#include "win32-diag.h"
#include "ggml.h"

#define WIN32_LEAN_AND_MEAN
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

#include <csignal>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <exception>

#if defined(__GNUC__) || defined(__clang__)
#include <cpuid.h>
#else
#include <intrin.h>
#endif

namespace {

struct win32_os_ver_info {
    ULONG dwOSVersionInfoSize;
    ULONG dwMajorVersion;
    ULONG dwMinorVersion;
    ULONG dwBuildNumber;
    ULONG dwPlatformId;
    WCHAR szCSDVersion[128];
};

typedef LONG (WINAPI * rtl_get_version_fn)(win32_os_ver_info *);
typedef USHORT (WINAPI * rtl_capture_backtrace_fn)(ULONG, ULONG, PVOID *, PULONG);

static INIT_ONCE        g_once = INIT_ONCE_STATIC_INIT;
static CRITICAL_SECTION g_lock;
static HANDLE           g_log_handle = INVALID_HANDLE_VALUE;
static char             g_log_path_utf8[MAX_PATH * 3] = {};
static volatile LONG    g_in_crash = 0;

static void write_raw(const char * data, size_t len) {
    if (g_log_handle == INVALID_HANDLE_VALUE || !data || len == 0) {
        return;
    }
    DWORD written = 0;
    WriteFile(g_log_handle, data, static_cast<DWORD>(len), &written, nullptr);
    FlushFileBuffers(g_log_handle);
}

static void write_fmt(const char * fmt, ...) {
    char buf[4096];
    va_list args;
    va_start(args, fmt);
    int n = vsnprintf(buf, sizeof(buf), fmt, args);
    va_end(args);
    if (n <= 0) {
        return;
    }
    size_t len = static_cast<size_t>(n);
    if (len >= sizeof(buf)) {
        len = sizeof(buf) - 1;
    }
    write_raw(buf, len);
}

static void wide_to_utf8(const wchar_t * w, char * out, size_t out_size) {
    if (!out || out_size == 0) {
        return;
    }
    out[0] = '\0';
    if (!w || !w[0]) {
        return;
    }
    int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, out, static_cast<int>(out_size), nullptr, nullptr);
    if (n <= 0) {
        out[0] = '\0';
    }
}

static void format_module_offset(void * addr, char * out, size_t out_size) {
    HMODULE mod = nullptr;
    if (GetModuleHandleExW(
            GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
            reinterpret_cast<LPCWSTR>(addr),
            &mod) && mod != nullptr) {
        wchar_t wmod[MAX_PATH] = {};
        DWORD len = GetModuleFileNameW(mod, wmod, MAX_PATH);
        if (len > 0) {
            const wchar_t * base = wmod;
            for (const wchar_t * p = wmod; *p; ++p) {
                if (*p == L'\\' || *p == L'/') {
                    base = p + 1;
                }
            }
            char mname[MAX_PATH * 3] = {};
            wide_to_utf8(base, mname, sizeof(mname));
            uintptr_t off = reinterpret_cast<uintptr_t>(addr) - reinterpret_cast<uintptr_t>(mod);
            snprintf(out, out_size, "%s+0x%llx", mname, static_cast<unsigned long long>(off));
            return;
        }
    }
    snprintf(out, out_size, "0x%p", addr);
}

static void cpuid_query(unsigned int leaf, unsigned int subleaf, unsigned int & eax, unsigned int & ebx, unsigned int & ecx, unsigned int & edx) {
#if defined(__GNUC__) || defined(__clang__)
    __cpuid_count(leaf, subleaf, eax, ebx, ecx, edx);
#else
    int regs[4] = {};
    __cpuidex(regs, static_cast<int>(leaf), static_cast<int>(subleaf));
    eax = static_cast<unsigned int>(regs[0]);
    ebx = static_cast<unsigned int>(regs[1]);
    ecx = static_cast<unsigned int>(regs[2]);
    edx = static_cast<unsigned int>(regs[3]);
#endif
}

static unsigned long long read_xcr0() {
#if defined(__GNUC__) || defined(__clang__)
    unsigned int eax = 0;
    unsigned int edx = 0;
    __asm__ volatile("xgetbv" : "=a"(eax), "=d"(edx) : "c"(0));
    return (static_cast<unsigned long long>(edx) << 32) | eax;
#else
    return _xgetbv(0);
#endif
}

static void write_system_header(const wchar_t * exe_path) {
    SYSTEM_INFO si = {};
    GetSystemInfo(&si);

    SYSTEMTIME st = {};
    GetLocalTime(&st);

    char exe_utf8[MAX_PATH * 3] = {};
    wide_to_utf8(exe_path, exe_utf8, sizeof(exe_utf8));

    char cmd_utf8[2048] = {};
    wide_to_utf8(GetCommandLineW(), cmd_utf8, sizeof(cmd_utf8));

    write_fmt("=== llama.cpp Windows Diagnostic Log ===\r\n");
    write_fmt("Time: %04u-%02u-%02u %02u:%02u:%02u.%03u\r\n",
              st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond, st.wMilliseconds);
    write_fmt("PID: %lu\r\n", static_cast<unsigned long>(GetCurrentProcessId()));
    write_fmt("EXE: %s\r\n", exe_utf8);
    write_fmt("CmdLine: %s\r\n", cmd_utf8);

    HMODULE h_ntdll = GetModuleHandleW(L"ntdll.dll");
    auto p_rtl_get_version = h_ntdll
        ? reinterpret_cast<rtl_get_version_fn>(reinterpret_cast<void *>(GetProcAddress(h_ntdll, "RtlGetVersion")))
        : nullptr;
    if (p_rtl_get_version) {
        win32_os_ver_info ver = {};
        ver.dwOSVersionInfoSize = sizeof(ver);
        if (p_rtl_get_version(&ver) == 0) {
            char csd_utf8[256] = {};
            wide_to_utf8(ver.szCSDVersion, csd_utf8, sizeof(csd_utf8));
            write_fmt("OS: Windows %lu.%lu Build %lu (%s)\r\n",
                      static_cast<unsigned long>(ver.dwMajorVersion),
                      static_cast<unsigned long>(ver.dwMinorVersion),
                      static_cast<unsigned long>(ver.dwBuildNumber),
                      csd_utf8[0] ? csd_utf8 : "no service pack");
        }
    }

    MEMORYSTATUSEX ms = {};
    ms.dwLength = sizeof(ms);
    if (GlobalMemoryStatusEx(&ms)) {
        write_fmt("RAM: %llu MiB total, %llu MiB available\r\n",
                  static_cast<unsigned long long>(ms.ullTotalPhys / (1024ULL * 1024ULL)),
                  static_cast<unsigned long long>(ms.ullAvailPhys / (1024ULL * 1024ULL)));
    }

    unsigned int max_leaf = 0, eax = 0, ebx = 0, ecx = 0, edx = 0;
    cpuid_query(0, 0, max_leaf, ebx, ecx, edx);

    unsigned int max_ext = 0;
    cpuid_query(0x80000000u, 0, max_ext, ebx, ecx, edx);
    char brand[49] = {};
    if (max_ext >= 0x80000004u) {
        unsigned int * b = reinterpret_cast<unsigned int *>(brand);
        cpuid_query(0x80000002u, 0, b[0], b[1], b[2], b[3]);
        cpuid_query(0x80000003u, 0, b[4], b[5], b[6], b[7]);
        cpuid_query(0x80000004u, 0, b[8], b[9], b[10], b[11]);
    }
    const char * brand_trimmed = brand;
    while (*brand_trimmed == ' ') {
        ++brand_trimmed;
    }

    bool sse42 = false, avx = false, f16c = false, fma = false, osxsave = false;
    bool avx2 = false, bmi2 = false;
    unsigned long long xcr0 = 0;

    if (max_leaf >= 1) {
        cpuid_query(1, 0, eax, ebx, ecx, edx);
        sse42   = (ecx & (1u << 20)) != 0;
        osxsave = (ecx & (1u << 27)) != 0;
        avx     = (ecx & (1u << 28)) != 0;
        f16c    = (ecx & (1u << 29)) != 0;
        fma     = (ecx & (1u << 12)) != 0;
        if (osxsave) {
            xcr0 = read_xcr0();
        }
    }
    if (max_leaf >= 7) {
        cpuid_query(7, 0, eax, ebx, ecx, edx);
        avx2 = (ebx & (1u << 5)) != 0;
        bmi2 = (ebx & (1u << 8)) != 0;
    }
    bool os_avx = osxsave && ((xcr0 & 0x6ULL) == 0x6ULL);

    write_fmt("CPU: %s (cores=%lu, SSE42=%d AVX=%d F16C=%d FMA=%d AVX2=%d BMI2=%d OSXSAVE=%d XCR0=0x%llx OS_AVX=%d)\r\n",
              brand_trimmed[0] ? brand_trimmed : "unknown",
              static_cast<unsigned long>(si.dwNumberOfProcessors),
              sse42 ? 1 : 0, avx ? 1 : 0, f16c ? 1 : 0, fma ? 1 : 0,
              avx2 ? 1 : 0, bmi2 ? 1 : 0, osxsave ? 1 : 0, xcr0, os_avx ? 1 : 0);

    HMODULE h_msvcrt = GetModuleHandleW(L"msvcrt.dll");
    HMODULE h_ucrt   = GetModuleHandleW(L"ucrtbase.dll");
    write_fmt("CRT: msvcrt=%s ucrtbase=%s\r\n",
              h_msvcrt ? "loaded" : "no",
              h_ucrt ? "loaded" : "no");
    write_fmt("========================================\r\n");
}

static const char * exception_name(DWORD code) {
    switch (code) {
        case EXCEPTION_ACCESS_VIOLATION:         return "EXCEPTION_ACCESS_VIOLATION";
        case EXCEPTION_ARRAY_BOUNDS_EXCEEDED:    return "EXCEPTION_ARRAY_BOUNDS_EXCEEDED";
        case EXCEPTION_BREAKPOINT:               return "EXCEPTION_BREAKPOINT";
        case EXCEPTION_DATATYPE_MISALIGNMENT:    return "EXCEPTION_DATATYPE_MISALIGNMENT";
        case EXCEPTION_FLT_DENORMAL_OPERAND:     return "EXCEPTION_FLT_DENORMAL_OPERAND";
        case EXCEPTION_FLT_DIVIDE_BY_ZERO:       return "EXCEPTION_FLT_DIVIDE_BY_ZERO";
        case EXCEPTION_FLT_INEXACT_RESULT:       return "EXCEPTION_FLT_INEXACT_RESULT";
        case EXCEPTION_FLT_INVALID_OPERATION:    return "EXCEPTION_FLT_INVALID_OPERATION";
        case EXCEPTION_FLT_OVERFLOW:             return "EXCEPTION_FLT_OVERFLOW";
        case EXCEPTION_FLT_STACK_CHECK:          return "EXCEPTION_FLT_STACK_CHECK";
        case EXCEPTION_FLT_UNDERFLOW:            return "EXCEPTION_FLT_UNDERFLOW";
        case EXCEPTION_ILLEGAL_INSTRUCTION:      return "EXCEPTION_ILLEGAL_INSTRUCTION";
        case EXCEPTION_IN_PAGE_ERROR:            return "EXCEPTION_IN_PAGE_ERROR";
        case EXCEPTION_INT_DIVIDE_BY_ZERO:       return "EXCEPTION_INT_DIVIDE_BY_ZERO";
        case EXCEPTION_INT_OVERFLOW:             return "EXCEPTION_INT_OVERFLOW";
        case EXCEPTION_INVALID_DISPOSITION:      return "EXCEPTION_INVALID_DISPOSITION";
        case EXCEPTION_NONCONTINUABLE_EXCEPTION: return "EXCEPTION_NONCONTINUABLE_EXCEPTION";
        case EXCEPTION_PRIV_INSTRUCTION:         return "EXCEPTION_PRIV_INSTRUCTION";
        case EXCEPTION_STACK_OVERFLOW:           return "EXCEPTION_STACK_OVERFLOW";
        case 0x20474343u:                        return "GCC_CPP_UNHANDLED_EXCEPTION";
        case 0xE06D7363u:                        return "CPP_UNHANDLED_EXCEPTION";
        default:                                 return "UNKNOWN_EXCEPTION";
    }
}

static void write_backtrace() {
    HMODULE h_k32 = GetModuleHandleW(L"kernel32.dll");
    auto p_backtrace = h_k32
        ? reinterpret_cast<rtl_capture_backtrace_fn>(reinterpret_cast<void *>(GetProcAddress(h_k32, "RtlCaptureStackBackTrace")))
        : nullptr;
    if (!p_backtrace) {
        write_fmt("Backtrace: RtlCaptureStackBackTrace unavailable\r\n");
        return;
    }
    void * frames[32] = {};
    USHORT count = p_backtrace(0, 32, frames, nullptr);
    write_fmt("Backtrace (%u frames):\r\n", static_cast<unsigned>(count));
    for (USHORT i = 0; i < count; ++i) {
        char loc[MAX_PATH * 3 + 32] = {};
        format_module_offset(frames[i], loc, sizeof(loc));
        write_fmt("  #%02u: 0x%p (%s)\r\n", static_cast<unsigned>(i), frames[i], loc);
    }
}

static void notify_stderr_crash(const char * summary) {
    HANDLE h_err = GetStdHandle(STD_ERROR_HANDLE);
    if (h_err == INVALID_HANDLE_VALUE || h_err == nullptr) {
        return;
    }
    char msg[MAX_PATH * 3 + 256];
    int n = snprintf(msg, sizeof(msg),
                     "\r\n[llama.cpp] Fatal crash (%s). Diagnostic log saved to: %s\r\n",
                     summary,
                     g_log_path_utf8[0] ? g_log_path_utf8 : "(unavailable)");
    if (n > 0) {
        DWORD written = 0;
        size_t len = static_cast<size_t>(n);
        if (len >= sizeof(msg)) {
            len = sizeof(msg) - 1;
        }
        WriteFile(h_err, msg, static_cast<DWORD>(len), &written, nullptr);
    }
}

static LONG WINAPI unhandled_exception_filter(EXCEPTION_POINTERS * ep) {
    if (InterlockedExchange(&g_in_crash, 1) != 0) {
        return EXCEPTION_EXECUTE_HANDLER;
    }

    EnterCriticalSection(&g_lock);
    const DWORD code = (ep && ep->ExceptionRecord) ? ep->ExceptionRecord->ExceptionCode : 0;
    const void * addr = (ep && ep->ExceptionRecord) ? ep->ExceptionRecord->ExceptionAddress : nullptr;
    char loc[MAX_PATH * 3 + 32] = {};
    if (addr) {
        format_module_offset(const_cast<void *>(addr), loc, sizeof(loc));
    } else {
        snprintf(loc, sizeof(loc), "unknown");
    }

    write_fmt("\r\n=== CRASH (SEH) ===\r\n");
    write_fmt("Exception: 0x%08lX (%s)\r\n", static_cast<unsigned long>(code), exception_name(code));
    write_fmt("Address:   0x%p (%s)\r\n", addr, loc);

    if (ep && ep->ExceptionRecord &&
        (code == EXCEPTION_ACCESS_VIOLATION || code == EXCEPTION_IN_PAGE_ERROR) &&
        ep->ExceptionRecord->NumberParameters >= 2) {
        ULONG_PTR op = ep->ExceptionRecord->ExceptionInformation[0];
        ULONG_PTR target = ep->ExceptionRecord->ExceptionInformation[1];
        const char * op_str = op == 0 ? "read" : (op == 1 ? "write" : (op == 8 ? "DEP" : "other"));
        write_fmt("Detail:    %s at 0x%llx\r\n", op_str, static_cast<unsigned long long>(target));
    }

#if defined(_M_X64) || defined(__x86_64__)
    if (ep && ep->ContextRecord) {
        const CONTEXT * c = ep->ContextRecord;
        write_fmt("Registers: RIP=0x%016llx RSP=0x%016llx RBP=0x%016llx EFlags=0x%08lx\r\n",
                  static_cast<unsigned long long>(c->Rip),
                  static_cast<unsigned long long>(c->Rsp),
                  static_cast<unsigned long long>(c->Rbp),
                  static_cast<unsigned long>(c->EFlags));
        write_fmt("           RAX=0x%016llx RBX=0x%016llx RCX=0x%016llx RDX=0x%016llx\r\n",
                  static_cast<unsigned long long>(c->Rax),
                  static_cast<unsigned long long>(c->Rbx),
                  static_cast<unsigned long long>(c->Rcx),
                  static_cast<unsigned long long>(c->Rdx));
        write_fmt("           RSI=0x%016llx RDI=0x%016llx R8 =0x%016llx R9 =0x%016llx\r\n",
                  static_cast<unsigned long long>(c->Rsi),
                  static_cast<unsigned long long>(c->Rdi),
                  static_cast<unsigned long long>(c->R8),
                  static_cast<unsigned long long>(c->R9));
        write_fmt("           R10=0x%016llx R11=0x%016llx R12=0x%016llx R13=0x%016llx\r\n",
                  static_cast<unsigned long long>(c->R10),
                  static_cast<unsigned long long>(c->R11),
                  static_cast<unsigned long long>(c->R12),
                  static_cast<unsigned long long>(c->R13));
        write_fmt("           R14=0x%016llx R15=0x%016llx\r\n",
                  static_cast<unsigned long long>(c->R14),
                  static_cast<unsigned long long>(c->R15));
    }
#endif

    write_backtrace();
    LeaveCriticalSection(&g_lock);

    notify_stderr_crash(exception_name(code));
    return EXCEPTION_EXECUTE_HANDLER;
}

static void signal_crash_handler(int sig) {
    if (InterlockedExchange(&g_in_crash, 1) != 0) {
        _exit(128 + sig);
    }

    const char * name = "SIGNAL";
    switch (sig) {
        case SIGABRT: name = "SIGABRT"; break;
        case SIGSEGV: name = "SIGSEGV"; break;
        case SIGILL:  name = "SIGILL";  break;
        case SIGFPE:  name = "SIGFPE";  break;
    }

    EnterCriticalSection(&g_lock);
    write_fmt("\r\n=== CRASH (%s, sig=%d) ===\r\n", name, sig);
    write_backtrace();
    LeaveCriticalSection(&g_lock);

    notify_stderr_crash(name);
    _exit(128 + sig);
}

static void terminate_crash_handler() {
    if (InterlockedExchange(&g_in_crash, 1) != 0) {
        _exit(1);
    }

    const char * what = "unknown C++ exception";
    if (auto ep = std::current_exception()) {
        try {
            std::rethrow_exception(ep);
        } catch (const std::exception & e) {
            what = e.what();
        } catch (...) {
            what = "non-std::exception";
        }
    }

    EnterCriticalSection(&g_lock);
    write_fmt("\r\n=== CRASH (std::terminate) ===\r\n");
    write_fmt("Reason: %s\r\n", what ? what : "(null)");
    write_backtrace();
    LeaveCriticalSection(&g_lock);

    notify_stderr_crash("std::terminate");
    _exit(1);
}

static void invalid_param_handler(
        const wchar_t * expr,
        const wchar_t * func,
        const wchar_t * file,
        unsigned int line,
        uintptr_t /*reserved*/) {
    EnterCriticalSection(&g_lock);
    char expr_u8[256] = {}, func_u8[256] = {}, file_u8[512] = {};
    wide_to_utf8(expr, expr_u8, sizeof(expr_u8));
    wide_to_utf8(func, func_u8, sizeof(func_u8));
    wide_to_utf8(file, file_u8, sizeof(file_u8));
    write_fmt("\r\n=== CRT INVALID PARAMETER ===\r\n");
    write_fmt("Expr: %s\r\nFunc: %s\r\nFile: %s:%u\r\n",
              expr_u8[0] ? expr_u8 : "(none)",
              func_u8[0] ? func_u8 : "(none)",
              file_u8[0] ? file_u8 : "(none)",
              line);
    write_backtrace();
    LeaveCriticalSection(&g_lock);
}

static HANDLE try_open_log(const wchar_t * path) {
    HANDLE h = CreateFileW(
        path,
        GENERIC_WRITE,
        FILE_SHARE_READ | FILE_SHARE_WRITE,
        nullptr,
        CREATE_ALWAYS,
        FILE_ATTRIBUTE_NORMAL,
        nullptr);
    if (h != INVALID_HANDLE_VALUE) {
        wide_to_utf8(path, g_log_path_utf8, sizeof(g_log_path_utf8));
    }
    return h;
}

static BOOL CALLBACK init_once_cb(PINIT_ONCE /*once*/, PVOID /*param*/, PVOID * /*ctx*/) {
    InitializeCriticalSection(&g_lock);

    wchar_t exe_path[MAX_PATH] = {};
    DWORD exe_len = GetModuleFileNameW(nullptr, exe_path, MAX_PATH);
    wchar_t stem[MAX_PATH] = L"llama";

    if (exe_len > 0) {
        const wchar_t * file = exe_path;
        for (const wchar_t * p = exe_path; *p; ++p) {
            if (*p == L'\\' || *p == L'/') {
                file = p + 1;
            }
        }
        wcsncpy(stem, file, MAX_PATH - 1);
        stem[MAX_PATH - 1] = L'\0';
        wchar_t * dot = wcsrchr(stem, L'.');
        if (dot) {
            *dot = L'\0';
        }

        // Try <exe_dir>\<exe_stem>-diag.log
        wchar_t cand[MAX_PATH] = {};
        size_t dir_len = static_cast<size_t>(file - exe_path);
        if (dir_len + wcslen(stem) + 16 < MAX_PATH) {
            wcsncpy(cand, exe_path, dir_len);
            cand[dir_len] = L'\0';
            _snwprintf(cand + dir_len, MAX_PATH - dir_len, L"%ls-diag.log", stem);
            g_log_handle = try_open_log(cand);
        }
    }

    if (g_log_handle == INVALID_HANDLE_VALUE) {
        wchar_t tmp_dir[MAX_PATH] = {};
        DWORD tlen = GetTempPathW(MAX_PATH, tmp_dir);
        if (tlen > 0 && tlen + wcslen(stem) + 16 < MAX_PATH) {
            wchar_t cand[MAX_PATH] = {};
            _snwprintf(cand, MAX_PATH, L"%ls%ls-diag.log", tmp_dir, stem);
            g_log_handle = try_open_log(cand);
        }
    }

    if (g_log_handle != INVALID_HANDLE_VALUE) {
        write_system_header(exe_path);
    }

    typedef void (* invalid_param_fn)(const wchar_t *, const wchar_t *, const wchar_t *, unsigned int, uintptr_t);
    typedef invalid_param_fn (__cdecl * set_invalid_param_fn)(invalid_param_fn);

    SetUnhandledExceptionFilter(unhandled_exception_filter);
    std::set_terminate(terminate_crash_handler);
    std::signal(SIGABRT, signal_crash_handler);
    std::signal(SIGSEGV, signal_crash_handler);
    std::signal(SIGILL, signal_crash_handler);
    std::signal(SIGFPE, signal_crash_handler);

    HMODULE h_crt = GetModuleHandleW(L"ucrtbase.dll");
    if (!h_crt) {
        h_crt = GetModuleHandleW(L"msvcrt.dll");
    }
    if (h_crt) {
        auto p_set_iph = reinterpret_cast<set_invalid_param_fn>(
            reinterpret_cast<void *>(GetProcAddress(h_crt, "_set_invalid_parameter_handler")));
        if (p_set_iph) {
            p_set_iph(invalid_param_handler);
        }
    }

    return TRUE;
}

struct win32_diag_auto_installer {
    win32_diag_auto_installer() {
        win32_diag_init();
    }
};

static win32_diag_auto_installer g_auto_installer;

} // namespace

void win32_diag_init() {
    InitOnceExecuteOnce(&g_once, init_once_cb, nullptr, nullptr);
}

void win32_diag_checkpoint(const char * stage) {
    win32_diag_init();
    if (!stage || g_log_handle == INVALID_HANDLE_VALUE) {
        return;
    }
    EnterCriticalSection(&g_lock);
    SYSTEMTIME st = {};
    GetLocalTime(&st);
    write_fmt("[%02u:%02u:%02u.%03u] [STEP] %s\r\n",
              st.wHour, st.wMinute, st.wSecond, st.wMilliseconds, stage);
    LeaveCriticalSection(&g_lock);
}

void win32_diag_log(int level, const char * text) {
    win32_diag_init();
    if (!text || !text[0] || g_log_handle == INVALID_HANDLE_VALUE) {
        return;
    }
    char tag = 'O';
    switch (level) {
        case GGML_LOG_LEVEL_DEBUG: tag = 'D'; break;
        case GGML_LOG_LEVEL_INFO:  tag = 'I'; break;
        case GGML_LOG_LEVEL_WARN:  tag = 'W'; break;
        case GGML_LOG_LEVEL_ERROR: tag = 'E'; break;
        case GGML_LOG_LEVEL_CONT:  tag = 'C'; break;
        default:                   tag = 'O'; break;
    }
    EnterCriticalSection(&g_lock);
    size_t len = strlen(text);
    bool has_nl = len > 0 && text[len - 1] == '\n';
    write_fmt("[%c] %s%s", tag, text, has_nl ? "" : "\r\n");
    LeaveCriticalSection(&g_lock);
}

const char * win32_diag_log_path() {
    win32_diag_init();
    return g_log_path_utf8;
}

uint64_t win32_diag_total_phys_bytes() {
    MEMORYSTATUSEX ms = {};
    ms.dwLength = sizeof(ms);
    return GlobalMemoryStatusEx(&ms) ? static_cast<uint64_t>(ms.ullTotalPhys) : 0;
}

#endif // _WIN32
