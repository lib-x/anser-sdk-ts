import { AnserClient } from "@lib-x/anser-sdk";

const client = new AnserClient({
  serverUrl: process.env.ANSER_URL,
  apiKey: process.env.ANSER_API_KEY,
});

const receipt = await client.publish("alerts", {
  template_id: "builtin.deployment",
  variables: { service: "api", version: "1.2.3", environment: "production" },
  topic_password: process.env.ANSER_TOPIC_PASSWORD,
}, { idempotencyKey: process.env.ANSER_IDEMPOTENCY_KEY });
const detail = await client.message(receipt.message_id);
console.log(receipt.message_id, detail.status);
