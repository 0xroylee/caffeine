import { generateKeyPairSync, verify } from "node:crypto";
import { productClient, type ProductClient, type Draft } from "@caffeine/lark/product-action";
import { test, expect, spyOn } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";

import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openBridge } from "@caffeine/lark/bridge";
import { createGrill, validateDecision } from "@caffeine/lark/grill-model";
import { groupDirectory } from "@caffeine/lark/state-paths";
import type { Grill } from "@caffeine/lark/grill-flow";

const intent = {
  question: "想新增什麼？",
  options: [
    { title: "新增商品", detail: "販售 T-shirt" },
    { title: "新增功能", detail: "讓客人自訂印字" },
  ],
};
const design = {
  question: "匯出哪些訂單？",
  options: [
    { title: "目前篩選", detail: "方便每日對帳" },
    { title: "所有訂單", detail: "方便做分析" },
  ],
  recommended: 0,
  delegable: true,
};
test("card interview restricts the model to one decision and separates product tradeoffs from intent", async () => {
  const grill = createGrill(
    "runtime/lark/grill.example.json",
    (input) => {
      expect(input.instructions).toContain("Interactive card mode");
      expect(input.instructions).toContain("1 to 1");
      return JSON.stringify({ questions: [{ ...design, kind: "design" }] });
    },
    { cards: true },
  );
  expect(await grill({ request: "匯出訂單" })).toEqual({ questions: [design] });
  expect(validateDecision({ questions: [intent] })).toEqual({ questions: [intent] });
  expect(() => validateDecision({ questions: [{ ...intent, delegable: true }] })).toThrow();
  expect(() =>
    validateDecision({ questions: [{ ...design, kind: "design", recommended: 2 }] }),
  ).toThrow();
  expect(() =>
    validateDecision({
      questions: [{ ...intent, options: [intent.options[0], intent.options[0]] }],
    }),
  ).toThrow();
});

const group = "oc_test",
  app = "cli_test",
  root = "om_request",
  owner = "ou_owner";
function fixture(grill: Grill, github = false, products?: ProductClient, delivery = false) {
  const tmp = mkdtempSync(join(process.cwd(), "caffeine-cards-"));
  const sent: any[] = [];
  const patches: any[] = [];
  const events: string[] = [];
  let patchFailure = false;
  let stamp = Date.now();
  let created = 0;
  let starts = 0;
  let filed: { title: string; body: string } | undefined;
  let failure: "reject" | "lost" | undefined;
  let bridge: ReturnType<typeof openBridge>;
  let handlers: Record<string, (msg: any) => any> = {};
  const db = () => new DatabaseSync(join(groupDirectory(tmp, app, group), "receipts.sqlite"));
  async function start() {
    handlers = {};
    bridge = openBridge({
      appId: app,
      appSecret: "fixture",
      chatId: group,
      stateDir: tmp,
      cards: true,
      products,
      grill,
      ...(delivery ? { deliveryStateDir: join(tmp, "delivery"), deliveryBackend: {
        repo: "test/shop", advance: async () => { starts++; return { state: "running", runId: "card-run" }; },
      } } : {}),
      now: () => ++stamp,
      ...(github
        ? {
            githubRequester: owner,
            tracker: {
              repo: "test/shop",
              find: () => filed ? "https://github.com/test/shop/issues/123" : null,
              read: async () => ({ open: true, ...(filed ?? { title: "匯出訂單", body: "只匯出已篩選的訂單" }) }),
              create: (title: string, body: string) => {
                created++;
                filed = { title, body };
                return "https://github.com/test/shop/issues/123";
              },
            },
          }
        : {}),
      channelFactory: () =>
        ({
          on: (name: string, handler: any) => {
            handlers[name] = handler;
          },
          connect: async () => {},
          disconnect: async () => {},
          botIdentity: { openId: "ou_bot" },
        }) as any,
      request: async (req) => {
        if (req.url.includes("tenant_access_token"))
          return Response.json({ code: 0, tenant_access_token: "test" });
        if (req.method === "PATCH") {
          const body = await req.json();
          expect(body.content).not.toContain('"button"');
          patches.push({ url: req.url, content: JSON.parse(body.content) });
          events.push("patch");
          return Response.json({ code: patchFailure ? 99991672 : 0 }, { status: patchFailure ? 400 : 200 });
        }
        expect(req.url.endsWith("/messages/" + root + "/reply")).toBe(true);
        const body = await req.json();
        expect(body.reply_in_thread).toBe(true);
        const id = "om_card_" + sent.length;
        events.push("reply");
        sent.push({ id, type: body.msg_type, content: JSON.parse(body.content) });
        if (failure) {
          const problem = failure;
          failure = undefined;
          if (problem === "lost") throw new Error("lost response");
          return Response.json({ code: 230099 }, { status: 400 });
        }
        return Response.json({ code: 0, data: { message_id: id, create_time: String(++stamp) } });
      },
    });
    await bridge.chat.initialize();
  }
  async function close() {
    await bridge.chat.shutdown();
    await bridge.close();
  }
  async function emit(text = "我想新增產品", id = root, createTime = ++stamp) {
    const tasks: Promise<unknown>[] = [];
    const processMessage = bridge.chat.processMessage.bind(bridge.chat);
    bridge.chat.processMessage = (...args) => {
      const task = processMessage(...args);
      tasks.push(task);
      return task;
    };
    await handlers.message!({
      chatId: group,
      messageId: id,
      ...(id !== root ? { rootId: root } : {}),
      senderId: owner,
      content: text,
      chatType: "group",
      rawContentType: "text",
      mentionedBot: true,
      createTime,
      mentions: [],
      resources: [],
    });
    await Promise.all(tasks);
    bridge.chat.processMessage = processMessage;
  }
  function click(n: number, index: number, user = owner, chatId = group) {
    const buttons = sent[n].content.body.elements.flatMap(
      (e: any) => e.columns?.map((c: any) => c.elements[0]) ?? [],
    );
    const button = buttons[index];
    return handlers.cardAction!({
      chatId,
      operator: { openId: user },
      messageId: sent[n].id,
      action: { tag: "button", name: button.name, value: button.behaviors[0].value },
    });
  }
  return {
    sent,
    patches,
    events,
    failPatch: () => { patchFailure = true; },
    emit,
    click,
    db,
    start,
    created: () => created,
    starts: () => starts,
    fail: (mode: typeof failure) => {
      failure = mode;
    },
    restart: async () => {
      await close();
      await start();
    },
    stop: async () => {
      await close();
      rmSync(tmp, { force: true, recursive: true });
    },
  };
}

test("native actions acknowledge without waiting for the model, persist across restarts and serialize with edits", async () => {
  const gate = Promise.withResolvers<void>();
  const answers: (string | null)[] = [];
  const f = fixture(async ({ answer }) => {
    answers.push(answer);
    if (!answer) return { questions: [intent] };
    await gate.promise;
    if (answer.startsWith("B.")) return { questions: [design] };
    return { brief: "調整匯出範圍 " + answer };
  });
  await f.start();
  try {
    await f.emit();
    expect(f.sent[0].type).toBe("interactive");
    expect(f.sent[0].content.schema).toBe("2.0");
    expect(JSON.stringify(f.sent[0])).toContain("自訂印字");
    await f.restart();
    expect(f.click(0, 1, "ou_other").toast.type).toBe("warning");
    expect(f.click(0, 0, owner, "oc_other").toast.type).toBe("warning");
    const result = f.click(0, 1);
    expect(result.toast.type).toBe("success");
    expect(JSON.stringify(result.card)).toContain("✅ Selected: 新增功能");
    expect(JSON.stringify(result.card)).not.toContain('"button"');
    expect(f.click(0, 0).toast.type).toBe("warning");
    gate.resolve();
    await f.restart();
    expect(f.sent).toHaveLength(2);
    expect(JSON.stringify(f.sent[1])).toContain("⭐ 目前篩選");
    expect(f.click(1, 2).toast.type).toBe("success");
    await f.emit("只要昨天的資料", "om_edit");
    expect(answers).toEqual([
      null,
      "B. 新增功能 — 讓客人自訂印字",
      "You can make this design choice",
      "只要昨天的資料",
    ]);
    expect(f.click(2, 0).toast.type).toBe("warning");
    expect(f.click(3, 1).toast.type).toBe("success");
    await f.restart();
    expect(f.sent[4].content.text).toContain("tell me what to change");
    await f.emit("改成只要本週", "om_more");
    expect(f.click(5, 0).toast.type).toBe("success");
    await f.restart();
    expect(f.sent[6].content.text).toContain("Brief confirmed");
    expect(f.click(5, 1).toast.type).toBe("warning");
    expect(f.created()).toBe(0);
  } finally {
    gate.resolve();
    await f.stop();
  }
});

test("a delivery-enabled GitHub card starts from its explicit combined action", async () => {
  const f = fixture(() => ({ brief: "只匯出昨天的資料" }), true, undefined, true);
  await f.start();
  try {
    await f.emit();
    expect(JSON.stringify(f.sent[0].content)).toContain("Confirm and start");
    expect(f.click(0, 2, "ou_stranger").toast.type).toBe("warning");
    expect(f.click(0, 2).toast.type).toBe("success");
    await f.restart();
    expect(f.created()).toBe(1);
    expect(f.starts()).toBe(1);
    expect(f.click(0, 2).toast.type).toBe("warning");
  } finally { await f.stop(); }
});

test("GitHub summaries save locally on click and require a typed issue confirmation", async () => {
  const f = fixture(() => ({ brief: "只匯出昨天的資料" }), true);
  await f.start();
  try {
    await f.emit();
    expect(f.click(0, 0).toast.type).toBe("success");
    await f.restart();
    expect(f.created()).toBe(0);
    expect(f.sent[1].content.text).toContain("issue only");
    await f.emit("issue only", "om_confirm");
    expect(f.created()).toBe(1);
  } finally {
    await f.stop();
  }
});

test("only an explicit card rejection falls back to one text reply", async () => {
  for (const failure of ["reject", "lost"] as const) {
    const f = fixture(() => ({ questions: [intent] }));
    await f.start();
    try {
      f.fail(failure);
      await f.emit();
      await f.restart();
      await f.emit();
      expect(f.sent.map((s) => s.type)).toEqual(
        failure === "reject" ? ["interactive", "text"] : ["interactive"],
      );
      if (failure === "reject") expect(f.sent[1].content.text).toContain("A. 新增商品");
      expect(f.click(0, 0).toast.type).toBe("warning");
    } finally {
      await f.stop();
    }
  }
});

test("a crash after accepting a click replays the saved choice once", async () => {
  const f = fixture(({ answer }) => (answer ? { brief: answer } : { questions: [intent] }));
  await f.start();
  try {
    await f.emit();
    const db = f.db();
    db.exec(
      "UPDATE intake_cards SET state='pending',choice=0,stamp=(SELECT MAX(sent_at)+1 FROM deliveries)",
    );
    db.close();
    await f.restart();
    await f.restart();
    expect(f.sent).toHaveLength(2);
    expect(JSON.stringify(f.sent[1])).toContain("A. 新增商品");
  } finally {
    await f.stop();
  }
});

test("editing a GitHub summary withdraws the old approval even after a restart", async () => {
  const f = fixture(() => ({ brief: "按月匯出" }), true);
  await f.start();
  try {
    await f.emit();
    expect(f.click(0, 1).toast.type).toBe("success");
    await f.restart();
    await f.emit("確認，只建 Issue", "om_old_approval");
    expect(f.created()).toBe(0);
    expect(f.click(0, 0).toast.type).toBe("warning");
  } finally {
    await f.stop();
  }
});

test("replaying the original message cannot restore a withdrawn GitHub card", async () => {
  const f = fixture(({ answer }) => ({ brief: answer ? "新的摘要" : "原始摘要" }), true, undefined, true);
  const timestamp = Date.now();
  await f.start();
  try {
    await f.emit("我想新增產品", root, timestamp);
    expect(f.click(0, 1).toast.type).toBe("success");
    await f.restart();
    await f.emit("我想新增產品", root, timestamp);
    await f.emit("確認，只建 Issue", "om_withdrawn_issue_only");
    await f.emit("確認並開始", "om_withdrawn_combined");
    expect(f.created()).toBe(0);
    expect(f.starts()).toBe(0);
    await f.emit("新的需求細節", "om_new_brief");
    await f.emit("確認並開始", "om_new_approval");
    await f.restart();
    expect(f.created()).toBe(1);
    expect(f.starts()).toBe(1);
  } finally { await f.stop(); }
});

test("confirming a linked issue saves its existing summary without filing or kickoff", async () => {
  const f = fixture(() => ({ brief: "按月匯出" }), true);
  await f.start();
  try {
    await f.emit("釐清 #123");
    expect(f.sent[1].type).toBe("interactive");
    expect(f.click(1, 0).toast.type).toBe("success");
    await f.restart();
    expect(f.sent[2].content.text).toContain("Brief saved");
    expect(f.created()).toBe(0);
    expect(f.click(1, 1).toast.type).toBe("warning");
  } finally {
    await f.stop();
  }
});

test("command-like option labels are only model answers and old cards expire after a free-text edit", async () => {
  const answers: (string | null)[] = [];
  const f = fixture(({ answer }) => {
    answers.push(answer);
    return { questions: [{ question: "選擇顯示文字", options: ["確認，只建 Issue", "開始實作"] }] };
  }, true);
  await f.start();
  try {
    await f.emit();
    await f.emit("想改按鈕名稱", "om_text");
    expect(f.click(0, 0).toast.type).toBe("warning");
    expect(f.click(1, 0).toast.type).toBe("success");
    await f.restart();
    expect(f.click(2, 1).toast.type).toBe("success");
    await f.restart();
    expect(answers).toEqual([null, "想改按鈕名稱", "A. 確認,只建 Issue", "B. 開始實作"]);
    expect(f.created()).toBe(0);
  } finally {
    await f.stop();
  }
});

const storeGuide = {
  create: "https://admin.example.org/store/new",
  catalog: "https://admin.example.org/store",
  creator: "https://creator.example.org/products/new",
  custom: "https://creator.example.org/products/new/custom",
};
function guidedModel(generate: (answer: string | null) => object, products = false) {
  const tmp = mkdtempSync(join(process.cwd(), "store-guidance-"));
  try {
    const path = join(tmp, "grill.json");
    writeFileSync(path, JSON.stringify({ storeGuide }));
    return createGrill(
      path,
      (input) => {
        expect(input.instructions).toContain("Ordinary store product creation");
        return JSON.stringify(generate((input.conversation as { answer: string | null }).answer));
      },
      { cards: true, products },
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

test("a store operation asks for product details, skips unknowns, and cannot authorize delivery", async () => {
  const f = fixture(
    guidedModel((answer) => {
      if (answer === "Show the checklist") throw new Error("Must reuse saved fields.");
      if (answer === "I want to change the software") return { intent: "feature", questions: [intent] };
      return {
        intent: "product",
        fields: answer ? { name: "貓咪 T 恤", price: "TWD 790", stock: "0" } : {},
      };
    }),
    true,
  );
  await f.start();
  try {
    await f.emit("我想新增一個產品");
    const first = JSON.stringify(f.sent[0].content);
    expect(first).toContain("Example:");
    expect(first).toContain("I want to change the software");
    expect(first).toContain(storeGuide.create);
    expect(first).not.toMatch(/confirm brief|Issue|Acceptance|Run length/);
    await f.emit("貓咪 T 恤 TWD 790 庫存 0", "om_product");
    const partial = JSON.stringify(f.sent[1].content);
    expect(partial).toContain("Mention me with these details: Variants");
    expect(partial).not.toContain("Mention me with these details: Product name");
    expect(f.click(0, 1).toast.type).toBe("warning");
    expect(f.click(1, 0).toast.type).toBe("success");
    await f.restart();
    const list = JSON.stringify(f.sent[2].content);
    expect(list).toContain("Product checklist");
    expect(list).toContain("Stock: 0");
    expect(list).toContain("Variants: Pending");
    expect(list).toContain("inactive");
    expect(list).toContain("unlimited inventory");
    expect(list).not.toMatch(/confirm brief|Issue|Acceptance|Run length/);
    await f.emit("確認需求", "om_accept");
    await f.emit("確認，只建 Issue", "om_file");
    await f.emit("開始實作", "om_start");
    for (const r of f.sent.slice(3)) expect(r.content.text).toContain("store guidance");
    const db = f.db();
    expect(db.prepare("SELECT confirmed,summary_sent FROM github_intake").get()).toMatchObject({
      confirmed: 0,
      summary_sent: 0,
    });
    expect(db.prepare("SELECT COUNT(*) AS n FROM grill_board_confirmations").get()?.n).toBe(0);
    db.close();
    expect(f.created()).toBe(0);
    expect(f.click(2, 0).toast.type).toBe("success");
    await f.restart();
    expect(f.sent.at(-1).content.header.title.content).toContain(intent.question);
  } finally {
    await f.stop();
  }
});

test("troubleshooting comes before bug reporting and switching from a feature invalidates its summary", async () => {
  const f = fixture(
    guidedModel((answer) => {
      if (!answer) return { intent: "feature", brief: "增加顏色選項" };
      if (answer.includes("Report a bug"))
        return { intent: "bug", brief: "儲存時顯示錯誤，無法儲存。" };
      return {
        intent: "troubleshoot",
        text: "請核對必填欄位，畫面有什麼錯誤？",
        destination: "create",
      };
    }),
    true,
  );
  await f.start();
  try {
    await f.emit("增加顏色選項");
    await f.emit("剛才新增商品時儲存失敗", "om_trouble");
    expect(f.click(0, 0).toast.type).toBe("warning");
    expect(JSON.stringify(f.sent[1])).toContain("Troubleshooting");
    expect(JSON.stringify(f.sent[1])).not.toContain("confirm brief");
    await f.emit("確認，只建 Issue", "om_early");
    expect(f.created()).toBe(0);
    expect(f.click(1, 0).toast.type).toBe("success");
    await f.restart();
    expect(JSON.stringify(f.sent.at(-1))).toContain("Confirm brief");
    expect(f.created()).toBe(0);
  } finally {
    await f.stop();
  }
});

test("other operations and help use trusted entry points with no product interview", async () => {
  for (const [intent, destination] of [
    ["operation", "catalog"],
    ["help", "custom"],
    ["operation", "creator"],
  ] as const) {
    const f = fixture(guidedModel(() => ({ intent, text: "請開啟對應頁面。", destination })));
    await f.start();
    try {
      await f.emit("操作指引");
      const content = JSON.stringify(f.sent[0].content);
      expect(content).toContain(storeGuide[destination]);
      expect(content).not.toMatch(/confirm brief|Pending|Acceptance|Issue/);
    } finally {
      await f.stop();
    }
  }
});

test("store mode rejects unsupported actions, untrusted destinations and unclassified briefs", async () => {
  for (const value of [
    { intent: "operation", text: "test", destination: "https://example.net" },
    { intent: "product", fields: {}, brief: "fake" },
    { brief: "no classification" },
    { intent: "publish" },
  ]) {
    const model = guidedModel(() => value);
    await expect(model({ request: "我想新增商品" })).rejects.toThrow();
  }
});

test("a partial product only needs the missing currency and a filled list can be corrected", async () => {
  const f = fixture(
    guidedModel((answer) => ({
      intent: "product",
      fields: {
        name: "海邊 T 恤",
        collection: "待補",
        variants: "S、M",
        stock: "S 2、M 0",
        price: answer ? "HKD 120" : "120（幣別待補）",
      },
    })),
  );
  await f.start();
  try {
    await f.emit("海邊 T 恤，系列待補，120，S 2、M 0");
    expect(JSON.stringify(f.sent[0])).toContain("Mention me with these details: Currency.");
    expect(JSON.stringify(f.sent[0])).toContain("Example:");
    await f.emit("港幣", "om_currency");
    const content = JSON.stringify(f.sent[1]);
    expect(content).toContain("Product checklist");
    expect(content).toContain("HKD 120");
    expect(content).toContain("S 2、M 0");
    expect(content).not.toContain("Mention me with these details:");
    expect(content).not.toContain("confirm brief");
  } finally {
    await f.stop();
  }
});

const draft: Draft = {
  name: "星星 T 恤",
  collection: "summer",
  currency: "TWD",
  amount: "790",
  variants: [
    { color: "白色", size: "S", quantity: 0 },
    { color: "白色", size: "M", quantity: 20 },
  ],
};
function productModel() {
  return guidedModel(() => ({ intent: "product", fields: { name: draft.name }, draft }), true);
}
const preview = {
  draft,
  slug: "summer",
  collectionName: "夏季",
  fingerprint: "a".repeat(64),
  expiresAt: Date.now() + 900000,
};
test("only a fresh owner click submits the frozen inactive preview, not text, edits or retries", async () => {
  const submitted: unknown[] = [];
  const f = fixture(productModel(), true, {
    preview: async () => preview,
    confirm: async (...args) => {
      submitted.push(args);
      return "建立完成";
    },
  });
  await f.start();
  try {
    await f.emit("建立 T 恤");
    const card = JSON.stringify(f.sent[0]);
    expect(card).toContain("Confirm product creation");
    expect(card).toContain("Stock: 0");
    expect(card).toContain("Stock: 20");
    expect(card).not.toContain("open_url");
    expect(f.click(0, 0, "ou_other").toast.type).toBe("warning");
    await f.emit("確認建立商品", "om_text");
    expect(f.click(0, 0).toast.type).toBe("warning");
    expect(f.click(1, 1).toast.type).toBe("success");
    await f.restart();
    expect(f.click(1, 0).toast.type).toBe("warning");
    expect(submitted).toHaveLength(0);
    await f.emit("重新整理", "om_more");
    expect(f.click(3, 0).toast.type).toBe("success");
    expect(f.click(3, 0).toast.type).toBe("warning");
    await f.restart();
    expect(submitted).toEqual([[{ root, openId: owner }, preview, "om_card_3"]]);
    expect(f.created()).toBe(0);
    expect(f.sent.at(-1).content.text).toBe("建立完成");
  } finally {
    await f.stop();
  }
});
test("no write button on denied preview, expired card or malformed inventory", async () => {
  for (const mode of ["deny", "expired", "invalid"]) {
    const f = fixture(
      mode === "invalid"
        ? guidedModel(
            () => ({
              intent: "product",
              fields: {},
              draft: { ...draft, variants: [{ quantity: -1 }] },
            }),
            true,
          )
        : productModel(),
      false,
      {
        preview: async () => (mode === "deny" ? "尚未授權" : { ...preview, expiresAt: 0 }),
        confirm: async () => {
          throw new Error("no write");
        },
      },
    );
    await f.start();
    try {
      await f.emit();
      if (mode === "expired") expect(f.click(0, 0).toast.type).toBe("warning");
      else expect(JSON.stringify(f.sent[0])).not.toContain("Confirm product creation");
    } finally {
      await f.stop();
    }
  }
});
test("product adapter signs the exact OSU request and treats lost receipts as unknown", async () => {
  const tmp = mkdtempSync(join(process.cwd(), "caffeine-sign-"));
  try {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const keyFile = join(tmp, "key");
    writeFileSync(keyFile, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    const path = join(tmp, "config.json");
    writeFileSync(path, JSON.stringify({ origin: "https://example.org", keyFile }));
    const bodies: any[] = [];
    const client = productClient(path, app, group, async (url: string, init: RequestInit) => {
      const body = String(init.body);
      if (
        url !== "https://example.org/api/lark/products" ||
        !verify(
          null,
          Buffer.from("osu-lark-product-v1\n" + body),
          publicKey,
          Buffer.from(new Headers(init.headers).get("X-OSU-Lark-Signature")!, "base64url"),
        )
      )
        throw Error("wrong destination or signature");
      bodies.push(JSON.parse(body));
      if (bodies.length === 2) throw Error("missing response");
      return Response.json({ status: "success", data: { state: "preview", ...preview } });
    });
    const actor = { root, openId: owner };
    expect(await client.preview(actor, draft)).toEqual(preview);
    expect(await client.confirm(actor, preview, "om_42")).toContain("unconfirmed");
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toMatchObject({
      ...actor,
      product: draft,
      op: "confirm",
      cardId: "om_42",
      appId: app,
      chatId: group,
      fingerprint: preview.fingerprint,
    });
  } finally {
    rmSync(tmp, { force: true, recursive: true });
  }
});

test("a shirt missing only its collection stays in Lark until the requester supplies it", async () => {
  const f = fixture(
    guidedModel(
      (a) => ({
        intent: "product",
        fields: { name: "星星 T 恤", price: "TWD 790", variants: "白色 S、M", stock: "0、20" },
        ...(a ? { draft } : {}),
      }),
      true,
    ),
    false,
    {
      preview: async () => preview,
      confirm: async () => {
        throw Error("unexpected");
      },
    },
  );
  await f.start();
  try {
    await f.emit();
    const partial = JSON.stringify(f.sent[0]);
    expect(partial).toContain("Mention me with these details: Collection name or slug");
    expect(partial).not.toMatch(/open_url|Confirm product creation|optional/);
    await f.emit("summer", "om_series");
    expect(JSON.stringify(f.sent[1])).toContain("Confirm product creation");
  } finally {
    await f.stop();
  }
});

test("a click closes the card for everyone once", async () => {
  const f = fixture(({ answer }) => answer ? { questions: [design] } : { questions: [intent] });
  await f.start();
  try {
    await f.emit();
    const response = f.click(0, 1);
    expect(JSON.stringify(response.card)).toContain("✅ Selected: 新增功能");
    await f.restart();
    expect(f.patches).toHaveLength(1);
    expect(f.events.slice(0, 3)).toEqual(["reply", "patch", "reply"]);
    expect(f.patches[0].url).toEndWith("/messages/om_card_0");
    expect(JSON.stringify(f.patches[0].content)).toContain("✅ Selected: 新增功能");
    expect(JSON.stringify(f.patches[0].content)).not.toContain('"button"');
    expect(f.patches[0].content.config.update_multi).toBe(true);
    expect(f.click(0, 0).toast.type).toBe("warning");
    await f.restart();
    expect(f.patches).toHaveLength(1);
  } finally { await f.stop(); }
});

test("rejected clicks leave the card unchanged", async () => {
  const f = fixture(() => ({ questions: [intent] }));
  await f.start();
  try {
    await f.emit();
    expect(f.click(0, 0, "ou_other").toast.type).toBe("warning");
    expect(f.click(0, 0, owner, "oc_other").toast.type).toBe("warning");
    expect(f.patches).toHaveLength(0);
    expect(f.click(0, 0).toast.type).toBe("success");
    await f.restart();
    expect(f.patches).toHaveLength(1);
  } finally { await f.stop(); }
});

test("a typed answer closes the superseded card and never patches a text fallback", async () => {
  const f = fixture(() => ({ questions: [intent] }));
  await f.start();
  try {
    await f.emit();
    await f.emit("A", "om_typed");
    expect(f.patches).toHaveLength(1);
    expect(JSON.stringify(f.patches[0].content)).toContain("Closed · See the latest reply");
    expect(JSON.stringify(f.patches[0].content)).not.toContain('"button"');
    expect(f.click(0, 0).toast.type).toBe("warning");
    expect(f.patches).toHaveLength(1);
    f.fail("reject");
    await f.emit("B", "om_fallback");
    const textId = f.sent.at(-1).id;
    expect(f.sent.at(-1).type).toBe("text");
    await f.emit("A", "om_after_fallback");
    expect(f.patches.some(p => p.url.endsWith("/" + textId))).toBe(false);
  } finally { await f.stop(); }
});

test("a malformed persisted card is latched without exposing its spec in logs", async () => {
  const marker = "SYNTH_PRIVATE_CARD_SENTINEL";
  const f = fixture(({ answer }) => answer ? { questions: [design] } : { questions: [intent] });
  await f.start();
  const error = spyOn(console, "error").mockImplementation(() => {});
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const logs = () => [...error.mock.calls, ...warn.mock.calls].map(args => args.map(String).join(" "));
  const db = f.db();
  try {
    await f.emit();
    db.prepare("UPDATE intake_cards SET spec=?").run(marker);

    await f.emit("A", "om_typed");
    expect(f.sent).toHaveLength(2);
    expect(JSON.stringify(f.sent[1].content)).toContain(design.question);
    const firstLogs = logs();
    expect(firstLogs.join("\n")).not.toContain(marker);
    expect(db.prepare("SELECT closed FROM intake_cards WHERE spec=?").get(marker)?.closed).toBe("failed");

    await f.emit("B", "om_after_malformed");
    expect(f.sent).toHaveLength(3);
    expect(f.patches.map(patch => patch.url)).toEqual([expect.stringMatching(/\/messages\/om_card_1$/)]);
    expect(logs()).toEqual(firstLogs);
  } finally {
    db.close();
    error.mockRestore();
    warn.mockRestore();
    await f.stop();
  }
});

test("missing scope fails soft and is latched", async () => {
  const f = fixture(({ answer }) => answer ? { questions: [design] } : { questions: [intent] });
  await f.start();
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    await f.emit();
    f.failPatch();
    expect(f.click(0, 1).toast.type).toBe("success");
    await f.restart();
    expect(f.sent).toHaveLength(2);
    expect(f.patches).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("Lark card could not be closed:", 99991672, "om_card_0");
    await f.restart();
    expect(f.patches).toHaveLength(1);
  } finally { warn.mockRestore(); await f.stop(); }
});
