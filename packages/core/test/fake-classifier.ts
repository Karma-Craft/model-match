import { onTestFinished } from "bun:test";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface ClassifierRequest {
  readonly method: string | undefined;
  readonly path: string | undefined;
  readonly headers: IncomingHttpHeaders;
  readonly body: unknown;
}

type Respond = (response: ServerResponse, request: ClassifierRequest) => void;

export const model = "vllm-sr/d3.1-nano";

/** A reply as in the spec's Wire protocol, with other fields in the answer to `route`. */
export const reply = (route: object) =>
  JSON.stringify({ model, answers: { route: { type: "choice", ...route } } });

export const send =
  (body: string, status = 200): Respond =>
  (response) => {
    response.statusCode = status;
    response.end(body);
  };

/** A Classifier on a free loopback port, stopped when the test that asked for it ends. */
export const startClassifier = async (respond: Respond = send(reply({ choice: "o1" }))) => {
  const requests: ClassifierRequest[] = [];
  const classifier = { url: "", requests, respond };
  const server = createServer((incoming, response) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      const { method, url: path, headers } = incoming;
      const request = { method, path, headers, body: JSON.parse(`${Buffer.concat(chunks)}`) };
      requests.push(request);
      classifier.respond(response, request);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.close();
    server.closeAllConnections();
  });
  classifier.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return classifier;
};
