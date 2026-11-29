import type { Agent } from "node:http";

interface TransportResponse {
  statusCode: number;
  headerByName: Record<string, string>;
  bodyText: string;
}

interface TransportResult {
  response: TransportResponse | null;
  failureText: string | null;
  sentAt: number;
  receivedAt: number;
}

interface HttpsTransport {
  get(path: string): Promise<TransportResult>;
  destroy(): void;
}

interface TransportEndpoint {
  protocol: "http" | "https";
  host: string;
  port: number;
}

interface CreateHttpsTransportArgs {
  sourceAddress: string;
  requestTimeoutMs: number;
  endpoint?: TransportEndpoint;
}

interface SendRequestArgs {
  agent: Agent;
  endpoint: TransportEndpoint;
  sourceAddress: string;
  requestTimeoutMs: number;
  path: string;
}

export type {
  CreateHttpsTransportArgs,
  HttpsTransport,
  SendRequestArgs,
  TransportEndpoint,
  TransportResponse,
  TransportResult,
};
