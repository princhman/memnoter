import { useState } from "react";
import { api } from "./lib/utils/api";
import { Button, Input, Failure, Modal } from "./ui";

export function SignIn({ close, finish }: { close: () => void; finish: () => void }) {
  const [step, setStep] = useState<"email" | "code" | "name">("email");
  const [email, setEmail] = useState("");
  const [dev, setDev] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const title = { email: "Continue with email", code: "Enter code", name: "What's your name?" }[step];
  async function submit(value: string) {
    setBusy(true);
    setError("");
    try {
      if (step === "email") {
        const result = await api<{ devCode?: string }>("/api/auth/start", "POST", { email: value });
        setEmail(value);
        setDev(result.devCode ?? "");
        setStep("code");
      } else if (step === "code") {
        const result = await api<{ askName: boolean }>("/api/auth/verify", "POST", { email, code: value });
        if (result.askName) setStep("name");
        else finish();
      } else {
        await api("/api/auth/name", "POST", { email, name: value });
        finish();
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={title}
      close={() => {
        if (!busy) step === "name" ? finish() : close();
      }}
    >
      <form
        key={step}
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(String(new FormData(e.currentTarget).get(step)).trim());
        }}
      >
        {step === "code" && <p className="break-all text-sm text-muted-foreground">Code sent to {email}</p>}
        <Input
          name={step}
          autoFocus
          required
          className="h-10"
          type={step === "email" ? "email" : "text"}
          defaultValue={step === "email" ? email : ""}
          maxLength={step === "name" ? 80 : step === "code" ? 6 : 254}
          autoComplete={step === "code" ? "one-time-code" : step}
          inputMode={step === "code" ? "numeric" : undefined}
          aria-label={step}
          placeholder={{ email: "Email", code: "Code", name: "Name (optional)" }[step]}
        />
        {step === "code" && dev && (
          <p className="text-sm">
            Development code: <span data-testid="dev-code">{dev}</span>
          </p>
        )}
        <Failure message={error} />
        <div className="flex gap-2">
          {step === "name" && (
            <Button type="button" disabled={busy} variant="ghost" onClick={finish}>
              Skip
            </Button>
          )}
          <Button type="submit" disabled={busy} className="h-10 flex-1">
            {step === "email" ? "Email me a code" : step === "code" ? "Sign in" : "Continue"}
          </Button>
        </div>
        {step === "code" && (
          <Button
            variant="ghost"
            disabled={busy}
            type="button"
            onClick={() => {
              setError("");
              setStep("email");
            }}
          >
            Use a different email
          </Button>
        )}
      </form>
    </Modal>
  );
}
