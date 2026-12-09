<script lang="ts">
	import { Button } from '@ggml-org/llama-ui/ui/button';
	import { Loader2 } from '@lucide/svelte';
	import { formatParameters } from '#lib/utils/formatters.ts';

	interface Props {
		modelId: string | null;
		isLoading: boolean;
		onLoad: () => void;
		targetCtx?: number | null;
	}

	let { isLoading, modelId, onLoad, targetCtx = null }: Props = $props();
</script>

{#if modelId !== null && !isLoading}
	<div
		class="flex flex-col gap-2 border-t border-border/50 pt-2 text-caption text-muted-foreground"
	>
		<span>Available context size is only visible once the model is loaded.</span>

		<Button class="self-start" onclick={onLoad} size="sm" variant="outline">
			{targetCtx !== null ? `Load (${formatParameters(targetCtx)})` : 'Load model'}
		</Button>
	</div>
{:else if isLoading}
	<div
		class="flex items-center gap-2 border-t border-border/50 pt-2 text-caption text-muted-foreground"
	>
		<Loader2 class="size-icon-sm animate-spin" />

		<span>Loading model...</span>
	</div>
{/if}
