import { isDraft, proposalView, type Draft, type Proposal } from "./product-action.ts";
// Optional host profile. Only the operator supplies link destinations. No store API
// credentials or writes are available to the interview.
const links = {
  create: "開啟新增商品",
  catalog: "開啟商品列表",
  creator: "開啟創作者商品",
  custom: "開啟自訂數位商品",
};
type Destination = keyof typeof links;
type StoreLinks = Record<Destination, string>;

export function storeLinks(value: unknown): StoreLinks | undefined {
  if (value === undefined) return;
  const result = {} as StoreLinks;
  for (const name of Object.keys(links) as Destination[]) {
    const url = (value as Record<string, unknown>)?.[name];
    if (typeof url !== "string" || new URL(url).protocol !== "https:")
      throw new Error("Expected HTTPS storeGuide link for " + name);
    result[name] = url;
  }
  return result;
}

const labels = {
  name: "商品名稱",
  collection: "所屬系列（選填）",
  price: "購買方式、售價及幣別／點數",
  variants: "規格",
  stock: "庫存",
  category: "分類",
  delivery: "數位交付",
  status: "啟用狀態",
  notes: "其他資料",
};
type Field = keyof typeof labels;
type Fields = Partial<Record<Field, string>>;
export type Guide =
  | {
      intent: "product";
      fields: Fields;
      checklist: boolean;
      url: string;
      draft?: Draft;
      proposal?: Proposal;
      note?: string;
      collectForCreation?: boolean;
    }
  | {
      intent: "operation" | "troubleshoot" | "help";
      text: string;
      link?: { label: string; url: string };
    };

export const storeInstructions = `For new conversations distinguish doing existing work from changing software BEFORE the delivery interview. The following output contract overrides general brief instructions. Continue the current intent across replies and short corrections until the requester switches. Use one JSON object:
- Ordinary store product creation, including "我想新增一個產品", "幫我新增一件 T 恤", "新增商店商品" or selecting that option: {"intent":"product","fields":{}}. Never turn this into development, even if the requester asks for a summary. Ask no classification question. Return only user-supplied facts, using these string keys: name, collection, price (price AND explicit currency or point cost), variants, stock, category, delivery, status, notes. Preserve all amounts, currency, option-specific quantities and zero. Carry forward facts about the same product and apply corrections. Never copy example values or invent a name, amounts or settings. Omit missing keys. Mark explicitly deferred values 待補. For a bare cash amount with no currency append （幣別待補）. Include "checklist":true only when they want the list now or skip missing fields. The host provides the example, questions and checklist.
- Performing other operations, including creating creator products or changing stock: {"intent":"operation","text":"short steps","destination":"catalog"}. How-to and informational questions: {"intent":"help","text":"direct answer"}. First report of a problem, including 儲存失敗: {"intent":"troubleshoot","text":"safe checks and ask for the exact error without private data"}. For these three intents optionally specify one destination: create (admin add product), catalog (admin edit/inventory), creator (template), custom (creator digital). Omit destination for unrelated tasks. No raw URLs, acceptance criteria, filing talk or claims of work performed. Never request secrets. No tool access.
- Only explicit software changes (including 其實想改功能) or a bug that persists after troubleshooting or the user asks to report enter delivery. Use the regular questions, reply or brief format above WITH "intent":"feature" or "intent":"bug". Switching to a feature without details means asking what new behavior they need. Ask for missing bug reproduction, expected and actual results before briefing. Do not file or act. Greetings may use reply.`;

export function guideDecision(
  value: Record<string, unknown>,
  urls: StoreLinks,
  products = false,
): Guide {
  const intent = value.intent;
  if (intent === "product") {
    const data = value.fields;
    if (
      !data ||
      typeof data !== "object" ||
      Array.isArray(data) ||
      Object.keys(value).some(
        (k) => !(products && k === "draft") && !["intent", "fields", "checklist"].includes(k),
      ) ||
      (value.checklist !== undefined && typeof value.checklist !== "boolean")
    )
      throw new Error("Expected product fields and optional checklist boolean.");
    const fields: Fields = {};
    for (const [key, item] of Object.entries(data)) {
      if (
        !Object.hasOwn(labels, key) ||
        typeof item !== "string" ||
        !item.trim() ||
        item.length > 320
      )
        throw new Error("Invalid product field: " + key);
      fields[key as Field] = item.trim();
    }
    const draft =
      products &&
      !value.checklist &&
      !Object.values(fields).some((v) => v.includes("待補")) &&
      isDraft(value.draft)
        ? value.draft
        : undefined;
    return {
      intent,
      fields,
      ...(draft ? { draft } : {}),
      checklist: value.checklist === true,
      url: urls.create,
    };
  }
  if (
    !["operation", "help", "troubleshoot"].includes(String(intent)) ||
    typeof intent !== "string" ||
    Object.keys(value).some((k) => !["intent", "text", "destination"].includes(k)) ||
    typeof value.text !== "string" ||
    !value.text.trim() ||
    value.text.length > 1500
  )
    throw new Error("Expected a guide with intent and text.");
  const destination = value.destination;
  if (
    destination !== undefined &&
    (typeof destination !== "string" || !Object.hasOwn(links, destination))
  )
    throw new Error("Unknown guide destination.");
  const key = destination as Destination;
  return {
    intent: intent as "operation" | "help" | "troubleshoot",
    text: value.text.trim(),
    ...(key ? { link: { label: links[key], url: urls[key] } } : {}),
  };
}

const switchFeature = "其實想改功能";
export const skip = "先整理清單";
export function guideView(guide: Guide) {
  if (guide.intent !== "product")
    return {
      heading:
        guide.intent === "troubleshoot"
          ? "🔎 一起排查"
          : guide.intent === "help"
            ? "💡 使用說明"
            : "📋 操作步驟",
      lines: [guide.text],
      link: guide.link,
      actions: guide.intent === "troubleshoot" ? ["仍有問題，回報 Bug"] : [switchFeature],
    };
  if (guide.proposal) return proposalView(guide.proposal);
  const { fields } = guide;
  const keys = Object.keys(labels) as Field[];
  const collect = guide.collectForCreation && !guide.checklist;
  const required: Field[] = collect
    ? ["name", "collection", "price", "variants", "stock"]
    : ["name", "price", "variants", "stock"];
  const missing = required.filter((key) => !fields[key]);
  const currencyMissing = fields.price?.includes("幣別待補");
  const start = !Object.keys(fields).length && !guide.checklist;
  const ready = guide.checklist || (missing.length === 0 && !currencyMissing);
  const example = "例如「夏日 T 恤｜夏季系列｜TWD 790｜白色 S、M｜S 10 件、M 15 件」";
  const lines = start
    ? [
        collect
          ? "我可以幫你建立未上架的實體商品。請在討論串 @我 貼上名稱、系列、售價與幣別、規格和各規格庫存。沒有規格可寫「無規格」，未知可寫「待補」。"
          : "請在這個討論串 @我，一次貼上商品名稱、系列（選填）、價格與幣別或點數、規格和庫存。未知可寫「待補」。",
        example,
      ]
    : keys
        .filter((k) => fields[k] || (ready && k !== "notes"))
        .map(
          (k) =>
            (collect && k === "collection" ? "所屬系列" : labels[k]) + "　" + (fields[k] ?? "待補"),
        );
  if (ready)
    lines.push(
      "1. 用管理員帳號開啟「新增商品」，填入名稱，核對網址代稱並選擇系列。",
      "2. 選購買方式，填入價格或點數、規格與庫存，確認分類及交付方式。庫存留空代表不限量。",
      "3. 狀態預設為啟用。若未準備上架，先選「停用」。核對待補欄位後，由你按「建立商品」。",
    );
  else if (!start) {
    const prompts = missing.map((k) =>
      collect && k === "collection" ? "所屬系列名稱或代稱" : labels[k],
    );
    if (currencyMissing) prompts.push("幣別");
    lines.push("請 @我 補上" + prompts.join("、") + "。未知可寫「待補」。");
    if (!collect || prompts.length > 1) lines.push(example);
  }
  if (guide.note) lines.unshift(guide.note);
  return {
    heading: start ? "📦 想新增什麼商品？" : ready ? "📦 商品填表清單" : "📦 補充商品資料",
    lines,
    link: collect && !ready ? undefined : { label: links.create, url: guide.url },
    actions: ready ? [switchFeature] : [skip, switchFeature],
  };
}
