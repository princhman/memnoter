<script lang="ts">
    import { onMount, tick } from "svelte";
    import { invalidateAll } from "$app/navigation";
    import { page } from "$app/state";
    import { ChevronLeft } from "@lucide/svelte";
    import EntryFiles from "$lib/components/conversations/entry-files.svelte";
    import ReplyForm from "$lib/components/conversations/reply-form.svelte";
    import LoadingRows from "$lib/components/loading-rows.svelte";
    import { Button } from "$lib/components/ui/button";
    import { api, ApiError } from "$lib/utils/api";
    import { date, onReturn, statusLabels, type Conversation } from "$lib/utils/conversations";
    import type { PageData } from "./$types";

    let { data }: { data: PageData } = $props();

    const id = $derived(page.params.id!);
    let conversation = $state<Conversation | null>(null);
    let failure = $state("");
    let newest = $state<HTMLElement>();

    async function load({ show = false } = {}) {
        failure = "";
        try {
            const loaded = await api<Conversation>(`/api/conversations/${id}`);
            const grown = loaded.entries.length !== conversation?.entries.length;
            conversation = loaded;
            const last = loaded.entries.at(-1);
            // If this is lost, the dot is back next time.
            if (loaded.unread && last) api(`/api/conversations/${id}/read`, "POST", { at: last.at }).catch(() => {});
            if (show && grown) {
                await tick();
                newest?.scrollIntoView({ block: "nearest" });
            }
        } catch (error) {
            if ((error as ApiError).status === 401) await invalidateAll();
            else failure = (error as Error).message;
        }
    }

    onMount(() => {
        load({ show: true });
        return onReturn(() => load());
    });
</script>

<section class="flex flex-col gap-4">
    <div class="flex h-9 items-center justify-between gap-2 pointer-coarse:h-11">
        <a
            href="/conversations"
            class="-ml-2.5 flex h-full items-center gap-1 rounded-md pr-2.5 pl-1.5 text-[13px] text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
            <ChevronLeft class="size-4" aria-hidden="true" />
            Conversations
        </a>
        {#if conversation}
            <span class="text-xs text-muted-foreground">{statusLabels[conversation.status]}</span>
        {/if}
    </div>

    {#if conversation}
        <h2 class="sr-only">{conversation.title}</h2>
        <ol class="flex flex-col gap-6">
            {#each conversation.entries as entry, index (entry.id)}
                <li>
                    <article class="flex flex-col gap-1.5">
                        <p class="flex items-baseline gap-2 text-xs">
                            <span class="font-medium">{entry.from === "you" ? "You" : entry.author || data.brand}</span>
                            <time datetime={entry.at} class="text-muted-foreground">{date(entry.at, true)}</time>
                        </p>
                        <!-- Plain text, whatever it looks like. -->
                        {#if entry.text}
                            <p class="text-sm leading-relaxed break-words whitespace-pre-wrap">{entry.text}</p>
                        {:else if !entry.files.length}
                            <p class="text-sm text-muted-foreground">No description</p>
                        {/if}
                        <EntryFiles files={entry.files} />
                    </article>
                    {#if index === conversation.entries.length - 1}
                        <div bind:this={newest}></div>
                    {/if}
                </li>
            {/each}
        </ol>
        {#if failure}
            <p class="text-xs text-destructive" role="alert">{failure}</p>
        {/if}
        <ReplyForm {id} maxVideoMb={data.maxVideoMb} onSent={() => load({ show: true })} onSignedOut={invalidateAll} />
    {:else if failure}
        <div class="flex flex-col items-center gap-2 py-12" role="alert">
            <p class="text-sm text-muted-foreground">{failure}</p>
            <Button variant="ghost" class="h-9 rounded-md px-2.5 text-sm pointer-coarse:h-11" onclick={() => load({ show: true })}>Try again</Button>
        </div>
    {:else}
        <LoadingRows label="Loading conversation" />
    {/if}
</section>
