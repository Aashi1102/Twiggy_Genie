import type { ChatPreview } from "../lib/agent/types";

function formatTime(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.toISOString().slice(11, 16)} UTC`;
}

export function PreviewCard({ preview }: { preview: ChatPreview }) {
  const needsSecond = preview.requires_over_2000_ack && !preview.confirmation_id;
  return (
    <section className={`card preview-card${needsSecond ? " card-warning" : ""}`}>
      <h3>Order preview</h3>
      <p className="muted">
        {preview.restaurant.name} · ETA {preview.eta_minutes} min
      </p>
      <ul className="cart-items">
        {preview.items.map((item) => (
          <li key={item.dish_id}>
            <span>
              {item.name} × {item.quantity}
            </span>
            <span>₹{item.line_total}</span>
          </li>
        ))}
      </ul>
      <div className="cart-total">
        <span>Total</span>
        <span>₹{preview.total}</span>
      </div>
      <p className="muted">
        Deliver to: {preview.address.line}, {preview.address.city}
      </p>
      {needsSecond ? (
        <p className="warning">Above ₹2,000. Confirm again to place the order.</p>
      ) : (
        preview.expires_at && (
          <p className="muted">Confirmation valid until {formatTime(preview.expires_at)}</p>
        )
      )}
    </section>
  );
}
