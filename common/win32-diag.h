#pragma once

#ifdef _WIN32

void win32_diag_init();
void win32_diag_checkpoint(const char * stage);
void win32_diag_log(int level, const char * text);
const char * win32_diag_log_path();

#else

inline void win32_diag_init() {}
inline void win32_diag_checkpoint(const char *) {}
inline void win32_diag_log(int, const char *) {}
inline const char * win32_diag_log_path() { return ""; }

#endif
