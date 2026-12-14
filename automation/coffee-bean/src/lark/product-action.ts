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
export const confirmProduct = "確認建立商品";
export const productInstructions = `Only for physical store merchandise: keep intent product. In addition to fields, include "draft" only when the requester supplied ALL of name, collection, a single positive cash price WITH currency, explicit variants (or explicitly no options), and finite stock per variant. Shape {"name":"...","collection":"...","currency":"TWD","amount":"790","variants":[{"color":"白色","size":"S","quantity":20},{"color":"白色","size":"M","quantity":20}]}. One entry with quantity alone for no options. Currency USD/TWD/HKD/JPY, amount a decimal string in major units, integer quantities, including zero. Never infer, distribute shared quantities, copy examples or fabricate defaults. Preserve corrections. If unsure, missing, deferred, checklist requested, non-merchandise, or extra unsupported settings, omit draft. Never approve or claim a write.`;

function label(x: unknown): x is string {
  return (
    typeof x === "string" &&
    x.trim() === x &&
    x.length > 0 &&
    x.length <= 120 &&
    !/[\p{Cc}\p{Cf}]|待補/u.test(x)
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
    heading: "📦 確認建立未上架商品",
    lines: [
      "商品名稱　" + d.name,
      "系列　" + p.collectionName + "（" + p.slug + "）",
      "實體商品　每件 " + d.currency + " " + d.amount,
      ...d.variants.map((v) =>
        [v.color && "顏色 " + v.color, v.size && "尺寸 " + v.size, "庫存 " + v.quantity + " 件"]
          .filter(Boolean)
          .join(" · "),
      ),
      "確認後只建立停用商品。請在 15 分鐘內按鈕確認，或 @我 修改資料。",
    ],
    actions: [confirmProduct, "修改資料"],
    link: undefined,
  };
}
export const uncertain = "尚未確認建立結果，請先查核 OSU 操作紀錄，避免重複建立。";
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
          return "這個帳號尚未獲授權從 Lark 建立商品，請找 OSU 管理員核對綁定。";
        if (data.state === "exists") return "此討論串已送出建立操作，請先核對 OSU 紀錄。";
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
        return "無法產生預覽。請確認系列名稱或代稱、商品名稱、售價及各規格庫存。";
      } catch {
        return "暫時無法連線至 OSU，尚未送出建立操作。";
      }
    },
    async confirm(actor, p, cardId) {
      if (Date.now() >= p.expiresAt) return "預覽已逾期。請 @我 重新整理商品資料。";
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
            "✅ 已建立「" + p.draft.name + "」，目前停用，尚未上架。商品 ID　" + data.productId
          );
        if (data.state === "forbidden") return "OSU 未授權建立操作，請找管理員核對權限。";
        if (data.state === "conflict" || data.state === "invalid")
          return "資料已變更或操作已送出。請先核對 OSU 紀錄。";
        if (data.state === "failed") return "建立操作失敗。請核對 OSU 操作紀錄。";
      } catch {
        /* A missing receipt is not a rejection. */
      }
      return uncertain;
    },
  };
}
