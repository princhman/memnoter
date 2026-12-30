<script lang="ts">
    import { onMount } from "svelte";
    import { Inbox } from "@lucide/svelte";
    import { api } from "$lib/utils/api";
    import { onReturn, type Summary } from "$lib/utils/conversations";
    import { quietIcon } from "$lib/utils/quiet";

    let unread = $state(false);

    async function check() {
        try {
            const { conversations } = await api<{ conversations: Summary[] }>("/api/conversations");
            unread = conversations.some((conversation) => conversation.unread);
        } catch {
            // The dot waits for the next look; the page itself says what is wrong.
        }
    }

    onMount(() => {
        check();
        return onReturn(check);
    });
</script>

<a
    href="/conversations"
    title="Conversations"
    class={[quietIcon, "relative inline-flex items-center justify-center hover:bg-muted hover:text-foreground"]}
    aria-label={unread ? "Conversations, new answer" : "Conversations"}
>
    <Inbox class="size-4" aria-hidden="true" />
    <!-- Over the corner, so nothing moves when it appears. -->
    {#if unread}
        <span class="absolute top-2 right-0.5 size-1.5 rounded-full bg-vote" aria-hidden="true"></span>
    {/if}
</a>
