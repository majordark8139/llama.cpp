export const CONTEXT_WINDOW_MIN_TOKENS = 256;
export const CONTEXT_WINDOW_DEFAULT_TOKENS = 2048;
export const CONTEXT_WINDOW_FALLBACK_MAX_TOKENS = 32768;

/** Stepped token stops used by the interactive context-window slider. */
export const CONTEXT_WINDOW_STOPS = [
	512, 1024, 2048, 3072, 4096, 6144, 8192, 12288, 16384, 24576, 32768, 49152, 65536, 98304, 131072
] as const;
