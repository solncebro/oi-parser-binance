import { Telegraf } from "@solncebro/telegram-engine";
import { vi } from "vitest";

import type { InstallTelegramApiSpyArgs } from "./alertSender.library.testHelper.types.js";

const TOKEN_IN_ERROR = "123456:ABC-def_1";

function installTelegramApiSpy(args: InstallTelegramApiSpyArgs): void {
  const telegramPrototype = Object.getPrototypeOf(new Telegraf("1:probe").telegram) as Telegraf["telegram"];

  vi.spyOn(telegramPrototype, "callApi").mockImplementation((method: string, payload: object) => {
    const recordedPayload = payload as Record<string, unknown>;

    args.apiCallList.push({ method, payload: recordedPayload });

    if (args.failingChatIdList.includes(String(recordedPayload.chat_id))) {
      return Promise.reject(new Error(`request to https://api.telegram.org/bot${TOKEN_IN_ERROR}/${method} failed`));
    }

    return Promise.resolve({ message_id: 1 } as never);
  });
}

export { installTelegramApiSpy };
