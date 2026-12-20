import { createPrivateKey, sign } from "node:crypto";
import { readFileSync, statSync } from "node:fs";

export type Draft = {
  name: string;
  collection: string;
  currency: string;
  amount: string;
  variants: Array<{ color?: string; size?: string; quantity: number }>;
};
export type Proposal = {
  draft: Draft;
  collectionName: string;
  slug: string;
  fingerprint: string;
  expiresAt: number;
};
type Actor = { root: string; openId: string };
export type ProductClient = {
  preview(actor: Actor, draft: Draft): Promise<Proposal | string>;
  confirm(actor: Actor, proposal: Proposal, cardId: string): Promise<string>;
};
export const confirmProduct = "Confirm product creation";
export const productInstructions = `Only for physical store merchandise: keep intent product. In addition to fields, include "draft" only when the requester supplied ALL of name, collection, a single positive cash price WITH currency, explicit variants (or explicitly no options), and finite stock per variant. Shape {"name":"...","collection":"...","currency":"TWD","amount":"790","variants":[{"color":"White","size":"S","quantity":20},{"color":"White","size":"M","quantity":20}]}. One entry with quantity alone for no options. Currency USD/TWD/HKD/JPY, amount a decimal string in major units, integer quantities, including zero. Never infer, distribute shared quantities, copy examples or fabricate defaults. Preserve corrections. If unsure, missing, deferred, checklist requested, non-merchandise, or extra unsupported settings, omit draft. Never approve or claim a write.`;

function label(x: unknown): x is string {
  return (
    typeof x === "string" &&
    x.trim() === x &&
    x.length > 0 &&
    x.length <= 120 &&
    !/[\p{Cc}\p{Cf}]|^pending$|待補/iu.test(x)
  );
}
export function isDraft(value: unknown): value is Draft {
  if (!value || typeof value !== "object") return false;
  const d = value as Draft;
  return (
    Object.keys(d).every((k) =>
      ["name", "collection", "currency", "amount", "variants"].includes(k),
    ) &&
    label(d.name) &&
    label(d.collection) &&
    label(d.currency) &&
    ["JPY", "TWD", "HKD", "USD"].includes(d.currency) &&
    label(d.amount) &&
    /^\d{1,8}(?:\.\d{1,2})?$/.test(d.amount) &&
    Number(d.amount) > 0 &&
    Array.isArray(d.variants) &&
    d.variants.length > 0 &&
    d.variants.length <= 20 &&
    d.variants.every(
      (v) =>
        v &&
        typeof v === "object" &&
        Object.keys(v).every((k) => ["color", "size", "quantity"].includes(k)) &&
        (v.color === undefined || label(v.color)) &&
        (v.size === undefined || label(v.size)) &&
        (d.variants.length === 1 || v.color || v.size) &&
        Number.isSafeInteger(v.quantity) &&
        v.quantity >= 0 &&
        v.quantity <= 2147483647,
    )
  );
}

export function proposalView(p: Proposal) {
  const d = p.draft;
  return {
    heading: "📦 Review inactive product",
    lines: [
      "Product name: " + d.name,
      "Collection: " + p.collectionName + " (" + p.slug + ")",
      "Physical product, per unit: " + d.currency + " " + d.amount,
      ...d.variants.map((v) =>
        [v.color && "Color: " + v.color, v.size && "Size: " + v.size, "Stock: " + v.quantity]
          .filter(Boolean)
          .join(" · "),
      ),
      "Confirm within 15 minutes to create the product as inactive, or mention me with changes.",
    ],
    actions: [confirmProduct, "Edit details"],
    link: undefined,
  };
}
export const uncertain = "The creation result is unconfirmed. Check the OSU action log before trying again.";
export function productClient(
  path: string,
  appId: string,
  chatId: string,
  request:
    | typeof globalThis.fetch
    | ((url: string, init: RequestInit) => Promise<Response>) = fetch,
): ProductClient {
  const config = JSON.parse(readFileSync(path, "utf8"));
  const origin = new URL(config.origin);
  if (
    origin.protocol !== "https:" ||
    origin.origin !== config.origin ||
    statSync(config.keyFile).mode & 0o077
  )
    throw new Error("Expected HTTPS OSU origin and a private key file (0600).");
  const key = createPrivateKey(readFileSync(config.keyFile));
  if (key.asymmetricKeyType !== "ed25519") throw new Error("Expected Ed25519 signing key.");
  async function send(actor: Actor, fields: object) {
    const body = JSON.stringify({
      origin: origin.origin,
      appId,
      chatId,
      ...actor,
      issuedAt: Date.now(),
      ...fields,
    });
    const response = await request(origin.origin + "/api/lark/products", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        "Content-Type": "application/json",
        "X-OSU-Lark-Signature": sign(
          null,
          Buffer.from("osu-lark-product-v1\n" + body),
          key,
        ).toString("base64url"),
      },
      body,
    });
    const result = await response.json();
    if (response.status === 403) return { state: "forbidden" };
    if (response.status === 409) return { state: "conflict" };
    if (response.status === 400) return { state: "invalid" };
    if (!response.ok || result?.status !== "success") throw new Error("OSU response unavailable");
    return result.data;
  }
  return {
    async preview(actor, draft) {
      try {
        const data = await send(actor, { op: "preview", product: draft });
        if (data.state === "forbidden")
          return "This account isn’t authorized to create products from Lark. Ask an OSU administrator to verify the account binding.";
        if (data.state === "exists") return "A creation request has already been submitted in this thread. Check the OSU action log first.";
        if (
          data.state === "preview" &&
          label(data.collectionName) &&
          label(data.slug) &&
          /^[a-f0-9]{64}$/.test(data.fingerprint) &&
          Number.isSafeInteger(data.expiresAt) &&
          data.expiresAt > Date.now()
        )
          return {
            draft,
            collectionName: data.collectionName,
            slug: data.slug,
            fingerprint: data.fingerprint,
            expiresAt: data.expiresAt,
          };
        return "I couldn’t generate a preview. Check the collection name or slug, product name, price, and stock for each variant.";
      } catch {
        return "I couldn’t reach OSU. The creation request hasn’t been submitted.";
      }
    },
    async confirm(actor, p, cardId) {
      if (Date.now() >= p.expiresAt) return "The preview expired. Mention me to refresh the product details.";
      try {
        const data = await send(actor, {
          op: "confirm",
          product: p.draft,
          cardId,
          fingerprint: p.fingerprint,
          expiresAt: p.expiresAt,
        });
        if (data.state === "executed" && label(data.productId))
          return (
            "✅ Created “" + p.draft.name + "” as inactive. Product ID: " + data.productId
          );
        if (data.state === "forbidden") return "OSU refused the creation request. Ask an administrator to check your permissions.";
        if (data.state === "conflict" || data.state === "invalid")
          return "The product details changed or creation was already submitted. Check the OSU action log first.";
        if (data.state === "failed") return "Product creation failed. Check the OSU action log.";
      } catch {
        /* A missing receipt is not a rejection. */
      }
      return uncertain;
    },
  };
}
