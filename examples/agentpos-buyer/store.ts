/**
 * A merchant: an unmodified AgentPOS store (`@agentpos/site` from npm) that
 * sells for USDC over x402. Nothing in it knows about KYP: it settles through
 * an ordinary x402 facilitator, as any AgentPOS store does.
 */
import { resolveConfig, usdc, type CatalogItem, type OrderConnector } from "@agentpos/core";
import { createAgentPOS, SiteStorage } from "@agentpos/site";

const { STORE_URL, STORE_NAME, STORE_PAY_TO, FACILITATOR_URL, PORT } = process.env;
if (!STORE_URL || !STORE_NAME || !STORE_PAY_TO || !FACILITATOR_URL || !PORT) throw new Error("set STORE_URL, STORE_NAME, STORE_PAY_TO, FACILITATOR_URL and PORT");

const item = (id: string, title: string, description: string, price: string): CatalogItem => ({
  id,
  externalId: id,
  type: "product",
  title,
  descriptionAgent: description,
  url: `${STORE_URL}/product/${id}`,
  attributes: {},
  priceUsdc: usdc(price),
  stockMode: "untracked",
  physical: false,
  status: "published",
  sourceEvidence: [{ source: "demo", locator: "examples/agentpos-buyer/store.ts" }],
});

const storage = new SiteStorage(":memory:");
storage.upsertItem(item("coffee", "Coffee beans, 250 g", "Single origin coffee beans, medium roast.", "1"));
storage.upsertItem(item("grinder", "Hand grinder", "Steel burr hand grinder for filter coffee.", "3"));
storage.upsertItem(item("machine", "Espresso machine", "Lever espresso machine.", "8"));

const event = (name: string, detail: Record<string, unknown>): void => console.log(JSON.stringify({ process: "store", store: STORE_NAME, event: name, ...detail }));

// What the merchant's own system would do with a paid order.
const connector: OrderConnector = {
  platform: "generic",
  getAvailability: async (items) => items.map((i) => ({ itemId: i.itemId, available: true })),
  createOrder: async (input) => {
    const externalOrderId = `order-${Date.now().toString(36)}`;
    event("order.created", { externalOrderId, txHash: input.payment.txHash });
    return { externalOrderId };
  },
};

const quiet = { debug() {}, info() {}, warn() {}, error() {}, child: () => quiet } as never;
const store = await createAgentPOS({
  site: { siteUrl: STORE_URL, displayName: STORE_NAME, payTo: STORE_PAY_TO, platform: "generic" },
  core: resolveConfig({ network: "testnet", facilitatorUrl: FACILITATOR_URL }),
  storage,
  connector,
  ...(process.env.STORE_LOGS ? {} : { logger: quiet }),
});
await store.serve(Number(PORT));
event("listening", { url: STORE_URL, payTo: STORE_PAY_TO });
