"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { PublicHeader } from "../../components/PublicHeader";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) {
        setError(data?.message ?? "Login failed.");
        return;
      }
      window.location.href = "/chat";
    } catch {
      setError("Login failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PublicHeader active="login" />
      <main className="auth-page">
        <div className="panel narrow">
          <h1>Welcome back</h1>
          <p className="muted">Log in to chat with Genie and see your cart.</p>
          <form className="form" onSubmit={submit}>
            <label>
              Email
              <input
                type="email"
                required
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
            <label>
              Password
              <input
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            {error && <p className="error">{error}</p>}
            <button className="btn btn-block" type="submit" disabled={busy}>
              {busy ? "Logging in…" : "Log in"}
            </button>
          </form>
          <p className="auth-alt">
            New here? <Link href="/signup">Create an account</Link>
          </p>
        </div>
      </main>
    </>
  );
}
