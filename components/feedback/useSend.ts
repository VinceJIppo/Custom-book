"use client";

import { unstable_rethrow } from "next/navigation";
import { useActionState, useState, useTransition } from "react";
import { isConnectionError, isNoAnswer, isStalePage } from "@/components/errorSort";

/** Why a send that failed on its way did, in words to put in the form. */
function whyNotSent(err: unknown): string {
  if (isStalePage(err)) return "StoryStar was just updated, so this wasn't sent. Copy your words, reload the page and send them again.";
  if (isConnectionError(err)) return "We couldn't reach StoryStar, so this wasn't sent. Check your signal and send it again.";
  if (isNoAnswer(err)) return "We didn't get an answer in time, so we may not have this. Please send it again.";
  return "Something went wrong on our side, so this wasn't sent. Please try again in a few minutes.";
}

/**
 * A form sent by hand, so it keeps what was typed when it needs fixing. When the send itself fails (no
 * signal, a restart, an update) the form says so and stays: an error thrown from the Send feedback window
 * would otherwise replace the whole page, and whatever was half filled in on it. `action` is for the
 * form's own `action`, which sends it before the page's code has loaded.
 */
export function useSend<S extends { message?: string }>(run: (prev: S | null, fd: FormData) => Promise<S>) {
  const [first, action] = useActionState<S | null, FormData>(run as never, null);
  const [later, setLater] = useState<S | null>(null);
  const [pending, start] = useTransition();
  const state = later ?? first;
  const send = (fd: FormData) =>
    start(async () => {
      try {
        setLater(await run(state, fd));
      } catch (err) {
        unstable_rethrow(err);
        // Nothing typed was wrong, so no field is named.
        setLater({ ...state, field: undefined, message: whyNotSent(err) } as S & { field?: undefined });
      }
    });
  return { state, action, pending, send };
}
