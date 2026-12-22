"use client";

import { useSyncExternalStore } from "react";

const noSubscribe = () => () => {};

/**
 * False in the page as first sent and until this screen's code is running in the browser. On a slow
 * phone network (and after every update, when the code downloads again) a screen shows a second or
 * two before it works: buttons that need the code wait for it instead of ignoring taps.
 */
export function useReady() {
  return useSyncExternalStore(noSubscribe, () => true, () => false);
}
