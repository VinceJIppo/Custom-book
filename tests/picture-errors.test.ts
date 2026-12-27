import { describe, expect, it } from "vitest";
import { plainPictureError } from "@/lib/books/pictureErrors";

describe("why a picture change didn't work, in plain words", () => {
  it("turns service errors into something a parent can act on", () => {
    expect(plainPictureError('Gemini image request failed (HTTP 400): {"error":{"message":"bad"}}')).toBe("something went wrong while drawing. Please try again");
    expect(plainPictureError("The image service did not return a picture: IMAGE_SAFETY. Try rewording the scene or note.")).toMatch(/^the picture service wouldn't make that change/);
    expect(plainPictureError("Gemini image request failed (HTTP 503): overloaded")).toMatch(/^the picture service was busy/);
    expect(plainPictureError("Gemini image request failed (HTTP 429): quota")).toMatch(/^the picture service was busy/);
    expect(plainPictureError("Stored image is missing (abc-0.png)")).toMatch(/^a drawing this picture needs is missing/);
    expect(plainPictureError("The worker stopped while doing this (it may have run out of memory or restarted).")).toMatch(/^we were interrupted while drawing/);
    expect(plainPictureError(null)).toBe("something went wrong while drawing. Please try again");
  });

  it("keeps messages already written for parents", () => {
    expect(plainPictureError("This book hasn't been bought yet. Buy it first, then you can carry on with it.")).toBe("This book hasn't been bought yet. Buy it first, then you can carry on with it");
  });

  it("never shows a service name, an HTTP code or a file name", () => {
    for (const raw of ["Gemini image request failed (HTTP 500): x", "Stored image is missing (users/u/children/c/sheets/s-0.png)", "OpenAI image request failed (HTTP 400, bad_request): y"]) {
      expect(plainPictureError(raw)).not.toMatch(/Gemini|OpenAI|HTTP|\.png/);
    }
  });
});
