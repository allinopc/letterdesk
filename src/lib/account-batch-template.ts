export const ACCOUNT_TEMPLATE_FIELDS = ["name", "email", "authPass", "authUser", "host", "port", "secure", "replyTo", "dailyLimit", "hourlyLimit", "sendIntervalSeconds", "weight", "enabled"] as const;
export const ACCOUNT_TEMPLATE_HEADERS = ["名称", "邮箱", "授权码", "认证用户", "SMTP主机", "端口", "SSL/TLS加密", "回复地址", "每日限额", "每小时限额", "发送间隔(秒)", "权重", "启用状态"] as const;
export function accountBatchTemplate(kind: "blank" | "example", format: "simple" | "full" = "simple"): string {
  const header = format === "simple" ? "邮箱,授权码" : ACCOUNT_TEMPLATE_HEADERS.join(",");
  const rows = kind === "example" ? format === "simple" ? ["sender@qq.com,请替换为邮箱授权码", "sender@163.com,请替换为邮箱授权码"] : ["示例账号,sender@example.invalid,请替换为邮箱授权码,sender@example.invalid,smtp.example.invalid,465,是,,500,50,3,1,否"] : [];
  return "\uFEFF" + [header, ...rows].join("\r\n") + "\r\n";
}
