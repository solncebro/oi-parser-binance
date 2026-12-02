import type { Mock } from "vitest";

interface FakeApiCall {
  method: string;
  payload: Record<string, unknown>;
}

interface FakeApiOptions {
  signal?: AbortSignal;
}

interface CallApiHost {
  callApi(method: string, payload: Record<string, unknown>, options?: FakeApiOptions): Promise<unknown>;
}

interface FakeSentMessage {
  chatId: string;
  text: string;
  replyMarkup: unknown;
  parseMode: string | undefined;
}

interface FakeEditedMessage {
  chatId: string;
  messageId: number;
  text: string;
  replyMarkup: unknown;
  parseMode: string | undefined;
}

interface FakeCallbackAnswer {
  text: string | undefined;
}

interface FixtureFile {
  body: string;
}

interface TelegramResponseBody {
  ok: boolean;
  result?: Record<string, unknown>;
  error_code?: number;
  description?: string;
}

interface ScriptedFailure {
  error: Error;
  isEvery: boolean;
}

interface FakeTelegram {
  callList: FakeApiCall[];
  callApi: Mock<CallApiHost["callApi"]>;
  getSentMessageList(): FakeSentMessage[];
  getEditedMessageList(): FakeEditedMessage[];
  getCallbackAnswerList(): FakeCallbackAnswer[];
  countCalls(method: string): number;
  countPollEndCalls(): number;
  enqueueUpdate(update: Record<string, unknown>): void;
  failNext(method: string, error: Error): void;
  failEvery(method: string, error: Error): void;
  holdNext(method: string): () => void;
  restore(): void;
}

interface TextUpdateArgs {
  chatId: string;
  text: string;
}

interface CallbackUpdateArgs {
  chatId: string;
  data: string;
}

export type {
  CallApiHost,
  CallbackUpdateArgs,
  FakeApiCall,
  FakeApiOptions,
  FakeCallbackAnswer,
  FakeEditedMessage,
  FakeSentMessage,
  FakeTelegram,
  FixtureFile,
  ScriptedFailure,
  TelegramResponseBody,
  TextUpdateArgs,
};
