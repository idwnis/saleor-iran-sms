/**
 * Places orders on a LOCAL Saleor so the SMS app has something to send (to the fake panel):
 *   1. a checkout in channel "iran", paid in full before it is completed → one "placed and paid" text + staff texts;
 *   2. that order sent with a post tracking code → the "sent" text with the code;
 *   3. a second paid order, then cancelled → the "cancelled" text.
 * Needs the shipping app running (it supplies the delivery methods) and `npm run local-demo` done first.
 * Prints the SMS app's log afterwards. Uses the demo administrator of Saleor's sample data.
 */
const API = process.env.SALEOR_API_URL ?? "";
const APP_URL = process.env.APP_URL ?? "";
if (new URL(API).hostname !== "localhost") throw new Error("This script only works with a Saleor on localhost.");
const MOBILE = process.env.DEMO_MOBILE ?? "+989121234567";

let token = "";
async function saleor(query: string, variables: object = {}): Promise<any> {
  const response = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify({ query, variables }),
  });
  const { data, errors } = (await response.json()) as any;
  if (errors) throw new Error(errors[0].message);
  for (const [name, answer] of Object.entries<any>(data)) {
    if (answer?.errors?.length) throw new Error(`${name}: ${JSON.stringify(answer.errors)}`);
  }
  return data;
}

token = (
  await saleor(`mutation($email: String!, $password: String!) { tokenCreate(email: $email, password: $password) { token } }`, {
    email: process.env.DEMO_EMAIL ?? "admin@example.com",
    password: process.env.DEMO_PASSWORD ?? "admin",
  })
).tokenCreate.token;

const address = {
  firstName: "علی",
  lastName: "آزمایشی",
  streetAddress1: "خیابان زند",
  city: "شیراز",
  countryArea: "استان فارس",
  postalCode: "7134567890",
  country: "IR",
  phone: MOBILE,
};

const { products } = await saleor(
  `{ products(first: 1, channel: "iran", where: { stockAvailability: IN_STOCK }) { edges { node { variants { id } } } } }`,
);
const variantId = products.edges[0]?.node.variants[0]?.id;
if (!variantId) throw new Error("No product in stock in channel iran. Run the payments app's local demo first.");

/** A checkout paid in full, then completed: the order is placed already paid. */
async function paidOrder() {
  const { checkoutCreate } = await saleor(
    `mutation($input: CheckoutCreateInput!) { checkoutCreate(input: $input) { checkout { id shippingMethods { id name } } errors { field message } } }`,
    { input: { channel: "iran", email: "shopper@example.com", lines: [{ variantId, quantity: 1 }], shippingAddress: address, billingAddress: address } },
  );
  const checkout = checkoutCreate.checkout;
  const method = checkout.shippingMethods[0];
  if (!method) throw new Error("No delivery method for the checkout. Is the shipping app running?");
  const { checkoutDeliveryMethodUpdate } = await saleor(
    `mutation($id: ID!, $method: ID!) { checkoutDeliveryMethodUpdate(id: $id, deliveryMethodId: $method) { checkout { totalPrice { gross { amount } } } errors { field message } } }`,
    { id: checkout.id, method: method.id },
  );
  const amount = checkoutDeliveryMethodUpdate.checkout.totalPrice.gross.amount;
  await saleor(
    `mutation($id: ID!, $amount: PositiveDecimal!) { transactionCreate(id: $id, transaction: { name: "demo", pspReference: "demo", amountCharged: { amount: $amount, currency: "IRR" } }) { errors { field message } } }`,
    { id: checkout.id, amount },
  );
  // The channel may complete a fully paid checkout by itself; complete it here if it has not.
  const completed = await saleor(
    `mutation($id: ID!) { checkoutComplete(id: $id) { order { id number chargeStatus } errors { field message code } } }`,
    { id: checkout.id },
  ).catch(() => null);
  if (completed?.checkoutComplete.order) return completed.checkoutComplete.order;
  for (let i = 0; i < 20; i++) {
    const { orders } = await saleor(`{ orders(first: 1, sortBy: { field: CREATED_AT, direction: DESC }) { edges { node { id number chargeStatus checkoutId } } } }`);
    const latest = orders.edges[0]?.node;
    if (latest?.checkoutId === checkout.id) return latest;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("The paid checkout did not become an order.");
}

const first = await paidOrder();
console.log(`Order ${first.number}: placed, ${first.chargeStatus}.`);

const { order } = await saleor(`query($id: ID!) { order(id: $id) { lines { id quantity } } }`, { id: first.id });
const { warehouses } = await saleor(`{ warehouses(first: 1, filter: { channels: ["Q2hhbm5lbDoz"] }) { edges { node { id } } } }`).catch(() => ({ warehouses: { edges: [] } }));
const stock = await saleor(
  `query($id: ID!) { order(id: $id) { lines { id quantity allocations { warehouse { id } } } } }`,
  { id: first.id },
);
const warehouseId = stock.order.lines[0].allocations[0]?.warehouse.id ?? warehouses.edges[0]?.node.id;
await saleor(
  `mutation($order: ID!, $input: OrderFulfillInput!) { orderFulfill(order: $order, input: $input) { fulfillments { id } errors { field message code } } }`,
  {
    order: first.id,
    input: {
      lines: order.lines.map((line: any) => ({ orderLineId: line.id, stocks: [{ quantity: line.quantity, warehouse: warehouseId }] })),
      trackingNumber: "IR123456789",
      notifyCustomer: false,
    },
  },
);
console.log(`Order ${first.number}: sent with tracking code IR123456789.`);

const second = await paidOrder();
await saleor(`mutation($id: ID!) { orderCancel(id: $id) { errors { field message code } } }`, { id: second.id });
console.log(`Order ${second.number}: placed, ${second.chargeStatus}, then cancelled.`);

/* ---------- what the SMS app did ---------- */

await new Promise((resolve) => setTimeout(resolve, 4000));
const { apps } = await saleor(`{ apps(first: 50) { edges { node { id identifier } } } }`);
const app = apps.edges.map(({ node }: any) => node).find(({ identifier }: any) => identifier === "saleor.iran-sms");
const { app: withToken } = await saleor(`query($id: ID!) { app(id: $id) { accessToken } }`, { id: app.id });
const log = (await (await fetch(`${APP_URL}/api/log`, { headers: { Authorization: `Bearer ${withToken.accessToken}` } })).json()) as any;
for (const entry of log.entries.slice(0, 10).reverse()) {
  console.log([entry.orderNumber ?? "-", entry.message, entry.to, entry.panel, entry.result, entry.detail].join("  "));
}
for (const one of [first, second]) {
  const { order: notes } = await saleor(`query($id: ID!) { order(id: $id) { events { type message } } }`, { id: one.id });
  for (const event of notes.events.filter((event: any) => event.type === "NOTE_ADDED")) console.log(`Order ${one.number} note: ${event.message}`);
}
