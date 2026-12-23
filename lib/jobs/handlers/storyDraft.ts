import type { GenerationJob } from "@prisma/client";
import type { JobOutcome } from "../types";

export async function storyDraftHandler(_job: GenerationJob): Promise<JobOutcome> {
  throw new Error("Not built yet");
}
