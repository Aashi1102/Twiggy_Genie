import Image from "next/image";
import Link from "next/link";
import { PublicHeader } from "../components/PublicHeader";

const FEATURES = [
  {
    tone: "green",
    title: "Safe for you",
    text: "Every dish is checked against your diet and allergen list before it can reach your cart.",
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
        <path
          d="M12 3 5 6v5c0 4.4 3 8.4 7 9.5 4-1.1 7-5.1 7-9.5V6l-7-3Z"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <path
          d="m9 12 2.2 2.2L15.2 10"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
  {
    tone: "orange",
    title: "You stay in control",
    text: "See items, total, ETA, and address before you pay. Orders above ₹2,000 need a second yes.",
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
        <path
          d="M5 4h14v16l-3-2-2 2-2-2-2 2-2-2-3 2V4Z"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <path
          d="M9 9h6M9 13h4"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </svg>
    ),
  },
  {
    tone: "saffron",
    title: "Track it live",
    text: "Follow your order from the kitchen to your door. Cancel any time before dispatch.",
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
        <circle cx="12" cy="12" r="8" stroke="currentColor" strokeWidth="1.8" />
        <path
          d="M12 8v4l2.5 2"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    ),
  },
];

const STEPS = [
  {
    title: "Tell Genie what you want",
    desc: "Try “something spicy under ₹300”.",
    emoji: "🌶️",
  },
  {
    title: "Check the preview",
    desc: "Items, total, ETA, and delivery address.",
    emoji: "🧾",
  },
  {
    title: "Say yes",
    desc: "The order is placed and you can track it live.",
    emoji: "🛵",
  },
];

export default function HomePage() {
  return (
    <div className="home">
      <PublicHeader active="home" />
      <main className="page">
        <section className="hero hero-split">
          <div className="hero-copy">
            <span className="eyebrow">AI food ordering</span>
            <h1>Order food by simply saying what you crave.</h1>
            <p className="hero-lead">
              Genie checks your diet, allergies, and budget. It shows a clear preview and places
              the order only after you say yes.
            </p>
            <div className="hero-actions">
              <Link className="btn btn-lg" href="/signup">
                Start ordering
              </Link>
              <Link className="btn btn-ghost btn-lg" href="/login">
                I already have an account
              </Link>
            </div>
            <p className="hero-note">
              English and Hinglish · Live order tracking · No hidden surprises
            </p>
          </div>
          <div className="hero-art">
            <Image
              className="hero-img"
              src="/hero-food.jpg"
              alt="A table of Indian dishes: masala dosa, paneer curry, biryani, naan and chutneys"
              width={1184}
              height={880}
              priority
            />
            <span className="hero-badge hero-badge-top">
              <span aria-hidden="true">🌶️</span> “Something spicy under ₹300”
            </span>
            <span className="hero-badge hero-badge-bottom">
              <span aria-hidden="true">✓</span> Preview first · You say yes
            </span>
          </div>
        </section>

        <section className="features">
          {FEATURES.map((feature) => (
            <article key={feature.title} className={`feature feature-${feature.tone}`}>
              <div className="feature-icon" aria-hidden="true">
                {feature.icon}
              </div>
              <h3>{feature.title}</h3>
              <p>{feature.text}</p>
            </article>
          ))}
        </section>

        <section className="how">
          <h2>How it works</h2>
          <ol className="steps">
            {STEPS.map((step, index) => (
              <li key={step.title}>
                <span className="step-num">{index + 1}</span>
                <div>
                  <strong>{step.title}</strong>
                  <span className="step-desc">{step.desc}</span>
                </div>
                <span className="step-emoji" aria-hidden="true">
                  {step.emoji}
                </span>
              </li>
            ))}
          </ol>
        </section>
      </main>
    </div>
  );
}
