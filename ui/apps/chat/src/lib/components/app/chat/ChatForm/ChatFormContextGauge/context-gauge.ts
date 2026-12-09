import {
	CLI_FLAGS,
	CONTEXT_WINDOW_FALLBACK_MAX_TOKENS,
	CONTEXT_WINDOW_MIN_TOKENS,
	CONTEXT_WINDOW_STOPS
} from '#lib/constants/index.ts';
import { ColorLevel, MessageRole } from '#lib/enums/index.ts';
import type { ApiProcessingState, DatabaseMessage } from '#lib/types/index.ts';

const WARNING_THRESHOLD = 80;
const CRITICAL_THRESHOLD = 95;

export function colorLevelFromPercent(percent: number | null): ColorLevel {
	if (percent === null) return ColorLevel.NEUTRAL;

	if (percent >= CRITICAL_THRESHOLD) return ColorLevel.CRITICAL;

	if (percent >= WARNING_THRESHOLD) return ColorLevel.WARNING;

	return ColorLevel.OK;
}

// The gauge is a meter, not a verdict: it fills blue while the context is simply being used,
// and only turns yellow, then red, as it runs short. A full circle is no success to celebrate.
export function colorLevelTextClass(level: ColorLevel): string {
	switch (level) {
		case ColorLevel.CRITICAL:
			return 'text-fg-danger';
		case ColorLevel.WARNING:
			return 'text-fg-warning';
		case ColorLevel.OK:
			return 'text-fg-info';
		default:
			return 'text-muted-foreground';
	}
}

// The gauge's numbers, as unlike its meter as they are: a reading wears the panel's own ink, and
// only the alarm colours as the context runs short. The bar stays blue while the window is simply
// being used - a number does not need a colour to be read, so the colour is kept for warning.
export function colorLevelValueTextClass(level: ColorLevel): string {
	switch (level) {
		case ColorLevel.CRITICAL:
			return 'text-fg-danger';
		case ColorLevel.WARNING:
			return 'text-fg-warning';
		default:
			return 'text-foreground';
	}
}

export function colorLevelBgClass(level: ColorLevel): string {
	switch (level) {
		case ColorLevel.CRITICAL:
			return 'bg-fill-danger';
		case ColorLevel.WARNING:
			return 'bg-fill-warning';
		case ColorLevel.OK:
			return 'bg-fill-info';
		default:
			return 'bg-muted';
	}
}

/**
 * Whether the conversation has spent any tokens yet, so the gauge has something to show: the
 * timings its replies recorded, or the live state of a reply still being generated.
 */
export function hasProcessedTokens(
	messages: DatabaseMessage[],
	liveState: ApiProcessingState | null
): boolean {
	let totalHistoricalTokens = 0;

	for (const m of messages) {
		if (m.role !== MessageRole.ASSISTANT) continue;

		const timings = m.timings;

		if (!timings) continue;

		const agenticLlm = timings.agentic?.llm;

		if (agenticLlm?.prompt_n != null || agenticLlm?.predicted_n != null) {
			totalHistoricalTokens += (agenticLlm?.prompt_n ?? 0) + (agenticLlm?.predicted_n ?? 0);
		} else {
			totalHistoricalTokens += (timings.prompt_n ?? 0) + (timings.predicted_n ?? 0);
		}
	}

	if (totalHistoricalTokens > 0) return true;

	if (!liveState) return false;

	const livePromptTokens = Math.max(
		liveState.promptTokens ?? 0,
		liveState.promptProgress?.processed ?? 0
	);
	const liveOutputTokens = liveState.outputTokensUsed ?? 0;

	return livePromptTokens > 0 || liveOutputTokens > 0;
}

/**
 * Parse the last configured context size (`--ctx-size` / `-c`) from a router model's args.
 */
export function parseConfiguredContextSize(args?: string[]): number | null {
	if (!args || args.length === 0) return null;

	let parsed: number | null = null;

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];

		let raw: string | null = null;

		if (arg === CLI_FLAGS.CTX_SIZE || arg === CLI_FLAGS.CTX_SIZE_SHORT) {
			if (i + 1 < args.length) {
				raw = args[i + 1];
				i++;
			}
		} else if (arg.startsWith(`${CLI_FLAGS.CTX_SIZE}=`)) {
			raw = arg.slice(CLI_FLAGS.CTX_SIZE.length + 1);
		} else if (arg.startsWith(`${CLI_FLAGS.CTX_SIZE_SHORT}=`)) {
			raw = arg.slice(CLI_FLAGS.CTX_SIZE_SHORT.length + 1);
		}

		if (raw !== null) {
			const value = Number(raw);

			if (Number.isInteger(value) && value >= CONTEXT_WINDOW_MIN_TOKENS) {
				parsed = value;
			}
		}
	}

	return parsed;
}

/**
 * Build sorted stepped stops for the context window slider, clamped to the model's max context.
 */
export function buildContextWindowStops(
	maxCtx: number | null | undefined,
	currentCtx?: number | null
): number[] {
	const hasKnownMax =
		typeof maxCtx === 'number' && Number.isFinite(maxCtx) && maxCtx >= CONTEXT_WINDOW_MIN_TOKENS;
	const validCurrent =
		typeof currentCtx === 'number' &&
		Number.isFinite(currentCtx) &&
		currentCtx >= CONTEXT_WINDOW_MIN_TOKENS
			? Math.floor(currentCtx)
			: null;
	const upperBound = hasKnownMax
		? Math.max(Math.floor(maxCtx), validCurrent ?? 0)
		: Math.max(CONTEXT_WINDOW_FALLBACK_MAX_TOKENS, validCurrent ?? 0);
	const stops = new Set<number>(CONTEXT_WINDOW_STOPS.filter((stop) => stop <= upperBound));

	if (hasKnownMax) stops.add(Math.floor(maxCtx));

	if (validCurrent !== null) stops.add(validCurrent);

	if (stops.size === 0) stops.add(upperBound);

	return [...stops].sort((a, b) => a - b);
}
