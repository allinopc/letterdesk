// Frozen, pre-optimization behavior for same-language replay. Synthetic benchmark only.
// These are the original contact/stats/tracking read algorithms, without Next response wrappers.
export async function stats(db, userId) {
  const totalContacts = await db.contact.count({ where: { userId } });
  const totalAccounts = await db.account.count({ where: { userId } });
  const totalTemplates = await db.template.count({ where: { userId } });
  const tasks = await db.task.findMany({ where: { userId }, select: { status: true } });
  const today = new Date().toISOString().split("T")[0];
  const accounts = await db.account.findMany({ where: { userId }, select: { todaySent: true, todaySentDate: true } });
  const sevenDaysAgo = new Date(); sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6); sevenDaysAgo.setHours(0, 0, 0, 0);
  const records = await db.sendRecord.findMany({ where: { userId, sentAt: { gte: sevenDaysAgo } }, select: { sentAt: true } });
  const trendMap = {};
  for (let i = 0; i < 7; i++) { const d = new Date(sevenDaysAgo); d.setDate(d.getDate() + i); trendMap[d.toISOString().split("T")[0]] = 0; }
  for (const r of records) { const key = new Date(r.sentAt).toISOString().split("T")[0]; if (trendMap[key] !== undefined) trendMap[key]++; }
  return { totalContacts, totalAccounts, totalTemplates, activeTasks: tasks.filter((t) => t.status === "sending").length,
    completedTasks: tasks.filter((t) => t.status === "completed").length,
    todaySent: accounts.filter((a) => a.todaySentDate === today).reduce((s, a) => s + a.todaySent, 0),
    trend: Object.entries(trendMap).map(([date, count]) => ({ date, count })) };
}
export async function contacts(db, userId, params) {
  let rows = await db.contact.findMany({ where: { userId, ...(params.get("groupId") ? { groupId: params.get("groupId") } : {}) }, orderBy: { createdAt: "desc" } });
  const tag = params.get("tag"), search = params.get("search");
  if (tag) rows = rows.filter((r) => JSON.parse(r.tags).includes(tag));
  if (search) { const lower = search.toLowerCase(); rows = rows.filter((r) => r.name?.toLowerCase().includes(lower) || r.email.toLowerCase().includes(lower) || r.customer?.toLowerCase().includes(lower)); }
  return rows;
}
export async function tracking(db, userId, taskId) {
  const records = await db.sendRecord.findMany({ where: { userId, ...(taskId ? { taskId } : {}) }, select: { taskId: true, contactEmail: true, contactName: true, customer: true, status: true, openedAt: true, openCount: true, clickedAt: true, clickCount: true, lastClickUrl: true }, orderBy: { sentAt: "desc" } });
  const names = new Map((await db.task.findMany({ where: { userId, id: { in: [...new Set(records.map((r) => r.taskId))] } }, select: { id: true, name: true } })).map((t) => [t.id, t.name]));
  const sent = records.filter((r) => r.status === "success").length;
  const opened = records.filter((r) => r.openedAt).length;
  const totalClicks = records.reduce((s, r) => s + (r.clickCount || 0), 0);
  const clickedContacts = records.filter((r) => (r.clickCount || 0) > 0).length;
  const taskMap = new Map(), contactMap = new Map();
  for (const r of records) {
    if (!taskMap.has(r.taskId)) taskMap.set(r.taskId, { taskId: r.taskId, taskName: names.get(r.taskId) || r.taskId.slice(0, 8), sent: 0, opened: 0, clicks: 0 });
    const t = taskMap.get(r.taskId); if (r.status === "success") t.sent++; if (r.openedAt) t.opened++; t.clicks += r.clickCount || 0;
  }
  for (const r of records) {
    const key = r.contactEmail.toLowerCase();
    if (!contactMap.has(key)) contactMap.set(key, { contactEmail: r.contactEmail, contactName: r.contactName, customer: r.customer, opens: 0, lastOpenedAt: null, clicks: 0, lastClickedAt: null, lastClickUrl: null });
    const c = contactMap.get(key); c.opens += r.openCount || 0;
    if (r.openedAt) { const date = new Date(r.openedAt).toISOString(); if (!c.lastOpenedAt || date > c.lastOpenedAt) c.lastOpenedAt = date; }
    c.clicks += r.clickCount || 0;
    if (r.clickedAt) { const date = new Date(r.clickedAt).toISOString(); if (!c.lastClickedAt || date > c.lastClickedAt) { c.lastClickedAt = date; c.lastClickUrl = r.lastClickUrl; } }
  }
  return { summary: { sent, opened, openRate: sent > 0 ? opened / sent : 0, totalClicks, clickedContacts, clickRate: sent > 0 ? clickedContacts / sent : 0 }, perTask: [...taskMap.values()], contacts: [...contactMap.values()].sort((a, b) => b.clicks - a.clicks || b.opens - a.opens || a.contactEmail.localeCompare(b.contactEmail)), tasks: await db.task.findMany({ where: { userId }, select: { id: true, name: true }, orderBy: { createdAt: "desc" }, take: 200 }) };
}
