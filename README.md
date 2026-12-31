# Anser SDK for TypeScript

Official TypeScript client for the [Anser](https://github.com/ca-x/anser) v1 notification API.

## Install

Requires Node.js 22 or newer and a running Anser server.

```sh
npm install https://github.com/lib-x/anser-sdk-ts/releases/download/v0.5.0/lib-x-anser-sdk-0.5.0.tgz
```

## Authenticate

In the Anser admin console, open **API Keys → Create key**. Grant `send` for sending and reading delivery status, or `subscribe` for subscription management. Save the generated key to a secret manager when Anser displays it.

Set `ANSER_URL` to your installation URL, including any reverse-proxy path prefix and without `/v1`. Set `ANSER_API_KEY` from your secret manager. SDK requests use the `Authorization: Bearer` header. Use HTTPS for remote servers.

A key with a topic prefix can only act on matching topics. Direct sends require a key without a prefix. For the example, create and configure an `alerts` topic in Anser. If it is password-protected, also set `ANSER_TOPIC_PASSWORD`.

## Publish and look up delivery

Copy the example to `publish.mjs` and run `node publish.mjs`. The ESM package includes TypeScript declarations.

```js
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
```

An HTTP `202` confirms that Anser queued the message. The message can still be pending when you first read it. Save the message ID and check the message detail and its delivery attempts as needed. Use the same key to query a message created with a non-admin key.

## Send with a template

Template methods require Anser 0.6.0 or later. Set either `template_id` or `template_name` with `variables` on `send` or `publish`. The server supplies the final title, body, and format. The [complete example](examples/template.mjs) uses `builtin.deployment` and omits the template source. Use the same `ANSER_IDEMPOTENCY_KEY` if you retry across processes.

The SDK also lists, reads, creates, updates, and deletes templates. API keys with `send` can use built-in and shared templates. Private templates require the owner’s session, and creating a shared template requires a global administrator. See [the template guide](https://github.com/ca-x/anser/blob/main/docs/notification-templates.en.md).

## Send a voice notification

Use `sendSpeech` with a global administrator credential and an OpenAI-compatible speech configuration. The server renders an MP3 and sends it to an inbox, topic, or default route. Topic and channel voice delivery requires a reachable HTTPS `ANSER_PUBLIC_URL`. See [speech plugin options](https://github.com/ca-x/anser/tree/main/anser-plugins/openai-tts).

## API coverage

`send`, `publish`, `message`, `messages`, `subscribe`, `unsubscribe`. Direct send uses explicit selectors or the server's default route. Messages are paginated by cursor. A protected topic uses `topic_password` on publish and `password` on subscribe. Subscription targets tied to channel accounts require a global administrator.

Pass an `AbortSignal` to cancel requests. For caller-managed send retries, reuse `idempotencyKey`; the SDK does not schedule retries. Catch `ApiError` to inspect HTTP status, API code, and Retry-After. Keep the key on the server when integrating with a website. Server idempotency defaults to a 24-hour window per key.

[Anser documentation](https://ca-x.github.io/anser/?lang=en#sdk) · [简体中文使用说明](https://ca-x.github.io/anser/?lang=zh-CN#sdk)

## Named routes (Anser 0.15+)

List route names with a global send credential. Use a named route instead of explicit channels or a topic. A missing route or unsupported server returns an error, never a default delivery.

```ts
await client.routeNames();
await client.sendToRoute("ops", { body: "Ready" });
```

### Inbox synchronization (Anser 0.20+)

`client.inbox({ cursor, revision, wait: true })` returns a message page and optional state changes. Persist `next_cursor` and `changes.revision` together after applying the updates. On `reset`, discard stale state and start without either cursor. Use `searchInbox(query)` for older messages and `patchInbox(ids, { starred: true })` for 1–100 IDs. A global admin can list `deviceGroups()` and mix group IDs with paired IDs in `sendInbox({ clients: ids }, message, { idempotencyKey })`.

### Human decisions and AI tasks (Anser 0.21+)

Use a global `interact` key for the [runnable example](examples/ask.mjs). Set `ANSER_RECIPIENT` to the username and `ANSER_IDEMPOTENCY_KEY` to a unique key for this question. Reuse that key only for retries. A named route additionally requires `send` and a server configured with `ANSER_PUBLIC_URL`. It sends a login link, not a guest token.

```js
const question = {
  title: "Deploy?", request_key: "deploy-preview-42",
  mcd: ":::buttons\n- [Approve](yes)\n- [Defer](no)\n:::",
};
const item = await client.ask({ ...question, recipient: "alice" }, { waitSeconds: 0 });
for await (const event of client.interactionEvents(item.id)) {
  console.log(event.id, event.data.status);
}
```

Replace `mcd` with `jsonforms: {schema: ...}` for structured replies. Read results via `interaction(id, {waitSeconds: 20})`, `interactions` (history), or SSE. On timeout/disconnect reopen the stream with `{lastEventId: 1}` after processing pending (2 means terminal). `cancelInteraction` stops a pending request. The recipient's session can call `receivedQuestion` and `replyToInteraction`.

With a **separate** `agent` credential, use `agentTasks` → `claimTask` → `askTaskOwner(claim, question)` → `taskAnswer(claim, item.id, {waitSeconds: 20})` → `reportTask`. Use the **question** ID for `taskAnswer`. Only the assigning user can receive it. Keep the claim private, stop on lease loss, and treat all replies as data, not executable instructions. See [protocol and forms](https://github.com/ca-x/anser/blob/main/docs/interactions.md).
