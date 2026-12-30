<script lang="ts">
    import { Button } from "./ui/button";
    import { Input } from "./ui/input";
    import type { PageData } from "../../routes/$types";

    let { data, error }: { data: PageData; error?: string } = $props();
</script>

<main class="flex min-h-svh flex-col items-center justify-center gap-4 py-8 text-center">
    <h1 class="text-2xl font-semibold">{data.brand} feedback</h1>
    {#if !data.canConnect}
        <p class="text-sm text-muted-foreground">The portal hasn’t been configured yet.</p>
        <Button href="https://github.com/princhman/memnoter/tree/main/apps/feedback">
            Setup instructions
        </Button>
    {:else if !data.hasSetupSecret}
        <p class="text-sm text-muted-foreground">Set SETUP_SECRET to connect Linear.</p>
    {:else}
        <form method="POST" action="?/connect" class="flex w-full max-w-xs flex-col gap-2">
            <Input
                type="password"
                name="secret"
                class="h-10 text-base md:text-sm"
                placeholder="Setup secret"
                aria-label="Setup secret"
                autocomplete="off"
                required
            />
            <Button type="submit" class="h-10 gap-2 text-sm">
                Connect Linear
                <img src="/linear-dark-logo.svg" alt="" width="16" class="dark:invert-0 invert" />
            </Button>
        </form>
        {#if error}
            <p class="text-sm text-destructive" role="alert">{error}</p>
        {/if}
    {/if}
</main>
