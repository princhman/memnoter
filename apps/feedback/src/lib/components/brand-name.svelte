<script lang="ts">
    let { brand }: { brand: string } = $props();
</script>

{#if brand === "Memnoter"}
    <img src="/memnoter.png" alt="" width="20" height="20" class="rounded-[5px]" />
{/if}
<!-- The narrowest phones have room for the name only. -->
{brand} <span class="-ml-1 max-[383px]:sr-only">feedback</span>
