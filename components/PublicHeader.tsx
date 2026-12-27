import Link from "next/link";
import { Logo } from "./Logo";

export function PublicHeader({
  active,
}: {
  active?: "home" | "login" | "signup" | "profile";
}) {
  return (
    <header className="site-header">
      <div className="site-header-inner">
        <Link className="brand" href="/">
          <Logo />
          Twiggy Genie
        </Link>
        <nav className="site-nav">
          {active === "profile" ? (
            <Link className="nav-link" href="/chat">
              Open chat
            </Link>
          ) : (
            <>
              {active !== "login" && (
                <Link className="nav-link" href="/login">
                  Log in
                </Link>
              )}
              {active !== "signup" && (
                <Link className="btn btn-primary btn-sm" href="/signup">
                  Get started
                </Link>
              )}
            </>
          )}
        </nav>
      </div>
    </header>
  );
}
