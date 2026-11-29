import http from "node:http";
import type { Agent, ClientRequest, IncomingHttpHeaders, IncomingMessage, RequestOptions } from "node:http";
import https from "node:https";

import type {
  CreateHttpsTransportArgs,
  HttpsTransport,
  SendRequestArgs,
  TransportEndpoint,
  TransportResponse,
  TransportResult,
} from "./httpsTransport.types.js";

const DEFAULT_ENDPOINT: TransportEndpoint = { protocol: "https", host: "fapi.binance.com", port: 443 };
const MAX_SOCKET_COUNT = 128;
const IP_FAMILY_V4 = 4;
const TIMEOUT_TEXT = "timeout";
const INCOMPLETE_RESPONSE_TEXT = "response closed before the end of the body";

function toHeaderByName(headers: IncomingHttpHeaders): Record<string, string> {
  const headerByName: Record<string, string> = {};

  for (const [headerName, headerValue] of Object.entries(headers)) {
    if (typeof headerValue === "string") {
      headerByName[headerName] = headerValue;
    } else if (Array.isArray(headerValue) && headerValue[0] !== undefined) {
      headerByName[headerName] = headerValue[0];
    }
  }

  return headerByName;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function createAgent(endpoint: TransportEndpoint): Agent {
  const agentOptions = { keepAlive: true, maxSockets: MAX_SOCKET_COUNT };

  return endpoint.protocol === "http" ? new http.Agent(agentOptions) : new https.Agent(agentOptions);
}

function createNodeRequest(
  endpoint: TransportEndpoint,
  options: RequestOptions,
  onResponse: (response: IncomingMessage) => void,
): ClientRequest {
  return endpoint.protocol === "http" ? http.request(options, onResponse) : https.request(options, onResponse);
}

function sendRequest(args: SendRequestArgs): Promise<TransportResult> {
  return new Promise((resolve) => {
    const sentAt = Date.now();
    let isSettled = false;
    let request: ClientRequest | null = null;

    const settle = (response: TransportResponse | null, failureText: string | null): void => {
      if (isSettled) {
        return;
      }

      isSettled = true;
      clearTimeout(timeoutHandle);
      resolve({ response, failureText, sentAt, receivedAt: Date.now() });
    };

    const fail = (failureText: string): void => {
      settle(null, failureText);
    };

    const timeoutHandle = setTimeout(() => {
      fail(TIMEOUT_TEXT);
      request?.destroy();
    }, args.requestTimeoutMs);

    try {
      request = createNodeRequest(
        args.endpoint,
        {
          host: args.endpoint.host,
          port: args.endpoint.port,
          path: args.path,
          method: "GET",
          agent: args.agent,
          localAddress: args.sourceAddress,
          family: IP_FAMILY_V4,
        },
        (response) => {
          const chunkList: Buffer[] = [];

          response.on("data", (chunk: Buffer) => chunkList.push(chunk));
          response.on("end", () => {
            settle(
              {
                statusCode: response.statusCode ?? 0,
                headerByName: toHeaderByName(response.headers),
                bodyText: Buffer.concat(chunkList).toString("utf8"),
              },
              null,
            );
          });
          response.on("error", (error) => {
            fail(error.message);
          });
          response.on("close", () => {
            if (!response.complete) {
              fail(INCOMPLETE_RESPONSE_TEXT);
            }
          });
        },
      );
      request.on("error", (error) => {
        fail(error.message);
      });
      request.end();
    } catch (error) {
      fail(describeError(error));
    }
  });
}

function createHttpsTransport(args: CreateHttpsTransportArgs): HttpsTransport {
  const endpoint = args.endpoint ?? DEFAULT_ENDPOINT;
  const agent = createAgent(endpoint);

  return {
    get(path: string): Promise<TransportResult> {
      return sendRequest({
        agent,
        endpoint,
        sourceAddress: args.sourceAddress,
        requestTimeoutMs: args.requestTimeoutMs,
        path,
      });
    },
    destroy(): void {
      agent.destroy();
    },
  };
}

export { createHttpsTransport, MAX_SOCKET_COUNT };
