import type { GenerationJob, Prisma } from "@prisma/client";
import type { Usage } from "../providers/types";

export interface JobOutcome {
  result?: Prisma.InputJsonValue;
  usage?: Usage;
}

/** Thrown by a job that can't go on yet through no fault of its own. It goes back in the queue without using one of its tries (putBack). */
export class NotYetError extends Error {
  constructor(
    readonly waitMs: number,
    readonly payload: Prisma.InputJsonObject,
    /** What it waits for, when that is worth telling. */
    why = "",
  ) {
    super(why);
    this.name = "NotYetError";
  }
}

export type JobHandler = (job: GenerationJob) => Promise<JobOutcome>;
