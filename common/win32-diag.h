#pragma once

#include <cstdint>

#ifdef _WIN32

void win32_diag_init();
void win32_diag_checkpoint(const char * stage);
void win32_diag_log(int level, const char * text);
const char * win32_diag_log_path();
uint64_t win32_diag_total_phys_bytes();

#else

inline void win32_diag_init() {}
inline void win32_diag_checkpoint(const char *) {}
inline void win32_diag_log(int, const char *) {}
inline const char * win32_diag_log_path() { return ""; }
inline uint64_t win32_diag_total_phys_bytes() { return 0; }

#endif
