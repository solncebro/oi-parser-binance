import http from "node:http";
import type { RequestListener } from "node:http";
import type { Socket } from "node:net";

import type { TestServer } from "./httpsTransport.testHelper.types.js";

const LOOPBACK_ADDRESS = "127.0.0.1";

function startTestServer(requestListener: RequestListener): Promise<TestServer> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(requestListener);
    const openSocketSet = new Set<Socket>();
    let connectionCount = 0;

    server.on("connection", (socket) => {
      connectionCount += 1;
      openSocketSet.add(socket);
      socket.on("close", () => {
        openSocketSet.delete(socket);
      });
    });
    server.once("error", reject);
    server.listen(0, LOOPBACK_ADDRESS, () => {
      const address = server.address();

      if (address === null || typeof address === "string") {
        reject(new Error("test server has no port"));

        return;
      }

      resolve({
        port: address.port,
        getConnectionCount: () => connectionCount,
        getOpenConnectionCount: () => openSocketSet.size,
        close: () =>
          new Promise((resolveClose) => {
            for (const socket of openSocketSet) {
              socket.destroy();
            }

            server.close(() => {
              resolveClose();
            });
          }),
      });
    });
  });
}

async function reserveClosedPort(): Promise<number> {
  const server = await startTestServer(() => undefined);
  const { port } = server;

  await server.close();

  return port;
}

export { LOOPBACK_ADDRESS, reserveClosedPort, startTestServer };
