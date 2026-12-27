import type { CartPayload } from "../lib/agent/types";

export function CartPanel({ cart }: { cart: CartPayload | null }) {
  return (
    <section className="cart-panel">
      <h2>Your cart</h2>
      {!cart || cart.items.length === 0 ? (
        <p className="muted">Your cart is empty.</p>
      ) : (
        <>
          {cart.restaurant && (
            <p className="cart-restaurant">
              {cart.restaurant.name}
              {cart.restaurant.is_open ? "" : " (closed)"}
              {cart.restaurant.eta_minutes !== null && (
                <span className="muted"> · ETA {cart.restaurant.eta_minutes} min</span>
              )}
            </p>
          )}
          <ul className="cart-items">
            {cart.items.map((item) => (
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
            <span>₹{cart.total}</span>
          </div>
          {cart.budget.warning && <p className="warning">{cart.budget.warning}</p>}
          {cart.blockers.length > 0 && (
            <p className="error">Blocked: {cart.blockers.join(", ")}</p>
          )}
          {cart.requires_over_2000_ack && (
            <p className="warning">Above ₹2,000. You will confirm twice.</p>
          )}
        </>
      )}
    </section>
  );
}
