import { AnserClient } from "@lib-x/anser-sdk";

const client = new AnserClient({
  serverUrl: process.env.ANSER_URL,
  apiKey: process.env.ANSER_API_KEY,
});

const receipt = await client.publish("alerts", {
  title: "Build complete",
  body: "The release is ready.",
  topic_password: process.env.ANSER_TOPIC_PASSWORD,
});
const detail = await client.message(receipt.message_id);
console.log(receipt.message_id, detail.status);
