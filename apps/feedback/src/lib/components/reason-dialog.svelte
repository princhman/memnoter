<script lang="ts">
    import * as Dialog from "$lib/components/ui/dialog";
    import { Button } from "$lib/components/ui/button";
    import { Checkbox } from "$lib/components/ui/checkbox";
    import { Input } from "$lib/components/ui/input";
    import { Label } from "$lib/components/ui/label";
    import { Textarea } from "$lib/components/ui/textarea";
    import type { Item } from "$lib/utils/types";

    let {
        open = $bindable(),
        item,
        urgency,
        emailNote,
        askName,
        onSave,
    }: {
        open: boolean;
        item: Item;
        urgency: boolean;
        emailNote: boolean;
        askName: boolean;
        onSave: (change: { reason: string; urgent: boolean; name?: string }) => Promise<string | null>;
    } = $props();

    // svelte-ignore state_referenced_locally
    let reason = $state(item.vote?.reason ?? "");
    // svelte-ignore state_referenced_locally
    let urgent = $state(item.vote?.urgent ?? false);
    // As it was on opening, so the field does not vanish from a dialog on screen.
    // svelte-ignore state_referenced_locally
    const asking = askName;
    let name = $state("");
    let error = $state("");
    let busy = $state(false);

    async function submit(event: SubmitEvent) {
        event.preventDefault();
        busy = true;
        error = (await onSave({ reason, urgent, name: asking ? name : undefined })) ?? "";
        busy = false;
        if (!error) open = false;
    }
</script>

<Dialog.Root bind:open>
    <Dialog.Content class="sm:max-w-md">
        <Dialog.Header>
            <Dialog.Title class="pr-8 text-base leading-snug break-words">{item.title}</Dialog.Title>
        </Dialog.Header>
        <form class="grid gap-4" onsubmit={submit}>
            <Textarea
                class="max-h-[40svh] min-h-24 resize-none text-base md:text-sm"
                placeholder="Why is it useful?"
                aria-label="Why is it useful?"
                maxlength={5000}
                selectEndOnFocus
                bind:value={reason}
            />
            {#if asking}
                <Input
                    class="-mt-1 h-10 text-base md:text-sm pointer-coarse:h-11"
                    placeholder="Name (optional)"
                    aria-label="Name (optional)"
                    autocomplete="name"
                    maxlength={80}
                    bind:value={name}
                />
            {/if}
            {#if emailNote}
                <p class="-mt-2 text-xs text-muted-foreground">We may reply by email.</p>
            {/if}
            {#if urgency}
                <div class="flex items-center gap-2">
                    <Checkbox id="vote-urgent" bind:checked={urgent} />
                    <Label for="vote-urgent" class="text-sm">Urgent</Label>
                </div>
            {/if}
            {#if error}
                <p class="text-sm text-destructive" role="alert">{error}</p>
            {/if}
            <Button type="submit" class="h-10 text-sm pointer-coarse:h-11" disabled={busy}>
                {busy ? "Saving..." : "Save"}
            </Button>
        </form>
    </Dialog.Content>
</Dialog.Root>
