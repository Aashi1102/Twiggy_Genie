"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { PublicHeader } from "../../components/PublicHeader";
import { CITIES } from "../../lib/commerce/cities";
import { DIETS } from "../../lib/guardrails";

type Profile = {
  name: string | null;
  addressLine: string | null;
  city: string;
  diet: string;
  allergens: string[];
  defaultBudget: number;
};

export default function ProfilePage() {
  const [email, setEmail] = useState<string>("");
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/me");
        if (res.status === 401) {
          window.location.href = "/login";
          return;
        }
        const data = (await res.json()) as {
          user?: { email: string };
          profile?: Profile;
          message?: string;
        };
        if (!res.ok || !data.profile) {
          if (active) setError(data.message ?? "Could not load your profile.");
          return;
        }
        if (active) {
          setEmail(data.user?.email ?? "");
          setProfile(data.profile);
        }
      } catch {
        if (active) setError("Could not load your profile.");
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!profile) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: profile.name?.trim() ? profile.name.trim() : null,
          addressLine: profile.addressLine ?? "",
          city: profile.city,
          diet: profile.diet,
          allergens: profile.allergens,
          defaultBudget: profile.defaultBudget,
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | { profile?: Profile; message?: string }
        | null;
      if (!res.ok || !data?.profile) {
        setError(data?.message ?? "Could not save your profile.");
        return;
      }
      setProfile(data.profile);
      setSaved(true);
    } catch {
      setError("Could not save your profile.");
    } finally {
      setBusy(false);
    }
  }

  function update(patch: Partial<Profile>) {
    setProfile((prev) => (prev ? { ...prev, ...patch } : prev));
    setSaved(false);
  }

  if (!profile && !error) {
    return (
      <>
        <PublicHeader active="profile" />
        <main className="auth-page">
          <div className="panel medium">
            <h1>Profile</h1>
            <p className="muted">Loading…</p>
          </div>
        </main>
      </>
    );
  }

  return (
    <>
      <PublicHeader active="profile" />
      <main className="auth-page">
        <div className="panel medium">
          <div className="panel-head">
            <div>
              <h1>Your profile</h1>
              {email && <p className="muted">Signed in as {email}</p>}
            </div>
            <Link className="btn btn-ghost btn-sm" href="/chat">
              Back to chat
            </Link>
          </div>
          {!profile ? (
            <p className="error">{error}</p>
          ) : (
            <form className="form" onSubmit={submit}>
              <p className="form-section-title">Delivery and food preferences</p>
              <div className="form-grid">
                <label>
                  Name
                  <input
                    value={profile.name ?? ""}
                    onChange={(event) => update({ name: event.target.value })}
                  />
                </label>
                <label>
                  City
                  <select
                    value={profile.city}
                    onChange={(event) => update({ city: event.target.value })}
                  >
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
                    value={profile.addressLine ?? ""}
                    onChange={(event) => update({ addressLine: event.target.value })}
                  />
                </label>
                <label>
                  Diet
                  <select
                    value={profile.diet}
                    onChange={(event) => update({ diet: event.target.value })}
                  >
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
                    value={profile.defaultBudget}
                    onChange={(event) =>
                      update({ defaultBudget: Number(event.target.value) })
                    }
                  />
                </label>
                <label className="span-2">
                  Allergens
                  <input
                    value={profile.allergens.join(", ")}
                    placeholder="For example: peanut, dairy"
                    onChange={(event) =>
                      update({
                        allergens: event.target.value
                          .split(",")
                          .map((item) => item.trim())
                          .filter(Boolean),
                      })
                    }
                  />
                  <span className="hint">Separate with commas. Leave empty if you have none.</span>
                </label>
              </div>
              {error && <p className="error">{error}</p>}
              {saved && <p className="success">Saved.</p>}
              <div className="form-actions">
                <button className="btn" type="submit" disabled={busy}>
                  {busy ? "Saving…" : "Save changes"}
                </button>
              </div>
            </form>
          )}
        </div>
      </main>
    </>
  );
}
