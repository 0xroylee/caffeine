import { isDraft, proposalView, type Draft, type Proposal } from "./product-action.ts";
// Optional host profile. Only the operator supplies link destinations. No store API
// credentials or writes are available to the interview.
const links = {
  create: "Open the new product form",
  catalog: "Open the product list",
  creator: "Open creator products",
  custom: "Open custom digital products",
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
  name: "Product name",
  collection: "Collection (optional)",
  price: "Purchase method, price and currency or points",
  variants: "Variants",
  stock: "Stock",
  category: "Category",
  delivery: "Digital delivery",
  status: "Active status",
  notes: "Other details",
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
- Ordinary store product creation, including "I want to add a product", "Help me add a T-shirt", "Add a store product" or selecting that option: {"intent":"product","fields":{}}. Never turn this into development, even if the requester asks for a summary. Ask no classification question. Return only user-supplied facts, using these string keys: name, collection, price (price AND explicit currency or point cost), variants, stock, category, delivery, status, notes. Preserve all amounts, currency, option-specific quantities and zero. Carry forward facts about the same product and apply corrections. Never copy example values or invent a name, amounts or settings. Omit missing keys. Mark explicitly deferred values as “Pending”. For a bare cash amount with no currency append “(currency pending)”. Include "checklist":true only when they want the list now or skip missing fields. The host provides the example, questions and checklist.
- Performing other operations, including creating creator products or changing stock: {"intent":"operation","text":"short steps","destination":"catalog"}. How-to and informational questions: {"intent":"help","text":"direct answer"}. First report of a problem, including “save failed”: {"intent":"troubleshoot","text":"safe checks and ask for the exact error without private data"}. For these three intents optionally specify one destination: create (admin add product), catalog (admin edit/inventory), creator (template), custom (creator digital). Omit destination for unrelated tasks. No raw URLs, acceptance criteria, filing talk or claims of work performed. Never request secrets. No tool access.
- Only explicit software changes (including “I want to change the software”) or a bug that persists after troubleshooting or the user asks to report enter delivery. Use the regular questions, reply or brief format above WITH "intent":"feature" or "intent":"bug". Switching to a feature without details means asking what new behavior they need. Ask for missing bug reproduction, expected and actual results before briefing. Do not file or act. Greetings may use reply.`;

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
      !Object.values(fields).some((v) => /^pending$|\(currency pending\)|待補/iu.test(v)) &&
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

const switchFeature = "I want to change the software";
const skip = "Show the checklist";
export const isChecklistRequest = (answer: unknown) =>
  typeof answer === "string" && /^(?:show the checklist|先整理清單)$/iu.test(answer.trim());
export function guideView(guide: Guide) {
  if (guide.intent !== "product")
    return {
      heading:
        guide.intent === "troubleshoot"
          ? "🔎 Troubleshooting"
          : guide.intent === "help"
            ? "💡 How to"
            : "📋 Steps",
      lines: [guide.text],
      link: guide.link,
      actions: guide.intent === "troubleshoot" ? ["Report a bug"] : [switchFeature],
    };
  if (guide.proposal) return proposalView(guide.proposal);
  const { fields } = guide;
  const keys = Object.keys(labels) as Field[];
  const collect = guide.collectForCreation && !guide.checklist;
  const required: Field[] = collect
    ? ["name", "collection", "price", "variants", "stock"]
    : ["name", "price", "variants", "stock"];
  const missing = required.filter((key) => !fields[key]);
  const currencyMissing = /\bcurrency pending\b|幣別待補/iu.test(fields.price ?? "");
  const start = !Object.keys(fields).length && !guide.checklist;
  const ready = guide.checklist || (missing.length === 0 && !currencyMissing);
  const example = "Example: Summer T-shirt · Summer collection · TWD 790 · White S and M · 10 small, 15 medium";
  const lines = start
    ? [
        collect
          ? "To prepare an inactive physical product, mention me in this thread with the name, collection, price and currency, variants, and stock for each variant. Write “no variants” if there are none and “pending” for unknown details."
          : "Mention me in this thread with the product name, optional collection, price and currency or points, variants, and stock. Write “pending” for unknown details.",
        example,
      ]
    : keys
        .filter((k) => fields[k] || (ready && k !== "notes"))
        .map(
          (k) =>
            (collect && k === "collection" ? "Collection" : labels[k]) + ": " + (fields[k] ?? "Pending"),
        );
  if (ready)
    lines.push(
      "1. Open the new product form with an administrator account. Enter the name, check the URL slug, and choose a collection.",
      "2. Choose the purchase method. Enter the price or points, variants, and stock, then check the category and delivery method. Leave stock blank for unlimited inventory.",
      "3. Products are active by default. Choose inactive if the product isn’t ready to list. Check any pending fields before you create the product.",
    );
  else if (!start) {
    const prompts = missing.map((k) =>
      collect && k === "collection" ? "Collection name or slug" : labels[k],
    );
    if (currencyMissing) prompts.push("Currency");
    lines.push("Mention me with these details: " + prompts.join(", ") + ". Write “pending” for unknown details.");
    if (!collect || prompts.length > 1) lines.push(example);
  }
  if (guide.note) lines.unshift(guide.note);
  return {
    heading: start ? "📦 What product would you like to add?" : ready ? "📦 Product checklist" : "📦 Add product details",
    lines,
    link: collect && !ready ? undefined : { label: links.create, url: guide.url },
    actions: ready ? [switchFeature] : [skip, switchFeature],
  };
}
