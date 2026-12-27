import type { ChatOrder } from "../lib/agent/types";

function formatTime(iso?: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.toISOString().slice(11, 16)} UTC`;
}

export function OrderTracker({ order }: { order: ChatOrder }) {
  return (
    <section className="card order-card">
      <h3>
        Order <span className={`status status-${order.status.toLowerCase()}`}>{order.status}</span>
      </h3>
      <p className="muted">
        {order.restaurant_name} · #{order.id.slice(0, 8)}
      </p>
      <ul className="cart-items">
        {order.items.map((item, index) => (
          <li key={`${item.dish_id}-${index}`}>
            <span>
              {item.name} × {item.quantity}
            </span>
            <span>₹{item.line_total}</span>
          </li>
        ))}
      </ul>
      <div className="cart-total">
        <span>Total</span>
        <span>₹{order.total}</span>
      </div>
      <p className="muted">
        {order.eta_at
          ? `ETA ${formatTime(order.eta_at)}`
          : `ETA ${order.eta_minutes} min`}
        {order.placed_at ? ` · placed ${formatTime(order.placed_at)}` : ""}
      </p>
      {order.events && order.events.length > 0 && (
        <ol className="events">
          {order.events.map((event, index) => (
            <li key={`${event.status}-${index}`}>
              {event.status} <span className="muted">{formatTime(event.at)}</span>
            </li>
          ))}
        </ol>
      )}
      {order.status === "CANCELLED" && (
        <p className="warning">
          Cancelled{order.cancel_reason ? `: ${order.cancel_reason}` : ""}
        </p>
      )}
      {order.can_cancel === true && (
        <p className="muted">You can still cancel this order. Just ask me.</p>
      )}
    </section>
  );
}
