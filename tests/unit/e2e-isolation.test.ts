import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  createPrivateOutput,
  disabledServiceKeys,
  disabledServices,
  requireLocalBackend,
  retryWriteLimit,
} from "../../scripts/local-integration-config.mjs";

const require = createRequire(import.meta.url);

describe("local integration setup writes", () => {
  const writeLimit = () => new Error('{"code":"TooManyWrites","message":"Too many writes per second."}');

  it("runs a write again only while the local backend's write limit refuses it", async () => {
    const seed = vi.fn<() => Promise<string>>()
      .mockRejectedValueOnce(writeLimit())
      .mockRejectedValueOnce(writeLimit())
      .mockResolvedValueOnce("seeded");
    await expect(retryWriteLimit(seed, [0, 0, 0])).resolves.toBe("seeded");
    expect(seed).toHaveBeenCalledTimes(3);
  });

  it("reports any other failure at once, and the write limit once its retries run out", async () => {
    const broken = vi.fn(async () => { throw new Error("Seed requires an empty database; orders is not empty"); });
    await expect(retryWriteLimit(broken, [0, 0])).rejects.toThrow("not empty");
    expect(broken).toHaveBeenCalledOnce();
    const limited = vi.fn(async () => { throw writeLimit(); });
    await expect(retryWriteLimit(limited, [0, 0])).rejects.toThrow("TooManyWrites");
    expect(limited).toHaveBeenCalledTimes(3);
  });
});

describe("local integration isolation", () => {
  it("clears multi-account and staff inbox credentials before an integration run", () => {
    for (const key of [
      "LINE_CHANNEL_SECRETS", "LINE_CHANNEL_ACCESS_TOKENS", "FACEBOOK_ACCESS_TOKENS",
      "INSTAGRAM_ACCESS_TOKENS", "WHATSAPP_ACCESS_TOKENS", "RESEND_INBOUND_WEBHOOK_SECRET",
      "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN",
    ]) expect(disabledServices[key]).toBe("");
  });

  it("redacts SDK credentials and identities even across output chunks without hiding failure evidence", () => {
    const chunks: string[] = [];
    const output = createPrivateOutput(
      (line) => chunks.push(line),
      ["private-issuer.example"],
    );
    output.write("HTTP 403 request closed sk_test_not-");
    expect(chunks).toEqual([]);
    output.write(
      "a-real-key owner+test@example.com https://private-issuer.example/sessions/sess_example/tokens/convex?__clerk_db_jwt=dvb_",
    );
    output.write(
      "example\nAuthorization: Bearer sensitive-value\n--instance-secret local-value\n",
    );
    output.write('guestToken: "guest-value" eyJheader.eyJpayload.signature\nCookie: __session=cookie-value\n{"authorization":"Bearer json-value"}\nCONVEX_SELF_HOSTED_ADMIN_KEY=admin-value');
    output.end();
    const log = chunks.join("");
    expect(log).toContain("HTTP 403 request closed");
    for (const value of [
      "sk_test_not-a-real-key",
      "owner+test@example.com",
      "private-issuer.example",
      "sess_example",
      "dvb_example",
      "sensitive-value",
      "local-value",
      "guest-value",
      "cookie-value",
      "json-value",
      "admin-value",
      "eyJheader.eyJpayload.signature",
    ])
      expect(log).not.toContain(value);
    expect(log).toContain("[redacted]");
  });
  it("overrides inherited services and prevents the Start build from restoring dotenv credentials", () => {
    const fixture = mkdtempSync(path.join(tmpdir(), "360-local-env-"));
    try {
      writeFileSync(
        path.join(fixture, ".env.local"),
        disabledServiceKeys
          .map((key) => `${key}=invented-test-value`)
          .join("\n"),
      );
      // The same dotenv merge vite.start.config.ts uses: public prefixes from files, process env wins.
      const script = `const {loadEnv}=await import(process.argv[1]);const env={...loadEnv("production",process.argv[2],["VITE_","NEXT_PUBLIC_"]),...process.env};process.stdout.write(JSON.stringify(Object.fromEntries(JSON.parse(process.argv[3]).map(k=>[k,[env[k],process.env[k]]]))))`;
      const result = execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          script,
          pathToFileURL(require.resolve("vite")).href,
          fixture,
          JSON.stringify(disabledServiceKeys),
        ],
        {
          env: {
            PATH: process.env.PATH,
            NODE_ENV: "test",
            ...disabledServices,
          },
          encoding: "utf8",
        },
      );
      expect(JSON.parse(result)).toEqual(
        Object.fromEntries(disabledServiceKeys.map((key) => [key, ["", ""]])),
      );
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("refuses remote deployments and accepts only explicit local HTTP backends", () => {
    for (const url of [
      "https://example.convex.cloud",
      "https://localhost",
      "http://127.0.0.1.evil.test",
      "http://example.com",
    ])
      expect(() => requireLocalBackend(url)).toThrow();
    expect(requireLocalBackend("http://127.0.0.1:3217")).toBe(
      "http://127.0.0.1:3217",
    );
  });
});
