# llama.cpp (Windows 7 SP1 x64 Port)

![llama.cpp](https://raw.githubusercontent.com/ggml-org/llama-brand/refs/heads/master/logo/svg/cover/llama-cpp/cover-llama-cpp-dark.svg)

<div align="center">

<b>LLM inference in C/C++ - ported for Windows 7 SP1 x64 and Chrome 109</b>

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![Win7 Release](https://img.shields.io/github/v/release/majordark8139/llama.cpp?color=brightgreen&label=win7%20release)](https://github.com/majordark8139/llama.cpp/releases)
[![Win7 Build](https://img.shields.io/github/actions/workflow/status/majordark8139/llama.cpp/build-win7.yml?branch=win7&label=Windows%207%20x64)](https://github.com/majordark8139/llama.cpp/actions/workflows/build-win7.yml)
[![Upstream](https://img.shields.io/badge/upstream-ggml--org%2Fllama.cpp-blue)](https://github.com/ggml-org/llama.cpp)

[Win7 Releases](https://github.com/majordark8139/llama.cpp/releases) / [Upstream llama.cpp](https://github.com/ggml-org/llama.cpp) / [ggml](https://github.com/ggml-org/ggml) / [ops](docs/ops.md) / [llama-server REST API](https://github.com/ggml-org/llama.cpp/issues/9291)

</div>

## Description

This fork ports [`ggml-org/llama.cpp`](https://github.com/ggml-org/llama.cpp) to run natively on **Windows 7 SP1 (64-bit)** without requiring Windows 8/10+ runtime DLLs (`ucrtbase.dll`, `api-ms-win-*`, `vcruntime140.dll`) or modern browsers beyond **Chrome 109** (the final Chrome release for Windows 7).

The main goal of `llama.cpp` is to enable LLM (and MLLM) inference with minimal setup and strong performance locally on CPU hardware. The project is built on top of the [ggml](https://github.com/ggml-org/ggml) library.

### What changed for Windows 7

- **Windows 7 SP1 static MINGW64 build**: Links only inbox Windows 7 DLLs (`advapi32.dll`, `bcrypt.dll`, `crypt32.dll`, `kernel32.dll`, `msvcrt.dll`, `ntdll.dll`, `ws2_32.dll`) via `_WIN32_WINNT=0x0601`. Verified across all 23 binaries in CI.
- **Win32 & CRT compatibility fixes**: Replaced Win8+ file/address APIs in [`vendor/cpp-httplib`](vendor/cpp-httplib/httplib.cpp) (`CreateFile2`, `CreateFileMappingFromApp`, `MapViewOfFileFromApp`, `GetAddrInfoExCancel`) with Windows 7 equivalents, and fixed `_O_U8TEXT` stdin crashes on `msvcrt.dll` in [`common/console.cpp`](common/console.cpp).
- **Low-RAM Windows tuning (`<= 6 GiB` RAM)**: On Windows systems with 6 GiB or less physical RAM (e.g. 4 GB Windows 7 laptops), defaults to `--no-repack` (`mmap`-backed weights instead of duplicating weights into private heap), `-c 2048`, `-b 512 -ub 256`, `-cram 0`, `-np 1`, `--models-max 1`, and fixes [`common/fit.cpp`](common/fit.cpp) CPU-only fitting to use `ullAvailPhys` instead of total installed RAM. All flags remain overridable on CLI.
- **Chrome 109 Web UI compatibility, OLED black mode & live context slider**: Added [`vite-plugin-chrome109.ts`](ui/apps/chat/scripts/vite-plugin-chrome109.ts) and polyfills in [`app.html`](ui/apps/chat/src/app.html) to downlevel CSS (`oklch`, `oklab`, `color-mix`, `log()` curves, gradient color spaces) and polyfill `Promise.withResolvers`, `Promise.try`, `URL.parse`, and `URL.canParse` so Llama Chat renders cleanly in Chrome 109, an **OLED black mode** toggle in Display settings (`#000000` backgrounds), plus an in-UI **Context Window** slider in router mode to reload a model with more or less `ctx-size` (`POST /models/load` `n_ctx`) on demand.
- **Startup & crash diagnostic logging**: Added [`common/win32-diag.cpp`](common/win32-diag.cpp), which writes a synchronous `<exe_stem>-diag.log` file next to the executable recording OS version, CPU SIMD/AVX state, RAM, loaded CRT, backtraces, and exception details on launch failures or crashes.

## Quick start (Windows 7 SP1 x64)

### Requirements

- **OS**: Windows 7 SP1 (64-bit)
- **CPU**: x64 processor with `SSE4.2`, `AVX`, `F16C`, `FMA`, `AVX2`, and `BMI2` (Intel Haswell 4th-gen Core or newer, e.g. i3-4005U+)
- **Browser** (for the built-in Web UI): [r3dfox](https://github.com/Eclipse-Community/r3dfox/releases) (lightweight Firefox fork for Windows 7) or Chrome 109+

### Download & Run

Download from the [Releases page](https://github.com/majordark8139/llama.cpp/releases/latest):
- **Recommended (`llama-win7-x64-v0.4.zip`, ~22.4 MiB)**: Contains `llama-server.exe`, `llama-cli.exe`, and `LICENSE`.
- **Full bundle (`llama-win7-x64-all-v0.4.zip`, ~127 MiB)**: Contains all 23 compiled `.exe` tools (`llama-bench.exe`, `llama-quantize.exe`, `llama-mtmd-cli.exe`, `ggml-rpc-server.exe`, etc.) and `LICENSE`.

Extract the zip and run from Command Prompt (`cmd.exe`):

```bat
:: Launch the local Web UI + OpenAI-compatible server
llama-server.exe -m C:\path\to\model.gguf --port 9931
:: Then open http://127.0.0.1:9931 in Chrome 109 (use Ctrl+Shift+R after upgrading)

:: Or run interactively in the terminal
llama-cli.exe -m C:\path\to\model.gguf
```

If an executable ever fails to launch or crashes, check the generated `<exe_name>-diag.log` (for example `llama-server-diag.log` or `llama-cli-diag.log`) in the same folder.

### Upstream quick start & building from source

This repository also includes the automated GitHub Actions build in [`.github/workflows/build-win7.yml`](.github/workflows/build-win7.yml). For Linux/macOS/modern Windows installs or manual builds:

```bash
# curl (upstream Linux/macOS)
curl -LsSf https://llama.app/install.sh | sh

# powershell (Windows 10/11)
irm https://llama.app/install.ps1 | iex
```

- Download Windows 7 builds from this fork's [releases page](https://github.com/majordark8139/llama.cpp/releases)
- Run with Docker - see our [Docker documentation](docs/docker.md)
- Build from source - check out [`.github/workflows/build-win7.yml`](.github/workflows/build-win7.yml) (MSYS2 MINGW64 static build) and [our build guide](docs/build.md)

Once installed:

```sh
# Download and run a model directly from Hugging Face
llama cli -hf ggml-org/Qwen3.5-0.8B-GGUF

# Launch OpenAI-compatible API server
llama serve -hf ggml-org/Qwen3.5-0.8B-GGUF
```

<table align="center">
    <tr>
        <td align="center" width=50%>
            <img width="1310" height="888" alt="VLM session with `llama cli`" src="https://github.com/user-attachments/assets/88726b48-1713-48aa-a525-95a02e78afc4" />
            <i>VLM session with <b>llama cli</b></i>
        </td>
        <td align="center">
            <img width="1392" height="958" alt="Llama Chat, the built-in chat app, against `llama serve` running Qwen 3.6" src="https://github.com/user-attachments/assets/b402f972-2e32-4def-8771-8d849f08cf2e" />
            <i>Llama Chat, the built-in chat app, against <b>llama serve</b></i>
        </td>
    </tr>
<table>

## Documentation

#### Tools

- [cli](tools/cli/README.md)
- [completion](tools/completion/README.md)
- [server](tools/server/README.md)
- [Text-to-speech (TTS) models](docs/multimodal/tts.md)
- [GBNF grammars](grammars/README.md)

#### Development

- [How to build](docs/build.md)
- [Running on Docker](docs/docker.md)
- [Build on Android](docs/android.md)
- [Multi-GPU usage](docs/multi-gpu.md)
- [Performance troubleshooting](docs/development/token_generation_performance_tips.md)
- [GGML tips & tricks](https://github.com/ggml-org/llama.cpp/wiki/GGML-Tips-&-Tricks)
- [XCFramework](docs/xcframework.md)
- [Completions](docs/completions.md)
- [Models](docs/models.md)
- [Release process](docs/release.md)

## Contributing

- Contributors can open PRs
- Collaborators will be invited based on contributions
- Maintainers can push to branches in the `llama.cpp` repo and merge PRs into the `master` branch
- Any help with managing issues, PRs and projects is very appreciated!
- Read the [CONTRIBUTING.md](CONTRIBUTING.md) for more information

## Acknowledgements

- [yhirose/cpp-httplib](https://github.com/yhirose/cpp-httplib) - Single-header HTTP server, used by `llama-server` - MIT license
- [nothings/stb](https://github.com/nothings/stb) - Single-header image format decoder, used by multimodal subsystem - Public domain
- [nlohmann/json](https://github.com/nlohmann/json) - Single-header JSON library, used by various tools/examples - MIT License
- [mackron/miniaudio](https://github.com/mackron/miniaudio) - Single-header audio format decoder, used by multimodal subsystem - Public domain
- [sheredom/subprocess.h](https://github.com/sheredom/subprocess.h) - Single-header process launching solution for C and C++ - Public domain
