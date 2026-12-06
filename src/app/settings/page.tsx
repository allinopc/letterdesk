"use client";

import { useEffect, useState, useCallback } from "react";
import { toast } from "sonner";
import {
  Palette,
  Database,
  Shield,
  Mail,
  Info,
  Save,
  Upload,
  Download,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { applyTheme } from "@/lib/theme";
import { brand } from "@/lib/brand";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";

interface AppSettings {
  theme?: string;
  spamWords?: string[];
  unsubscribeLink?: boolean;
  footerHtml?: string;
  language?: string;
}

const SETTINGS_FIELDS = ["theme", "spamWords", "unsubscribeLink", "footerHtml"] as const;

function pickSettings(value: unknown): AppSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const source = value as Record<string, unknown>;
  return {
    ...(source.theme === "light" || source.theme === "dark" || source.theme === "system" ? { theme: source.theme } : {}),
    ...(Array.isArray(source.spamWords) && source.spamWords.every(word => typeof word === "string") ? { spamWords: source.spamWords } : {}),
    ...(typeof source.unsubscribeLink === "boolean" ? { unsubscribeLink: source.unsubscribeLink } : {}),
    ...(typeof source.footerHtml === "string" ? { footerHtml: source.footerHtml } : {}),
  };
}

export default function SettingsPage() {
  const [settings, setSettings] = useState<AppSettings>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Local state
  const [theme, setTheme] = useState("light");
  const [spamWords, setSpamWords] = useState("");
  const [unsubscribeLink, setUnsubscribeLink] = useState(false);
  const [footerHtml, setFooterHtml] = useState("");

  // Import/Export
  const [importFile, setImportFile] = useState<File | null>(null);

  const fetchSettings = useCallback((signal?: AbortSignal) => {
    const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000);
    return fetch("/api/settings", { signal: requestSignal })
      .then(async (response) => {
        if (!response.ok) throw new Error("settings fetch failed");
        const data = pickSettings(await response.json());
        if (signal?.aborted) return;
        setSettings(data);
        setTheme(data.theme || "light");
        setSpamWords((data.spamWords || []).join("\n"));
        setUnsubscribeLink(data.unsubscribeLink || false);
        setFooterHtml(data.footerHtml || "");
      })
      .catch(() => { if (!signal?.aborted) toast.error("获取设置失败"); })
      .finally(() => { if (!signal?.aborted) setLoading(false); });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetchSettings(controller.signal);
    return () => controller.abort();
  }, [fetchSettings]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const data: AppSettings = {
        ...settings,
        theme,
        spamWords: spamWords
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean),
        unsubscribeLink,
        footerHtml,
      };

      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
        signal: AbortSignal.timeout(15000),
      });

      if (res.ok) {
        toast.success("设置已保存");
        setSettings(pickSettings(await res.json()));
      } else {
        const error = await res.json().catch(() => ({}));
        toast.error(error.error || "保存失败");
      }
    } catch {
      toast.error("保存设置失败");
    } finally {
      setSaving(false);
    }
  };

  const handleImport = async () => {
    if (!importFile) return;
    try {
      if (importFile.size > 1024 * 1024) throw new Error("设置文件不能超过 1MB");
      const data: unknown = JSON.parse(await importFile.text());
      if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).some(key => !SETTINGS_FIELDS.includes(key as typeof SETTINGS_FIELDS[number]))) throw new Error("文件只可包含主题、敏感词和退订设置");
      const importedSettings = pickSettings(data);
      if (Object.keys(importedSettings).length !== Object.keys(data).length || Object.keys(importedSettings).length === 0) throw new Error("文件只可包含格式正确的主题、敏感词和退订设置");
      const res = await fetch("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(importedSettings), signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error("设置导入失败，请检查文件内容后重试");
      toast.success("设置已导入"); setImportFile(null); await fetchSettings();
    } catch (cause) { toast.error(cause instanceof Error ? cause.message : "导入失败，请检查文件格式"); }
  };

  const handleExport = () => {
    const data = pickSettings({ theme, spamWords: spamWords.split("\n").map(word => word.trim()).filter(Boolean), unsubscribeLink, footerHtml });
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    const link = document.createElement("a"); link.href = url; link.download = "letterdesk-settings.json"; link.click(); URL.revokeObjectURL(url);
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold">设置</h1>
        <div className="animate-pulse space-y-4">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="h-[100px] bg-muted rounded" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">设置</h1>
          <p className="text-muted-foreground text-sm mt-1">
            应用配置、外观和数据管理
          </p>
        </div>
        <Button onClick={handleSave} disabled={saving}>
          <Save className="mr-2 h-4 w-4" />
          {saving ? "保存中..." : "保存设置"}
        </Button>
      </div>

      <Accordion multiple defaultValue={["appearance", "data", "spam", "unsubscribe", "about"]}>
        {/* Appearance */}
        <AccordionItem value="appearance">
          <AccordionTrigger>
            <div className="flex items-center gap-2">
              <Palette className="h-4 w-4" />
              <span>外观设置</span>
            </div>
          </AccordionTrigger>
          <AccordionContent>
            <Card>
              <CardContent className="p-4 space-y-4">
                <div>
                  <Label>颜色主题</Label>
                  <Select
                    value={theme}
                    onValueChange={(v) => {
                      if (!v) return;
                      setTheme(v);
                      applyTheme(v);
                    }}
                  >
                    <SelectTrigger className="max-w-[200px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="light">浅色模式</SelectItem>
                      <SelectItem value="dark">深色模式</SelectItem>
                      <SelectItem value="system">跟随系统</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </CardContent>
            </Card>
          </AccordionContent>
        </AccordionItem>

        {/* Data Management */}
        <AccordionItem value="data">
          <AccordionTrigger>
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4" />
              <span>数据管理</span>
            </div>
          </AccordionTrigger>
          <AccordionContent>
            <Card>
              <CardContent className="p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div><Label>导出设置</Label><p className="mt-1 text-xs text-muted-foreground">下载当前主题、敏感词和退订默认值，不含账号或其他凭据。</p></div>
                  <Button variant="outline" size="sm" onClick={handleExport}><Download className="mr-2 h-4 w-4" />导出设置</Button>
                </div>
                <div className="border-t pt-4">
                  <div><Label>导入设置</Label><p className="mt-1 text-xs text-muted-foreground">仅更新主题、敏感词和退订默认值；不会恢复邮箱账号、联系人或模板。</p></div>
                  <div className="mt-2 flex flex-wrap items-center gap-3">
                    <Input type="file" accept=".json,application/json" onChange={(e) => setImportFile(e.target.files?.[0] || null)} className="max-w-[300px]" />
                    <Button variant="outline" size="sm" onClick={handleImport} disabled={!importFile}><Upload className="mr-2 h-4 w-4" />导入设置</Button>
                  </div>
                </div>
                <div className="border-t pt-4 flex items-center gap-4">
                  <div>
                    <Label>备份数据</Label>
                    <p className="text-xs text-muted-foreground mt-1">
                      尚未开放；请使用运维备份。
                    </p>
                  </div>
                  <Button variant="outline" size="sm" disabled>
                    <Database className="mr-2 h-4 w-4" />
                    创建备份（尚未开放）
                  </Button>
                </div>
              </CardContent>
            </Card>
          </AccordionContent>
        </AccordionItem>

        {/* Spam Words */}
        <AccordionItem value="spam">
          <AccordionTrigger>
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4" />
              <span>内容检查</span>
            </div>
          </AccordionTrigger>
          <AccordionContent>
            <Card>
              <CardContent className="p-4 space-y-3">
                <div>
                  <Label>自定义检查词</Label>
                  <p className="text-xs text-muted-foreground mt-1">
                    每行一个词。核对任务时会检查模板、页脚和已引用的候选内容，命中只作提醒，不会自动拦截发送。
                  </p>
                </div>
                <Textarea
                  value={spamWords}
                  onChange={(e) => setSpamWords(e.target.value)}
                  placeholder={"促销\n限时抢购\n点击领取\n..."}
                  className="min-h-[150px] font-mono text-sm"
                />
                <p className="text-xs text-muted-foreground">
                  已添加 {spamWords.split("\n").filter(Boolean).length} 个自定义敏感词
                </p>
              </CardContent>
            </Card>
          </AccordionContent>
        </AccordionItem>

        {/* Unsubscribe */}
        <AccordionItem value="unsubscribe">
          <AccordionTrigger>
            <div className="flex items-center gap-2">
              <Mail className="h-4 w-4" />
              <span>退订设置</span>
            </div>
          </AccordionTrigger>
          <AccordionContent>
            <Card>
              <CardContent className="p-4 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <Label>默认启用退订链接</Label>
                    <p className="text-xs text-muted-foreground mt-1">
                      新建任务时默认开启退订链接
                    </p>
                  </div>
                  <Switch
                    checked={unsubscribeLink}
                    onCheckedChange={setUnsubscribeLink}
                  />
                </div>
                <div>
                  <Label>默认页脚HTML</Label>
                  <p className="text-xs text-muted-foreground mt-1">
                    新建任务时的默认页脚内容，可包含退订链接和公司信息
                  </p>
                </div>
                <Textarea
                  value={footerHtml}
                  onChange={(e) => setFooterHtml(e.target.value)}
                  placeholder={'<p style="color:#999;font-size:12px;">\n  此邮件由系统自动发送...\n</p>'}
                  className="min-h-[120px] font-mono text-sm"
                />
              </CardContent>
            </Card>
          </AccordionContent>
        </AccordionItem>

        {/* About */}
        <AccordionItem value="about">
          <AccordionTrigger>
            <div className="flex items-center gap-2">
              <Info className="h-4 w-4" />
              <span>关于</span>
            </div>
          </AccordionTrigger>
          <AccordionContent>
            <Card>
              <CardContent className="p-4">
                <div className="space-y-3">
                  <div className="flex justify-between items-center">
                    <span className="font-medium">{brand.fullName}</span>
                    <span className="text-sm text-muted-foreground">邮件工作台</span>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {brand.description}
                  </p>
                  <div className="space-y-1 text-sm">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">技术栈</span>
                      <span>Next.js · React · TypeScript</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">框架</span>
                      <span>shadcn/ui</span>
                    </div>
                    <div className="pt-1 text-sm text-muted-foreground">
                      {brand.tagline}
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </div>
  );
}
