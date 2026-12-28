import type { Prisma } from "@prisma/client";
import { getConfig } from "../config";

/**
 * Whether a book stops once its words are written, for someone to read before any picture is painted. Every
 * customer's book does (STORY_REVIEW). Only the samples an admin makes all at once go straight on (lib/samples/make.ts).
 */
export const waitsToBeRead = (book: { options: Prisma.JsonValue }): boolean => getConfig().STORY_REVIEW && (book.options as { readFirst?: boolean } | null)?.readFirst !== false;
