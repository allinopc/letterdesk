/**
 * 见信内置邮件预设。调用方选择后创建草稿，不在此写库或覆盖已有模板。
 * 正文由 email-marketing/scripts/markdown.mjs 的 markdownToHtml 生成，
 * 页面框架基于 wrapHtml，静态调整为表格布局及 16px / 1.75 正文。
 * {{name}} 是收件人姓名；其他双花括号变量需填写实际内容后再发送。
 * {{actionUrl}} 必须填写真实 HTTPS 资料地址，不使用收件人邮箱替代。
 */
export interface DefaultTemplate {
  name: string;
  subject: string;
  category: string;
  description?: string;
  htmlContent: string;
  textContent: string;
}

const EMAIL_START = `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title></title></head>
<body style="margin:0;padding:0;background:#f3f6f5;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f6f5;">
<tr><td align="center" style="padding:20px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border-top:3px solid #187466;">
<tr><td style="padding:24px;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',Helvetica,Arial,sans-serif;color:#263e39;font-size:16px;line-height:1.75;overflow-wrap:anywhere;word-break:break-word;">
`;
const EMAIL_END = `
</td></tr></table></td></tr></table>
</body>
</html>`;

export const DEFAULT_TEMPLATES: DefaultTemplate[] = [
  {
    name: "商务介绍",
    category: "营销",
    description: "初次联系，简要说明来意与业务；填写发件人、公司、主题、介绍及资料链接。",
    subject: "{{name}}，关于 {{topic}} 的介绍",
    htmlContent: EMAIL_START + `<h1 style="color:#187466;font-size:24px;line-height:1.35;margin:0 0 24px;">商务介绍</h1>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{name}}，您好：</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">我是 {{companyName}} 的 {{senderName}}，希望与您交流 {{topic}}。</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{introduction}}</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">如与您的工作相关，可查看下面的资料；也欢迎直接回复您关心的问题。</p>
<a href="{{actionUrl}}" style="display:inline-block;margin:0 0 24px;padding:10px 18px;background:#187466;color:#ffffff;font-size:16px;line-height:1.75;text-decoration:none;border-radius:4px;">查看介绍资料</a>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{senderName}}</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{companyName}}</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">如不希望继续接收，可直接回复告知。</p>` + EMAIL_END,
    textContent: `商务介绍

{{name}}，您好：

我是 {{companyName}} 的 {{senderName}}，希望与您交流 {{topic}}。

{{introduction}}

如与您的工作相关，可查看下面的资料；也欢迎直接回复您关心的问题。

查看介绍资料：{{actionUrl}}

{{senderName}}
{{companyName}}

如不希望继续接收，可直接回复告知。`,
  },
  {
    name: "客户跟进",
    category: "营销",
    description: "继续沟通具体事项；填写发件人、公司、主题、跟进摘要及资料链接。",
    subject: "{{name}}，跟进一下 {{topic}}",
    htmlContent: EMAIL_START + `<h1 style="color:#187466;font-size:24px;line-height:1.35;margin:0 0 24px;">客户跟进</h1>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{name}}，您好：</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">这封邮件想与您继续沟通 {{topic}}。</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{followUpSummary}}</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">如方便，请回复您的意见或需要补充的资料；如果目前不适合推进，也请告知。</p>
<a href="{{actionUrl}}" style="display:inline-block;margin:0 0 24px;padding:10px 18px;background:#187466;color:#ffffff;font-size:16px;line-height:1.75;text-decoration:none;border-radius:4px;">查看相关资料</a>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{senderName}}</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{companyName}}</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">如不希望继续接收，可直接回复告知。</p>` + EMAIL_END,
    textContent: `客户跟进

{{name}}，您好：

这封邮件想与您继续沟通 {{topic}}。

{{followUpSummary}}

如方便，请回复您的意见或需要补充的资料；如果目前不适合推进，也请告知。

查看相关资料：{{actionUrl}}

{{senderName}}
{{companyName}}

如不希望继续接收，可直接回复告知。`,
  },
  {
    name: "会议邀请（简洁版）",
    category: "邀请",
    description: "发送待确认的会议安排；填写主题、含时区的时间、议程、发件信息及会议资料链接。",
    subject: "{{name}}，邀请交流 {{topic}}",
    htmlContent: EMAIL_START + `<h1 style="color:#187466;font-size:24px;line-height:1.35;margin:0 0 24px;">会议邀请</h1>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{name}}，您好：</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">想邀请您就 {{topic}} 进行一次交流。</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;"><strong>拟定时间（含时区）</strong>：{{meetingTime}}</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{agenda}}</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">请回复确认是否方便参加；如需调整时间，也欢迎提出建议。</p>
<a href="{{actionUrl}}" style="display:inline-block;margin:0 0 24px;padding:10px 18px;background:#187466;color:#ffffff;font-size:16px;line-height:1.75;text-decoration:none;border-radius:4px;">查看会议安排</a>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{senderName}}</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{companyName}}</p>` + EMAIL_END,
    textContent: `会议邀请

{{name}}，您好：

想邀请您就 {{topic}} 进行一次交流。

拟定时间（含时区）：{{meetingTime}}

{{agenda}}

请回复确认是否方便参加；如需调整时间，也欢迎提出建议。

查看会议安排：{{actionUrl}}

{{senderName}}
{{companyName}}`,
  },
  {
    name: "事项通知",
    category: "通知",
    description: "说明具体事项与后续操作；填写主题、通知详情、下一步、发件信息及详情链接。",
    subject: "{{name}}，关于 {{topic}} 的说明",
    htmlContent: EMAIL_START + `<h1 style="color:#187466;font-size:24px;line-height:1.35;margin:0 0 24px;">事项通知</h1>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{name}}，您好：</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">请查阅关于 {{topic}} 的说明。</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{noticeDetails}}</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;"><strong>需要您处理的事项</strong>：{{nextStep}}</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">如有疑问，可直接回复本邮件。</p>
<a href="{{actionUrl}}" style="display:inline-block;margin:0 0 24px;padding:10px 18px;background:#187466;color:#ffffff;font-size:16px;line-height:1.75;text-decoration:none;border-radius:4px;">查看事项详情</a>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{senderName}}</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{companyName}}</p>` + EMAIL_END,
    textContent: `事项通知

{{name}}，您好：

请查阅关于 {{topic}} 的说明。

{{noticeDetails}}

需要您处理的事项：{{nextStep}}

如有疑问，可直接回复本邮件。

查看事项详情：{{actionUrl}}

{{senderName}}
{{companyName}}`,
  },
  {
    name: "订阅简报",
    category: "营销",
    description: "分享一份有明确主题的简报；填写摘要、发件信息和全文链接，并核实收件人来源。",
    subject: "{{name}}，本期简报：{{topic}}",
    htmlContent: EMAIL_START + `<h1 style="color:#187466;font-size:24px;line-height:1.35;margin:0 0 24px;">订阅简报</h1>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{name}}，您好：</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">本期围绕 {{topic}}，整理以下内容供您参考。</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{newsletterSummary}}</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">如其中有值得进一步讨论的内容，欢迎直接回复。</p>
<a href="{{actionUrl}}" style="display:inline-block;margin:0 0 24px;padding:10px 18px;background:#187466;color:#ffffff;font-size:16px;line-height:1.75;text-decoration:none;border-radius:4px;">阅读完整简报</a>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{senderName}}</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{companyName}}</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">如不希望继续接收，可直接回复告知。</p>` + EMAIL_END,
    textContent: `订阅简报

{{name}}，您好：

本期围绕 {{topic}}，整理以下内容供您参考。

{{newsletterSummary}}

如其中有值得进一步讨论的内容，欢迎直接回复。

阅读完整简报：{{actionUrl}}

{{senderName}}
{{companyName}}

如不希望继续接收，可直接回复告知。`,
  },
  {
    name: "合作事项确认",
    category: "确认",
    description: "整理待核对的合作内容，不预设已达成协议；填写事项摘要、下一步、发件信息及资料链接。",
    subject: "{{name}}，请核对 {{topic}} 的安排",
    htmlContent: EMAIL_START + `<h1 style="color:#187466;font-size:24px;line-height:1.35;margin:0 0 24px;">合作事项确认</h1>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{name}}，您好：</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">为便于核对，整理关于 {{topic}} 的合作事项，以下内容待您确认。</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{agreementSummary}}</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;"><strong>建议下一步</strong>：{{nextStep}}</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">请回复确认或提出修改意见；具体安排以双方确认的内容为准。</p>
<a href="{{actionUrl}}" style="display:inline-block;margin:0 0 24px;padding:10px 18px;background:#187466;color:#ffffff;font-size:16px;line-height:1.75;text-decoration:none;border-radius:4px;">查看待确认资料</a>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{senderName}}</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.75;">{{companyName}}</p>` + EMAIL_END,
    textContent: `合作事项确认

{{name}}，您好：

为便于核对，整理关于 {{topic}} 的合作事项，以下内容待您确认。

{{agreementSummary}}

建议下一步：{{nextStep}}

请回复确认或提出修改意见；具体安排以双方确认的内容为准。

查看待确认资料：{{actionUrl}}

{{senderName}}
{{companyName}}`,
  },
];
