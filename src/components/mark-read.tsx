"use client";

import { useEffect, useRef } from "react";
import { markThreadRead } from "@/app/(app)/actions";

/** Marks the open conversation's unread messages as read as soon as it's on screen. */
export function MarkRead({ ids }: { ids: string[] }) {
  const done = useRef("");
  const key = ids.join(",");
  useEffect(() => {
    if (!key || done.current === key) return;
    done.current = key;
    markThreadRead(key.split(",")).catch(() => {
      done.current = "";
    });
  }, [key]);
  return null;
}
