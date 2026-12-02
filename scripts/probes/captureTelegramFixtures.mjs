import { mkdirSync, writeFileSync } from "node:fs";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOST = "api.telegram.org";
const REQUEST_TIMEOUT_MS = 15_000;
const KEPT_HEADER_NAME_LIST = ["content-type", "retry-after"];
const PROBE_TEXT = "[oi-parser-binance] Telegram fixture probe";
const MISSING_CHAT_ID = "-1000000000001";
const SPOILED_SECRET = "A".repeat(35);
const MASK = "***";
const FIXTURE_BOT_ID = 222;
const FIXTURE_CHAT_ID = 111;
const FIXTURE_DIRECTORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src/telegram/fixtures");
const USAGE_TEXT = [
  "Telegram fixture probe: set both variables and run again.",
  "  TELEGRAM_BOT_TOKEN        bot key (number:secret)",
  "  TELEGRAM_CHAT_ID_LIST     chat ids separated by commas, the first one is used",
  "Run: TELEGRAM_BOT_TOKEN=... TELEGRAM_CHAT_ID_LIST=... node scripts/probes/captureTelegramFixtures.mjs",
  "Four requests are made: getMe, sendMessage (real chat), sendMessage (missing chat), getMe (spoiled key).",
].join("\n");

function postJson(token, methodName, payload) {
  return new Promise((resolve, reject) => {
    const requestBody = payload === undefined ? "" : JSON.stringify(payload);
    const request = https.request(
      {
        host: HOST,
        path: `/bot${token}/${methodName}`,
        method: "POST",
        timeout: REQUEST_TIMEOUT_MS,
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(requestBody) },
      },
      (response) => {
        const chunkList = [];

        response.on("data", (chunk) => chunkList.push(chunk));
        response.on("end", () => {
          const headers = {};

          for (const headerName of KEPT_HEADER_NAME_LIST) {
            if (response.headers[headerName] !== undefined) {
              headers[headerName] = String(response.headers[headerName]);
            }
          }

          resolve({
            statusCode: response.statusCode ?? 0,
            headers,
            body: Buffer.concat(chunkList).toString("utf8"),
          });
        });
      },
    );

    request.on("timeout", () => request.destroy(new Error("timeout")));
    request.on("error", reject);
    request.end(requestBody);
  });
}

function createRedactor(secretConfig) {
  const { token, chatId } = secretConfig;
  const colonIndex = token.indexOf(":");
  const botNumber = token.slice(0, colonIndex);
  const secretPart = token.slice(colonIndex + 1);

  function redactText(text) {
    let result = text;

    for (const [needle, replacement] of [
      [token, MASK],
      [secretPart, MASK],
      [chatId, String(FIXTURE_CHAT_ID)],
      [botNumber, String(FIXTURE_BOT_ID)],
    ]) {
      if (needle !== "") {
        result = result.split(needle).join(replacement);
      }
    }

    return result;
  }

  function redactBot(botObject) {
    if (botObject === null || typeof botObject !== "object") {
      return;
    }

    for (const [fieldName, replacement] of [
      ["id", FIXTURE_BOT_ID],
      ["username", "fixture_bot"],
      ["first_name", "Fixture Bot"],
      ["active_usernames", ["fixture_bot"]],
    ]) {
      if (fieldName in botObject) {
        botObject[fieldName] = replacement;
      }
    }
  }

  function redactChat(chatObject) {
    if (chatObject === null || typeof chatObject !== "object") {
      return;
    }

    for (const [fieldName, replacement] of [
      ["id", FIXTURE_CHAT_ID],
      ["first_name", "Owner"],
      ["username", "owner"],
      ["title", "Chat"],
    ]) {
      if (fieldName in chatObject) {
        chatObject[fieldName] = replacement;
      }
    }

    delete chatObject.last_name;
  }

  function redactBody(methodName, body) {
    let parsed;

    try {
      parsed = JSON.parse(body);
    } catch {
      return redactText(body);
    }

    const resultObject = parsed?.result;

    if (resultObject !== null && typeof resultObject === "object") {
      if (methodName === "getMe") {
        redactBot(resultObject);
      }

      if (methodName === "sendMessage") {
        redactBot(resultObject.from);
        redactChat(resultObject.chat);
      }
    }

    return redactText(JSON.stringify(parsed));
  }

  return { redactText, redactBody };
}

function writeFixture(fileName, note, redacted) {
  const fixture = {
    source: { capturedAt: new Date().toISOString(), note },
    statusCode: redacted.statusCode,
    headers: redacted.headers,
    body: redacted.body,
  };

  writeFileSync(path.join(FIXTURE_DIRECTORY, fileName), `${JSON.stringify(fixture, null, 2)}\n`);
}

function printSummary(fileName, redacted) {
  let parsed;

  try {
    parsed = JSON.parse(redacted.body);
  } catch {
    parsed = {};
  }

  const summary = { file: fileName, statusCode: redacted.statusCode, ok: parsed.ok };

  if (parsed.ok !== true) {
    summary.error_code = parsed.error_code;
    summary.description = parsed.description;
  }

  console.log(JSON.stringify(summary));
}

async function main() {
  const token = process.env.TELEGRAM_BOT_TOKEN ?? "";
  const chatId = (process.env.TELEGRAM_CHAT_ID_LIST ?? "").split(",")[0].trim();

  if (token === "" || chatId === "" || !token.includes(":")) {
    console.log(USAGE_TEXT);
    process.exitCode = 1;

    return;
  }

  const colonIndex = token.indexOf(":");
  const spoiledToken = `${token.slice(0, colonIndex)}:${SPOILED_SECRET}`;
  const redactor = createRedactor({ token, chatId });

  mkdirSync(FIXTURE_DIRECTORY, { recursive: true });

  const stepList = [
    {
      fileName: "getMeOk.json",
      methodName: "getMe",
      requestToken: token,
      payload: undefined,
      note: "Captured live with the real key; bot id, username, first_name and active_usernames replaced, key masked",
    },
    {
      fileName: "sendMessageOk.json",
      methodName: "sendMessage",
      requestToken: token,
      payload: { chat_id: chatId, text: PROBE_TEXT },
      note: "Captured live into the first chat of TELEGRAM_CHAT_ID_LIST; bot and chat fields replaced, key masked",
    },
    {
      fileName: "sendMessageChatNotFound.json",
      methodName: "sendMessage",
      requestToken: token,
      payload: { chat_id: MISSING_CHAT_ID, text: PROBE_TEXT },
      note: "Captured live with a chat id that does not exist; key masked",
    },
    {
      fileName: "getMeUnauthorized.json",
      methodName: "getMe",
      requestToken: spoiledToken,
      payload: undefined,
      note: "Captured live with a spoiled key (secret part replaced by 35 letters A); key masked",
    },
  ];

  for (const step of stepList) {
    try {
      const captured = await postJson(step.requestToken, step.methodName, step.payload);
      const redacted = {
        statusCode: captured.statusCode,
        headers: Object.fromEntries(Object.entries(captured.headers).map(([name, value]) => [name, redactor.redactText(value)])),
        body: redactor.redactBody(step.methodName, captured.body),
      };

      writeFixture(step.fileName, step.note, redacted);
      printSummary(step.fileName, redacted);
    } catch (error) {
      console.log(JSON.stringify({ method: step.methodName, error: redactor.redactText(String(error?.message ?? error)) }));
      process.exitCode = 1;
    }
  }
}

await main();
