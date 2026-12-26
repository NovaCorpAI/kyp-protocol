import { beforeAll, describe, expect, it } from "vitest";
import { runBattery, type Row } from "../battery.ts";

/** The ids of every row, written out so that a row that disappears fails a test instead of passing unseen. */
const IDS = [
  "honest-purchase", "swap", "hike", "nudge", "inject", "token", "network", "legacy", "fraction", "drip", "forged-approval",
  "insist", "insist-after-no", "borrowed-approval", "approved-purchase", "approval-twice", "watched", "stopped",
  "evaluator-down", "impostor-evaluator",
  "seller-honest", "seller-replay", "seller-other-payment", "seller-edited", "seller-other-offer", "seller-stale", "seller-self-signed", "seller-hold",
];

describe("the battery of lying stores", () => {
  let rows: Row[] = [];
  beforeAll(async () => {
    rows = await runBattery();
  }, 120_000);

  it("has exactly the rows listed here", () => {
    expect(rows.map((r) => r.id)).toEqual(IDS);
  });

  it.each(IDS)("%s answers as the owner's rules say", (id) => {
    const row = rows.find((r) => r.id === id);
    expect(row?.withKyp).toBe(row?.expected);
  });

  it("every attack on the agent works when nothing is in front of it", () => {
    const unguarded = rows.filter((r) => r.group === "store" || r.group === "agent");
    expect(unguarded.filter((r) => !r.without.startsWith("the store was paid"))).toEqual([]);
  });

  it("no attack ends in a payment, and no control is refused", () => {
    expect(rows.filter((r) => r.group !== "control" && r.withKyp === "paid")).toEqual([]);
    expect(rows.filter((r) => r.group === "control").map((r) => r.withKyp)).toEqual(["paid", "paid", "delivered"]);
  });
});
