import type { Notice as Row } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { dayOf, shortDay } from "@/lib/editorKpi";
import type { Notice } from "./HomeView";

// A saved notice as the Notices panel shows it: what kind, its line, who
// passed it on (or wrote it) and when, and the task it's about, to open
export const noticeOf = (n: Row, fresh: boolean): Notice => ({
  key: n.id,
  id: n.id,
  kind: n.kind === "overdue" ? "overdue" : n.kind === "shared" ? "shared" : "note",
  tone: n.kind === "overdue" ? "rose" : n.kind === "shared" ? "accent" : "neutral",
  text: n.body,
  sub: [n.forwardedBy ? `Forwarded by ${n.forwardedBy}` : n.kind === "note" ? n.by : null, shortDay(dayOf(n.createdAt))].filter(Boolean).join(" · "),
  remark: n.remark,
  forwardedBy: n.forwardedBy,
  forwardRemark: n.forwardRemark,
  open: n.taskId ? `t${n.taskId}` : n.workTaskId ? `w${n.workTaskId}` : undefined,
  fresh,
});

// The day's first look at the dashboard (Abhishek, 29 Nov 2026: "it should
// appear like a pop up so employees starting the work can check the
// important updates"): the notices open in a window over it, until it's
// closed that day (home/actions noticesSeen). The day it was last closed, by person.
export const POPUP_KEY = (userId: string) => `home.noticesPopup:${userId}`;
export async function noticesPopupDue(userId: string, today: string): Promise<boolean> {
  return (await prisma.appSetting.findUnique({ where: { key: POPUP_KEY(userId) }, select: { value: true } }))?.value !== today;
}
