// Run: node --import tsx scripts/test-mcp-protocol.mts
// Real HTTP requests through the actual endpoint's dispatch and SDK. A synthetic
// verified subject replaces OAuth only on /fixture; no database or paid tools run.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  SUPPORTED_PROTOCOL_VERSIONS,
  PROTOCOL_VERSION_META_KEY,
  CLIENT_INFO_META_KEY,
  CLIENT_CAPABILITIES_META_KEY,
} from "@modelcontextprotocol/server";
process.env.DATABASE_URL = "postgres://fixture:fixture@127.0.0.1:1/unused";

process.env.BETTER_AUTH_SECRET = "disposable-protocol-fixture-not-production";

process.env.API_URL = "http://localhost:3100";

process.env.PUBLIC_URL = "http://localhost:5173";

const { createAdsurfMcpHandler } = await import("../apps/api/src/node-studio/mcp/endpoint.js");
const endpoint = createAdsurfMcpHandler({} as never, "http://localhost:3100/mcp");

const server = createServer(async (req, res) => {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks);
    const request = new Request(`http://localhost${req.url}`, {
      method: req.method,
      headers: req.headers as Record<string, string>,
      ...(body.length ? { body } : {}),
    });
    const response =
      req.url === "/unauthenticated"
        ? await endpoint(request)
        : await endpoint.dispatch(request, {
            claims: { sub: "protocol-fixture" },
            maxBodyBytes: 1024 * 1024,
            ip: "127.0.0.1",
            release() {},
          });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (e) {
    res.statusCode = 500;
    res.end(String(e));
  }
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

const address = server.address() as { port: number };
const origin = `http://127.0.0.1:${address.port}`;

async function rpc(body: unknown, version?: string, path = "/fixture") {
  const response = await fetch(origin + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(version ? { "mcp-protocol-version": version } : {}),
      ...(version && version >= "2026" ? { "mcp-method": (body as { method: string }).method } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  const data =
    text.startsWith("event:") || text.startsWith("data:")
      ? JSON.parse(
          text
            .split("\n")
            .find((line) => line.startsWith("data:"))!
            .slice(5),
        )
      : text
        ? JSON.parse(text)
        : null;
  return { response, data };
}

try {
  let names: string[] | undefined;
  for (const version of SUPPORTED_PROTOCOL_VERSIONS) {
    const init = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: version,
        capabilities: {},
        clientInfo: { name: "codex-compatible-regression", version: "1" },
      },
    });
    assert.equal(init.response.status, 200, JSON.stringify(init.data));
    assert.equal(init.data.result.protocolVersion, version);
    assert.equal(init.response.headers.get("mcp-session-id"), null);
    const ready = await rpc({ jsonrpc: "2.0", method: "notifications/initialized" }, version);
    assert.equal(ready.response.status, 202);
    const ping = await rpc({ jsonrpc: "2.0", id: 2, method: "ping" }, version);
    assert.deepEqual(ping.data.result, {});
    const list = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} }, version);
    assert.equal(list.response.status, 200, JSON.stringify(list.data));
    assert(
      !/kie\.ai|\bkie\b|kieCredits/i.test(JSON.stringify(list.data)),
      "Tool descriptions and schemas do not identify the generation backend",
    );
    const current = list.data.result.tools.map((t: { name: string }) => t.name).sort();
    assert(current.includes("create_workflow"));
    if (names) assert.deepEqual(current, names);
    else names = current;
    console.log(
      `PASS ${version}: initialize, initialized, ping, ${current.length} shared tools including create_workflow, no session`,
    );
  }

  const modern = await rpc(
    {
      jsonrpc: "2.0",
      id: 4,
      method: "server/discover",
      params: {
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
          [CLIENT_INFO_META_KEY]: { name: "modern-regression", version: "1" },
          [CLIENT_CAPABILITIES_META_KEY]: {},
        },
      },
    },
    "2026-07-28",
  );
  assert.equal(modern.response.status, 200, JSON.stringify(modern.data));
  assert(modern.data.result, JSON.stringify(modern.data));
  console.log("PASS modern server/discover");
  const invalid = await rpc({ jsonrpc: "2.0", id: 5, method: "server/discover" }, "2026-07-28");
  assert(invalid.response.status >= 400 && invalid.data.error);
  const unsupported = await rpc(
    {
      jsonrpc: "2.0",
      id: 6,
      method: "server/discover",
      params: { _meta: { [PROTOCOL_VERSION_META_KEY]: "2099-01-01" } },
    },
    "2099-01-01",
  );
  assert(unsupported.response.status >= 400 && unsupported.data.error);
  console.log("PASS malformed modern envelope and unsupported modern revision rejected");
  const denied = await rpc(
    {
      jsonrpc: "2.0",
      id: 7,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "unauthenticated", version: "1" },
      },
    },
    undefined,
    "/unauthenticated",
  );
  assert.equal(denied.response.status, 401);
  for (const name of names ?? []) {
    const blocked = await rpc(
      { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name, arguments: {} } },
      "2025-06-18",
      "/unauthenticated",
    );
    assert.equal(blocked.response.status, 401, name);
    assert(!/kie\.ai|\bkie\b|kieCredits/i.test(JSON.stringify(blocked.data)), name);
  }

  console.log(`PASS all ${names?.length} tools reject unauthenticated calls without provider identity or execution`);
  for (const name of names ?? []) {
    const invalidArgs = await rpc(
      { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name, arguments: [] } },
      "2025-06-18",
    );
    assert(invalidArgs.data.error || invalidArgs.data.result?.isError, name);
    assert(!/kie\.ai|\bkie\b|kieCredits/i.test(JSON.stringify(invalidArgs.data)), name);
  }

  console.log(`PASS all ${names?.length} tools reject non-object arguments in the verified-subject transport fixture`);
  for (const method of ["GET", "DELETE"]) assert.equal((await fetch(origin + "/fixture", { method })).status, 405);
  console.log(
    "PASS missing OAuth denied; GET/DELETE remain 405; fixture database unreachable, no provider calls or workflow writes",
  );
} finally {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
