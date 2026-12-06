import { createHmac, timingSafeEqual } from "node:crypto";

// 邮件追踪工具：在发送前对 HTML 注入打开追踪像素、并把链接改写为点击追踪跳转。
// 追踪以 SendRecord.id 作为身份令牌（cuid 不可猜测），端点据此反查 userId / 联系人。

function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, "");
}

// 追踪基址只接受没有凭据的 http(s) URL。生产环境未配置时不注入追踪，
// 避免邮件中的追踪请求误发往某个共享线上站点。
export function getTrackingBaseUrl(): string {
  const configured = process.env.APP_URL?.trim();
  if (configured) {
    try {
      const url = new URL(configured);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) return "";
      return trimTrailingSlashes(url.toString());
    } catch {
      return "";
    }
  }
  return process.env.NODE_ENV === "production" ? "" : "http://localhost:5051";
}

function getTrackingSigningKey(): string | null {
  const key = process.env.TRACKING_SIGNING_KEY || process.env.JWT_SECRET;
  return key && key.length >= 32 ? key : null;
}

function signaturePayload(sendRecordId: string, targetUrl: string): string {
  return `${sendRecordId}\n${targetUrl}`;
}

/** Create the hex HMAC used by click links. Returns null when signing is not configured. */
export function createTrackingSignature(
  sendRecordId: string,
  targetUrl: string
): string | null {
  const key = getTrackingSigningKey();
  if (!key) return null;
  return createHmac("sha256", key)
    .update(signaturePayload(sendRecordId, targetUrl), "utf8")
    .digest("hex");
}

/**
 * Verify a click signature with a fixed-size comparison.
 * The route performs input/protocol validation before calling this helper.
 */
export function isValidTrackingSignature(
  sendRecordId: string,
  targetUrl: string,
  providedSignature: string
): boolean {
  const expected = createTrackingSignature(sendRecordId, targetUrl);
  if (!expected || !/^[0-9a-f]{64}$/i.test(providedSignature)) return false;
  const expectedBytes = Buffer.from(expected, "hex");
  const providedBytes = Buffer.from(providedSignature, "hex");
  return (
    expectedBytes.length === providedBytes.length &&
    timingSafeEqual(expectedBytes, providedBytes)
  );
}

// 1x1 透明 GIF（用于打开追踪像素）
export const TRANSPARENT_GIF_BUFFER = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64"
);

// 打开追踪像素 <img>
export function openPixelHtml(sendRecordId: string, baseUrl: string): string {
  if (!baseUrl) return "";
  const src = `${baseUrl}/api/track/open?t=${encodeURIComponent(sendRecordId)}`;
  return `<img src="${src}" width="1" height="1" alt="" border="0" style="display:none;width:1px;height:1px;" />`;
}

// 把 HTML 中的 http(s) 链接改写为点击追踪跳转。
// 跳过 mailto:/tel:/# 锚点等（这些不是可追踪的外链）。
export function rewriteLinksForTracking(
  html: string,
  sendRecordId: string,
  baseUrl: string
): string {
  if (!baseUrl) return html;
  const linkRe = /(href\s*=\s*)(["'])(https?:\/\/[^"']+)\2/gi;
  return html.replace(linkRe, (_m, pre: string, q: string, url: string) => {
    const signature = createTrackingSignature(sendRecordId, url);
    if (!signature) return _m;
    const clickUrl = `${baseUrl}/api/track/click?t=${encodeURIComponent(
      sendRecordId
    )}&s=${signature}&u=${encodeURIComponent(url)}`;
    return `${pre}${q}${clickUrl}${q}`;
  });
}

// 汇总：返回注入了打开像素 + 改写链接后的 HTML。
export function injectTracking(
  html: string,
  sendRecordId: string,
  baseUrl: string,
  opts: { trackOpens?: boolean; trackClicks?: boolean } = {}
): string {
  // 没有可信追踪基址时保留原文，不能因追踪配置缺失阻断发信。
  if (!baseUrl) return html;
  const trackOpens = opts.trackOpens !== false; // 默认开启
  const trackClicks = opts.trackClicks !== false; // 默认开启

  let result = html;
  if (trackClicks) {
    result = rewriteLinksForTracking(result, sendRecordId, baseUrl);
  }
  if (trackOpens) {
    result += openPixelHtml(sendRecordId, baseUrl);
  }
  return result;
}
