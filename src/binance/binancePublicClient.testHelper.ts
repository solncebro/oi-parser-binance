import { readFileSync } from "node:fs";
import path from "node:path";

import type {
  CreateResponseResultArgs,
  ExchangeInfoFixtureBody,
  FakeTransport,
  FixtureFile,
} from "./binancePublicClient.testHelper.types.js";
import type { TransportResult } from "./httpsTransport.types.js";

const FIXTURE_DIRECTORY = path.join(import.meta.dirname, "fixtures");
const TEST_SENT_AT = 1_795_852_240_000;
const TEST_RECEIVED_AT = 1_795_852_240_120;

function loadFixture(fileName: string): FixtureFile {
  return JSON.parse(readFileSync(path.join(FIXTURE_DIRECTORY, fileName), "utf8")) as FixtureFile;
}

function createResponseResult(args: CreateResponseResultArgs): TransportResult {
  return {
    response: {
      statusCode: args.statusCode,
      headerByName: args.headerByName ?? {},
      bodyText: args.bodyText,
    },
    failureText: null,
    sentAt: TEST_SENT_AT,
    receivedAt: args.receivedAt ?? TEST_RECEIVED_AT,
  };
}

function createFailureResult(failureText: string): TransportResult {
  return { response: null, failureText, sentAt: TEST_SENT_AT, receivedAt: TEST_RECEIVED_AT };
}

function createFixtureResult(fileName: string): TransportResult {
  const fixture = loadFixture(fileName);

  return createResponseResult({
    statusCode: fixture.statusCode,
    headerByName: fixture.headers,
    bodyText: fixture.body,
  });
}

function loadExchangeInfoFixtureBody(): ExchangeInfoFixtureBody {
  return JSON.parse(loadFixture("exchangeInfoTrimmed.json").body) as ExchangeInfoFixtureBody;
}

function createFakeTransport(result: TransportResult): FakeTransport {
  const fakeTransport: FakeTransport = {
    pathList: [],
    destroyCallCount: 0,
    get(requestPath: string): Promise<TransportResult> {
      fakeTransport.pathList.push(requestPath);

      return Promise.resolve(result);
    },
    destroy(): void {
      fakeTransport.destroyCallCount += 1;
    },
  };

  return fakeTransport;
}

export {
  TEST_RECEIVED_AT,
  TEST_SENT_AT,
  createFailureResult,
  createFakeTransport,
  createFixtureResult,
  createResponseResult,
  loadExchangeInfoFixtureBody,
};
