<script lang="ts">
    import { onMount } from "svelte";
    import { invalidateAll } from "$app/navigation";
    import LoadingRows from "$lib/components/loading-rows.svelte";
    import { Button } from "$lib/components/ui/button";
    import { api, ApiError } from "$lib/utils/api";
    import { date, onReturn, statusLabels, type Summary } from "$lib/utils/conversations";

    let conversations = $state<Summary[] | null>(null);
    let failure = $state("");

    async function load() {
        failure = "";
        try {
            conversations = (await api<{ conversations: Summary[] }>("/api/conversations")).conversations;
        } catch (error) {
            if ((error as ApiError).status === 401) await invalidateAll();
            else failure = (error as Error).message;
        }
    }

    onMount(() => {
        load();
        return onReturn(load);
    });
</script>

<section class="flex flex-col gap-1">
    <h2 class="flex h-8 items-center text-[13px] text-muted-foreground">Conversations</h2>
    {#if failure && !conversations}
        <div class="flex flex-col items-center gap-2 py-12" role="alert">
            <p class="text-sm text-muted-foreground">{failure}</p>
            <Button variant="ghost" class="h-9 rounded-md px-2.5 text-sm pointer-coarse:h-11" onclick={load}>Try again</Button>
        </div>
    {:else if !conversations}
        <LoadingRows label="Loading conversations" />
    {:else if !conversations.length}
        <p class="py-12 text-center text-sm text-muted-foreground">No conversations yet.</p>
    {:else}
        <ul>
            {#each conversations as conversation (conversation.id)}
                <li>
                    <a
                        href={`/conversations/${conversation.id}`}
                        class="-mx-2.5 flex items-baseline gap-3 rounded-md px-2.5 py-2 outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-3"
                    >
                        <span class="flex min-w-0 flex-1 items-center gap-2">
                            <span class={["truncate text-sm pointer-coarse:text-[15px]", conversation.unread && "font-medium"]}>
                                {conversation.title}
                            </span>
                            {#if conversation.unread}
                                <span class="size-1.5 shrink-0 rounded-full bg-vote"><span class="sr-only">New answer</span></span>
                            {/if}
                        </span>
                        <span class="shrink-0 text-xs text-muted-foreground">{statusLabels[conversation.status]}</span>
                        <span class="w-14 shrink-0 text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                            {date(conversation.updatedAt)}
                        </span>
                    </a>
                </li>
            {/each}
        </ul>
    {/if}
</section>
