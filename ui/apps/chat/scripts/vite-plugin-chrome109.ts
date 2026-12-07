import { BUILD_CONFIG } from '../src/lib/constants/pwa.constants.ts';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';

const OUTPUT_DIR = process.env.LLAMA_UI_OUT_DIR ?? BUILD_CONFIG.OUTPUT_DIR;

type Rgba = [number, number, number, number];
type VarMap = Map<string, string>;

const SUPPORTS_NOT = '@supports not (color: color-mix(in lab, red, red))';
const CHROME109_JS_POLYFILL =
	'(function(){if(typeof Promise!=="undefined"){if(!Promise.withResolvers){Promise.withResolvers=function(){var a,b;var c=new Promise(function(d,e){a=d;b=e});return{promise:c,resolve:a,reject:b}}}if(!Promise.try){Promise.try=function(f){var a=Array.prototype.slice.call(arguments,1);return new Promise(function(r){r(f.apply(undefined,a))})}}}if(typeof URL!=="undefined"){if(!URL.parse){URL.parse=function(u,b){try{return arguments.length>1&&b!==undefined?new URL(u,b):new URL(u)}catch(e){return null}}}if(!URL.canParse){URL.canParse=function(u,b){return URL.parse(u,b)!==null}}}})();';

function srgbFromLinear(c: number): number {
	const clamped = Math.max(0, Math.min(1, c));
	return clamped <= 0.0031308
		? 12.92 * clamped
		: 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

function linearFromSrgb(c255: number): number {
	const c = c255 / 255;
	return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function srgbToOklab(r: number, g: number, b: number): [number, number, number] {
	const rl = linearFromSrgb(r);
	const gl = linearFromSrgb(g);
	const bl = linearFromSrgb(b);
	const lv = 0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl;
	const mv = 0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl;
	const sv = 0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl;
	const l = Math.cbrt(lv);
	const m = Math.cbrt(mv);
	const s = Math.cbrt(sv);
	return [
		0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
		1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
		0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
	];
}

function oklabToRgbaTuple(L: number, a: number, b: number, alpha = 1): Rgba {
	const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
	const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
	const s_ = L - 0.0894841775 * a - 1.291485548 * b;
	const l = l_ * l_ * l_;
	const m = m_ * m_ * m_;
	const s = s_ * s_ * s_;
	const rl = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
	const gl = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
	const bl = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
	return [
		Math.round(srgbFromLinear(rl) * 255),
		Math.round(srgbFromLinear(gl) * 255),
		Math.round(srgbFromLinear(bl) * 255),
		alpha
	];
}

function labToRgbaTuple(L: number, a: number, b: number, alpha = 1): Rgba {
	const fy = (L + 16) / 116;
	const fx = a / 500 + fy;
	const fz = fy - b / 200;
	const e = 216 / 24389;
	const k = 24389 / 27;
	const xr = fx * fx * fx > e ? fx * fx * fx : (116 * fx - 16) / k;
	const yr = L > k * e ? fy * fy * fy : L / k;
	const zr = fz * fz * fz > e ? fz * fz * fz : (116 * fz - 16) / k;
	// D50 illuminant white point
	const x50 = xr * 0.3457 / 0.3585;
	const y50 = yr * 1.0;
	const z50 = zr * (1 - 0.3457 - 0.3585) / 0.3585;
	// Bradford D50 -> D65 chromatic adaptation
	const x65 = 0.9554734527042182 * x50 - 0.023098536874261423 * y50 + 0.0632593086610217 * z50;
	const y65 = -0.028369706963208136 * x50 + 1.0099954580058226 * y50 + 0.021041398966943008 * z50;
	const z65 = 0.012314001688319899 * x50 - 0.020507696433477912 * y50 + 1.3303659366080753 * z50;
	const rl = 3.2409699419045213 * x65 - 1.5373831775700935 * y65 - 0.4986107602930033 * z65;
	const gl = -0.9692436362808798 * x65 + 1.8759675015077206 * y65 + 0.04155505740717561 * z65;
	const bl = 0.05563007969699361 * x65 - 0.20397695888897657 * y65 + 1.0569715142428786 * z65;
	return [
		Math.round(srgbFromLinear(rl) * 255),
		Math.round(srgbFromLinear(gl) * 255),
		Math.round(srgbFromLinear(bl) * 255),
		alpha
	];
}

function formatRgba(rgba: Rgba): string {
	const [r, g, b, a] = rgba;
	if (a >= 0.9999) {
		return `rgb(${r},${g},${b})`;
	}
	if (a <= 0.0001) {
		return 'transparent';
	}
	const alphaStr = Number(a.toFixed(4)).toString();
	return `rgba(${r},${g},${b},${alphaStr})`;
}

function parseColorNum(tok: string, pctScale = 1): number {
	const t = tok.trim().replace(/%25/g, '%');
	if (t === 'none') {
		return 0;
	}
	if (t.endsWith('%')) {
		return (parseFloat(t.slice(0, -1)) / 100) * pctScale;
	}
	return parseFloat(t);
}

function parseHue(tok: string): number {
	const t = tok.trim();
	if (t === 'none') {
		return 0;
	}
	if (t.endsWith('deg')) {
		return parseFloat(t.slice(0, -3));
	}
	if (t.endsWith('rad')) {
		return (parseFloat(t.slice(0, -3)) * 180) / Math.PI;
	}
	if (t.endsWith('turn')) {
		return parseFloat(t.slice(0, -4)) * 360;
	}
	return parseFloat(t);
}

function convertOklchAndOklab(css: string): string {
	let out = css.replace(/oklch\(([^()]+)\)/g, (full, inner: string) => {
		const parts = inner.split('/');
		const comps = parts[0].trim().split(/\s+/);
		if (comps.length < 3) {
			return full;
		}
		const L = parseColorNum(comps[0]);
		const C = parseColorNum(comps[1], 0.4);
		const H = parseHue(comps[2]);
		const alpha = parts.length > 1 ? parseColorNum(parts[1]) : 1;
		if ([L, C, H, alpha].some(Number.isNaN)) {
			return full;
		}
		const hr = (H * Math.PI) / 180;
		return formatRgba(oklabToRgbaTuple(L, C * Math.cos(hr), C * Math.sin(hr), alpha));
	});

	out = out.replace(/oklab\(([^()]+)\)/g, (full, inner: string) => {
		const parts = inner.split('/');
		const comps = parts[0].trim().split(/\s+/);
		if (comps.length < 3) {
			return full;
		}
		const L = parseColorNum(comps[0]);
		const a = parseColorNum(comps[1], 0.4);
		const b = parseColorNum(comps[2], 0.4);
		const alpha = parts.length > 1 ? parseColorNum(parts[1]) : 1;
		if ([L, a, b, alpha].some(Number.isNaN)) {
			return full;
		}
		return formatRgba(oklabToRgbaTuple(L, a, b, alpha));
	});

	return out;
}

function splitTopLevel(s: string, sep = ','): string[] {
	const parts: string[] = [];
	let cur = '';
	let depth = 0;
	for (const ch of s) {
		if (ch === '(') {
			depth++;
		} else if (ch === ')') {
			depth--;
		}
		if (ch === sep && depth === 0) {
			parts.push(cur.trim());
			cur = '';
		} else {
			cur += ch;
		}
	}
	if (cur.trim()) {
		parts.push(cur.trim());
	}
	return parts;
}

function splitColorPct(part: string, vars: VarMap): [string, number | null] {
	const tokens: string[] = [];
	let cur = '';
	let depth = 0;
	for (const ch of part) {
		if (ch === '(') {
			depth++;
		} else if (ch === ')') {
			depth--;
		}
		if (/\s/.test(ch) && depth === 0) {
			if (cur) {
				tokens.push(cur);
				cur = '';
			}
		} else {
			cur += ch;
		}
	}
	if (cur) {
		tokens.push(cur);
	}
	if (tokens.length <= 1) {
		return [part.trim(), null];
	}
	const last = tokens[tokens.length - 1];
	if (last.endsWith('%')) {
		const val = parseFloat(last.slice(0, -1));
		if (!Number.isNaN(val)) {
			return [tokens.slice(0, -1).join(' '), val];
		}
	}
	const vm = last.match(/^var\(\s*(--[a-zA-Z0-9_-]+)\s*\)$/);
	if (vm) {
		const raw = vars.get(vm[1])?.trim();
		if (raw?.endsWith('%')) {
			const val = parseFloat(raw.slice(0, -1));
			if (!Number.isNaN(val)) {
				return [tokens.slice(0, -1).join(' '), val];
			}
		}
	}
	return [part.trim(), null];
}

function parseColor(expr: string, vars: VarMap, depth = 0): Rgba | null {
	if (depth > 16) {
		return null;
	}
	const t = expr.trim();
	if (t === 'transparent') {
		return [0, 0, 0, 0];
	}
	if (t === 'white') {
		return [255, 255, 255, 1];
	}
	if (t === 'black') {
		return [0, 0, 0, 1];
	}
	if (t === 'currentColor' || t === 'currentcolor') {
		const fg = vars.get('--fg-default');
		return (fg ? parseColor(fg, vars, depth + 1) : null) ?? [128, 128, 128, 1];
	}
	const hm = t.match(/^#([0-9a-fA-F]{3,8})$/);
	if (hm) {
		const h = hm[1];
		if (h.length === 3) {
			return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16), 1];
		}
		if (h.length === 6) {
			return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
		}
		if (h.length === 8) {
			return [
				parseInt(h.slice(0, 2), 16),
				parseInt(h.slice(2, 4), 16),
				parseInt(h.slice(4, 6), 16),
				parseInt(h.slice(6, 8), 16) / 255
			];
		}
	}
	const lm = t.match(/^lab\(([^()]+)\)$/);
	if (lm) {
		const parts = lm[1].split('/');
		const comps = parts[0].trim().split(/\s+/);
		if (comps.length >= 3) {
			const L = parseColorNum(comps[0], 100);
			const a = parseColorNum(comps[1], 125);
			const b = parseColorNum(comps[2], 125);
			const alpha = parts.length > 1 ? parseColorNum(parts[1]) : 1;
			if (![L, a, b, alpha].some(Number.isNaN)) {
				return labToRgbaTuple(L, a, b, alpha);
			}
		}
	}
	const rm = t.match(/^rgba?\(([^)]+)\)$/);
	if (rm) {
		const parts = rm[1]
			.replace(/\//g, ',')
			.split(/[,\s]+/)
			.filter(Boolean);
		if (parts.length >= 3) {
			const r = parseFloat(parts[0]);
			const g = parseFloat(parts[1]);
			const b = parseFloat(parts[2]);
			const a = parts.length > 3 ? parseColorNum(parts[3]) : 1;
			if (![r, g, b, a].some(Number.isNaN)) {
				return [Math.round(r), Math.round(g), Math.round(b), a];
			}
		}
	}
	const vm = t.match(/^var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*([\s\S]+))?\)$/);
	if (vm) {
		const val = vars.get(vm[1]);
		if (val !== undefined) {
			const parsed = parseColor(val, vars, depth + 1);
			if (parsed) {
				return parsed;
			}
		}
		if (vm[2]) {
			return parseColor(vm[2], vars, depth + 1);
		}
		return null;
	}
	if (t.startsWith('color-mix(') && t.endsWith(')')) {
		const resolved = evalColorMix(t, vars, depth + 1);
		return resolved ? parseColor(resolved, vars, depth + 1) : null;
	}
	return null;
}

function evalColorMix(expr: string, vars: VarMap, depth = 0): string | null {
	if (depth > 16 || !expr.startsWith('color-mix(') || !expr.endsWith(')')) {
		return null;
	}
	const inner = expr.slice('color-mix('.length, -1).trim();
	const args = splitTopLevel(inner, ',');
	if (args.length !== 3) {
		return null;
	}
	const space = args[0].toLowerCase();
	let [c1Str, p1] = splitColorPct(args[1], vars);
	let [c2Str, p2] = splitColorPct(args[2], vars);
	if (p1 === null && p2 === null) {
		p1 = 50;
		p2 = 50;
	} else if (p1 === null && p2 !== null) {
		p1 = 100 - p2;
	} else if (p2 === null && p1 !== null) {
		p2 = 100 - p1;
	}
	if (p1 === null || p2 === null) {
		return null;
	}
	const total = p1 + p2;
	if (total <= 0) {
		return 'transparent';
	}
	const alphaMult = Math.min(1, total / 100);
	const w1 = p1 / total;
	const w2 = p2 / total;
	const c1 = parseColor(c1Str, vars, depth + 1);
	const c2 = parseColor(c2Str, vars, depth + 1);
	if (!c1 || !c2) {
		return null;
	}
	const [r1, g1, b1, a1] = c1;
	const [r2, g2, b2, a2] = c2;
	const a = (a1 * w1 + a2 * w2) * alphaMult;
	if (a <= 0.0001) {
		return 'transparent';
	}
	if (space.includes('oklab') || space.includes('oklch')) {
		let L: number, A: number, B: number;
		if (a1 <= 0.0001) {
			[L, A, B] = srgbToOklab(r2, g2, b2);
		} else if (a2 <= 0.0001) {
			[L, A, B] = srgbToOklab(r1, g1, b1);
		} else {
			const [L1, A1, B1] = srgbToOklab(r1, g1, b1);
			const [L2, A2, B2] = srgbToOklab(r2, g2, b2);
			const pa1 = a1 * w1;
			const pa2 = a2 * w2;
			const denom = pa1 + pa2;
			L = (L1 * pa1 + L2 * pa2) / denom;
			A = (A1 * pa1 + A2 * pa2) / denom;
			B = (B1 * pa1 + B2 * pa2) / denom;
		}
		const [r, g, b] = oklabToRgbaTuple(L, A, B, a);
		return formatRgba([r, g, b, a]);
	} else {
		const denom = a1 * w1 + a2 * w2;
		const r = Math.round((r1 * a1 * w1 + r2 * a2 * w2) / denom);
		const g = Math.round((g1 * a1 * w1 + g2 * a2 * w2) / denom);
		const b = Math.round((b1 * a1 * w1 + b2 * a2 * w2) / denom);
		return formatRgba([r, g, b, a]);
	}
}

function replaceColorMixInValue(val: string, vars: VarMap): { value: string; changed: boolean; fullyResolved: boolean } {
	let out = '';
	let i = 0;
	let changed = false;
	let unresolved = false;
	while (i < val.length) {
		const idx = val.indexOf('color-mix(', i);
		if (idx === -1) {
			out += val.slice(i);
			break;
		}
		out += val.slice(i, idx);
		let depth = 0;
		let j = idx + 'color-mix'.length;
		while (j < val.length) {
			if (val[j] === '(') depth++;
			else if (val[j] === ')') {
				depth--;
				if (depth === 0) {
					j++;
					break;
				}
			}
			j++;
		}
		const expr = val.slice(idx, j);
		const evaluated = evalColorMix(expr, vars);
		if (evaluated) {
			out += evaluated;
			changed = true;
		} else {
			out += expr;
			unresolved = true;
		}
		i = j;
	}
	return { value: out, changed, fullyResolved: changed && !unresolved };
}

function prefixDarkSelector(sel: string): string {
	const parts = splitTopLevel(sel, ',').map((part) => {
		const p = part.trim();
		if (p === ':root' || p === ':host' || p === ':root,:host' || p === 'html') {
			return '.dark';
		}
		if (p.includes('.dark')) {
			return p;
		}
		return `.dark ${p}`;
	});
	return [...new Set(parts)].join(',');
}

function stripModernColorSupports(css: string): string {
	let out = '';
	let i = 0;
	while (i < css.length) {
		const m = css.slice(i).match(/@supports\s*\(color:\s*(?:lab|lch|oklab|oklch)\([^)]*\)\)\s*\{/);
		if (!m || m.index === undefined) {
			out += css.slice(i);
			break;
		}
		const start = i + m.index;
		const open = start + m[0].length - 1;
		const close = findMatchingBrace(css, open);
		if (close === -1) {
			out += css.slice(i);
			break;
		}
		out += css.slice(i, start);
		i = close + 1;
	}
	return out;
}

function extractVarsFromFiles(cssTexts: string[], lightVars: VarMap, darkVars: VarMap): void {
	const re = /([^{};@]+)\{([^{}]+)\}/g;
	for (const rawCss of cssTexts) {
		const css = stripModernColorSupports(rawCss);
		let m: RegExpExecArray | null;
		while ((m = re.exec(css)) !== null) {
			const selParts = m[1].split(',').map((s) => s.trim());
			const isDark = selParts.some(
				(p) => p === '.dark' || p === 'html.dark' || p === ':root.dark'
			);
			const isLight =
				!isDark &&
				selParts.some(
					(p) =>
						p === ':root' ||
						p === ':host' ||
						p === ':is(:root,:host)' ||
						p === ':is(:root, :host)'
				);
			if (!isDark && !isLight) continue;
			const target = isDark ? darkVars : lightVars;
			for (const decl of m[2].split(';')) {
				const colon = decl.indexOf(':');
				if (colon === -1) continue;
				const k = decl.slice(0, colon).trim();
				const v = decl.slice(colon + 1).trim();
				if (k.startsWith('--') && !v.includes(`var(${k})`)) {
					target.set(k, v);
				}
			}
		}
	}

	// Local utility variables referenced inside @utility color-mix expressions
	lightVars.set('--edge-side', lightVars.get('--edge-rest') ?? 'rgb(225,227,230)');
	darkVars.set('--edge-side', darkVars.get('--edge-rest') ?? 'rgba(255,255,255,0.06)');
	lightVars.set('--orb', lightVars.get('--fill-danger') ?? 'rgb(238,44,44)');
	darkVars.set('--orb', darkVars.get('--fill-danger') ?? 'rgb(247,53,46)');
	if (!lightVars.has('--sidebar-surface')) {
		lightVars.set('--sidebar-surface', 'color-mix(in oklab, var(--surface-muted) 60%, var(--surface-page))');
	}
}

function findMatchingBrace(s: string, openIdx: number): number {
	let depth = 0;
	for (let i = openIdx; i < s.length; i++) {
		if (s[i] === '{') depth++;
		else if (s[i] === '}') {
			depth--;
			if (depth === 0) return i;
		}
	}
	return -1;
}

function preprocessCss(cssInput: string): string {
	let css = convertOklchAndOklab(cssInput);
	css = css.replace(/\b(to (?:top|bottom|left|right)(?:\s+(?:top|bottom|left|right))?)\s+in\s+(?:oklab|oklch|srgb)\b/g, '$1');
	css = css.replace(
		/--sidebar-reveal-ease:calc\(log\(1 \+ 9 \* var\(--sidebar-reveal-progress\)\) \/ log\(10\)\)/g,
		'--sidebar-reveal-ease:var(--sidebar-reveal-progress)'
	);
	return css;
}

function processCssForChrome109(css: string, lightVars: VarMap, darkVars: VarMap): string {

	// 1. Add Chrome 109 fallbacks right after every @supports (color:color-mix(...)){ ... } block
	let out = '';
	let idx = 0;
	while (idx < css.length) {
		const m = css.slice(idx).match(/@supports\s*\(color:\s*color-mix\([^)]+\)\)\s*\{/);
		if (!m || m.index === undefined) {
			out += css.slice(idx);
			break;
		}
		const matchStart = idx + m.index;
		const openBrace = matchStart + m[0].length - 1;
		const closeBrace = findMatchingBrace(css, openBrace);
		if (closeBrace === -1) {
			out += css.slice(idx);
			break;
		}

		const supportsBlock = css.slice(matchStart, closeBrace + 1);
		const inner = css.slice(openBrace + 1, closeBrace);
		out += css.slice(idx, matchStart) + supportsBlock;

		// Parse simple selector{decls} rules inside @supports
		const fallbackRules: string[] = [];
		const ruleRe = /([^{}]+)\{([^{}]+)\}/g;
		let rm: RegExpExecArray | null;
		while ((rm = ruleRe.exec(inner)) !== null) {
			const sel = rm[1].trim();
			const body = rm[2].trim();
			const isDarkOnly = sel.includes('.dark');
			const lightDecls: string[] = [];
			const darkDecls: string[] = [];

			for (const decl of body.split(';')) {
				const colon = decl.indexOf(':');
				if (colon === -1) continue;
				const prop = decl.slice(0, colon).trim();
				const val = decl.slice(colon + 1).trim();
				if (!val.includes('color-mix(')) continue;

				const resLight = isDarkOnly ? null : replaceColorMixInValue(val, lightVars);
				const resDark = replaceColorMixInValue(val, darkVars);

				if (isDarkOnly) {
					if (resDark.fullyResolved) {
						darkDecls.push(`${prop}:${resDark.value}`);
					}
				} else {
					if (resLight && resLight.fullyResolved) {
						lightDecls.push(`${prop}:${resLight.value}`);
					}
					if (resDark.fullyResolved && (!resLight || resDark.value !== resLight.value)) {
						darkDecls.push(`${prop}:${resDark.value}`);
					}
				}
			}

			if (isDarkOnly && darkDecls.length > 0) {
				fallbackRules.push(`${sel}{${darkDecls.join(';')}}`);
			} else {
				if (lightDecls.length > 0) {
					fallbackRules.push(`${sel}{${lightDecls.join(';')}}`);
				}
				if (darkDecls.length > 0) {
					fallbackRules.push(`${prefixDarkSelector(sel)}{${darkDecls.join(';')}}`);
				}
			}
		}

		if (fallbackRules.length > 0) {
			out += `${SUPPORTS_NOT}{${fallbackRules.join('')}}`;
		}

		idx = closeBrace + 1;
	}

	// 2. Also handle any unguarded color-mix(...) rules outside @supports (e.g. markdown-content.css, app.css)
	// Do a second pass over rules NOT inside @supports
	let finalCss = '';
	let pos = 0;
	while (pos < out.length) {
		const supIdx = out.indexOf('@supports', pos);
		const chunkEnd = supIdx === -1 ? out.length : supIdx;
		const chunk = out.slice(pos, chunkEnd);

		// Replace any color-mix(...) in non-@supports chunk by appending a @supports not fallback rule
		finalCss += chunk.replace(/([^{};@]+)\{([^{}]+)\}/g, (full, rawSel: string, rawBody: string) => {
			if (!rawBody.includes('color-mix(')) {
				return full;
			}
			const sel = rawSel.trim();
			const isDarkOnly = sel.includes('.dark');
			const lightDecls: string[] = [];
			const darkDecls: string[] = [];

			for (const decl of rawBody.split(';')) {
				const colon = decl.indexOf(':');
				if (colon === -1) continue;
				const prop = decl.slice(0, colon).trim();
				const val = decl.slice(colon + 1).trim();
				if (!val.includes('color-mix(')) continue;

				const resLight = isDarkOnly ? null : replaceColorMixInValue(val, lightVars);
				const resDark = replaceColorMixInValue(val, darkVars);
				if (isDarkOnly) {
					if (resDark.fullyResolved) darkDecls.push(`${prop}:${resDark.value}`);
				} else {
					if (resLight && resLight.fullyResolved) lightDecls.push(`${prop}:${resLight.value}`);
					if (resDark.fullyResolved && (!resLight || resDark.value !== resLight.value)) {
						darkDecls.push(`${prop}:${resDark.value}`);
					}
				}
			}

			const extra: string[] = [];
			if (isDarkOnly && darkDecls.length > 0) {
				extra.push(`${sel}{${darkDecls.join(';')}}`);
			} else {
				if (lightDecls.length > 0) extra.push(`${sel}{${lightDecls.join(';')}}`);
				if (darkDecls.length > 0) extra.push(`${prefixDarkSelector(sel)}{${darkDecls.join(';')}}`);
			}
			if (extra.length === 0) return full;
			return `${full}${SUPPORTS_NOT}{${extra.join('')}}`;
		});

		if (supIdx === -1) break;
		const open = out.indexOf('{', supIdx);
		const close = open === -1 ? -1 : findMatchingBrace(out, open);
		if (close === -1) {
			finalCss += out.slice(supIdx);
			break;
		}
		finalCss += out.slice(supIdx, close + 1);
		pos = close + 1;
	}

	return finalCss;
}

function walkFiles(dir: string, exts: string[]): string[] {
	const results: string[] = [];
	if (!existsSync(dir)) return results;
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		const st = statSync(full);
		if (st.isDirectory()) {
			results.push(...walkFiles(full, exts));
		} else if (exts.some((ext) => full.endsWith(ext))) {
			results.push(full);
		}
	}
	return results;
}

/**
 * Downlevel modern CSS (oklch, oklab, color-mix, gradient color spaces) and JS
 * (Promise.withResolvers) so Llama Chat renders properly in Chrome 109 on Windows 7.
 */
export function chrome109Plugin(): Plugin {
	return {
		apply: 'build',
		buildApp: {
			async handler() {
				const outDir = resolve(OUTPUT_DIR);
				const cssFiles = walkFiles(outDir, ['.css']);
				const preCss = cssFiles.map((file) => ({
					file,
					orig: readFileSync(file, 'utf-8'),
					pre: ''
				}));
				for (const item of preCss) {
					item.pre = preprocessCss(item.orig);
				}

				const lightVars: VarMap = new Map();
				const darkOverrides: VarMap = new Map();
				extractVarsFromFiles(
					preCss.map((item) => item.pre),
					lightVars,
					darkOverrides
				);
				const darkVars: VarMap = new Map([...lightVars, ...darkOverrides]);

				let cssCount = 0;
				for (const item of preCss) {
					const next = processCssForChrome109(item.pre, lightVars, darkVars);
					if (next !== item.orig) {
						writeFileSync(item.file, next, 'utf-8');
						cssCount++;
					}
				}

				let jsCount = 0;
				const jsNeedsPolyfill = (src: string) =>
					src.includes('Promise.withResolvers') ||
					src.includes('Promise.try') ||
					src.includes('URL.parse') ||
					src.includes('URL.canParse');
				for (const file of walkFiles(outDir, ['.js', '.mjs'])) {
					const orig = readFileSync(file, 'utf-8');
					if (jsNeedsPolyfill(orig) && !orig.includes('URL.parse=function(')) {
						writeFileSync(file, CHROME109_JS_POLYFILL + orig, 'utf-8');
						jsCount++;
					}
				}

				console.log(
					`Chrome 109 compat applied to ${cssCount} CSS and ${jsCount} JS files (${lightVars.size} light vars, ${darkOverrides.size} dark vars).`
				);
			},
			order: 'post'
		},
		name: 'llamacpp:chrome109-compat'
	};
}
