// v0.24.0：像真人老師一樣在對話裡當場糾正（使用者 2026-11-22：文字批改和真人練習很不一樣、不實用）
// 順口重說／一句話提醒／請他再說一次；改對的字標粗；中文說明收起來；每位使用者可以選糾正方式（預設自動）
import "./helpers/dom";
import { test } from "node:test";
import assert from "node:assert/strict";
import { chatSystemPrompt, convBlock, fixPrompt, focusRange, parseReply, voiceTurn } from "../src/chat";
import { ChatView } from "../src/chatview";
import { CORRECTION_DEFAULT, normalizeCorrection, replayUsers } from "../src/users";
import { makeApp, NO_MEMORY } from "./helpers/app";

const FREE = { id: "free", label: "自由聊天", prompt: "Free chat." };

test("提示：不再規定糾正只能寫在文字卡片；回覆格式有 style、focus、practice、retryResult", () => {
	for (const lang of ["en", "es", "ja"] as const) {
		const s = chatSystemPrompt("kid", FREE, undefined, lang);
		assert.doesNotMatch(s, /Never put corrections/, lang);
		assert.match(s, /"style": "recast" \| "tip" \| "retry" \| "practice" \| "silent"/, lang);
		assert.match(s, /"focus": /, lang);
		assert.match(s, /"practice": /, lang);
		assert.match(s, /"retryResult": null \| "ok" \| "again" \| "skip"/, lang);
		assert.match(s, /except when pointing out a mistake or saying a corrected version back/, lang);
		assert.match(s, /do NOT put "怎麼說" itself as the phrase/, lang);
		assert.match(s, /Let's practice/, lang);
		assert.match(s, /addressing them as "you"|using "you"/, lang);
	}
	assert.match(voiceTurn("en"), /NEVER romanize them.*in-sui-ji/);
	assert.match(voiceTurn("ja"), /Japanese in normal Japanese script/);
});

test("糾正的指示：依程度由簡單的慢慢加強、不每句挑錯，並由 AI 選用練習或跟著唸", () => {
	const low = fixPrompt("auto", "kid", "en", { chatLevel: 2 });
	assert.match(low, /Do NOT correct every single mistake/);
	assert.match(low, /start gentle and simple/);
	assert.match(low, /Keep corrections warm, short, and encouraging/);
	assert.match(low, /"practice" \(say how they should say it, say "Let's practice!"/);
	assert.doesNotMatch(low, /previous reply/);
	const high = fixPrompt("auto", "adult", "en", { chatLevel: 4 });
	assert.match(high, /gradually raise the bar/);
	assert.match(fixPrompt("auto", "adult", "en", { chatLevel: 3, recentFix: true }), /already pointed out a mistake or practiced on the previous turn/);
	assert.match(fixPrompt("recast", "kid", "en"), /Only use "recast".*never ask them to say it again or practice/);
	assert.match(fixPrompt("tip", "adult", "en"), /Always point out the most important mistake out loud with "tip", "practice"/);
	// 西班牙文、日文：例子是英文，照樣用那個語言做；日文初學者提醒要簡短溫和
	assert.match(fixPrompt("auto", "adult", "es"), /do the same in Spanish/);
	assert.match(fixPrompt("auto", "adult", "ja"), /beginner in Japanese: keep "tip" very short and gentle/);
	// 上一則請他跟著唸（repeat）：告訴 AI 目標，這一則判斷有沒有改對，而且不能又要求一次
	const pending = fixPrompt("auto", "kid", "en", { retryTarget: "I like playing soccer.", retryFocus: "playing", retryKind: "repeat" });
	assert.match(pending, /asked them to repeat "I like playing soccer\." \(the part that was fixed: "playing"\)/);
	assert.match(pending, /"retryResult": "ok"/);
	assert.match(pending, /WITHOUT drilling them again/);
	assert.match(pending, /Do not use style "retry", style "practice", or field "practice"/);
	// 上一則是情境練習（Let's practice!）：告訴 AI 要看學習者有沒有用出教過的說法
	const practicing = fixPrompt("auto", "adult", "en", { retryTarget: "I'm going home.", retryKind: "use" });
	assert.match(practicing, /taught "I'm going home\." and asked them to practice using it/);
	assert.match(practicing, /used the taught expression\/pattern right/);
	assert.match(fixPrompt("auto", "kid", "en", { recentRetry: true }), /very recently, so do not use style "retry", style "practice", or field "practice"/);
});

test("解析回覆：style、focus（一定要在回覆裡）、retryResult", () => {
	const r = parseReply(
		JSON.stringify({
			correction: { original: "I like play soccer.", corrected: "I like playing soccer.", explanation: "like 後面接 -ing", zh: "我喜歡踢足球", style: "recast", focus: "Playing" },
			howto: [],
			reply: "Oh, you like playing soccer? Me too!",
			replyZh: "喔，你喜歡踢足球？我也是！",
			retryResult: "ok",
		}),
	);
	assert.deepEqual([r.correction?.style, r.correction?.focus, r.retryResult], ["recast", "Playing", "ok"]);
	assert.deepEqual(focusRange(r.reply, r.correction?.focus), [13, 20], "不分大小寫");
	const bad = parseReply(
		JSON.stringify({
			correction: { original: "a", corrected: "b c", explanation: "", zh: "", style: "loud", focus: "not there" },
			howto: [],
			reply: "Hello!",
			replyZh: "",
			retryResult: "maybe",
		}),
	);
	assert.deepEqual([bad.correction?.style, bad.correction?.focus, bad.retryResult], [undefined, undefined, undefined], "不認得的值不用；抄錯的字不標");
	const silent = parseReply(JSON.stringify({ correction: { original: "a", corrected: "b", style: "silent", focus: "Hello" }, howto: [], reply: "Hello!" }));
	assert.equal(silent.correction?.focus, undefined, "沒說出來就沒有要標的字");
	assert.equal(focusRange("abc", ""), null);
});

test("對話檔：修正標出怎麼糾正的、當場改對了也記下來", () => {
	const md = convBlock({
		role: "model",
		ts: "2026-11-22T13:00:00.000Z",
		text: JSON.stringify({
			correction: { original: "I go park.", corrected: "I went to the park.", explanation: "過去式", zh: "我去了公園", style: "retry", focus: "went" },
			howto: [],
			reply: "Yesterday I... go or went? Say it again!",
			replyZh: "",
			retryResult: "ok",
		}),
	});
	assert.match(md, /> \[!success\] 當場改對了/);
	assert.match(md, /> \[!warning\] 修正・請你再說一次/);
});

test("每位使用者的糾正方式：預設自動、存在使用者清單裡（user-set）", () => {
	assert.equal(CORRECTION_DEFAULT, "auto");
	assert.deepEqual(["tip", "recast", "auto", undefined, "loud", 3].map(normalizeCorrection), ["tip", "recast", "auto", "auto", "auto", "auto"]);
	const users = replayUsers([
		{ id: "1", ts: "2026-11-01T00:00:00Z", device: "d", type: "user-add", name: "kid", level: "kid" },
		{ id: "2", ts: "2026-11-22T00:00:00Z", device: "d", type: "user-set", name: "kid", key: "correction", value: "recast" },
	] as any);
	assert.equal(users[0].prefs.correction, "recast");
});

/** 對話畫面；AI 依序回 replies，記下每次的系統提示。 */
function chat(replies: object[], mode = "auto") {
	const { app, files } = makeApp(new Map([["logs/kid/ipad-1.jsonl", ""]]));
	const systems: string[] = [];
	const prefs: [string, string, unknown][] = [];
	let n = 0;
	const plugin: any = {
		app,
		user: "kid",
		lang: "en",
		deviceId: "ipad-1",
		settings: { users: ["kid"] },
		userNames: () => ["ray", "kid"],
		chatMemoryOf: () => 50,
		...NO_MEMORY,
		correctionOf: () => mode,
		setUserPref: async (u: string, k: string, v: unknown) => void prefs.push([u, k, v]),
		levelOf: (u: string) => (u === "kid" ? "kid" : "adult"),
		getApiKey: () => "k",
		fastBackend() {
			return {
				chat: async (_t: unknown, o: any) => (systems.push(o.system), { text: JSON.stringify(replies[n++]), usage: {}, model: "m" }),
				complete: async () => ({ text: '{"zh":[]}', usage: {}, model: "m" }),
			};
		},
		appendText: async (f: any, s: string) => void files.set(f.path, String(files.get(f.path) ?? "") + s),
		makeEntry: (type: string, extra: Record<string, unknown>) => ({ id: "e" + Math.random(), ts: new Date().toISOString(), device: "ipad-1", user: "kid", type, ...extra }),
		appendLog: async () => undefined,
		addPhrase: async () => undefined,
		debug: () => undefined,
		triggerSync: () => undefined,
	};
	app.saveLocalStorage("english-learning:chat-voice", "off");
	const view: any = new ChatView({ app } as any, plugin);
	return { view, systems, prefs };
}

const hi = { correction: null, howto: [], reply: "Hi! I'm Mia. What do you like to do?", replyZh: "嗨" };

test("對話：改對的字在 AI 說的話裡標粗，中文說明收在「為什麼？」；請他再說一次、說對了標「改對了」", async () => {
	const { view, systems } = chat([
		hi,
		{
			correction: { original: "I like play soccer.", corrected: "I like playing soccer.", explanation: "like 後面接動詞要加 -ing", zh: "我喜歡踢足球", style: "recast", focus: "playing" },
			howto: [],
			reply: "Oh, you like playing soccer? Me too!",
			replyZh: "喔，你喜歡踢足球？我也是！",
		},
		{
			correction: { original: "Yesterday I go park.", corrected: "Yesterday I went to the park.", explanation: "昨天要用過去式 went", zh: "我昨天去公園", style: "retry", focus: "went" },
			howto: [],
			reply: "Yesterday I... go or went? Say it again!",
			replyZh: "昨天我……go 還是 went？再說一次！",
		},
		{ correction: null, howto: [], reply: "Yes! You went to the park. What did you do there?", replyZh: "", retryResult: "ok" },
		{ correction: null, howto: [], reply: "Cool!", replyZh: "酷！" },
	]);
	await view.onOpen();
	await view.startNew(FREE, undefined, false);
	assert.doesNotMatch(systems[0], /previous reply asked them/);

	await view.send("I like play soccer.");
	const ai = () => [...view.contentEl.querySelectorAll(".el-bubble-ai")] as HTMLElement[];
	const bubble = ai()[1];
	assert.deepEqual([...bubble.querySelectorAll(".el-fix-word")].map((w: any) => w.textContent), ["playing"]);
	const why = bubble.nextElementSibling as HTMLDetailsElement;
	assert.equal(why.tagName, "DETAILS", "說明在 AI 的話下面，而且收起來");
	assert.equal(why.open, false);
	assert.equal(why.querySelector("summary")!.textContent, "📝 為什麼？");
	assert.match(why.textContent!, /like 後面接動詞要加 -ing/);
	assert.match(systems[1], /Fix AT MOST ONE thing out loud/i);

	await view.send("Yesterday I go park.");
	assert.match(ai()[2].textContent!, /🎤 換你再說一次/);
	assert.deepEqual([...ai()[2].querySelectorAll(".el-fix-word")].map((w: any) => w.textContent), ["went"]);

	await view.send("Yesterday I went to the park.");
	assert.match(systems[3], /asked them to repeat "Yesterday I went to the park\." \(the part that was fixed: "went"\)/, "這一則是重說：告訴 AI 要判斷");
	const mine = [...view.contentEl.querySelectorAll(".el-bubble-user")] as HTMLElement[];
	assert.equal(mine[2].querySelector(".el-retry-ok")?.textContent, "✓ 改對了");
	assert.equal(mine[1].querySelector(".el-retry-ok"), null);

	await view.send("We played tag.");
	assert.match(systems[4], /very recently, so do not use style "retry", style "practice", or field "practice"/, "剛請過就先不要又請他練");
	assert.doesNotMatch(systems[4], /Your previous reply/);
});

test("中文問怎麼說或糾正後選「情境練習」：顯示練習提示，下一輪評估有沒有用對", async () => {
	const { view, systems } = chat([
		hi,
		{
			correction: null,
			howto: [{ zh: "我要回家", en: "I'm going home." }],
			reply: "You can say, 'I'm going home.' Let's practice! How would you tell your friend you're leaving now?",
			replyZh: "你可以說 I'm going home。來練習一下！",
			practice: "I'm going home.",
		},
		{ correction: null, howto: [], reply: "Nice! Sounds totally natural.", replyZh: "很自然！", retryResult: "ok" },
	]);
	await view.onOpen();
	await view.startNew(FREE, undefined, false);
	await view.send("我要回家怎麼說");
	const ai = () => [...view.contentEl.querySelectorAll(".el-bubble-ai")] as HTMLElement[];
	assert.match(ai()[1].textContent!, /🎤 換你練習說說看/);
	await view.send("Hey, I'm going home now.");
	assert.match(systems[2], /taught "I'm going home\." and asked them to practice using it/);
	const mine = [...view.contentEl.querySelectorAll(".el-bubble-user")] as HTMLElement[];
	assert.equal(mine[1].querySelector(".el-retry-ok")?.textContent, "✓ 改對了");
});

test("糾正方式照這位使用者的設定；開始畫面可以改，改了就存", async () => {
	const { view, systems, prefs } = chat([hi], "recast");
	await view.onOpen();
	const row = view.contentEl.querySelector(".el-fix-mode") as HTMLElement;
	const sel = row.querySelector("select") as HTMLSelectElement;
	assert.deepEqual(
		[...sel.options].map((o) => o.textContent),
		["自動（預設）", "順口帶過就好", "每次都提醒"],
	);
	assert.equal(sel.value, "recast");
	assert.match(row.textContent!, /只在回話時順口用對的說法重說/);
	sel.value = "tip";
	sel.dispatchEvent(new (window as any).Event("change"));
	await new Promise((r) => setTimeout(r, 0));
	assert.deepEqual(prefs, [["kid", "correction", "tip"]]);
	assert.match(row.textContent!, /每個錯都直接指出並教你怎麼說/);
	await view.startNew(FREE, undefined, false);
	assert.match(systems[0], /Only use "recast"/, "送出時用這位使用者的設定（這個假的設定一直是 recast）");
});
