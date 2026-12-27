import { settingsCopy } from "./settings-copy";
import { PASSPHRASE_MIN_LENGTH as MIN_PASSPHRASE } from "@/lib/sync/protocol";
import { useState, type FormEvent } from "react";
import { useSelector } from "@tanstack/react-store";
import { isWebHost } from "@/lib/backend";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DEFAULT_SYNC_SERVER,
  startSignIn,
  unlockKey,
  codeSignIn,
  deleteSyncAccount,
} from "@/lib/sync/account";
import {
  deleteCloudData,
  disableSync,
  enableSync,
  enableSyncedPdfMoves,
  retrySync,
  syncDownloadLabel,
  syncStatusStore,
  type SyncUiStatus,
} from "@/lib/sync/manager";



type Step =
  | { kind: "email" }
  | { kind: "code"; email: string; continueSignIn: ReturnType<typeof codeSignIn> }
  | { kind: "passphrase"; email: string; userId: string; token: string; isNew: boolean };

const formatTime = (ms: number) =>
  new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

function describe(status: SyncUiStatus) {
  switch (status.state) {
    case "synced":
      return status.lastSyncedAt ? `Up to date as of ${formatTime(status.lastSyncedAt)}.` : "Up to date";
    case "connecting":
      return isWebHost() ? "Connecting to sync…" : "Syncing…";
    case "syncing":
      return status.initialDownload ? "Connecting to sync…" : "Syncing…";
    case "offline":
      return "Offline. Changes are kept on this device and sync when you're back online.";
    case "error":
      return status.error ?? "Sync stopped.";
    default:
      return "Not running.";
  }
}

const SignIn = () => {
  const [server, setServer] = useState(DEFAULT_SYNC_SERVER);
  const [step, setStep] = useState<Step>({ kind: "email" });
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [devCode, setDevCode] = useState<string | null>(null);

  function backToEmail() {
    setStep({ kind: "email" });
    setCode("");
    setPassphrase("");
    setConfirm("");
    setError(null);
  }

  async function attempt(task: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  const sendCode = (address: string) => attempt(async () => {
    const result = await startSignIn(server, address);
    setCode("");
    setDevCode(result.devCode ?? null);
    setStep({ kind: "code", email: address, continueSignIn: codeSignIn(server, address) });
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (step.kind === "email") {
      void sendCode(email.trim());
    } else if (step.kind === "code") {
      void attempt(async () => {
        const session = await step.continueSignIn(code.trim());
        setStep({ kind: "passphrase", ...session });
      });
    } else {
      if (step.isNew && passphrase.length < MIN_PASSPHRASE) {
        setError(`Use at least ${MIN_PASSPHRASE} characters.`);
        return;
      }
      if (step.isNew && passphrase !== confirm) {
        setError("The passphrases don't match.");
        return;
      }
      void attempt(async () => {
        const key = await unlockKey(server, step.token, passphrase);
        await enableSync({ server, email: step.email, userId: step.userId, token: step.token, key });
      });
    }
  };

  return (
    <form onSubmit={submit} className="flex min-w-0 flex-col gap-3 rounded-lg bg-muted/50 p-3">
      {step.kind === "email" && (
        <>
          {import.meta.env.DEV && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="sync-server">Server (development)</Label>
              <Input id="sync-server" value={server} onChange={(event) => setServer(event.target.value)} />
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="sync-email">Email</Label>
            <Input
              id="sync-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </div>
          <p className="text-sm text-muted-foreground">We'll email you a 6-digit code. No password needed.</p>
        </>
      )}

      {step.kind === "code" && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="sync-code" className="block wrap-anywhere leading-snug">Code sent to {step.email}</Label>
          <Input
            id="sync-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            required
            autoFocus
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))}
          />
          {error && <Button type="button" size="sm" variant="ghost" disabled={busy}
            onClick={() => void sendCode(step.email)}>Send new code</Button>}
          {devCode && <p className="text-sm text-muted-foreground">Development code: {devCode}</p>}
        </div>
      )}

      {step.kind === "passphrase" && (
        <>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="sync-passphrase">
              {step.isNew ? "Create a sync passphrase" : "Sync passphrase"}
            </Label>
            <Input
              id="sync-passphrase"
              type="password"
              autoComplete={step.isNew ? "new-password" : "current-password"}
              required
              autoFocus
              value={passphrase}
              onChange={(event) => setPassphrase(event.target.value)}
            />
          </div>
          {step.isNew && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="sync-confirm">Repeat passphrase</Label>
              <Input
                id="sync-confirm"
                type="password"
                autoComplete="new-password"
                required
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
              />
            </div>
          )}
          <p className="text-sm text-muted-foreground">
            {step.isNew
              ? "Your notes are encrypted on this device with this passphrase before they're uploaded, so nobody else can read them. Keep it somewhere safe: if you forget it, the cloud copy can't be recovered. The notes on your devices aren't affected."
              : "Enter the passphrase you set on your other device."}
          </p>
          {!step.isNew && (
            <>
              <Button type="button" variant="ghost" size="sm" className="h-auto min-h-7 max-w-full self-start whitespace-normal" disabled={busy}
                onClick={() => setResetting(true)}>
                Forgot your passphrase?
              </Button>
              <DeleteSyncDialog open={resetting} onOpenChange={setResetting} action={{
                kind: "reset",
                email: step.email,
                remove: async () => {
                  await deleteSyncAccount(server, step.token);
                  backToEmail();
                },
              }} />
            </>
          )}
        </>
      )}

      {error && (
        <p role="alert" className="wrap-anywhere whitespace-pre-line text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        {step.kind !== "email" && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={backToEmail}
          >
            Back
          </Button>
        )}
        <Button type="submit" size="sm" disabled={busy}>
          {busy
            ? step.kind === "passphrase"
              ? "Unlocking…"
              : "Please wait…"
            : step.kind === "email"
              ? "Send code"
              : step.kind === "code"
                ? "Continue"
                : "Turn on sync"}
        </Button>
      </div>
    </form>
  );
};

const SyncSection = () => {
  const status = useSelector(syncStatusStore, (state) => state);
  const downloading = syncDownloadLabel(status);
  const [signingOut, setSigningOut] = useState(false);
  const account = status.account;
  const [deleting, setDeleting] = useState<Deletion | null>(null);
  const [upgrading, setUpgrading] = useState(false);

  if (status.offlinePreview) {
    return (
      <section className="flex flex-col gap-1">
        <h2 id={settingsCopy.sync.id} className="font-medium">{settingsCopy.sync.label}</h2>
        <p className="text-sm text-muted-foreground">
          This preview is permanently offline. Changes stay in this copy.
        </p>
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col items-start justify-between gap-3 @min-[24rem]:flex-row @min-[24rem]:gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id={settingsCopy.sync.id} className="font-medium">{settingsCopy.sync.label}</h2>
          <p className="wrap-anywhere text-sm text-muted-foreground">
            {status.account ? `Signed in as ${status.account.email}.` : settingsCopy.sync.description}
          </p>
          {status.account && (
            <p role={status.state === "error" ? "alert" : "status"}
              className={status.state === "error" ? "wrap-anywhere whitespace-pre-line text-sm text-destructive" : "wrap-anywhere text-sm text-muted-foreground"}>
              {downloading ?? describe(status)}
            </p>
          )}
        </div>
        {status.account && (
          <div className="flex shrink-0 gap-2">
            {status.state === "error" && !status.signOutFailed && (
              <Button variant="outline" size="sm" disabled={signingOut} onClick={() => void retrySync()}>
                Retry
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={signingOut || status.ownershipQuarantined}
              onClick={async () => {
                setSigningOut(true);
                try {
                  await disableSync();
                } finally {
                  setSigningOut(false);
                }
              }}
            >
              {status.signOutFailed ? "Retry sign out" : "Sign out"}
            </Button>
          </div>
        )}
      </div>
      {!status.account && status.error && (
        <p role="alert" className="wrap-anywhere whitespace-pre-line text-sm text-destructive">
          {status.error}
        </p>
      )}
      {status.loaded && !status.account && <SignIn />}
      {status.account && !status.signOutFailed && status.ownershipUpgrade && (
        <div>
          <Button variant="outline" size="sm" className="h-auto min-h-7 max-w-full whitespace-normal" disabled={signingOut} onClick={() => setUpgrading(true)}>
            {status.ownershipUpgrade === "pending" ? "Resume PDF move upgrade…" : "Enable PDF moves between modules…"}
          </Button>
        </div>
      )}
      {account && !status.signOutFailed && !status.ownershipQuarantined && (
        <div className="flex flex-wrap gap-1">
          <Button variant="ghost" size="sm" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={signingOut}
            onClick={() => setDeleting({
              kind: "cloud", email: account.email, remove: () => deleteCloudData(account, "cloud"),
            })}>
            Delete cloud data…
          </Button>
          <Button variant="ghost" size="sm" className="text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={signingOut}
            onClick={() => setDeleting({
              kind: "account", email: account.email, remove: () => deleteCloudData(account, "account"),
            })}>
            Delete account…
          </Button>
        </div>
      )}
      <EnablePdfMoves open={upgrading} onOpenChange={setUpgrading} />
      {deleting && <DeleteSyncDialog open action={deleting} onOpenChange={open => { if (!open) setDeleting(null); }} />}
    </section>
  );
};

const EnablePdfMoves = ({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog open={open} onOpenChange={next => {
      if (busy) return;
      setError(null);
      onOpenChange(next);
    }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle className="leading-snug">Enable PDF moves between modules?</DialogTitle>
          <DialogDescription>
            Update and finish syncing every device first. Enabling this upgrade changes this vault permanently.
            Older apps will need an update to sync it.
          </DialogDescription>
        </DialogHeader>
        {error && <p role="alert" className="wrap-anywhere whitespace-pre-line text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" disabled={busy}>Cancel</Button>} />
          <Button disabled={busy} onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await enableSyncedPdfMoves();
              onOpenChange(false);
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : String(cause));
            } finally {
              setBusy(false);
            }
          }}>
            {busy ? "Enabling…" : "Enable PDF moves"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

type Deletion = {
  kind: "cloud" | "account" | "reset";
  email: string;
  remove: () => Promise<void>;
};

const DeleteSyncDialog = ({ open, onOpenChange, action }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  action: Deletion;
}) => {
  const label = action.kind === "cloud" ? "Delete cloud data"
    : action.kind === "reset" ? "Delete sync account" : "Delete account";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setError(null);
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle className="leading-snug">{label}?</DialogTitle>
          <DialogDescription>
            {action.kind === "reset" && "Your passphrase can’t be recovered. "}
            {action.kind === "cloud"
              ? `This permanently deletes all cloud notes, files and review history for ${action.email}. Your sync account is kept. Turning sync on again uploads your local copies.`
              : `This permanently deletes the sync account for ${action.email} and all its cloud notes, files and review history.`}{" "}
            Every device will be signed out. Local copies stay on your devices. Back them up first.
            <span className="mt-2 block font-medium text-foreground">Anything stored only in the cloud will be lost.</span>
            {action.kind === "reset" && "Sign in again to create a new account and passphrase."}
          </DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="wrap-anywhere whitespace-pre-line text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <DialogClose
            render={
              <Button variant="outline" disabled={busy}>
                Cancel
              </Button>
            }
          />
          <Button
            type="button"
            variant="destructive"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await action.remove();
                onOpenChange(false);
              } catch (cause) {
                setError(cause instanceof Error ? cause.message : String(cause));
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Deleting…" : label}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default SyncSection;
