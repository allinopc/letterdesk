export type SmtpProvider = { id: string; label: string; domains: string[]; host: string; port: number; secure: boolean; authMode: "password" | "app-password" | "oauth2"; note: string; sourceUrl: string };
// Public-domain matches only. A private domain's MX server does not establish
// its authenticated submission host; enterprise presets are explicitly selected.
// Verified against provider documentation on 2026-12-05. Presets never probe DNS/SMTP.
export const SMTP_PROVIDERS: SmtpProvider[] = [
  { id: "qq", label: "QQ邮箱", domains: ["qq.com", "vip.qq.com"], host: "smtp.qq.com", port: 465, secure: true, authMode: "app-password", note: "在邮箱设置开启SMTP，使用授权码。", sourceUrl: "https://service.mail.qq.com/detail/0/339" },
  { id: "foxmail", label: "Foxmail邮箱", domains: ["foxmail.com"], host: "smtp.qq.com", port: 465, secure: true, authMode: "app-password", note: "使用QQ邮箱生成的客户端授权码。", sourceUrl: "https://service.mail.qq.com/detail/0/339" },
  { id: "netease163", label: "网易163邮箱", domains: ["163.com"], host: "smtp.163.com", port: 465, secure: true, authMode: "app-password", note: "开启SMTP并生成客户端授权密码。", sourceUrl: "https://help.mail.yeah.net/searchFAQ.do?m=search&word=SMTP" },
  { id: "netease126", label: "网易126邮箱", domains: ["126.com"], host: "smtp.126.com", port: 465, secure: true, authMode: "app-password", note: "开启SMTP并使用客户端授权密码。", sourceUrl: "https://help.mail.126.com/" },
  { id: "neteaseyeah", label: "网易Yeah邮箱", domains: ["yeah.net"], host: "smtp.yeah.net", port: 465, secure: true, authMode: "app-password", note: "开启SMTP并使用客户端授权密码。", sourceUrl: "https://help.mail.yeah.net/searchFAQ.do?m=search&word=SMTP" },
  { id: "gmail", label: "Gmail / Google Workspace", domains: ["gmail.com", "googlemail.com"], host: "smtp.gmail.com", port: 465, secure: true, authMode: "app-password", note: "使用应用专用密码；是否可用受账号安全策略限制。自定义域请手动选择本平台。", sourceUrl: "https://developers.google.com/workspace/gmail/imap/imap-smtp" },
  { id: "outlook", label: "Outlook / Hotmail", domains: ["outlook.com", "hotmail.com", "live.com", "msn.com", "outlook.cn"], host: "smtp-mail.outlook.com", port: 587, secure: false, authMode: "oauth2", note: "官方要求OAuth2；当前工具未接微软授权登录，普通密码或授权码可能无法使用。", sourceUrl: "https://support.microsoft.com/en-us/outlook/pop-imap-and-smtp-settings-for-outlook-com" },
  { id: "microsoft365", label: "Microsoft 365 企业邮箱", domains: [], host: "smtp.office365.com", port: 587, secure: false, authMode: "oauth2", note: "需租户启用SMTP并配置支持的认证；当前工具未接微软OAuth2登录。", sourceUrl: "https://learn.microsoft.com/en-us/exchange/clients-and-mobile-in-exchange-online/authenticated-client-smtp-submission" },
  { id: "icloud", label: "iCloud邮箱", domains: ["icloud.com", "me.com", "mac.com"], host: "smtp.mail.me.com", port: 587, secure: false, authMode: "app-password", note: "使用Apple账户生成的App专用密码，端口587使用STARTTLS。", sourceUrl: "https://support.apple.com/102525" },
  { id: "yahoo", label: "Yahoo邮箱", domains: ["yahoo.com", "ymail.com", "rocketmail.com"], host: "smtp.mail.yahoo.com", port: 465, secure: true, authMode: "app-password", note: "使用应用专用密码。地区邮箱以账户显示的服务器为准。", sourceUrl: "https://help.yahoo.com/kb/imap-settings-sln4075.html" },
  { id: "aol", label: "AOL邮箱", domains: ["aol.com"], host: "smtp.aol.com", port: 465, secure: true, authMode: "app-password", note: "使用完整邮箱及应用专用密码。", sourceUrl: "https://help.aol.com/articles/how-do-i-use-other-email-applications-to-send-and-receive-my-aol-mail" },
  { id: "aliyun", label: "阿里云个人邮箱", domains: ["aliyun.com"], host: "smtp.aliyun.com", port: 465, secure: true, authMode: "app-password", note: "需开启SMTP，使用邮箱客户端密码。", sourceUrl: "https://help.aliyun.com/zh/document_detail/180720.html" },
  { id: "aliyun-business", label: "阿里企业邮箱", domains: [], host: "smtp.qiye.aliyun.com", port: 465, secure: true, authMode: "app-password", note: "企业自定义域名请选此平台，使用客户端安全密码。", sourceUrl: "https://help.aliyun.com/zh/document_detail/36576.html" },
  { id: "qq-business", label: "腾讯企业邮箱", domains: [], host: "smtp.exmail.qq.com", port: 465, secure: true, authMode: "app-password", note: "企业自定义域名请选此平台，使用客户端专用密码。", sourceUrl: "https://work.weixin.qq.com/help?person_id=0&doc_id=423&helpType=exmail" },
  { id: "netease-business", label: "网易企业邮箱", domains: [], host: "smtp.qiye.163.com", port: 994, secure: true, authMode: "app-password", note: "企业域名手动选择，服务器以企业管理台为准，支持994加密端口。", sourceUrl: "https://qiye.163.com/help/" },
  { id: "sina", label: "新浪邮箱", domains: ["sina.com"], host: "smtp.sina.com", port: 465, secure: true, authMode: "app-password", note: "开启客户端SMTP并使用授权码。", sourceUrl: "https://help.sina.com.cn/comquestiondetail/view/160/" },
  { id: "sina-cn", label: "新浪邮箱（sina.cn）", domains: ["sina.cn"], host: "smtp.sina.cn", port: 465, secure: true, authMode: "app-password", note: "sina.cn后缀使用独立SMTP地址。", sourceUrl: "https://help.sina.com.cn/comquestiondetail/view/160/" },
  { id: "sina-vip", label: "新浪VIP邮箱", domains: ["vip.sina.com"], host: "smtp.vip.sina.com", port: 465, secure: true, authMode: "app-password", note: "使用VIP邮箱客户端授权码。", sourceUrl: "https://help.sina.com.cn/comquestiondetail/view/160/" },
  { id: "sohu", label: "搜狐邮箱", domains: ["sohu.com"], host: "smtp.sohu.com", port: 465, secure: true, authMode: "app-password", note: "先开启SMTP服务，使用第三方客户端独立密码，不是网页登录密码。", sourceUrl: "https://publications.lexmark.com/publications/lexmark_hardware/MX931/UG/html/sc/configuring-smtp-server-for-e-mail-topic.html" },
  { id: "21cn", label: "21CN邮箱", domains: ["21cn.com"], host: "smtp.21cn.com", port: 465, secure: true, authMode: "password", note: "使用完整邮箱地址和邮箱当前允许的客户端登录密码；如设置了专用密码，以邮箱设置为准。企业邮箱及其他后缀请按实际服务器配置。", sourceUrl: "https://support.huaweicloud.com/faq-welink/faq-welink.pdf" },
  { id: "139", label: "中国移动139邮箱", domains: ["139.com"], host: "smtp.139.com", port: 465, secure: true, authMode: "app-password", note: "先在邮箱设置中开启SMTP服务。", sourceUrl: "https://help.mail.10086.cn/statichtml/7/Content/858.html" },
  { id: "189", label: "中国电信189邮箱", domains: ["189.cn"], host: "smtp.189.cn", port: 465, secure: true, authMode: "app-password", note: "先开启客户端协议，使用对应客户端密码。", sourceUrl: "https://mail.189.cn/webmail/help.html" },
  { id: "zoho", label: "Zoho个人邮箱", domains: ["zoho.com", "zohomail.com"], host: "smtp.zoho.com", port: 465, secure: true, authMode: "app-password", note: "服务器随数据中心/套餐可能不同，以账户的服务器配置为准。", sourceUrl: "https://www.zoho.com/mail/help/zoho-smtp.html" },
  { id: "zoho-business", label: "Zoho企业邮箱", domains: [], host: "smtppro.zoho.com", port: 465, secure: true, authMode: "app-password", note: "付费企业邮箱，服务器随数据中心变化，以管理台为准。", sourceUrl: "https://www.zoho.com/mail/help/zoho-smtp.html" },
  { id: "gmx", label: "GMX邮箱", domains: ["gmx.com", "gmx.us"], host: "mail.gmx.com", port: 465, secure: true, authMode: "password", note: "需在GMX开启外部客户端访问。", sourceUrl: "https://support.gmx.com/pop-imap/imap/server.html" },
  { id: "mailcom", label: "mail.com邮箱", domains: ["mail.com"], host: "smtp.mail.com", port: 465, secure: true, authMode: "password", note: "客户端访问可能需要Premium套餐。", sourceUrl: "https://support.mail.com/premium/imap/server.html" },
  { id: "mailru", label: "Mail.ru邮箱", domains: ["mail.ru", "bk.ru", "inbox.ru", "list.ru"], host: "smtp.mail.ru", port: 465, secure: true, authMode: "app-password", note: "使用外部应用专用密码。", sourceUrl: "https://help.mail.ru/mail/login/mailer/" },
  { id: "yandex", label: "Yandex邮箱", domains: ["yandex.com", "yandex.ru", "ya.ru"], host: "smtp.yandex.com", port: 465, secure: true, authMode: "app-password", note: "开启客户端协议及应用密码访问。", sourceUrl: "https://yandex.com/support/yandex-360/customers/mail/en/mail-clients/mail-clients-troubleshooting" },
  { id: "fastmail", label: "Fastmail邮箱", domains: ["fastmail.com", "fastmail.fm"], host: "smtp.fastmail.com", port: 465, secure: true, authMode: "app-password", note: "使用App密码；Basic套餐不含SMTP。", sourceUrl: "https://www.fastmail.help/hc/en-us/articles/1500000278342-Server-names-and-ports" },
];
export function detectSmtpProvider(email: string): SmtpProvider | null {
  const domain = email.trim().toLowerCase().split("@");
  return domain.length === 2 ? SMTP_PROVIDERS.find(provider => provider.domains.includes(domain[1])) ?? null : null;
}
export function classifySmtpAccount(account: { email: string; host?: string }): SmtpProvider | null {
  const host = account.host?.trim().toLowerCase();
  const byDomain = detectSmtpProvider(account.email);
  if (byDomain && (!host || byDomain.host === host)) return byDomain;
  return SMTP_PROVIDERS.find(provider => provider.host === host) ?? byDomain;
}
