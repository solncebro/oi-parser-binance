interface TestServer {
  port: number;
  getConnectionCount(): number;
  getOpenConnectionCount(): number;
  close(): Promise<void>;
}

export type { TestServer };
