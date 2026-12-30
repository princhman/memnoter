<script lang="ts">
    let { label }: { label: string } = $props();
</script>

<div role="status" aria-label={label}>
    {#each [70, 45, 60, 52] as width}
        <div class="flex h-9 animate-pulse items-center motion-reduce:animate-none">
            <div class="h-3 rounded-full bg-muted" style:width={`${width}%`}></div>
        </div>
    {/each}
</div>
