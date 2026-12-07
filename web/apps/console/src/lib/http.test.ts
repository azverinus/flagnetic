import { describe, expect, it, vi } from "vitest";

import { ApiError, errorOf, unwrap } from "./errors";
import { ifMatch, managementFetch } from "./http";
import { revealLossless, stringifyLossless } from "./lossless-json";

function answer(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/problem+json" },
  });
}

describe("the fetch the generated client runs on", () => {
  it("reports an unauthenticated answer, wherever it happens", async () => {
    const onUnauthenticated = vi.fn();
    const send = managementFetch({
      fetch: async () => answer(401, { code: "session_expired" }),
      onUnauthenticated,
    });

    await send("http://console.test/api/v1/projects");

    expect(onUnauthenticated).toHaveBeenCalledOnce();
  });

  it.each([
    ["/auth/sign-in", "invalid_credentials"],
    ["/auth/sign-in", "second_factor_required"],
    ["/auth/sign-in", "passkey_enrolment_required"],
    ["/auth/passkey/sign-in", "invalid_credentials"],
    ["/auth/password-reset/s3cret", "second_factor_required"],
    ["/auth/invitations/s3cret", "passkey_enrolment_required"],
    ["/auth/sign-in/second-factor/options", "sign_in_expired"],
    ["/auth/sign-in/second-factor", "invalid_credentials"],
    ["/auth/sign-in/enrol", "sign_in_expired"],
  ])("does not take %s refused %s for an ended session", async (path, code) => {
    const onUnauthenticated = vi.fn();
    const send = managementFetch({ fetch: async () => answer(401, { code }), onUnauthenticated });

    await send(`http://console.test/api/v1${path}`, { method: "POST" });

    expect(onUnauthenticated).not.toHaveBeenCalled();
  });

  it("does not take a password refused for want of the passkey for an ended session", async () => {
    const onUnauthenticated = vi.fn();
    const send = managementFetch({
      fetch: async () => answer(401, { code: "second_factor_required" }),
      onUnauthenticated,
    });

    const response = await send("http://console.test/api/v1/me/reauthenticate", {
      method: "POST",
    });

    expect(onUnauthenticated).not.toHaveBeenCalled();
    // The dialog still reads why.
    expect(await response.json()).toMatchObject({ code: "second_factor_required" });
  });

  it("reports a session that ended before its member re-authenticated", async () => {
    const onUnauthenticated = vi.fn();
    const send = managementFetch({
      fetch: async () => answer(401, { code: "session_expired" }),
      onUnauthenticated,
    });

    await send("http://console.test/api/v1/me/reauthenticate", { method: "POST" });

    expect(onUnauthenticated).toHaveBeenCalledOnce();
  });

  it("sends a refused request once, adding no header of its own", async () => {
    // A request from another origin is refused outright; there is no token
    // to refresh and nothing a retry would change.
    const seen: Request[] = [];
    const send = managementFetch({
      fetch: async (input) => {
        seen.push(input as Request);
        return answer(403, { code: "cross_origin" });
      },
      onUnauthenticated: vi.fn(),
    });

    const response = await send("http://console.test/api/v1/projects", {
      method: "POST",
      body: "{}",
      headers: { "Content-Type": "application/json" },
    });

    expect(response.status).toBe(403);
    expect(seen).toHaveLength(1);
    expect([...seen[0]!.headers.keys()]).toEqual(["content-type"]);
  });

  it("hands a number a double would change to the client's parse hidden, and gives it back", async () => {
    const text = '{"value":{"account":12345678901234567890,"ratio":1.0},"version":3}';
    const send = managementFetch({
      fetch: async () => new Response(text, { headers: { "Content-Type": "application/json" } }),
      onUnauthenticated: vi.fn(),
    });

    const response = await send("http://console.test/api/v1/projects/p/flags/f");
    const parsed = revealLossless(JSON.parse(await response.text()));

    expect(stringifyLossless(parsed)).toBe(text);
  });

  it("leaves a ruleset's text as the server sent it", async () => {
    const text = '{"version":3,"ratio":1.0}';
    const send = managementFetch({
      fetch: async () => new Response(text, { headers: { "Content-Type": "application/json" } }),
      onUnauthenticated: vi.fn(),
    });

    const response = await send("http://console.test/api/v1/projects/p/environments/e/ruleset");

    expect(await response.text()).toBe(text);
  });

  it("leaves an exported project's text as the server sent it, and a refusal's", async () => {
    const text = '{"version":3,"ratio":1.0}';
    const send = (status: number) =>
      managementFetch({
        fetch: async () =>
          new Response(text, { status, headers: { "Content-Type": "application/json" } }),
        onUnauthenticated: vi.fn(),
      });

    const exported = await send(200)("http://console.test/api/v1/projects/p/export?format=json");
    const refused = await send(409)("http://console.test/api/v1/projects/p/flags/f");

    expect(await exported.text()).toBe(text);
    expect(await refused.text()).toBe(text);
  });

  it("leaves the refusal for the caller to read", async () => {
    const send = managementFetch({
      fetch: async () => answer(401, { code: "unauthenticated", detail: "sign in" }),
      onUnauthenticated: vi.fn(),
    });

    const response = await send("http://console.test/api/v1/me");

    expect(await response.json()).toMatchObject({ code: "unauthenticated", detail: "sign in" });
  });
});

describe("a refusal", () => {
  it("reads the code, the detail, the request ID and the wait the server sent", async () => {
    const error = await errorOf(
      answer(429, { code: "locked", detail: "locked", request_id: "req-9", retry_after: 42 }),
    );

    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(429);
    expect(error.code).toBe("locked");
    expect(error.detail).toBe("locked");
    expect(error.requestId).toBe("req-9");
    expect(error.retryAfter).toBe(42);
  });

  it("falls back to the status when the body is not a problem document", async () => {
    const error = await errorOf(new Response("<html>gateway</html>", { status: 502 }));

    expect(error.code).toBe("internal");
    expect(error.requestId).toBe("");
  });

  it("is thrown from a generated operation's result, and a request that never arrived is unreachable", async () => {
    await expect(
      unwrap(
        Promise.resolve({
          error: { code: "not_found", request_id: "req-2" },
          response: answer(404),
        }),
      ),
    ).rejects.toMatchObject({ status: 404, code: "not_found", requestId: "req-2" });
    await expect(
      unwrap(Promise.resolve({ error: new TypeError("offline") })),
    ).rejects.toMatchObject({ status: 0, code: "unreachable" });
    await expect(
      unwrap(
        Promise.resolve({ data: { ok: true }, response: new Response(null, { status: 200 }) }),
      ),
    ).resolves.toEqual({ ok: true });
  });
});

describe("the version a write names", () => {
  it("is sent as the strong entity tag the server answered", () => {
    expect(ifMatch(7)).toEqual({ "If-Match": '"7"' });
  });
});
