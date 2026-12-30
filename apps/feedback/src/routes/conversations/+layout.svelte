<script lang="ts">
    import { invalidateAll } from "$app/navigation";
    import AccountMenu from "$lib/components/account-menu.svelte";
    import BrandName from "$lib/components/brand-name.svelte";
    import SignInDialog from "$lib/components/sign-in-dialog.svelte";
    import { Button } from "$lib/components/ui/button";
    import type { LayoutData } from "./$types";

    let { data, children }: { data: LayoutData; children: import("svelte").Snippet } = $props();

    // Asked at once on arriving, as from a link in an email.
    // svelte-ignore state_referenced_locally
    let signInOpen = $state(!data.email);
</script>

<main class="flex w-full flex-col gap-6 py-6 sm:py-12">
    <header class="flex min-h-11 items-center justify-between gap-2">
        <h1 class="min-w-0 text-sm font-medium whitespace-nowrap sm:text-[15px]">
            <a href="/" class="-mx-2 flex h-9 items-center gap-2 rounded-md px-2 outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11">
                <BrandName brand={data.brand} />
            </a>
        </h1>
        {#if data.email}
            <div class="-mr-2.5 max-sm:-mr-3.5">
                <AccountMenu label={data.email} />
            </div>
        {/if}
    </header>

    {#if data.email}
        {@render children()}
    {:else}
        <div class="flex flex-col items-center gap-3 py-12">
            <p class="text-sm text-muted-foreground">Sign in to see your conversations.</p>
            <Button class="h-10 px-4 text-sm pointer-coarse:h-11" onclick={() => (signInOpen = true)}>Sign in</Button>
        </div>
    {/if}
</main>

<SignInDialog bind:open={signInOpen} authMode="email" loginUrl={null} onSignedIn={invalidateAll} onClose={() => {}} />
