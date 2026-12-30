<script lang="ts">
    import { onMount, tick } from "svelte";
    import { invalidateAll } from "$app/navigation";
    import { ChevronRight, Plus, Search, X } from "@lucide/svelte";
    import { Button } from "$lib/components/ui/button";
    import { quiet, quietIcon } from "$lib/utils/quiet";
    import AccountMenu from "./account-menu.svelte";
    import BrandName from "./brand-name.svelte";
    import ConversationsLink from "./conversations/conversations-link.svelte";
    import LoadingRows from "./loading-rows.svelte";
    import { api, ApiError } from "$lib/utils/api";
    import { groupItems } from "$lib/utils/groupItems";
    import type { Item as BoardItem } from "$lib/utils/types";
    import Item from "./item.svelte";
    import ReasonDialog from "./reason-dialog.svelte";
    import RequestDialog from "./request-dialog.svelte";
    import SignInDialog from "./sign-in-dialog.svelte";
    import type { PageData } from "../../routes/$types";

    const { data }: { data: PageData } = $props();

    let items = $state<BoardItem[] | null>(null);
    let loadFailed = $state(false);
    let query = $state("");
    let searching = $state(false);
    let searchButton = $state<HTMLElement | null>(null);
    let doneOpen = $state(false);
    let busy = $state<Record<string, boolean>>({});
    let signInOpen = $state(false);
    let requestOpen = $state(false);
    // Kept after closing, so the dialog can finish leaving.
    let reasonFor = $state<BoardItem | null>(null);
    let reasonOpen = $state(false);
    let reasonOpenings = $state(0);
    let notice = $state("");
    let noticeTimer: ReturnType<typeof setTimeout>;
    // What the visitor was doing when they were asked to sign in.
    let pending: { vote: string } | { request: true } | null = null;

    const urgency = $derived(data.authMode === "bridge");
    const canSignIn = $derived(data.authMode === "email" || !!data.loginUrl);
    // A short list is quicker to read than to search.
    const searchable = $derived((items?.length ?? 0) > 10);
    const needle = $derived(searching && searchable ? query.trim().toLocaleLowerCase() : "");
    const matches = $derived(
        (items ?? []).filter((item) => item.title.toLocaleLowerCase().includes(needle)),
    );
    const groups = $derived(groupItems(matches));

    async function load() {
        loadFailed = false;
        try {
            items = (await api<{ items: BoardItem[] }>("/api/board")).items;
        } catch {
            loadFailed = true;
        }
    }

    onMount(() => {
        try {
            doneOpen = localStorage.getItem(DONE_KEY) === "open";
        } catch {
            // Storage can be blocked; Done then starts folded.
        }
        load();
    });

    const DONE_KEY = "portal-done";

    function toggleDone() {
        doneOpen = !doneOpen;
        try {
            localStorage.setItem(DONE_KEY, doneOpen ? "open" : "folded");
        } catch {
            // Not remembered.
        }
    }

    async function closeSearch({ refocus = false } = {}) {
        searching = false;
        query = "";
        if (!refocus) return;
        await tick();
        searchButton?.focus();
    }

    function shortcut(event: KeyboardEvent) {
        if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
        if (!searchable || signInOpen || requestOpen || reasonOpen) return;
        if ((event.target as HTMLElement).closest("input, textarea, [contenteditable], [role=menu]")) return;
        event.preventDefault();
        searching = true;
    }

    const focus = (node: HTMLElement) => node.focus();
    function notify(message: string) {
        notice = message;
        clearTimeout(noticeTimer);
        noticeTimer = setTimeout(() => (notice = ""), 5000);
    }

    function askToSignIn(next: typeof pending) {
        pending = next;
        signInOpen = true;
    }

    async function sessionEnded(next: typeof pending) {
        await invalidateAll();
        askToSignIn(next);
    }

    /** Returns the message to show when the change did not happen. */
    async function change(id: string, method: "PUT" | "DELETE", body?: { name?: string }) {
        if (busy[id]) return null;
        busy[id] = true;
        try {
            const result = await api<Pick<BoardItem, "votes" | "vote">>(`/api/items/${id}/vote`, method, body);
            items = (items ?? []).map((item) => (item.id === id ? { ...item, ...result } : item));
            // Their session has the name now, so it is not asked for again.
            if (body?.name?.trim()) invalidateAll();
            return null;
        } catch (failure) {
            if (failure instanceof ApiError && failure.status === 401) {
                reasonOpen = false;
                await sessionEnded({ vote: id });
                return null;
            }
            // The board moved on without us.
            if (failure instanceof ApiError && failure.status === 404) load();
            return (failure as Error).message;
        } finally {
            busy[id] = false;
        }
    }

    async function toggleVote(item: BoardItem) {
        if (!data.user) return askToSignIn({ vote: item.id });
        const error = await change(item.id, item.vote ? "DELETE" : "PUT", item.vote ? undefined : {});
        if (error) notify(error);
    }

    function editReason(item: BoardItem) {
        reasonFor = item;
        reasonOpenings++;
        reasonOpen = true;
    }

    function newRequest() {
        if (data.user) requestOpen = true;
        else askToSignIn({ request: true });
    }

    async function signedIn() {
        const next = pending;
        pending = null;
        await invalidateAll();
        await load();
        if (next && "request" in next) requestOpen = true;
        if (next && "vote" in next) {
            const item = items?.find((candidate) => candidate.id === next.vote);
            if (item && !item.vote) await toggleVote(item);
        }
    }
</script>

<svelte:window onkeydown={shortcut} />

<main class="flex w-full flex-col gap-8 py-6 sm:py-12">
    <header class="flex min-h-11 items-center justify-between gap-2">
        <h1 class={["flex min-w-0 items-center gap-2 text-sm font-medium whitespace-nowrap sm:text-[15px]", searching && searchable && "sr-only"]}>
            <BrandName brand={data.brand} />
        </h1>
        <!-- The field takes the title's place, so the list stays where it is. -->
        {#if searching && searchable}
            <div
                class="flex flex-1 items-center gap-1 max-sm:-mr-3.5"
                onfocusout={(event) => {
                    if (!query.trim() && !event.currentTarget.contains(event.relatedTarget as Node | null)) closeSearch();
                }}
            >
                <input
                    type="search"
                    class="-ml-2.5 h-9 min-w-0 flex-1 rounded-md bg-muted px-2.5 text-base outline-none placeholder:text-muted-foreground md:text-sm pointer-coarse:h-11 [&::-webkit-search-cancel-button]:hidden"
                    placeholder="Search"
                    aria-label="Search requests"
                    bind:value={query}
                    onkeydown={(event) => event.key === "Escape" && closeSearch({ refocus: true })}
                    {@attach focus}
                />
                <Button variant="ghost" class={quietIcon} aria-label="Close search" onclick={() => closeSearch({ refocus: true })}>
                    <X />
                </Button>
            </div>
        {/if}
        <div class={["-mr-2.5 flex shrink-0 items-center", data.user ? "max-sm:-mr-3.5" : "max-sm:-mr-1.5", searching && searchable && "max-sm:hidden"]}>
            {#if searchable && !searching}
                <Button bind:ref={searchButton} variant="ghost" class={quietIcon} aria-label="Search requests" onclick={() => (searching = true)}>
                    <Search />
                </Button>
            {/if}
            <Button variant="ghost" size="icon-lg" class={quietIcon} aria-label="New request" title="New request" onclick={newRequest}>
                <Plus aria-hidden="true" />
            </Button>
            {#if data.user}
                {#if data.conversations}
                    <ConversationsLink />
                {/if}
                <AccountMenu label={data.user.name ?? data.user.email} />
            {:else if canSignIn}
                <Button variant="ghost" class={quiet} onclick={() => askToSignIn(null)}>Sign in</Button>
            {/if}
        </div>
    </header>

    {#if loadFailed && !items}
        <div class="flex flex-col items-center gap-2 py-12" role="alert">
            <p class="text-sm text-muted-foreground">Couldn’t load requests.</p>
            <Button variant="ghost" class={[quiet, "text-foreground"]} onclick={load}>Try again</Button>
        </div>
    {:else if !items}
        <LoadingRows label="Loading requests" />
    {:else if items.length === 0}
        <p class="py-12 text-center text-sm text-muted-foreground">No requests yet.</p>
    {:else}
        {#each groups as group (group.name)}
            <!-- A search shows every match, folded or not. -->
            {@const folds = group.name === "Done" && !needle}
            <section class="flex flex-col gap-1" aria-label={group.name}>
                <h2 class="flex text-[13px] text-muted-foreground">
                    {#if folds}
                        <button
                            type="button"
                            class="-mx-2.5 flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11"
                            aria-expanded={doneOpen}
                            onclick={toggleDone}
                        >
                            {group.name}
                            <span class="tabular-nums">{group.items.length}</span>
                            <ChevronRight
                                class={["size-3.5 transition-transform duration-150 motion-reduce:transition-none", doneOpen && "rotate-90"]}
                                aria-hidden="true"
                            />
                        </button>
                    {:else}
                        <span class="flex h-8 items-center">{group.name}</span>
                    {/if}
                </h2>
                {#if !folds || doneOpen}
                    <ul>
                        {#each group.items as item (item.id)}
                            <Item
                                {item}
                                busy={!!busy[item.id]}
                                onVote={() => toggleVote(item)}
                                onReason={() => editReason(item)}
                            />
                        {/each}
                    </ul>
                {/if}
            </section>
        {:else}
            <p class="py-12 text-center text-sm text-muted-foreground">No matches.</p>
        {/each}
    {/if}
</main>

<SignInDialog
    bind:open={signInOpen}
    authMode={data.authMode}
    loginUrl={data.loginUrl}
    onSignedIn={signedIn}
    onClose={() => (pending = null)}
/>
<RequestDialog
    bind:open={requestOpen}
    {urgency}
    emailNote={data.repliesByEmail}
    askName={data.askName}
    onNamed={invalidateAll}
    onCreated={(item) => (items = [item, ...(items ?? [])])}
    onSignedOut={() => sessionEnded({ request: true })}
/>
{#if reasonFor}
    {#key reasonOpenings}
        <ReasonDialog
            bind:open={reasonOpen}
            item={reasonFor}
            {urgency}
            emailNote={data.repliesByEmail && reasonFor.type === "issue"}
            askName={data.askName}
            onSave={(value) => change(reasonFor!.id, "PUT", value)}
        />
    {/key}
{/if}
{#if notice}
    <div class="fixed right-4 bottom-4 z-50 max-w-[calc(100%-2rem)] rounded-lg bg-popover px-4 py-3 text-sm text-popover-foreground shadow-xl" role="alert">
        {notice}
    </div>
{/if}
