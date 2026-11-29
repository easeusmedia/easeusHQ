"use client";

import { useState } from "react";
import { NoticesPopup, NoticesSection, type Notice } from "../home/HomeView";

// The Sales home's notices (Sales alone have no Home): Home's own panel,
// folded and unfolded here, staying where it is; and, the day's first
// look, the same window over it (NoticesPopup)
export function SalesNotices({ notices, canForward, people, popup = false }: { notices: Notice[]; canForward: boolean; people: { id: string; name: string }[]; popup?: boolean }) {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <>
      {popup && notices.length > 0 && <NoticesPopup notices={notices} onOpen={() => {}} />}
      <NoticesSection notices={notices} canNote={false} canForward={canForward} people={people} onOpen={() => {}} collapsed={collapsed} onCollapse={() => setCollapsed((c) => !c)} />
    </>
  );
}
