"use client";

import { useEffect } from "react";
import { keepPinned } from "./pinned";

/** On every page: keeps what is pinned to the bottom of an iPhone's screen there once its keyboard has closed (pinned.ts). */
export function KeepPinned() {
  useEffect(() => keepPinned(), []);
  return null;
}
