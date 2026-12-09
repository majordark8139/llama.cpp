<script lang="ts">
	import {
		buildContextWindowStops,
		colorLevelBgClass,
		colorLevelValueTextClass,
		parseConfiguredContextSize
	} from './context-gauge';
	import ContextGaugeDetails from './ContextGaugeDetails.svelte';
	import ContextGaugeLoadModel from './ContextGaugeLoadModel.svelte';
	import { gaugePopupClose } from './gauge-popup.svelte';
	import { Button } from '@ggml-org/llama-ui/ui/button';
	import { FoldVertical, Loader2, RefreshCw } from '@lucide/svelte';
	import { CONTEXT_WINDOW_DEFAULT_TOKENS } from '#lib/constants/index.ts';
	import { useContextGauge } from '#lib/hooks/use-context-gauge.svelte.ts';
	import {
		agenticStore,
		chatStore,
		conversationsStore,
		deviceStore,
		modelsStore,
		serverStore
	} from '#lib/stores/index.ts';
	import { formatNumber, formatParameters } from '#lib/utils/formatters.ts';

	interface Props {
		/** The drawer brings its own title, so the panel drops the inline one there. */
		inDrawer?: boolean;
		/** The basics alone: how much is used of how much, its bar, and the average speeds. */
		basic?: boolean;
	}

	let { basic = false, inDrawer = false }: Props = $props();

	const gauge = useContextGauge();

	// The gauge hook wraps a processing state instance that only follows the
	// live stream while its own monitoring flag is set, so the panel instance
	// starts monitoring like the dial does.
	$effect(() => {
		gauge.startMonitoring();
	});

	const showProgressBar = $derived(
		gauge.contextTotal !== null &&
			gauge.contextTotal > 0 &&
			(gauge.activeModelId !== null || gauge.isActiveModelLoaded)
	);

	// a phone's drawer: a button a thumb finds
	const isTouchSized = $derived(inDrawer || deviceStore.isMobile);
	const showCompactButton = $derived(chatStore.canCompact(conversationsStore.activeMessages));

	const activeConvId = $derived(conversationsStore.activeConversation?.id ?? null);

	// A summary in flight keeps the panel open for the numbers, so the action
	// reports the run instead of inviting a second one.
	const isCompacting = $derived(activeConvId !== null && chatStore.isCompacting(activeConvId));

	const isCompactDisabled = $derived.by(() => {
		if (!activeConvId) return true;

		return chatStore.isChatLoading(activeConvId) || agenticStore.isRunning(activeConvId);
	});
	const activeModelId = $derived(gauge.activeModelId);
	const isRouterMode = $derived(serverStore.isRouterMode);
	const activeRouterModel = $derived(
		activeModelId && isRouterMode
			? (modelsStore.routerModels.find((m) => m.id === activeModelId) ?? null)
			: null
	);
	const activeOption = $derived(
		activeModelId && isRouterMode
			? (modelsStore.models.find((m) => m.model === activeModelId || m.id === activeModelId) ??
				null)
			: null
	);
	const configuredCtx = $derived(parseConfiguredContextSize(activeRouterModel?.status?.args));
	const baselineCtx = $derived(
		(gauge.isActiveModelLoaded ? gauge.contextTotal : null) ??
			configuredCtx ??
			CONTEXT_WINDOW_DEFAULT_TOKENS
	);
	const maxModelCtx = $derived(
		activeOption?.contextLength ?? activeRouterModel?.context_length ?? null
	);
	const contextStops = $derived(buildContextWindowStops(maxModelCtx, baselineCtx));

	let draftCtx = $state<{ modelId: string; value: number } | null>(null);
	let isReloadingContext = $state(false);

	const selectedCtx = $derived.by(() => {
		if (draftCtx && draftCtx.modelId === activeModelId && contextStops.includes(draftCtx.value)) {
			return draftCtx.value;
		}

		return baselineCtx;
	});
	const sliderIndex = $derived(Math.max(0, contextStops.indexOf(selectedCtx)));
	const showContextSlider = $derived(
		isRouterMode && activeModelId !== null && contextStops.length > 1
	);
	const isContextChanged = $derived(
		gauge.isActiveModelLoaded && gauge.contextTotal !== null && selectedCtx !== gauge.contextTotal
	);
	const isReloadDisabled = $derived(
		isReloadingContext ||
			gauge.isActiveModelLoading ||
			(activeConvId !== null &&
				(chatStore.isChatLoading(activeConvId) || agenticStore.isRunning(activeConvId)))
	);

	function handleCompact() {
		gaugePopupClose();
		chatStore.compactConversation();
	}

	async function handleLoadWithContext() {
		if (!isRouterMode || !activeModelId) {
			await gauge.loadModel();

			return;
		}

		const target = selectedCtx;

		isReloadingContext = true;

		try {
			await modelsStore.status.load(activeModelId, target);
			draftCtx = null;
		} catch {
			// toast already surfaced by modelsStore.status.load
		} finally {
			isReloadingContext = false;
		}
	}

	async function handleReloadWithContext() {
		if (!activeModelId || isReloadDisabled) return;

		const target = selectedCtx;

		isReloadingContext = true;

		try {
			await modelsStore.status.reloadWithContext(activeModelId, target);
			draftCtx = null;
		} catch {
			// toast already surfaced by modelsStore.status.reloadWithContext
		} finally {
			isReloadingContext = false;
		}
	}
</script>

{#snippet usage()}
	<span class="font-mono text-muted-foreground">
		{formatParameters(gauge.contextUsed)}
		/ {gauge.contextTotal !== null ? formatParameters(gauge.contextTotal) : '-'}
	</span>
{/snippet}

{#snippet compactAction()}
	{#if showCompactButton}
		<Button
			class="w-full gap-1.5"
			disabled={isCompactDisabled}
			onclick={handleCompact}
			size={isTouchSized ? 'lg' : 'sm'}
			variant="secondary"
		>
			{#if isCompacting}
				<Loader2 class="size-icon-md animate-spin" />
				Compacting...
			{:else}
				<FoldVertical class="size-icon-md" />
				Compact conversation
			{/if}
		</Button>
	{/if}
{/snippet}

{#snippet contextWindowControl()}
	{#if showContextSlider}
		<section class="mt-1 flex flex-col gap-2 border-t border-border/50 pt-3">
			<div class="flex items-center justify-between gap-2 text-caption max-md:text-body-sm">
				<label class="text-muted-foreground" for="context-window-slider">Context window</label>

				<span class="font-mono font-medium">
					{formatParameters(selectedCtx)}
					<span class="text-muted-foreground">({formatNumber(selectedCtx)})</span>
				</span>
			</div>

			<input
				aria-label="Context window tokens"
				class="h-1.5 w-full cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-50"
				disabled={isReloadDisabled}
				id="context-window-slider"
				max={contextStops.length - 1}
				min={0}
				oninput={(event) => {
					if (!activeModelId) return;

					const idx = Number((event.currentTarget as HTMLInputElement).value);
					const value = contextStops[idx];

					if (value !== undefined) {
						draftCtx = { modelId: activeModelId, value };
					}
				}}
				step={1}
				type="range"
				value={sliderIndex}
			/>

			<div class="flex justify-between font-mono text-caption text-muted-foreground">
				<span>{formatParameters(contextStops[0])}</span>

				<span>{formatParameters(contextStops[contextStops.length - 1])} max</span>
			</div>

			{#if isContextChanged}
				<Button
					class="w-full gap-1.5"
					disabled={isReloadDisabled}
					onclick={handleReloadWithContext}
					size={isTouchSized ? 'lg' : 'sm'}
					variant="secondary"
				>
					{#if isReloadingContext}
						<Loader2 class="size-icon-md animate-spin" />
						Reloading...
					{:else}
						<RefreshCw class="size-icon-sm" />
						Reload with {formatParameters(selectedCtx)}
					{/if}
				</Button>
			{/if}
		</section>
	{/if}
{/snippet}

{#snippet body()}
	{#if gauge.activeModelId !== null && !gauge.isActiveModelLoaded}
		<ContextGaugeLoadModel
			isLoading={gauge.isActiveModelLoading}
			modelId={gauge.activeModelId}
			onLoad={handleLoadWithContext}
			targetCtx={showContextSlider ? selectedCtx : null}
		/>

		{@render contextWindowControl()}
	{:else if showProgressBar}
		<div class="flex justify-between text-caption text-muted-foreground max-md:text-body-sm">
			<span>
				<span class={colorLevelValueTextClass(gauge.colorLevel)}>{gauge.contextPercent}%</span>
				used
			</span>

			<span>
				<span class={colorLevelValueTextClass(gauge.colorLevel)}>
					{formatParameters(gauge.contextAvailable ?? 0)}
				</span>
				remaining
			</span>
		</div>

		<!-- the gauge's own meter: blue while the context is simply being used, the warning's and
		     then the danger's colour as it runs short -->
		<div class="h-1.5 w-full overflow-hidden rounded-full bg-muted">
			<div
				style:width="{gauge.contextPercent}%"
				class={[
					'h-full rounded-full transition-[width] duration-300',
					colorLevelBgClass(gauge.colorLevel)
				]}
			></div>
		</div>

		{@render contextWindowControl()}
	{:else}
		<div class="text-caption text-muted-foreground max-md:text-body-sm">
			No context info available
		</div>
	{/if}

	{#if gauge.hasAnyUsage}
		<ContextGaugeDetails
			averageDecodeSpeed={gauge.averageTokensPerSecond}
			averagePrefillSpeed={gauge.averagePrefillTokensPerSecond}
			cumulativeCacheTotal={gauge.cumulativeCacheTotal}
			cumulativeOutput={gauge.cumulativeOutput}
			cumulativeRead={gauge.cumulativeRead}
			currentCache={gauge.currentCache}
			currentFresh={gauge.currentFresh}
			currentOutput={gauge.currentOutput}
			currentRead={gauge.currentRead}
			kvTotal={gauge.kvTotal}
			speedsOnly={basic}
			transientDetails={gauge.transientDetails}
		/>
	{/if}
{/snippet}

<!-- the shell's padding is the panel's only margin, as in the form's other panels, rather than the
     two stacking; a drawer brings its own frame and so asks the panel for a wider one -->
<div class={['flex flex-col gap-3', inDrawer && 'px-4 pb-4 max-md:gap-4']}>
	{#if inDrawer}
		{@render usage()}
	{:else}
		<div class="flex items-center gap-2">
			<span class="font-medium">Context</span>

			<span class="text-muted-foreground">·</span>

			{@render usage()}
		</div>
	{/if}

	{@render body()}

	<!-- apart from the numbers above: the button compacts now -->
	{#if showCompactButton}
		<div class="mt-2 flex flex-col">
			{@render compactAction()}
		</div>
	{/if}
</div>
