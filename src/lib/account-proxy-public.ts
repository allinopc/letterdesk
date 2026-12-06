export type SafeAccountProxy = { protocol: "http" | "socks5"; host: string; port: number; username: string; hasPassword: boolean };

/** Browser-safe metadata projection. Never return the stored JSON, password or ciphertext. */
export function readPublicAccountProxy(config?: string | null): SafeAccountProxy | null {
  if (!config) return null;
  try {
    const value = JSON.parse(config);
    if (!value || value.version !== 1 || !["http", "socks5"].includes(value.protocol) || typeof value.host !== "string" || !value.host || value.host.length > 253 || /[\s\x00-\x1f\x7f/@\\?#]/.test(value.host) || !Number.isInteger(value.port) || value.port < 1 || value.port > 65535 || typeof value.username !== "string" || typeof value.password !== "string" || (value.password && !value.password.startsWith("enc:v1:"))) throw new Error();
    return { protocol: value.protocol, host: value.host, port: value.port, username: value.username, hasPassword: Boolean(value.password) };
  } catch { throw new Error("代理配置格式异常，请重新配置或明确移除"); }
}
