import type { CandidateVariable } from "./template-candidates";
export type TemplateDraft = { name: string; subject: string; category: string; htmlContent: string; textContent: string; subjectVariants?: string[]; candidateVariables?: CandidateVariable[] };

// One tokenizer is used by the editor, preview and frozen send snapshot. CSS/JSON braces are not variables.
const TOKEN_PATTERN = /\{\{\s*([\p{L}_][\p{L}\p{N}_.-]{0,79})\s*\}\}|(?<!\{)\{([\p{L}_][\p{L}\p{N}_.-]{0,79})\}(?!\})/gu;
export function isValidTemplateVariableName(value: string): boolean {
  return /^[\p{L}_][\p{L}\p{N}_.-]{0,79}$/u.test(value);
}
export function escapeTemplateHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}
function replaceTokens(value: string, values: Record<string, string>, html = false): string {
  return value.replace(new RegExp(TOKEN_PATTERN), (token, standard: string | undefined, legacy: string | undefined) => {
    const key = standard || legacy!;
    if (!Object.hasOwn(values, key)) return token;
    const replacement = String(values[key]);
    return html ? escapeTemplateHtml(replacement) : replacement;
  });
}
// Preserve quoted attribute boundaries and raw CSS/script text. This is a template tokenizer, not an HTML sanitizer.
function mapTemplateHtml(source: string, text: (value: string) => string, tag: (value: string) => string, protectedBlock: (value: string) => string = value => value): string {
  const segments: string[] = []; let cursor = 0;
  while (cursor < source.length) {
    const open = source.indexOf("<", cursor);
    if (open < 0) { segments.push(text(source.slice(cursor))); break; }
    segments.push(text(source.slice(cursor, open)));
    if (source.startsWith("<!--", open)) {
      const close = source.indexOf("-->", open + 4); const end = close < 0 ? source.length : close + 3;
      segments.push(protectedBlock(source.slice(open, end))); cursor = end; continue;
    }
    const raw = source.slice(open).match(/^<(style|script)\b[^>]*>/i);
    if (raw) {
      const closing = new RegExp(`</${raw[1]}\\s*>`, "ig"); closing.lastIndex = open + raw[0].length;
      const match = closing.exec(source); const end = match ? closing.lastIndex : source.length;
      segments.push(protectedBlock(source.slice(open, end))); cursor = end; continue;
    }
    if (!/^<\/?[A-Za-z!]/.test(source.slice(open, open + 4))) { segments.push("<"); cursor = open + 1; continue; }
    let quote = "", end = open + 1;
    for (; end < source.length; end++) {
      const char = source[end];
      if (quote) { if (char === quote) quote = ""; }
      else if (char === '"' || char === "'") quote = char;
      else if (char === ">") break;
    }
    if (end === source.length) { segments.push(text(source.slice(open))); break; }
    segments.push(tag(source.slice(open, end + 1))); cursor = end + 1;
  }
  return segments.join("");
}
const ATTRIBUTE_PATTERN = /([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|(\{\{\s*[\p{L}_][\p{L}\p{N}_.-]{0,79}\s*\}\}|[^\s>]+))/gu;
export function extractTemplateVariables(...sources: string[]): string[] {
  const keys = new Set<string>();
  const collect = (value: string) => { for (const match of value.matchAll(new RegExp(TOKEN_PATTERN))) keys.add(match[1] || match[2]); return value; };
  for (const source of sources) mapTemplateHtml(source, collect, tag => {
    for (const attribute of tag.matchAll(new RegExp(ATTRIBUTE_PATTERN))) {
      if (!/^(?:style|on\w+|srcdoc)$/i.test(attribute[1])) collect(attribute[2] ?? attribute[3] ?? attribute[4] ?? "");
    }
    return tag;
  });
  return [...keys];
}
export function renderTemplateContent(value: string, values: Record<string, string>, html = false): string {
  if (!html) return replaceTokens(value, values);
  return mapTemplateHtml(value, text => replaceTokens(text, values, true), tag => tag.replace(new RegExp(ATTRIBUTE_PATTERN), (attribute, name: string, quoted: string | undefined, single: string | undefined, unquoted: string | undefined) => {
    const raw = quoted ?? single ?? unquoted ?? "";
    if (!extractTemplateVariables(raw).some(key => Object.hasOwn(values, key)) || /^(?:style|on\w+|srcdoc|srcset|action|formaction)$/i.test(name)) return attribute;
    const replacement = replaceTokens(decodeEntities(raw), values);
    const output = /^(?:href|src|background|xlink:href)$/i.test(name) && !safeActionUrl(replacement) ? "#" : replacement;
    return `${name}="${escapeTemplateHtml(output)}"`;
  }));
}
function decodeEntities(text: string): string {
  const names: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (token, code: string) => {
    if (!code.startsWith("#")) return names[code.toLowerCase()] || token;
    const number = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return number > 0 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff) ? String.fromCodePoint(number) : token;
  });
}
export function htmlToPlainText(html: string): string {
  return decodeEntities(html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<a\b[^>]*\bhref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi, (_token, _quote, href: string, label: string) => `${label} (${href})`)
    .replace(/<\s*li\b[^>]*>/gi, "\n• ").replace(/<br\s*\/?\s*>/gi, "\n").replace(/<\/(?:p|div|h[1-6]|tr|ul|ol|blockquote|table)\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "")).replace(/[ \t]+\n/g, "\n").replace(/\n[ \t]+/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
function safeActionUrl(value: string): string | null {
  if (/^\{\{\s*[\p{L}_][\p{L}\p{N}_.-]{0,79}\s*\}\}$/u.test(value)) return value;
  if (/[\s\x00-\x1f\x7f<>"']/.test(value)) return null;
  try {
    const url = new URL(value);
    return ["https:", "http:", "mailto:"].includes(url.protocol) && !url.username && !url.password ? value : null;
  } catch { return null; }
}
function inlineMarkdown(value: string): string {
  // Tokenize links before escaping; no HTML or arbitrary URL scheme is passed through.
  const links: string[] = [];
  const protectedText = value.replace(/\[([^\]\n]+)\]\(([^)\n]+)\)/g, (_match, label: string, destination: string) => {
    const url = safeActionUrl(destination.trim());
    links.push(url ? `<a href="${escapeTemplateHtml(url)}" style="color:#17645c;text-decoration:underline;">${escapeTemplateHtml(label)}</a>` : escapeTemplateHtml(label));
    return `\u0001${links.length - 1}\u0002`;
  });
  return escapeTemplateHtml(protectedText).replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>").replace(/\*([^*\n]+)\*/g, "<em>$1</em>")
    .replace(/\u0001(\d+)\u0002/g, (_token, index: string) => links[Number(index)]);
}

/** Safe Markdown subset, adapted to the existing mail rendering workflow; emits table/inline email HTML. */
export function composeTemplateEmail(markdown: string, options: { signature?: string; actionLabel?: string; actionUrl?: string } = {}): { htmlContent: string; textContent: string } {
  const blocks: string[] = [];
  let paragraph: string[] = [], list: string[] = [], ordered = false;
  const flushParagraph = () => { if (paragraph.length) { blocks.push(`<p style="margin:0 0 18px;line-height:1.75;">${paragraph.map(inlineMarkdown).join("<br>")}</p>`); paragraph = []; } };
  const flushList = () => { if (list.length) { const tag = ordered ? "ol" : "ul"; blocks.push(`<${tag} style="margin:0 0 20px;padding-left:24px;">${list.map(item => `<li style="margin:6px 0;line-height:1.75;">${inlineMarkdown(item)}</li>`).join("")}</${tag}>`); list = []; } };
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const heading = line.match(/^(#{1,3})\s+(.+)$/), item = line.match(/^\s*(?:([-*+])|\d+\.)\s+(.+)$/);
    if (heading) { flushParagraph(); flushList(); const tag = heading[1].length === 1 ? "h1" : "h2"; blocks.push(`<${tag} style="margin:8px 0 22px;color:#163f3a;font-size:${tag === "h1" ? 24 : 19}px;line-height:1.4;font-weight:650;">${inlineMarkdown(heading[2])}</${tag}>`); }
    else if (item) { flushParagraph(); const nextOrdered = !item[1]; if (list.length && ordered !== nextOrdered) flushList(); ordered = nextOrdered; list.push(item[2]); }
    else if (!line.trim()) { flushParagraph(); flushList(); }
    else { flushList(); paragraph.push(line); }
  }
  flushParagraph(); flushList();
  const action = options.actionUrl ? safeActionUrl(options.actionUrl.trim()) : null;
  if (action && options.actionLabel?.trim()) blocks.push(`<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0;"><tr><td style="background:#17645c;padding:12px 22px;border-radius:4px;"><a href="${escapeTemplateHtml(action)}" style="color:#ffffff;text-decoration:none;font-size:16px;font-weight:600;">${escapeTemplateHtml(options.actionLabel.trim())}</a></td></tr></table>`);
  if (options.signature?.trim()) blocks.push(`<p style="margin:28px 0 0;padding-top:18px;border-top:1px solid #dce5e1;color:#52645f;font-size:14px;line-height:1.75;">${escapeTemplateHtml(options.signature.trim()).replace(/\n/g, "<br>")}</p>`);
  const htmlContent = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#f3f5f1;color:#263e38;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px;"><table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border:1px solid #dce5e1;border-top:3px solid #17645c;"><tr><td style="padding:32px 26px;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;font-size:16px;line-height:1.75;">${blocks.join("\n")}</td></tr></table></td></tr></table></body></html>`;
  return { htmlContent, textContent: htmlToPlainText(htmlContent) };
}

function safePreviewCss(css: string): string {
  // CSS escapes/comments can hide url()/@import; display-only preview does not need external assets.
  const value = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\\([\da-f]{1,6})(?:\s)?/gi, (_token, hex: string) => { const code = parseInt(hex, 16); return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ""; }).replace(/\\(.)/g, "$1");
  if (/@import\b|url\s*\(|image-set\s*\(|@font-face|expression\s*\(|behavior\s*:|-moz-binding/i.test(value)) return "";
  return value;
}
export const TEMPLATE_PREVIEW_CSP = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; navigate-to 'none'";
export function createTemplatePreview(html: string): string {
  // Rebuild preview markup from display-only tags/attributes, including malformed and namespaced links.
  // No DOMParser is used: even detached HTML parsing may initiate remote resource loads.
  const allowedTags = new Set(["table", "thead", "tbody", "tfoot", "tr", "td", "th", "col", "colgroup", "caption", "div", "span", "p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "strong", "b", "em", "i", "u", "s", "small", "br", "hr", "blockquote", "pre", "code", "a", "img", "center", "font", "sup", "sub"]);
  const allowedAttributes = new Set(["style", "title", "alt", "width", "height", "border", "cellpadding", "cellspacing", "align", "valign", "bgcolor", "colspan", "rowspan", "role", "dir", "lang", "aria-label", "color", "face", "size"]);
  const content = mapTemplateHtml(html, text => escapeTemplateHtml(decodeEntities(text)), tag => {
    const match = tag.match(/^<(\/?)\s*([A-Za-z][\w:-]*)/);
    if (!match || !allowedTags.has(match[2].toLowerCase())) return "";
    const name = match[2].toLowerCase();
    if (match[1]) return `</${name}>`;
    const attributes: string[] = [];
    for (const attribute of tag.matchAll(new RegExp(ATTRIBUTE_PATTERN))) {
      const key = attribute[1].toLowerCase();
      let value = decodeEntities(attribute[2] ?? attribute[3] ?? attribute[4] ?? "");
      if (key === "style") value = safePreviewCss(value);
      if (allowedAttributes.has(key) || (name === "img" && key === "src" && /^data:image\/(?:png|gif|jpeg|webp);base64,[a-z\d+/=]+$/i.test(value))) attributes.push(`${key}="${escapeTemplateHtml(value)}"`);
    }
    return `<${name}${attributes.length ? " " + attributes.join(" ") : ""}>`;
  }, block => {
    if (!/^<style\b/i.test(block)) return "";
    const css = block.slice(block.indexOf(">") + 1).replace(/<\/style\b[\s\S]*$/i, "");
    return `<style>${safePreviewCss(css).replace(/</g, "\\3c ")}</style>`;
  });
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta http-equiv="Content-Security-Policy" content="${escapeTemplateHtml(TEMPLATE_PREVIEW_CSP)}"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html{color-scheme:light}body{margin:0;background:#f3f5f1;color:#263e38;font-family:'PingFang SC','Microsoft YaHei',sans-serif}img{max-width:100%;height:auto}table{max-width:100%}*{box-sizing:border-box}a{pointer-events:none}</style></head><body>${content}</body></html>`;
}
export function templateContentWarnings(draft: TemplateDraft): string[] {
  const warnings: string[] = [];
  const html = draft.htmlContent;
  if (extractTemplateVariables(draft.subject, html, draft.textContent).length) warnings.push("含个性化变量：请填写预览样例，并确认联系人已提供对应字段；样例不会用于实际发送。");
  if (!draft.textContent.trim()) warnings.push("尚无纯文本版本，建议生成后核对，兼顾不支持HTML的客户端。");
  if (new TextEncoder().encode(html).byteLength > 100 * 1024) warnings.push("HTML超过100KB，部分邮件客户端可能截断内容。");
  if (/<(?:script|iframe|form|object|embed)\b|\son\w+\s*=/i.test(html)) warnings.push("包含脚本、表单或事件属性，邮件客户端通常不会支持；预览会隔离这些内容。");
  if (/(?:href|src)\s*=\s*["']?\s*(?:javascript:|data:text\/html|file:|\/[^/])/i.test(html)) warnings.push("包含非公开或不安全链接，请替换为完整https网址。");
  if (/href\s*=\s*["']?\s*\{\{?email\}?\}/i.test(html)) warnings.push("收件人邮箱不是网页地址，不应作为按钮网址；请填写专用行动链接。");
  if (/<img\b/i.test(html)) warnings.push("预览默认不加载外链图片，避免触发追踪；正式邮件图片需要公开可访问的地址。");
  if (/\b(?:style|on\w+|srcset|srcdoc)\s*=\s*["'][^"']*\{\{?[\p{L}_]/iu.test(html)) warnings.push("样式和事件属性中的变量不会替换；请把个性化内容放在正文、标题或正常链接属性中。");
  return warnings;
}
