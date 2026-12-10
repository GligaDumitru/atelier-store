import type { StockMovementReason } from "@/db/schema";
import type { StockMovementRow } from "@/lib/admin";
import { orderNumber } from "@/lib/orders-core";

const reasonLabel: Record<StockMovementReason, string> = {
  admin_set: "Set (count)",
  admin_adjust: "Adjusted",
  reserve: "Reserved by checkout",
  release: "Returned from order",
};

const when = (date: Date) =>
  new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);

/** A product's recent stock changes from the `stock_movements` log. */
export function StockHistory({ movements }: { movements: StockMovementRow[] }) {
  if (movements.length === 0) {
    return <p className="text-sm text-muted">No stock changes recorded yet.</p>;
  }

  return (
    <table className="w-full text-left text-sm">
      <caption className="pb-2 text-left text-xs text-muted">
        Recent stock changes, newest first
      </caption>
      <thead className="text-xs text-muted">
        <tr className="border-b">
          <th scope="col" className="py-2 pr-4 font-normal">
            When
          </th>
          <th scope="col" className="py-2 pr-4 text-right font-normal">
            Change
          </th>
          <th scope="col" className="py-2 pr-4 text-right font-normal">
            Stock after
          </th>
          <th scope="col" className="py-2 font-normal">
            Why
          </th>
        </tr>
      </thead>
      <tbody>
        {movements.map((movement) => (
          <tr key={movement.id} className="border-b align-top">
            <td className="py-2 pr-4 whitespace-nowrap text-muted">
              <time dateTime={movement.createdAt.toISOString()}>
                {when(movement.createdAt)}
              </time>
            </td>
            <td className="py-2 pr-4 text-right tabular-nums">
              {movement.delta > 0
                ? `+${movement.delta}`
                : `−${Math.abs(movement.delta)}`}
            </td>
            <td className="py-2 pr-4 text-right tabular-nums">
              {movement.quantityAfter}
            </td>
            <td className="py-2">
              {reasonLabel[movement.reason]}
              {movement.orderId && (
                <span className="text-muted">
                  {" "}
                  · order{" "}
                  <span className="font-mono text-xs">
                    {orderNumber(movement.orderId)}
                  </span>
                </span>
              )}
              {movement.actorEmail && (
                <span className="text-muted"> · {movement.actorEmail}</span>
              )}
              {movement.note && (
                <p className="text-xs text-muted">“{movement.note}”</p>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
