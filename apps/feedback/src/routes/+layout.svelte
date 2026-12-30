<script lang="ts">
    import "./layout.css";
    import { page } from "$app/state";
    import type { LayoutData } from "./$types";

    let { children, data }: { children: import("svelte").Snippet; data: LayoutData } =
        $props();
    const icon = $derived(data.brand === "Memnoter" ? "/memnoter.png" : "/logo.svg");
</script>

<svelte:head
    ><link rel="icon" href={icon} /><title>{data.brand} feedback</title></svelte:head
>
<div class={["mx-auto w-full px-4 sm:px-6", page.route.id === "/" ? "max-w-2xl" : "max-w-xl"]}>
    {@render children()}
</div>
