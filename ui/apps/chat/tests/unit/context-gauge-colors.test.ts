// Guards the gauge's two voices: its meter is blue while the window is simply being used, while
// its numbers wear the panel's own ink and take a colour only once there is something to say.

import {
	buildContextWindowStops,
	colorLevelBgClass,
	colorLevelFromPercent,
	colorLevelValueTextClass,
	parseConfiguredContextSize
} from '#lib/components/app/chat/ChatForm/ChatFormContextGauge/context-gauge.ts';
import { ColorLevel } from '#lib/enums/index.ts';
import { describe, expect, it } from 'vitest';

describe('context gauge colours', () => {
	it('reads the states from the thresholds the window runs out at', () => {
		expect(colorLevelFromPercent(50)).toBe(ColorLevel.OK);
		expect(colorLevelFromPercent(79)).toBe(ColorLevel.OK);
		expect(colorLevelFromPercent(80)).toBe(ColorLevel.WARNING);
		expect(colorLevelFromPercent(95)).toBe(ColorLevel.CRITICAL);
		expect(colorLevelFromPercent(null)).toBe(ColorLevel.NEUTRAL);
	});

	it('keeps the numbers in the panel’s ink while the window is only being used', () => {
		expect(colorLevelValueTextClass(ColorLevel.OK)).toBe('text-foreground');
		expect(colorLevelValueTextClass(ColorLevel.NEUTRAL)).toBe('text-foreground');
	});

	it('alarms the numbers as the window runs short', () => {
		expect(colorLevelValueTextClass(ColorLevel.WARNING)).toBe('text-fg-warning');
		expect(colorLevelValueTextClass(ColorLevel.CRITICAL)).toBe('text-fg-danger');
	});

	it('leaves the meter blue where the numbers are plain', () => {
		expect(colorLevelBgClass(ColorLevel.OK)).toBe('bg-fill-info');
	});

	it('parses the effective configured context size from router args', () => {
		expect(parseConfiguredContextSize(['--ctx-size', '2048', '-c', '8192'])).toBe(8192);
		expect(parseConfiguredContextSize(['--ctx-size=4096'])).toBe(4096);
		expect(parseConfiguredContextSize(['--port', '9931'])).toBeNull();
	});

	it('builds sorted slider stops capped by model context length', () => {
		expect(buildContextWindowStops(4096, 2048)).toEqual([512, 1024, 2048, 3072, 4096]);
		expect(buildContextWindowStops(6000, 1536)).toEqual([512, 1024, 1536, 2048, 3072, 4096, 6000]);
	});
});
