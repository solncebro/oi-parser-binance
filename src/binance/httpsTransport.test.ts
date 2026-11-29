import type { ServerResponse } from "node:http";

import { afterEach, describe, expect, it, vi } from "vitest";

import { LOOPBACK_ADDRESS, reserveClosedPort, startTestServer } from "./httpsTransport.testHelper.js";
import type { TestServer } from "./httpsTransport.testHelper.types.js";
import { createHttpsTransport, MAX_SOCKET_COUNT } from "./httpsTransport.js";
import type { HttpsTransport } from "./httpsTransport.types.js";

const SHORT_TIMEOUT_MS = 300;
const TIMEOUT_TOLERANCE_MS = 20;
const TIMEOUT_UPPER_BOUND_MS = 1500;
const MISSING_ADDRESS = "192.0.2.1";

const openServerList: TestServer[] = [];
const openTransportList: HttpsTransport[] = [];

async function startServer(requestListener: Parameters<typeof startTestServer>[0]): Promise<TestServer> {
  const server = await startTestServer(requestListener);

  openServerList.push(server);

  return server;
}

function createTransport(port: number, requestTimeoutMs: number, sourceAddress = LOOPBACK_ADDRESS): HttpsTransport {
  const transport = createHttpsTransport({
    sourceAddress,
    requestTimeoutMs,
    endpoint: { protocol: "http", host: LOOPBACK_ADDRESS, port },
  });

  openTransportList.push(transport);

  return transport;
}

function writeSlowBody(response: ServerResponse): void {
  response.writeHead(200, { "content-type": "text/plain" });

  const intervalHandle = setInterval(() => {
    response.write("x");
  }, 50);

  response.on("close", () => {
    clearInterval(intervalHandle);
  });
}

afterEach(async () => {
  for (const transport of openTransportList.splice(0)) {
    transport.destroy();
  }

  for (const server of openServerList.splice(0)) {
    await server.close();
  }
});

describe("createHttpsTransport", () => {
  it("returns the status, the headers and the body of a normal answer", async () => {
    const server = await startServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json", "x-mbx-used-weight-1m": "7" });
      response.end('{"serverTime":1}');
    });
    const transport = createTransport(server.port, SHORT_TIMEOUT_MS);

    const result = await transport.get("/fapi/v1/time");

    expect(result.failureText).toBeNull();
    expect(result.response?.statusCode).toBe(200);
    expect(result.response?.headerByName["content-type"]).toBe("application/json");
    expect(result.response?.headerByName["x-mbx-used-weight-1m"]).toBe("7");
    expect(result.response?.bodyText).toBe('{"serverTime":1}');
    expect(result.sentAt).toBeLessThanOrEqual(result.receivedAt);
  });

  it("sends the requested path", async () => {
    const requestedUrlList: string[] = [];
    const server = await startServer((request, response) => {
      requestedUrlList.push(request.url ?? "");
      response.end("{}");
    });
    const transport = createTransport(server.port, SHORT_TIMEOUT_MS);

    await transport.get("/fapi/v1/openInterest?symbol=BTCUSDT");

    expect(requestedUrlList).toEqual(["/fapi/v1/openInterest?symbol=BTCUSDT"]);
  });

  it("fails with a timeout when the server does not answer, not earlier than the deadline", async () => {
    const server = await startServer(() => undefined);
    const transport = createTransport(server.port, SHORT_TIMEOUT_MS);

    const result = await transport.get("/slow");

    expect(result.response).toBeNull();
    expect(result.failureText).toBe("timeout");
    expect(result.receivedAt - result.sentAt).toBeGreaterThanOrEqual(SHORT_TIMEOUT_MS - TIMEOUT_TOLERANCE_MS);
    expect(result.receivedAt - result.sentAt).toBeLessThan(TIMEOUT_UPPER_BOUND_MS);
  });

  it("fails with a timeout when the server stops in the middle of the body", async () => {
    const server = await startServer((_request, response) => {
      response.writeHead(200, { "content-length": "10" });
      response.write("hello");
    });
    const transport = createTransport(server.port, SHORT_TIMEOUT_MS);

    const result = await transport.get("/half");

    expect(result.response).toBeNull();
    expect(result.failureText).toBe("timeout");
    expect(result.receivedAt - result.sentAt).toBeGreaterThanOrEqual(SHORT_TIMEOUT_MS - TIMEOUT_TOLERANCE_MS);
    expect(result.receivedAt - result.sentAt).toBeLessThan(TIMEOUT_UPPER_BOUND_MS);
  });

  it("fails with a timeout when the body trickles longer than the deadline", async () => {
    const server = await startServer((_request, response) => {
      writeSlowBody(response);
    });
    const transport = createTransport(server.port, SHORT_TIMEOUT_MS);

    const result = await transport.get("/trickle");

    expect(result.response).toBeNull();
    expect(result.failureText).toBe("timeout");
    expect(result.receivedAt - result.sentAt).toBeGreaterThanOrEqual(SHORT_TIMEOUT_MS - TIMEOUT_TOLERANCE_MS);
    expect(result.receivedAt - result.sentAt).toBeLessThan(TIMEOUT_UPPER_BOUND_MS);
  });

  it("fails with a text when the connection is cut before the answer", async () => {
    const server = await startServer((request) => {
      request.socket.destroy();
    });
    const transport = createTransport(server.port, SHORT_TIMEOUT_MS * 10);

    const result = await transport.get("/cut");

    expect(result.response).toBeNull();
    expect(result.failureText).toEqual(expect.any(String));
    expect(result.failureText).not.toBe("timeout");
    expect(result.receivedAt - result.sentAt).toBeLessThan(SHORT_TIMEOUT_MS * 10);
  });

  it("fails with a text when the connection is cut in the middle of the body", async () => {
    const server = await startServer((request, response) => {
      response.writeHead(200, { "content-length": "10" });
      response.write("hello");
      setTimeout(() => {
        request.socket.destroy();
      }, 30);
    });
    const transport = createTransport(server.port, SHORT_TIMEOUT_MS * 10);

    const result = await transport.get("/cut-body");

    expect(result.response).toBeNull();
    expect(result.failureText).toEqual(expect.any(String));
    expect(result.failureText).not.toBe("timeout");
    expect(result.receivedAt - result.sentAt).toBeLessThan(SHORT_TIMEOUT_MS * 10);
  });

  it("fails with a text when the port is closed", async () => {
    const port = await reserveClosedPort();
    const transport = createTransport(port, SHORT_TIMEOUT_MS);

    const result = await transport.get("/closed");

    expect(result.response).toBeNull();
    expect(result.failureText).toContain("ECONNREFUSED");
  });

  it("fails without rejecting when the source address is not on the machine", async () => {
    const server = await startServer((_request, response) => {
      response.end("{}");
    });
    const transport = createTransport(server.port, SHORT_TIMEOUT_MS, MISSING_ADDRESS);

    const result = await transport.get("/missing-address");

    expect(result.response).toBeNull();
    expect(result.failureText).toContain("EADDRNOTAVAIL");
    expect(server.getConnectionCount()).toBe(0);
  });

  it("fails without rejecting when the source address is not an address", async () => {
    const server = await startServer((_request, response) => {
      response.end("{}");
    });
    const transport = createTransport(server.port, SHORT_TIMEOUT_MS, "not-an-ip");

    const result = await transport.get("/bad-address");

    expect(result.response).toBeNull();
    expect(result.failureText).toEqual(expect.any(String));
    expect(server.getConnectionCount()).toBe(0);
  });

  it("fails without rejecting when the path has non-ASCII characters", async () => {
    const server = await startServer((_request, response) => {
      response.end("{}");
    });
    const transport = createTransport(server.port, SHORT_TIMEOUT_MS);

    const result = await transport.get("/fapi/v1/openInterest?symbol=币安人生USDT");

    expect(result.response).toBeNull();
    expect(result.failureText).toEqual(expect.any(String));
    expect(result.sentAt).toBeLessThanOrEqual(result.receivedAt);
    expect(server.getConnectionCount()).toBe(0);
  });

  it("holds no connection after destroy", async () => {
    const server = await startServer((_request, response) => {
      response.end("{}");
    });
    const transport = createTransport(server.port, SHORT_TIMEOUT_MS);

    await transport.get("/first");

    expect(server.getOpenConnectionCount()).toBe(1);

    transport.destroy();

    await vi.waitFor(() => {
      expect(server.getOpenConnectionCount()).toBe(0);
    });
  });

  it("serves five requests in a row over one connection", async () => {
    const server = await startServer((_request, response) => {
      response.end("{}");
    });
    const transport = createTransport(server.port, SHORT_TIMEOUT_MS);

    for (let i = 0; i < 5; i += 1) {
      const result = await transport.get(`/request-${String(i)}`);

      expect(result.response?.statusCode).toBe(200);
    }

    expect(server.getConnectionCount()).toBe(1);
  });

  it("opens at most MAX_SOCKET_COUNT connections at the same time by default", async () => {
    const server = await startServer(() => undefined);
    const transport = createTransport(server.port, 1500);
    const requestCount = MAX_SOCKET_COUNT + 2;
    const resultPromiseList = Array.from({ length: requestCount }, (_unused, index) =>
      transport.get(`/held-${String(index)}`),
    );

    await vi.waitFor(() => {
      expect(server.getConnectionCount()).toBe(MAX_SOCKET_COUNT);
    });
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(MAX_SOCKET_COUNT).toBe(128);
    expect(server.getConnectionCount()).toBe(128);

    transport.destroy();
    await Promise.all(resultPromiseList);
  });
});
