import { AnserClient } from "@lib-x/anser-sdk";

const client = new AnserClient({
  serverUrl: process.env.ANSER_URL,
  apiKey: process.env.ANSER_API_KEY,
});
const { ANSER_RECIPIENT: recipient, ANSER_IDEMPOTENCY_KEY: request_key } = process.env;
if (!recipient || !request_key) throw new Error("Set ANSER_RECIPIENT and ANSER_IDEMPOTENCY_KEY");
let item = await client.ask({
  recipient, request_key, title: "Deploy preview?",
  mcd: ":::buttons\n- [Approve](yes)\n- [Defer](no)\n:::",
}, { waitSeconds: 0 });
console.log(item.id, item.status);
while (item.status === "pending") item = await client.interaction(item.id, { waitSeconds: 20 });
console.log(item.status);
