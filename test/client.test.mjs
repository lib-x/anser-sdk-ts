import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { AnserClient, ApiError } from "../dist/index.js";

async function listen(t, handler) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test("sends, publishes, inspects and manages subscriptions", async (t) => {
  const requests = [];
  const responses = [
    [202, { message_id: "m1", status: "pending" }],
    [202, { message_id: "m2", status: "pending" }],
    [200, { id: "m2", status: "success", deliveries: [{ attempts: [{ n: 1 }] }] }],
    [200, { items: [], next_cursor: "next" }],
    [201, { id: "a/b", subscriber_ref: "integration", filter: [], created_at: 1 }],
    [204],
  ];
  const serverUrl = await listen(t, async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    requests.push([request.method, request.url, request.headers.authorization, request.headers["idempotency-key"], body && JSON.parse(body)]);
    const [status, data] = responses[requests.length - 1];
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(data));
  });
  const sdk = new AnserClient({ serverUrl: serverUrl + "/proxy/", apiKey: "fixture" });
  assert.equal((await sdk.send({ body: "Direct", channels: [{ channel: "bark" }] })).message_id, "m1");
  const receipt = await sdk.publish("alerts.test", { title: "Hello", topic_password: "topic-pass" }, {
    idempotencyKey: "build-42", wait: true, waitTimeoutMs: 4000,
  });
  assert.equal(receipt.message_id, "m2");
  assert.equal((await sdk.message(receipt.message_id)).deliveries[0].attempts[0].n, 1);
  assert.equal((await sdk.messages({ cursor: "a+b", limit: 5 })).next_cursor, "next");
  const sub = await sdk.subscribe("alerts.test", { subscriber_ref: "integration", password: "topic-pass" });
  await sdk.unsubscribe("alerts.test", sub.id);
  assert.deepEqual(requests, [
    ["POST", "/proxy/v1/send", "Bearer fixture", undefined, { body: "Direct", channels: [{ channel: "bark" }] }],
    ["POST", "/proxy/v1/topics/alerts.test/publish?wait=true&timeout_ms=4000", "Bearer fixture", "build-42", { title: "Hello", topic_password: "topic-pass" }],
    ["GET", "/proxy/v1/messages/m2", "Bearer fixture", undefined, ""],
    ["GET", "/proxy/v1/messages?cursor=a%2Bb&limit=5", "Bearer fixture", undefined, ""],
    ["POST", "/proxy/v1/topics/alerts.test/subscriptions", "Bearer fixture", undefined, { subscriber_ref: "integration", password: "topic-pass" }],
    ["DELETE", "/proxy/v1/topics/alerts.test/subscriptions/a%2Fb", "Bearer fixture", undefined, ""],
  ]);
});

test("reports structured failures and blocks redirects", async (t) => {
  let redirected = false;
  const target = await listen(t, (_, response) => {
    redirected = true;
    response.end();
  });
  const serverUrl = await listen(t, (request, response) => {
    if (request.url.endsWith("/redirect")) {
      response.writeHead(307, { location: target });
      response.end();
      return;
    }
    response.writeHead(429, { "retry-after": "5" });
    response.end(JSON.stringify({ code: "rate_limited", message: "Limit exceeded", details: { limit: 5 } }));
  });
  const sdk = new AnserClient({ serverUrl, apiKey: "fixture" });
  await assert.rejects(sdk.message("limited"), (error) => error instanceof ApiError &&
    error.status === 429 && error.code === "rate_limited" && error.retryAfter === "5" && error.details.limit === 5);
  await assert.rejects(sdk.message("redirect"), (error) => error instanceof ApiError && error.status === 307);
  assert.equal(redirected, false);
});

test("bounds a stalled HTTP request with its deadline", async (t) => {
  const serverUrl = await listen(t, () => {});
  const sdk = new AnserClient({ serverUrl, apiKey: "fixture", timeoutMs: 50 });
  await assert.rejects(sdk.message("stalled"), { name: "TimeoutError" });
});

test("publishes templates without source and manages templates", async (t) => {
  const requests = [];
  const item = { id: "a/b", name: "deploy", variables: ["service"], format: "text" };
  const serverUrl = await listen(t, async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    requests.push([request.method, request.url, body && JSON.parse(body)]);
    if (request.method === "DELETE") {
      response.writeHead(204);
      response.end();
    } else if (request.url.includes("/publish")) {
      response.writeHead(202);
      response.end(JSON.stringify({ message_id: "m1", status: "pending" }));
    } else if (request.url.startsWith("/v1/templates?")) {
      response.end(JSON.stringify({ items: [item], next_cursor: null }));
    } else {
      response.end(JSON.stringify(item));
    }
  });
  const sdk = new AnserClient({ serverUrl, apiKey: "fixture" });
  const byName = { template_name: "builtin.deployment", variables: { service: "api" } };
  assert.equal((await sdk.publish("alerts", byName)).message_id, "m1");
  assert.deepEqual((await sdk.templates({ limit: 5 })).items, [item]);
  const input = { name: "deploy", title: "Report", body: "{{service}}", format: "text" };
  assert.equal((await sdk.createTemplate(input)).id, "a/b");
  assert.equal((await sdk.template(item.id)).name, "deploy");
  assert.deepEqual((await sdk.updateTemplate(item.id, input)).variables, ["service"]);
  await sdk.deleteTemplate(item.id);
  assert.deepEqual(requests, [
    ["POST", "/v1/topics/alerts/publish", byName],
    ["GET", "/v1/templates?limit=5", ""],
    ["POST", "/v1/templates", input],
    ["GET", "/v1/templates/a%2Fb", ""],
    ["PUT", "/v1/templates/a%2Fb", input],
    ["DELETE", "/v1/templates/a%2Fb", ""],
  ]);
});

test("sends speech with a caller supplied idempotency key", async (t) => {
  const input = {
    config: { server_url: "https://speech.example", api_key: "fixture", model: "tts-1", voice: "alloy" },
    message: { body: "Your build is ready" },
    destination: { kind: "inbox", username: "alice" },
  };
  const requests = [];
  const serverUrl = await listen(t, async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push([request.url, request.headers["idempotency-key"], JSON.parse(Buffer.concat(chunks))]);
    response.writeHead(201);
    response.end(JSON.stringify({ message_id: "m1", status: "success" }));
  });
  const sdk = new AnserClient({ serverUrl, apiKey: "fixture" });
  assert.equal((await sdk.sendSpeech(input, { idempotencyKey: "speech-17" })).message_id, "m1");
  assert.deepEqual(requests, [["/v1/speech/send", "speech-17", input]]);
});

test("named routes never use the default endpoint", async (t) => {
  const serverUrl = await listen(t, (req, res) => {
    if (req.url === "/v1/route-names") return res.end(JSON.stringify({ items: ["ops"] }));
    assert.equal(req.url, "/v1/routes/ops/send");
    assert.ok(req.headers["idempotency-key"]);
    res.end(JSON.stringify({ message_id: "ok" }));
  });
  const client = new AnserClient({ serverUrl, apiKey: "fixture" });
  const names = await client.routeNames();
  assert.equal((await client.sendToRoute(names.items[0], { body: "done" }, { idempotencyKey: "send-1" })).message_id, "ok");
});

test("keeps device selectors and inbox cursors separate", async t => {
  const requests = [];
  const serverUrl = await listen(t, async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push([req.url, body && JSON.parse(body), req.headers["idempotency-key"]]);
    res.end("{}");
  });
  const client = new AnserClient({ serverUrl, apiKey: "test" });
  await client.inbox({ cursor: "43", revision: 91, wait: true });
  await client.sendInbox({ clients: ["group:office"] }, { title: "Hello" }, { idempotencyKey: "send-1" });
  assert.equal(requests[0][0], "/v1/inbox?wait=true&revision=91&cursor=43");
  assert.deepEqual(requests[1], ["/v1/inbox/send", { title: "Hello", recipient: { clients: ["group:office"] } }, "send-1"]);
});

test("waits, resumes SSE, and keeps the AI lease in the request body", async t => {
  const seen = [];
  const serverUrl = await listen(t, async (req,res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    seen.push([req.url, req.headers["last-event-id"], raw && JSON.parse(raw)]);
    if (req.url.endsWith("/events")) {
      res.writeHead(200,{"content-type":"text/event-stream"});
      res.write(": tick\n\nid: 2\nevent: answered\nda");
      res.end('ta: {"id":"q","status":"answered","reply":{"kind":"form","data":{"ok":true}}}\n\n');
    } else res.end('{"id":"q","status":"pending"}');
  });
  const client = new AnserClient({serverUrl,apiKey:"example"});
  const question = {title:"deploy", mcd:":::buttons\n- [OK](ok)\n:::"};
  const q = await client.ask({recipient:"alice", ...question}, {waitSeconds:0});
  const events=[];
  for await (const evt of client.interactionEvents(q.id,{lastEventId:1})) events.push(evt);
  assert.equal(events[0].data.reply.data.ok,true);
  const claim={task:{id:"t"},lease:"private"};
  await client.askTaskOwner(claim,question);
  await client.taskAnswer(claim,q.id,{waitSeconds:5});
  assert.deepEqual(seen,[
    ["/v1/ask?wait_seconds=0",undefined,{recipient:"alice",...question}],
    ["/v1/interactions/q/events","1",""],
    ["/v1/agent-tasks/ask",undefined,{task_id:"t",lease:claim.lease,question}],
    ["/v1/agent-tasks/answer",undefined,{id:"q",lease:claim.lease,wait_seconds:5}],
  ]);
});
