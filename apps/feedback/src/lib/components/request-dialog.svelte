<script lang="ts">
    import { untrack } from "svelte";
    import * as Dialog from "$lib/components/ui/dialog";
    import { Button } from "$lib/components/ui/button";
    import { Checkbox } from "$lib/components/ui/checkbox";
    import { Input } from "$lib/components/ui/input";
    import { Label } from "$lib/components/ui/label";
    import { Textarea } from "$lib/components/ui/textarea";
    import { api, ApiError } from "$lib/utils/api";
    import type { Item } from "$lib/utils/types";

    let {
        open = $bindable(),
        urgency,
        emailNote,
        askName,
        onNamed,
        onCreated,
        onSignedOut,
    }: {
        open: boolean;
        urgency: boolean;
        emailNote: boolean;
        askName: boolean;
        onNamed: () => void;
        onCreated: (item: Item) => void;
        onSignedOut: () => void;
    } = $props();

    let title = $state("");
    let reason = $state("");
    let urgent = $state(false);
    let name = $state("");
    // As it was on opening, so the field does not vanish from a dialog on screen.
    let named = $state(false);
    let sent = $state(false);
    let error = $state("");
    let busy = $state(false);

    // Reset on opening, so the dialog keeps what it shows while it fades out.
    $effect.pre(() => {
        if (!open) return;
        named = !untrack(() => askName);
        sent = false;
        error = "";
    });

    async function submit(event: SubmitEvent) {
        event.preventDefault();
        busy = true;
        error = "";
        try {
            const result = await api<{ pending: boolean; item?: Item }>("/api/requests", "POST", {
                title,
                reason,
                urgent,
                name: named ? undefined : name,
            });
            if (!named && name.trim()) onNamed();
            title = reason = "";
            urgent = false;
            if (result.item) {
                open = false;
                onCreated(result.item);
            } else {
                sent = true;
            }
        } catch (failure) {
            if (failure instanceof ApiError && failure.status === 401) {
                open = false;
                onSignedOut();
            } else {
                error = (failure as Error).message;
            }
        } finally {
            busy = false;
        }
    }
</script>

<Dialog.Root bind:open>
    <Dialog.Content class="sm:max-w-md">
        <Dialog.Header>
            <Dialog.Title class="text-base">New request</Dialog.Title>
        </Dialog.Header>
        {#if sent}
            <p class="text-sm" role="status">Sent. It will appear once it has been reviewed.</p>
        {:else}
            <form class="grid gap-3" onsubmit={submit}>
                <Input
                    class="h-10 text-base md:text-sm pointer-coarse:h-11"
                    placeholder="Title"
                    aria-label="Title"
                    maxlength={200}
                    required
                    bind:value={title}
                />
                <Textarea
                    class="max-h-[40svh] min-h-24 resize-none text-base md:text-sm"
                    placeholder="Why is it useful? (optional)"
                    aria-label="Why is it useful? (optional)"
                    maxlength={5000}
                    bind:value={reason}
                />
                {#if !named}
                    <Input
                        class="h-10 text-base md:text-sm pointer-coarse:h-11"
                        placeholder="Name (optional)"
                        aria-label="Name (optional)"
                        autocomplete="name"
                        maxlength={80}
                        bind:value={name}
                    />
                {/if}
                {#if emailNote}
                    <p class="-mt-1 text-xs text-muted-foreground">We may reply by email.</p>
                {/if}
                {#if urgency}
                    <div class="flex items-center gap-2">
                        <Checkbox id="request-urgent" bind:checked={urgent} />
                        <Label for="request-urgent" class="text-sm">Urgent</Label>
                    </div>
                {/if}
                {#if error}
                    <p class="text-sm text-destructive" role="alert">{error}</p>
                {/if}
                <Button type="submit" class="h-10 text-sm pointer-coarse:h-11" disabled={busy}>
                    {busy ? "Sending..." : "Send"}
                </Button>
            </form>
        {/if}
    </Dialog.Content>
</Dialog.Root>
