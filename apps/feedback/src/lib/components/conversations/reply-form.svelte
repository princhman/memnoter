<script lang="ts">
    import { Paperclip, X } from "@lucide/svelte";
    import { Button } from "$lib/components/ui/button";
    import { Textarea } from "$lib/components/ui/textarea";
    import { api, ApiError } from "$lib/utils/api";

    let {
        id,
        maxVideoMb,
        onSent,
        onSignedOut,
    }: { id: string; maxVideoMb: number; onSent: () => void; onSignedOut: () => void } = $props();

    // The server's rules, checked early so that nothing is uploaded in vain.
    const MAX_FILES = 5;
    const MAX_OTHER_MB = 20;
    const ACCEPT =
        "image/png,image/jpeg,image/gif,image/webp,image/heic,video/mp4,video/quicktime,video/webm,application/pdf,text/plain,.heic,.mov,.txt,.log,.csv,.md,.json";

    type Picked = { id: string; file: File; uploaded: boolean };
    let text = $state("");
    let picked = $state<Picked[]>([]);
    let progress = $state("");
    let error = $state("");
    let input = $state<HTMLInputElement>();
    // An unchanged retry keeps its id, so it cannot arrive twice.
    let attempt: { id: string; content: string } | null = null;

    const empty = $derived(!text.trim() && !picked.length);

    function add() {
        const chosen = [...(input?.files ?? [])];
        if (input) input.value = "";
        error = "";
        if (picked.length + chosen.length > MAX_FILES) {
            error = `Attach at most ${MAX_FILES} files to a reply.`;
            return;
        }
        const limit = (file: File) => (file.type.startsWith("video/") ? maxVideoMb : MAX_OTHER_MB) * 1024 * 1024;
        if (chosen.some((file) => file.size > limit(file))) {
            error = `Videos must be ${maxVideoMb} MB or smaller, and images, PDFs and text files ${MAX_OTHER_MB} MB.`;
            return;
        }
        picked = [...picked, ...chosen.map((file) => ({ id: crypto.randomUUID(), file, uploaded: false }))];
    }

    async function upload({ id: fileId, file }: Picked) {
        const url = `/api/conversations/${id}/files/${fileId}?name=${encodeURIComponent(file.name)}`;
        let response: Response;
        try {
            response = await fetch(url, { method: "PUT", body: file });
        } catch {
            throw new ApiError(0, "You appear to be offline.");
        }
        if (response.ok) return;
        const data = await response.json().catch(() => null);
        throw new ApiError(response.status, data?.error ?? "Something went wrong. Try again shortly.");
    }

    async function send(event?: SubmitEvent) {
        event?.preventDefault();
        if (empty || progress) return;
        error = "";
        progress = "Sending…";
        try {
            for (const [index, item] of picked.entries()) {
                if (item.uploaded) continue;
                progress = `Uploading ${index + 1} of ${picked.length}…`;
                await upload(item);
                item.uploaded = true;
            }
            progress = "Sending…";
            const files = picked.map((item) => item.id);
            const content = JSON.stringify([text.trim(), files]);
            if (attempt?.content !== content) attempt = { id: crypto.randomUUID(), content };
            await api(`/api/conversations/${id}/replies`, "POST", { id: attempt.id, text: text.trim(), files });
            text = "";
            picked = [];
            attempt = null;
            onSent();
        } catch (failure) {
            const status = (failure as ApiError).status;
            if (status === 401) return onSignedOut();
            error = (failure as Error).message;
            // A file the server no longer has, say after a day, goes up afresh next time.
            if (status === 400) picked = picked.map((item) => ({ ...item, id: crypto.randomUUID(), uploaded: false }));
        } finally {
            progress = "";
        }
    }
</script>

<form class="flex flex-col gap-2" onsubmit={send}>
    <Textarea
        class="max-h-[40svh] min-h-20 resize-none text-base md:text-sm"
        placeholder="Reply"
        aria-label="Reply"
        maxlength={5000}
        readonly={!!progress}
        bind:value={text}
        onkeydown={(event) => event.key === "Enter" && (event.metaKey || event.ctrlKey) && send()}
    />
    {#if picked.length}
        <ul>
            {#each picked as item (item.id)}
                <li class="flex h-9 items-center gap-2 text-sm pointer-coarse:h-11">
                    <Paperclip class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span class="min-w-0 flex-1 truncate">{item.file.name}</span>
                    <Button
                        variant="ghost"
                        size="icon-lg"
                        class="rounded-md text-muted-foreground pointer-coarse:size-11"
                        aria-label={`Remove ${item.file.name}`}
                        disabled={!!progress}
                        onclick={() => (picked = picked.filter((other) => other.id !== item.id))}
                    >
                        <X />
                    </Button>
                </li>
            {/each}
        </ul>
    {/if}
    <div class="flex items-center gap-2">
        <input bind:this={input} type="file" class="hidden" accept={ACCEPT} multiple onchange={add} />
        <Button
            variant="ghost"
            size="icon-lg"
            class="-ml-2.5 rounded-md text-muted-foreground pointer-coarse:size-11"
            aria-label="Attach files"
            disabled={!!progress}
            onclick={() => input?.click()}
        >
            <Paperclip />
        </Button>
        <p class="min-w-0 flex-1 text-xs text-destructive" role="alert">{error}</p>
        <Button type="submit" class="h-10 min-w-28 text-sm pointer-coarse:h-11" disabled={empty || !!progress}>
            {progress || "Send"}
        </Button>
    </div>
</form>
