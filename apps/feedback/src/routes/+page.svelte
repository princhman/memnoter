<script lang="ts">
    import type { ActionData, PageData } from "./$types";
    import Board from "$lib/components/board.svelte";
    import NotConnectedLinear from "$lib/components/not-connected-linear.svelte";

    let { data, form }: { data: PageData; form: ActionData } = $props();
</script>

{#if data.connected}
    <Board {data} />
{:else}
    <NotConnectedLinear {data} error={form?.message} />
{/if}
