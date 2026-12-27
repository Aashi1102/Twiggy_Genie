"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { PublicHeader } from "../../components/PublicHeader";
import { CITIES } from "../../lib/commerce/cities";
import { DIETS } from "../../lib/guardrails";

export default function SignupPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [addressLine, setAddressLine] = useState("");
  const [city, setCity] = useState<string>("Bengaluru");
  const [diet, setDiet] = useState<string>("veg");
  const [allergens, setAllergens] = useState("");
  const [budget, setBudget] = useState("500");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email,
          password,
          name: name.trim() || undefined,
          addressLine: addressLine.trim() || undefined,
          city,
          diet,
          allergens: allergens
            .split(",")
            .map((item) => item.trim())
            .filter(Boolean),
          budget: Number(budget),
        }),
      });
      const data = (await res.json().catch(() => null)) as { message?: string } | null;
      if (!res.ok) {
        setError(data?.message ?? "Signup failed.");
        return;
      }
      window.location.href = "/chat";
    } catch {
      setError("Signup failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PublicHeader active="signup" />
      <main className="auth-page">
        <div className="panel medium">
          <h1>Create your account</h1>
          <p className="muted">
            Genie uses your city, diet, allergens, and budget for every order.
          </p>
          <form className="form" onSubmit={submit}>
            <p className="form-section-title">Account</p>
            <div className="form-grid">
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
                  minLength={8}
                  autoComplete="new-password"
                  placeholder="8+ characters"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </label>
            </div>

            <p className="form-section-title">Delivery and food preferences</p>
            <div className="form-grid">
              <label>
                Name
                <input value={name} onChange={(event) => setName(event.target.value)} />
              </label>
              <label>
                City
                <select value={city} onChange={(event) => setCity(event.target.value)}>
                  {CITIES.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
              </label>
              <label className="span-2">
                Address
                <input
                  value={addressLine}
                  placeholder="House, street, area"
                  onChange={(event) => setAddressLine(event.target.value)}
                />
              </label>
              <label>
                Diet
                <select value={diet} onChange={(event) => setDiet(event.target.value)}>
                  {DIETS.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Default budget (₹)
                <input
                  type="number"
                  min={1}
                  required
                  value={budget}
                  onChange={(event) => setBudget(event.target.value)}
                />
              </label>
              <label className="span-2">
                Allergens
                <input
                  value={allergens}
                  placeholder="For example: peanut, dairy"
                  onChange={(event) => setAllergens(event.target.value)}
                />
                <span className="hint">Separate with commas. Leave empty if you have none.</span>
              </label>
            </div>

            {error && <p className="error">{error}</p>}
            <button className="btn btn-block" type="submit" disabled={busy}>
              {busy ? "Creating account…" : "Create account"}
            </button>
          </form>
          <p className="auth-alt">
            Already have an account? <Link href="/login">Log in</Link>
          </p>
        </div>
      </main>
    </>
  );
}
