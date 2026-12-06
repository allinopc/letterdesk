import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { AiInputError, parseAiBaseUrl } from "./ai-config";

const blocked = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as [string, number][]) blocked.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [["2001::", 23], ["2002::", 16], ["3fff::", 20]] as [string, number][]) {
  blocked.addSubnet(address, prefix, "ipv6");
}

export function isPublicAiAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, "ipv4");
  // Only global unicast IPv6 is accepted; mapped IPv4, NAT64 and local scopes are denied.
  if (family === 6) return /^[23]/i.test(address) && !blocked.check(address, "ipv6");
  return false;
}

function isMetadataAddress(address: string): boolean {
  // Never allow link-local/unspecified/metadata endpoints, even with a private-service exception.
  const metadata = new BlockList();
  metadata.addSubnet("169.254.0.0", 16, "ipv4");
  metadata.addSubnet("0.0.0.0", 8, "ipv4");
  metadata.addAddress("100.100.100.200", "ipv4");
  metadata.addSubnet("fe80::", 10, "ipv6");
  metadata.addAddress("::", "ipv6");
  metadata.addAddress("fd00:ec2::254", "ipv6");
  const family = isIP(address);
  return family === 4 ? metadata.check(address, "ipv4") : family === 6 &&
    (metadata.check(address, "ipv6") || address.toLowerCase().startsWith("::ffff:"));
}

export async function validateAiTarget(baseUrl: string) {
  const url = parseAiBaseUrl(baseUrl);
  const canonical = url.href.replace(/\/+$/, "");
  // Operator-managed, exact full base URLs only; empty by default. No wildcards or CIDRs.
  const allowPrivate = (process.env.AI_PRIVATE_BASE_URL_ALLOWLIST || "").split(",")
    .map((entry) => entry.trim()).filter(Boolean)
    .some((entry) => {
      try { return parseAiBaseUrl(entry).href.replace(/\/+$/, "") === canonical; } catch { return false; }
    });
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: { address: string; family: number }[];
  let dnsTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] :
      await Promise.race([
        lookup(hostname, { all: true, verbatim: true }),
        new Promise<never>((_resolve, reject) => { dnsTimer = setTimeout(() => reject(new Error("DNS timeout")), 5000); }),
      ]);
  } catch { throw new AiInputError("AI Base URL 的主机无法解析"); }
  finally { if (dnsTimer) clearTimeout(dnsTimer); }
  if (!addresses.length || addresses.some(({ address }) => isMetadataAddress(address) || (!allowPrivate && !isPublicAiAddress(address)))) {
    throw new AiInputError("AI Base URL 不允许访问内网或元数据地址；本机模型需由管理员配置精确地址许可");
  }
  if (url.protocol !== "https:" && !allowPrivate) throw new AiInputError("公网 AI Base URL 必须使用 HTTPS");
  return { url, address: addresses[0].address, family: addresses[0].family };
}

export async function postAiJson(baseUrl: string, apiKey: string, payload: unknown): Promise<unknown> {
  const target = await validateAiTarget(baseUrl);
  target.url.pathname = target.url.pathname.replace(/\/+$/, "") + "/chat/completions";
  const body = JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const request = target.url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = request(target.url, {
      method: "POST",
      agent: false,
      family: target.family,
      // Pin the validated address for the actual connection; preserve Host and TLS SNI.
      lookup: (_hostname, _options, callback) => callback(null, target.address, target.family),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}`, "Content-Length": Buffer.byteLength(body) },
    }, (res) => {
      const status = res.statusCode || 502;
      if (status >= 300 && status < 400) {
        res.destroy();
        reject(new Error("AI 接口重定向已被拒绝，请直接配置最终服务地址"));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) req.destroy(new Error("AI 响应超过 2MB 限制"));
        else chunks.push(chunk);
      });
      res.on("error", () => reject(new Error("AI 响应读取失败")));
      res.on("end", () => {
        if (status < 200 || status >= 300) { reject(new Error(`AI 接口返回错误 (${status})`)); return; }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
        catch { reject(new Error("AI 接口返回了无效的 JSON")); }
      });
    });
    const timer = setTimeout(() => req.destroy(new Error("AI 调用超时（60s）")), 60000);
    req.on("close", () => clearTimeout(timer));
    // Do not expose upstream errors containing URLs, response bodies, or credential material.
    req.on("error", () => reject(new Error("AI 连接失败或超时，请检查服务地址与连接状态")));
    req.end(body);
  });
}
