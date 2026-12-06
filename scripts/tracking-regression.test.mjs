import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";

process.env.NODE_ENV = "test";
process.env.TRACKING_SIGNING_KEY = "synthetic-tracking-signing-key-32-characters";
delete process.env.APP_URL;

const records = new Map();
let updateError = null;
globalThis.__securityDb = {
  sendRecord: {
    async findUnique({ where }) {
      return records.get(where.id) ?? null;
    },
    async update({ where, data }) {
      if (updateError) throw updateError;
      const record = records.get(where.id);
      record.clickCount += data.clickCount.increment;
      record.clickedAt = data.clickedAt;
      record.lastClickUrl = data.lastClickUrl;
      return record;
    },
  },
};

const { GET } = await import("../src/app/api/track/click/route.ts");
const {
  createTrackingSignature,
  getTrackingBaseUrl,
  injectTracking,
  rewriteLinksForTracking,
} = await import("../src/lib/tracking.ts");

const recordId = "send-record-regression";
const target = "https://example.com/path?campaign=tracking";
const requestFor = (params) =>
  new Request(`http://localhost/api/track/click?${new URLSearchParams(params)}`);

beforeEach(() => {
  records.clear();
  records.set(recordId, {
    id: recordId,
    clickCount: 0,
    clickedAt: null,
    lastClickUrl: null,
  });
  updateError = null;
  process.env.NODE_ENV = "test";
  process.env.TRACKING_SIGNING_KEY = "synthetic-tracking-signing-key-32-characters";
  delete process.env.APP_URL;
});

test("valid signed link redirects and records the original target", async () => {
  const signature = createTrackingSignature(recordId, target);
  const response = await GET(requestFor({ t: recordId, s: signature, u: target }));
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), target);
  assert.equal(records.get(recordId).clickCount, 1);
  assert.equal(records.get(recordId).lastClickUrl, target);
});

test("missing, tampered, and unknown links never redirect", async () => {
  const signature = createTrackingSignature(recordId, target);
  for (const params of [
    { t: recordId, u: target },
    { t: recordId, s: signature, u: `${target}&tampered=1` },
    { t: `${recordId}-tampered`, s: signature, u: target },
  ]) {
    const response = await GET(requestFor(params));
    assert.notEqual(response.status, 302);
    assert.ok(response.status === 400 || response.status === 404);
  }
  const unknownId = "missing-record";
  const unknownSignature = createTrackingSignature(unknownId, target);
  const unknownResponse = await GET(
    requestFor({ t: unknownId, s: unknownSignature, u: target })
  );
  assert.equal(unknownResponse.status, 404);
});

test("non-http targets are rejected even with a valid-looking signature", async () => {
  const javascriptTarget = "javascript:alert(1)";
  const response = await GET(
    requestFor({
      t: recordId,
      s: createTrackingSignature(recordId, javascriptTarget),
      u: javascriptTarget,
    })
  );
  assert.equal(response.status, 400);
  assert.equal(records.get(recordId).clickCount, 0);
});

test("database write failures do not return a successful redirect", async () => {
  updateError = new Error("synthetic database failure");
  const response = await GET(
    requestFor({
      t: recordId,
      s: createTrackingSignature(recordId, target),
      u: target,
    })
  );
  assert.equal(response.status, 500);
});

test("tracking links bind signatures to send record and target URL", () => {
  const html = `<a href="${target}">link</a>`;
  const rewritten = rewriteLinksForTracking(html, recordId, "http://localhost:5051");
  const url = new URL(rewritten.match(/href="([^"]+)"/)[1]);
  assert.equal(url.searchParams.get("t"), recordId);
  assert.equal(url.searchParams.get("u"), target);
  assert.equal(url.searchParams.get("s"), createTrackingSignature(recordId, target));
});

test("production without APP_URL leaves the email body untouched", () => {
  process.env.NODE_ENV = "production";
  delete process.env.APP_URL;
  const html = `<a href="${target}">link</a>`;
  assert.equal(getTrackingBaseUrl(), "");
  assert.equal(injectTracking(html, recordId, getTrackingBaseUrl()), html);
});

test("APP_URL accepts http(s) origins without credentials and trims slashes", () => {
  process.env.NODE_ENV = "production";
  process.env.APP_URL = "https://mailer.example.test///";
  assert.equal(getTrackingBaseUrl(), "https://mailer.example.test");
  process.env.APP_URL = "https://user:password@mailer.example.test";
  assert.equal(getTrackingBaseUrl(), "");
  process.env.APP_URL = "file:///tmp/mailer";
  assert.equal(getTrackingBaseUrl(), "");
  for (const suffix of ["?token=unexpected", "#fragment"]) {
    process.env.APP_URL = `https://mailer.example.test/${suffix}`;
    assert.equal(getTrackingBaseUrl(), "");
  }
});

test("short signing keys do not create tracked redirect links", () => {
  process.env.TRACKING_SIGNING_KEY = "short";
  assert.equal(createTrackingSignature(recordId, target), null);
  const html = `<a href="${target}">link</a>`;
  assert.equal(rewriteLinksForTracking(html, recordId, "https://mailer.example.test"), html);
});
