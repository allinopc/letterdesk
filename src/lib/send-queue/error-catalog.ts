export interface SendDiagnosticRecord {
  deliveryChannel?: string | null;
  status?: string | null;
  smtpCode?: string | null;
  smtpResponseCode?: number | null;
  smtpPhase?: string | null;
  smtpResponse?: string | null;
  smtpMessageId?: string | null;
  errorMessage?: string | null;
}

const phases: Record<string, string> = {
  PREFLIGHT: "发送前检查", PROXY: "发信代理隧道", CONNECT: "建立连接", GREETING: "服务器问候", EHLO: "协议协商",
  TLS: "加密握手", AUTH: "身份认证", MAIL_FROM: "发件地址", RCPT_TO: "收件地址",
  DATA: "邮件内容提交", VERIFY: "连接验证", UNKNOWN: "阶段未知",
};
const reasons: Record<string, string> = {
  EPROXYAUTH: "发信代理认证失败，请核对代理用户名和密码",
  EPROXYCONNECT: "发信代理隧道未建立，请核对代理地址、端口及SMTP端口权限",
  EPROXYCONFIG: "发信代理配置无效，请重新配置；不会改为直连",
  EPROXYTIMEOUT: "发信代理连接超时，未改为直连",
  EAUTH: "SMTP 认证失败，请检查授权码和认证用户",
  EDNS: "SMTP 服务器域名解析失败", ENOTFOUND: "SMTP 服务器地址无法解析", EAI_AGAIN: "DNS 解析暂时不可用",
  ECONNREFUSED: "SMTP 服务器拒绝连接", ECONNECTION: "SMTP连接中断，请按阶段核对",
  EHOSTUNREACH: "SMTP 主机不可达", ENETUNREACH: "网络不可达",
  ETLS: "SMTP 加密连接失败，请核对端口和 TLS 设置",
  ETIMEDOUT: "SMTP 请求超时，请按记录状态核对结果",
  ECONNRESET: "SMTP 连接被重置", ESOCKET: "SMTP 套接字异常", EPIPE: "SMTP 连接已关闭",
  EENVELOPE: "SMTP 信封地址被拒绝，请检查发件或收件地址及中继权限",
  EMESSAGE: "SMTP 服务器拒绝邮件内容", ESIZE: "邮件大小超出服务器限制",
  ESTREAM: "邮件内容读取失败", EPROTOCOL: "SMTP 协议交互异常",
  RECIPIENT_INVALID: "收件邮箱格式无效，未提交邮件", CREDENTIAL_UNAVAILABLE: "凭据不可用，请重新配置授权码或检查密钥",
  PREFLIGHT_FAILED: "发送前检查失败，未提交邮件", TRANSPORT_UNEXPECTED: "发送过程异常，需按回执核对服务器",
  SMTP_ACCEPTANCE_UNCONFIRMED: "SMTP 接受证据缺失或冲突，需核对服务器，勿自动重发",
  HISTORICAL_OUTCOME_UNKNOWN: "历史发送结果未知，需人工核对", LEASE_EXPIRED: "执行中断，SMTP 结果未知，需人工核对",
};

export function hasSmtpReceipt(record: SendDiagnosticRecord): boolean {
  return Boolean(record.smtpCode || record.smtpResponseCode != null || record.smtpPhase || record.smtpResponse || record.smtpMessageId || record.deliveryChannel);
}

export function describeSendStatus(record: SendDiagnosticRecord): { label: string; variant: "default" | "destructive" | "secondary" | "outline" } {
  switch (record.status) {
    case "success": {
      const accepted = record.smtpPhase === "DATA" && record.smtpResponseCode != null && record.smtpResponseCode >= 200 && record.smtpResponseCode < 300 && Boolean(record.smtpMessageId);
      return { label: accepted ? "SMTP已接受" : "历史成功（未留完整回执）", variant: accepted ? "default" : "outline" };
    }
    case "failed": return { label: "失败", variant: "destructive" };
    case "unknown": return { label: "结果未知，需核对", variant: "outline" };
    case "queued": return { label: "待发送", variant: "secondary" };
    case "sending": return { label: "发送中", variant: "secondary" };
    case "pending": return { label: "历史待核对", variant: "outline" };
    default: return { label: "未识别状态，需核对", variant: "outline" };
  }
}

/** A human-readable reason, never a fabricated SMTP receipt or a truncated response. */
export function describeSendError(record: SendDiagnosticRecord): string | null {
  const stored = record.errorMessage?.trim();
  if (stored && reasons[stored]) return reasons[stored];
  if (stored && !/^(?:SMTP|PREFLIGHT|NETWORK|AUTH|RECIPIENT)_[A-Z_]+$/.test(stored) && !/^[A-Z][A-Z0-9_]+$/.test(stored)) return stored;
  if (record.status === "unknown") return "发送结果未知，邮件可能已被接受；请核对服务器回执，勿直接重发";
  if (record.status === "pending") return "历史待核对，未记录可确认的最终结果";
  if (record.smtpCode && reasons[record.smtpCode]) return reasons[record.smtpCode];
  if (record.status !== "failed" && !stored) return null;
  if (record.smtpCode && /CERT|TLS|SIGNATURE/.test(record.smtpCode)) return "SMTP 证书或加密校验失败";
  if (record.smtpPhase === "PREFLIGHT" || record.deliveryChannel === "preflight") return "发送前检查失败，请核对配置和错误码";
  if (record.smtpResponseCode != null && record.smtpResponseCode >= 400 && record.smtpResponseCode < 500) return "SMTP 临时拒绝，请根据响应检查限流、配额或服务器状态";
  if (record.smtpPhase === "PROXY") return "发信代理连接或认证失败，未改为直连；请核对代理配置与网络";
  if (record.smtpPhase === "AUTH") return "SMTP 认证失败，请检查授权码和认证用户";
  if (record.smtpPhase === "RCPT_TO") return "SMTP 拒绝收件地址，请检查地址及接收策略";
  if (record.smtpPhase === "MAIL_FROM") return "SMTP 拒绝发件地址，请检查发件身份和中继权限";
  if (record.smtpPhase === "DATA") return "SMTP 在邮件内容阶段拒绝，请检查内容、大小及服务端策略";
  return record.status === "failed" || stored ? "发送异常，请查看错误码、阶段和服务器响应" : null;
}

/** Only persisted evidence is returned; missing codes, phases and Message-IDs stay missing. */
export function sendReceiptFields(record: SendDiagnosticRecord): { label: string; value: string }[] {
  const fields: { label: string; value: string }[] = [];
  if (record.deliveryChannel) fields.push({ label: "处理通道", value: record.deliveryChannel === "preflight" ? "发送前检查（preflight）" : record.deliveryChannel === "smtp" ? "SMTP" : record.deliveryChannel });
  if (record.smtpCode) fields.push({ label: "错误码", value: record.smtpCode });
  if (record.smtpResponseCode != null) fields.push({ label: "SMTP 响应码", value: String(record.smtpResponseCode) });
  if (record.smtpPhase) fields.push({ label: "协议阶段", value: `${record.smtpPhase} · ${phases[record.smtpPhase] || "未识别阶段"}` });
  if (record.smtpResponse) fields.push({ label: "服务端响应（已脱敏）", value: record.smtpResponse });
  if (record.smtpMessageId) fields.push({ label: "Message-ID", value: record.smtpMessageId });
  return fields;
}

export function smtpReceiptSummary(record: SendDiagnosticRecord): string {
  if (!hasSmtpReceipt(record)) return "历史记录未留回执";
  const parts = [record.smtpPhase, record.smtpResponseCode, record.smtpCode].filter((part) => part !== undefined && part !== null && part !== "");
  return parts.length ? parts.join(" · ") : "查看已记录回执";
}

/** CSV quoting and spreadsheet formula protection apply to every exported field. */
export function escapeSendLogCsvCell(value: unknown): string {
  let text = value == null ? "" : String(value);
  if (/^[\s\uFEFF]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}
