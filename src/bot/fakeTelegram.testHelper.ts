import { Telegraf } from "@solncebro/telegram-engine";
import { vi } from "vitest";

import type {
  CallApiHost,
  CallbackUpdateArgs,
  FakeApiCall,
  FakeApiOptions,
  FakeSentMessage,
  FakeTelegram,
  ScriptedFailure,
  TextUpdateArgs,
} from "./fakeTelegram.testHelper.types.js";

const BOT_USER = { id: 4242, is_bot: true, first_name: "Parser", username: "oi_parser_test_bot" };
const BOT_COMMAND_PATTERN = /^\/[a-z_]+/;

function findCallApiOwner(): CallApiHost {
  let current: object | null = Object.getPrototypeOf(new Telegraf("1:probe").telegram) as object | null;

  while (current !== null) {
    if (Object.hasOwn(current, "callApi")) {
      return current as CallApiHost;
    }

    current = Object.getPrototypeOf(current) as object | null;
  }

  throw new Error("The Telegram client has no callApi method");
}

function createAbortError(): Error {
  const error = new Error("The operation was aborted");

  error.name = "AbortError";

  return error;
}

function createTelegramError(code: number, description: string): Error {
  return Object.assign(new Error(`${String(code)}: ${description}`), { code, description });
}

function createChat(chatId: string): Record<string, unknown> {
  return { id: Number(chatId), type: Number(chatId) < 0 ? "supergroup" : "private", first_name: "Owner" };
}

function createTextUpdate(args: TextUpdateArgs, updateId: number): Record<string, unknown> {
  const commandText = BOT_COMMAND_PATTERN.exec(args.text)?.[0];

  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 1_700_000_000,
      chat: createChat(args.chatId),
      from: { id: Number(args.chatId), is_bot: false, first_name: "Owner" },
      text: args.text,
      ...(commandText === undefined
        ? {}
        : { entities: [{ type: "bot_command", offset: 0, length: commandText.length }] }),
    },
  };
}

function createCallbackUpdate(args: CallbackUpdateArgs, updateId: number): Record<string, unknown> {
  return {
    update_id: updateId,
    callback_query: {
      id: `callback-${String(updateId)}`,
      chat_instance: "instance",
      from: { id: Number(args.chatId), is_bot: false, first_name: "Owner" },
      data: args.data,
      message: {
        message_id: updateId,
        date: 1_700_000_000,
        chat: createChat(args.chatId),
        from: BOT_USER,
        text: "Choose a report:",
      },
    },
  };
}

function installFakeTelegram(): FakeTelegram {
  const owner = findCallApiOwner();
  const callList: FakeApiCall[] = [];
  const updateQueue: Record<string, unknown>[] = [];
  const failureByMethod = new Map<string, ScriptedFailure>();
  const holdByMethod = new Map<string, Promise<void>>();
  let wakeList: (() => void)[] = [];

  function wakeAll(): void {
    const toWake = wakeList;

    wakeList = [];

    for (const wake of toWake) {
      wake();
    }
  }

  function throwScriptedFailure(method: string): void {
    const failure = failureByMethod.get(method);

    if (failure === undefined) {
      return;
    }

    if (!failure.isEvery) {
      failureByMethod.delete(method);
    }

    throw failure.error;
  }

  async function waitForUpdateList(signal: AbortSignal | undefined): Promise<Record<string, unknown>[]> {
    while (updateQueue.length === 0) {
      if (signal?.aborted === true) {
        throw createAbortError();
      }

      await new Promise<void>((resolve) => {
        wakeList.push(resolve);
        signal?.addEventListener(
          "abort",
          () => {
            resolve();
          },
          { once: true },
        );
      });
      throwScriptedFailure("getUpdates");
    }

    return updateQueue.splice(0, updateQueue.length);
  }

  async function answerAfterHold(call: FakeApiCall, options: FakeApiOptions | undefined): Promise<unknown> {
    const hold = holdByMethod.get(call.method);

    if (hold !== undefined) {
      holdByMethod.delete(call.method);
      await hold;
    }

    return answer(call, options);
  }

  function answer(call: FakeApiCall, options: FakeApiOptions | undefined): Promise<unknown> {
    throwScriptedFailure(call.method);

    switch (call.method) {
      case "getMe":
        return Promise.resolve(BOT_USER);
      case "getUpdates":
        return call.payload.timeout === undefined ? Promise.resolve([]) : waitForUpdateList(options?.signal);
      case "sendMessage":
        return Promise.resolve({
          message_id: callList.length,
          date: 1_700_000_000,
          chat: { id: call.payload.chat_id },
        });
      default:
        return Promise.resolve(true);
    }
  }

  const callApi = vi.spyOn(owner, "callApi").mockImplementation((method, payload, options) => {
    const call: FakeApiCall = { method, payload };

    callList.push(call);

    return answerAfterHold(call, options);
  });

  function getSentMessageList(): FakeSentMessage[] {
    return callList
      .filter((call) => call.method === "sendMessage")
      .map((call) => ({
        chatId: String(call.payload.chat_id),
        text: String(call.payload.text),
        replyMarkup: call.payload.reply_markup,
      }));
  }

  function countCalls(method: string): number {
    return callList.filter((call) => call.method === method).length;
  }

  function countPollEndCalls(): number {
    return callList.filter((call) => call.method === "getUpdates" && call.payload.timeout === undefined).length;
  }

  function enqueueUpdate(update: Record<string, unknown>): void {
    updateQueue.push(update);
    wakeAll();
  }

  function failNext(method: string, error: Error): void {
    failureByMethod.set(method, { error, isEvery: false });
    wakeAll();
  }

  function failEvery(method: string, error: Error): void {
    failureByMethod.set(method, { error, isEvery: true });
    wakeAll();
  }

  function holdNext(method: string): () => void {
    let release: () => void = () => undefined;

    holdByMethod.set(
      method,
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );

    return release;
  }

  function restore(): void {
    callApi.mockRestore();
  }

  return {
    callList,
    callApi,
    getSentMessageList,
    countCalls,
    countPollEndCalls,
    enqueueUpdate,
    failNext,
    failEvery,
    holdNext,
    restore,
  };
}

export { createCallbackUpdate, createTelegramError, createTextUpdate, installFakeTelegram };
