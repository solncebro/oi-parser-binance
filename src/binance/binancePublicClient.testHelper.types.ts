import type { HttpsTransport } from "./httpsTransport.types.js";

interface FixtureSource {
  capturedAt: string;
  note: string;
}

interface FixtureFile {
  source: FixtureSource;
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

interface CreateResponseResultArgs {
  statusCode: number;
  headerByName?: Record<string, string>;
  bodyText: string;
  receivedAt?: number;
}

interface CreateBannedResultArgs {
  retryAfterHeader: string | null;
  bannedUntil: number | null;
}

interface FakeTransport extends HttpsTransport {
  pathList: string[];
  destroyCallCount: number;
}

interface ExchangeInfoSymbolFixture {
  symbol: string;
  contractType: string;
  status: string;
  quoteAsset: string;
}

interface ExchangeInfoFixtureBody {
  symbols: ExchangeInfoSymbolFixture[];
}

export type { CreateBannedResultArgs, CreateResponseResultArgs, ExchangeInfoFixtureBody, FakeTransport, FixtureFile };
