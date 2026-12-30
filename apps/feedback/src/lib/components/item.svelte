<script lang="ts">
    import { ChevronUp, MessageSquare, MessageSquareText } from "@lucide/svelte";
    import type { Item } from "$lib/utils/types";

    let {
        item,
        busy,
        onVote,
        onReason,
    }: {
        item: Item;
        busy: boolean;
        onVote: () => void;
        onReason: () => void;
    } = $props();

    const reasonLabel = $derived(item.vote?.reason ? "Edit reason" : "Add reason");
    const ReasonIcon = $derived(item.vote?.reason ? MessageSquareText : MessageSquare);
    const control =
        "inline-flex h-9 cursor-pointer items-center justify-end rounded-md px-1.5 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11";
</script>

<li class="group -mx-2.5 flex items-center gap-1 rounded-md px-2.5 hover:bg-muted/70">
    <span class="min-w-0 flex-1 py-2 text-sm leading-snug break-words pointer-coarse:text-[15px]">{item.title}</span>
    <!-- Reserved on every row, so voting never moves or rewraps a title. -->
    <div class="flex w-11 shrink-0 justify-end [@media(hover:hover)]:w-24">
        {#if item.vote}
            <!-- At rest only touch screens show it; elsewhere it waits for hover or keyboard focus. -->
            <button
                type="button"
                class={[control, "min-w-11 text-xs text-muted-foreground group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 [@media(hover:hover)]:opacity-0"]}
                aria-label={`${reasonLabel} for ${item.title}`}
                onclick={onReason}
            >
                <ReasonIcon class="size-4 [@media(hover:hover)]:hidden" aria-hidden="true" />
                <span class="hidden [@media(hover:hover)]:inline">{reasonLabel}</span>
            </button>
        {/if}
    </div>
    <!-- Not disabled while saving: that would drop keyboard focus and blink. -->
    <button
        type="button"
        class={[control, "-mr-1.5 min-w-12 shrink-0 gap-1 text-[13px] tabular-nums", item.vote ? "text-vote hover:text-vote" : "text-muted-foreground"]}
        aria-pressed={!!item.vote}
        aria-label={`${item.vote ? "Remove your vote for" : "Vote for"} ${item.title}, ${item.votes} ${item.votes === 1 ? "vote" : "votes"}`}
        aria-busy={busy}
        onclick={onVote}
    >
        <ChevronUp class="size-3.5" aria-hidden="true" />
        <span class="min-w-[2ch] text-right">{item.votes}</span>
    </button>
</li>
