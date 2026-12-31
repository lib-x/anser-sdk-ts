/** Types for the Anser v1 HTTP API. Timestamps are Unix milliseconds. */
export type MessageFormat = "text" | "markdown" | "html";

export interface Attachment {
  url: string;
  name?: string | null;
  content_type?: string | null;
}

export interface Message {
  title?: string;
  body?: string;
  format?: MessageFormat;
  tags?: string[];
  url?: string | null;
  level?: string | null;
  attachments?: Attachment[];
  extras?: unknown;
}

export interface Target {
  channel?: string;
  account_id?: string;
  tag_selector?: string[];
  weight?: number;
  priority?: number;
}

export interface Strategy {
  mode?: "broadcast" | "failover" | "weighted" | "weighted_failover";
  success_criteria?: "any" | "all";
  retry?: {
    max_attempts?: number;
    backoff?: "fixed" | "exponential";
    base_delay?: number;
    max_delay?: number;
    jitter?: boolean;
    until_success?: boolean;
    ttl?: number;
  };
}

interface Routing {
  channels?: (string | Target)[];
  strategy?: Strategy;
  expire_at?: number;
  callback_url?: string;
  topic_password?: string;
}

type TemplateReference =
  | { template_id: string; template_name?: never }
  | { template_id?: never; template_name: string };

/** Send a stored template without including its title, body, or format. */
export type TemplatePublish = Omit<Message, "title" | "body" | "format"> & Routing &
  TemplateReference & { variables?: Record<string, string>; title?: never; body?: never; format?: never };

export type Publish = (Message & Routing & {
  template_id?: never;
  template_name?: never;
  variables?: never;
}) | TemplatePublish;

export interface TemplateInput {
  name: string;
  title: string;
  body: string;
  format: "text" | "markdown";
  shared?: boolean;
}

export interface Template extends TemplateInput {
  id: string;
  variables: string[];
  shared: boolean;
  builtin: boolean;
  can_edit: boolean;
  created_at: number;
  updated_at: number;
}

export interface SpeechSend {
  config: { server_url: string; api_key: string; model: string; voice: string };
  message: Message;
  destination:
    | { kind: "inbox"; username: string }
    | { kind: "topic"; name: string }
    | { kind: "channels" };
}

export interface Receipt {
  message_id: string;
  status: string;
}

export interface SubscriptionInput {
  subscriber_ref: string;
  account_id?: string;
  target?: Record<string, unknown>;
  password?: string;
  filter?: string[];
}

export interface Subscription {
  id: string;
  user_id?: string | null;
  subscriber_ref: string;
  account_id: string | null;
  filter: string[];
  created_at: number;
}

export interface Attempt {
  n: number;
  started_at: number;
  finished_at: number | null;
  error_code: string | null;
  error_msg: string | null;
  latency: number | null;
}

export interface Delivery {
  id: string;
  channel: string;
  account_id: string;
  account_name?: string;
  subscription_id: string | null;
  status: string;
  next_retry_at: number | null;
  attempts: Attempt[];
}

export interface MessageDetail {
  id: string;
  topic: string | null;
  status: string;
  message: Message;
  created_at: number;
  inbox_deliveries: number;
  inbox_recipient?: string;
  deliveries: Delivery[];
}

export interface ClientOptions {
  /** Installation URL without /v1. */
  serverUrl: string;
  apiKey: string;
  timeoutMs?: number;
}

export interface RequestOptions {
  signal?: AbortSignal;
}

export interface SendOptions extends RequestOptions {
  idempotencyKey?: string;
  wait?: boolean;
  waitTimeoutMs?: number;
}

export interface PageOptions extends RequestOptions {
  cursor?: string;
  limit?: number;
}

export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

export interface DeviceGroup { id: string; name: string; revision: number; clients: string[]; active: number }
export interface InboxFlags { read?: boolean; starred?: boolean; pinned?: boolean; archived?: boolean }
export interface InboxItem {
  id: number; title: string; body: string; format: string; created_at: number; read_at: number | null;
  topic?: string | null; from_username?: string | null; starred?: boolean; pinned?: boolean; archived?: boolean;
  interaction_id?: string; audio_path?: string;
}
export interface InboxPage extends Page<InboxItem> {
  changes?: { revision: number; reset: boolean; more: boolean; items: Array<{
    id: number; revision: number; deleted: boolean; read_at: number | null;
    pinned: boolean | null; archived: boolean | null; starred: boolean | null;
  }> };
}
export type InboxRecipient = string | string[] | { clients: string[] };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly serverMessage?: string,
    readonly details?: unknown,
    readonly retryAfter?: string,
  ) {
    super(`Anser API returned HTTP ${status} (${code})`);
    this.name = "ApiError";
  }
}

const maxResponseBytes = 32 * 1024 * 1024;

async function readBody(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  const parts: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxResponseBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("Anser response is too large");
      }
      parts.push(decoder.decode(value, { stream: true }));
    }
    parts.push(decoder.decode());
    return parts.join("");
  } finally {
    reader.releaseLock();
  }
}

function segment(value: string): string {
  if (!value || value === "." || value === "..") throw new TypeError("Invalid Anser path segment");
  return encodeURIComponent(value);
}

function withQuery(path: string, params: URLSearchParams): string {
  return params.size ? `${path}?${params}` : path;
}

function validateIdempotencyKey(idempotencyKey?: string) {
  if (idempotencyKey !== undefined && (!idempotencyKey || idempotencyKey.length > 128 || /[^!-~]/.test(idempotencyKey))) {
    throw new TypeError("Invalid Anser idempotency key");
  }
}

function paged(path: string, options: PageOptions, query = new URLSearchParams()): string {
  if (options.cursor !== undefined) query.set("cursor", options.cursor);
  if (options.limit !== undefined) query.set("limit", String(options.limit));
  return withQuery(path, query);
}

export class AnserClient {
  #base: string;
  #key: string;
  #timeout: number;

  constructor({ serverUrl, apiKey, timeoutMs = 45_000 }: ClientOptions) {
    const url = URL.parse(serverUrl);
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        /[?#]/.test(serverUrl)) {
      throw new TypeError("Invalid Anser server URL");
    }
    if (!apiKey || /[^!-~]/.test(apiKey) || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 86_400_000) {
      throw new TypeError("Invalid Anser API key or timeout");
    }
    this.#base = url.href.replace(/\/+$/, "") + "/v1";
    this.#key = apiKey;
    this.#timeout = timeoutMs;
  }

  /** Synthesizes and delivers an MP3. Requires a global administrator credential. */
  sendSpeech(input: SpeechSend, options: RequestOptions & { idempotencyKey?: string } = {}): Promise<Receipt> {
    validateIdempotencyKey(options.idempotencyKey);
    return this.#request("POST", "/speech/send", options, input, options.idempotencyKey);
  }

  send(input: Publish, options: SendOptions = {}): Promise<Receipt> {
    return this.#deliver("/send", input, options);
  }

  deviceGroups(options: RequestOptions = {}): Promise<Page<DeviceGroup>> {
    return this.#request("GET", "/auth/device-groups", options);
  }

  inbox(options: PageOptions & { revision?: number; wait?: boolean } = {}): Promise<InboxPage> {
    const query = new URLSearchParams();
    if (options.wait) query.set("wait", "true");
    if (options.revision !== undefined) query.set("revision", String(options.revision));
    return this.#request("GET", paged("/inbox", options, query), options);
  }

  searchInbox(q: string, options: PageOptions = {}): Promise<Page<InboxItem>> {
    return this.#request("GET", paged("/inbox/search", options, new URLSearchParams({ q })), options);
  }

  patchInbox(ids: number[], flags: InboxFlags, options: RequestOptions = {}): Promise<void> {
    return this.#request("POST", "/inbox/state", options, { ...flags, ids });
  }

  sendInbox(recipient: InboxRecipient, message: Message, options: RequestOptions & { idempotencyKey?: string } = {}): Promise<{ id: number; message_id?: string }> {
    validateIdempotencyKey(options.idempotencyKey);
    return this.#request("POST", "/inbox/send", options, { ...message, recipient }, options.idempotencyKey);
  }

  routeNames(options: PageOptions = {}): Promise<Page<string>> {
    return this.#request("GET", paged("/route-names", options), options);
  }

  sendToRoute(name: string, input: Publish, options: SendOptions = {}): Promise<Receipt> {
    return this.#deliver(`/routes/${segment(name)}/send`, input, options);
  }

  publish(topic: string, input: Publish, options: SendOptions = {}): Promise<Receipt> {
    return this.#deliver(`/topics/${segment(topic)}/publish`, input, options);
  }

  message(id: string, options: RequestOptions = {}): Promise<MessageDetail> {
    return this.#request("GET", `/messages/${segment(id)}`, options);
  }

  messages(options: PageOptions = {}): Promise<Page<MessageDetail>> {
    return this.#request("GET", paged("/messages", options), options);
  }

  templates(options: PageOptions = {}): Promise<Page<Template>> {
    return this.#request("GET", paged("/templates", options), options);
  }

  template(id: string, options: RequestOptions = {}): Promise<Template> {
    return this.#request("GET", `/templates/${segment(id)}`, options);
  }

  createTemplate(input: TemplateInput, options: RequestOptions = {}): Promise<Template> {
    return this.#request("POST", "/templates", options, input);
  }

  updateTemplate(id: string, input: TemplateInput, options: RequestOptions = {}): Promise<Template> {
    return this.#request("PUT", `/templates/${segment(id)}`, options, input);
  }

  deleteTemplate(id: string, options: RequestOptions = {}): Promise<void> {
    return this.#request("DELETE", `/templates/${segment(id)}`, options);
  }

  subscribe(topic: string, input: SubscriptionInput, options: RequestOptions = {}): Promise<Subscription> {
    return this.#request("POST", `/topics/${segment(topic)}/subscriptions`, options, input);
  }

  unsubscribe(topic: string, id: string, options: RequestOptions = {}): Promise<void> {
    return this.#request("DELETE", `/topics/${segment(topic)}/subscriptions/${segment(id)}`, options);
  }

  #deliver(path: string, input: Publish, options: SendOptions): Promise<Receipt> {
    const { idempotencyKey, wait, waitTimeoutMs } = options;
    validateIdempotencyKey(idempotencyKey);
    if (waitTimeoutMs !== undefined && !Number.isFinite(waitTimeoutMs)) {
      throw new TypeError("Invalid Anser wait timeout");
    }
    const query = new URLSearchParams();
    if (wait) {
      query.set("wait", "true");
      if (waitTimeoutMs !== undefined) {
        query.set("timeout_ms", String(Math.max(1, Math.min(30_000, Math.trunc(waitTimeoutMs)))));
      }
    }
    return this.#request("POST", withQuery(path, query), options, input, idempotencyKey);
  }

  async #request<T>(
    method: string, path: string, options: RequestOptions, input?: unknown, idempotencyKey?: string,
  ): Promise<T> {
    const headers = new Headers({
      Accept: "application/json",
      Authorization: `Bearer ${this.#key}`,
    });
    if (input !== undefined) headers.set("Content-Type", "application/json");
    if (idempotencyKey !== undefined) headers.set("Idempotency-Key", idempotencyKey);
    const deadline = AbortSignal.timeout(this.#timeout);
    const response = await fetch(this.#base + path, {
      method, headers,
      body: input === undefined ? undefined : JSON.stringify(input),
      credentials: "omit",
      redirect: "manual",
      signal: options.signal ? AbortSignal.any([deadline, options.signal]) : deadline,
    });

    const body = await readBody(response);
    if (!response.ok) {
      let error: { code?: unknown; message?: unknown; details?: unknown } | undefined;
      try { error = JSON.parse(body) ?? undefined; } catch { /* Non-JSON HTTP error. */ }
      throw new ApiError(
        response.status,
        typeof error?.code === "string" ? error.code : "http_error",
        typeof error?.message === "string" ? error.message : undefined,
        error?.details,
        response.headers.get("Retry-After") ?? undefined,
      );
    }
    return (response.status === 204 ? undefined : JSON.parse(body)) as T;
  }
}
