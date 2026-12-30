<script lang="ts">
    import { tick } from "svelte";
    import * as Dialog from "$lib/components/ui/dialog";
    import { Button } from "$lib/components/ui/button";
    import { Input } from "$lib/components/ui/input";
    import { Label } from "$lib/components/ui/label";
    import { api } from "$lib/utils/api";

    let {
        open = $bindable(),
        authMode,
        loginUrl,
        onSignedIn,
        onClose,
    }: {
        open: boolean;
        authMode: "bridge" | "email";
        loginUrl: string | null;
        onSignedIn: () => void;
        onClose: () => void;
    } = $props();

    let email = $state("");
    let name = $state("");
    let code = $state("");
    let step = $state<"email" | "code" | "name">("email");
    let devCode = $state("");
    let error = $state("");
    let busy = $state(false);
    let finished = false;

    // Start over after a sign-in, but not while the dialog is still fading out.
    $effect.pre(() => {
        if (!open || !finished) return;
        finished = false;
        step = "email";
    });

    async function attempt(work: () => Promise<void>) {
        if (busy) return;
        busy = true;
        error = "";
        try {
            await work();
        } catch (failure) {
            error = (failure as Error).message;
        } finally {
            busy = false;
        }
    }

    function sendCode(event: SubmitEvent) {
        event.preventDefault();
        attempt(async () => {
            const result = await api<{ devCode?: string }>("/api/auth/start", "POST", { email });
            devCode = result.devCode ?? "";
            code = "";
            step = "code";
            await tick();
            document.getElementById("sign-in-code")?.focus();
        });
    }

    function verify(event: SubmitEvent) {
        event.preventDefault();
        attempt(async () => {
            const result = await api<{ askName: boolean }>("/api/auth/verify", "POST", { email, code });
            if (!result.askName || !open) return finish();
            name = "";
            step = "name";
            await tick();
            document.getElementById("sign-in-name")?.focus();
        });
    }

    function finish() {
        finished = true;
        open = false;
        onSignedIn();
    }

    function saveName(event: SubmitEvent) {
        event.preventDefault();
        attempt(async () => {
            await api("/api/auth/name", "POST", { email, name });
            finish();
        });
    }
</script>

<Dialog.Root
    bind:open
    onOpenChange={(value) => {
        if (value) return;
        error = "";
        if (step === "name") finish();
        else onClose();
    }}
>
    <Dialog.Content class="gap-4 sm:max-w-sm">
        <Dialog.Header>
            <Dialog.Title class="text-base">
                {authMode === "bridge" ? "Sign in" : step === "email" ? "Continue with email" : step === "code" ? "Enter code" : "What's your name?"}
            </Dialog.Title>
        </Dialog.Header>
        {#if authMode === "bridge"}
            {#if loginUrl}
                <Button href={loginUrl} class="h-10 text-sm pointer-coarse:h-11">Continue to sign in</Button>
            {:else}
                <p class="text-sm text-muted-foreground">Sign-in isn’t set up yet.</p>
            {/if}
        {:else if step === "email"}
            <form class="grid gap-3" onsubmit={sendCode}>
                <Input
                    type="email"
                    class="h-10 text-base md:text-sm pointer-coarse:h-11"
                    placeholder="Email"
                    aria-label="Email"
                    autocomplete="email"
                    maxlength={254}
                    required
                    bind:value={email}
                />
                <Button type="submit" class="h-10 text-sm pointer-coarse:h-11" disabled={busy}>
                    {busy ? "Sending..." : "Email me a code"}
                </Button>
            </form>
        {:else if step === "code"}
            <form class="grid gap-3" onsubmit={verify}>
                <Label for="sign-in-code" class="text-sm leading-relaxed font-normal break-all text-muted-foreground">
                    Code sent to {email}
                </Label>
                <Input
                    id="sign-in-code"
                    class="h-10 text-base tabular-nums md:text-base pointer-coarse:h-11"
                    placeholder="Code"
                    inputmode="numeric"
                    autocomplete="one-time-code"
                    pattern="[0-9]*"
                    maxlength={6}
                    required
                    bind:value={code}
                />
                {#if devCode}
                    <p class="text-sm text-muted-foreground">Development code: <span data-testid="dev-code">{devCode}</span></p>
                {/if}
                <Button type="submit" class="h-10 text-sm pointer-coarse:h-11" disabled={busy}>
                    {busy ? "Signing in..." : "Sign in"}
                </Button>
                <Button
                    type="button"
                    disabled={busy}
                    variant="link"
                    class="text-sm font-normal text-muted-foreground"
                    onclick={() => {
                        step = "email";
                        error = "";
                    }}>Use a different email</Button
                >
            </form>
        {:else}
            <form class="grid gap-3" onsubmit={saveName}>
                <Input
                    id="sign-in-name"
                    class="h-10 text-base md:text-sm pointer-coarse:h-11"
                    placeholder="Name (optional)"
                    aria-label="Name (optional)"
                    autocomplete="name"
                    maxlength={80}
                    bind:value={name}
                />
                <div class="flex items-center justify-end gap-2">
                    <Button type="button" variant="ghost" disabled={busy} onclick={finish}>Skip</Button>
                    <Button type="submit" disabled={busy || !name.trim()}>{busy ? "Saving..." : "Continue"}</Button>
                </div>
            </form>
        {/if}
        {#if error}
            <p class="text-sm text-destructive" role="alert">{error}</p>
        {/if}
    </Dialog.Content>
</Dialog.Root>
