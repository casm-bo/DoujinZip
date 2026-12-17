import { expect, it } from "vitest";
import {
  galleryCardMetadata,
  libraryCardMetadata,
} from "../../../src/renderer/lib/galleryCardMetadata";

it("joins only known gallery fields", () => {
  expect(galleryCardMetadata(null, " ", 0)).toBe("");
  expect(galleryCardMetadata("", null, 24)).toBe("24페이지");
  expect(galleryCardMetadata(" Manga ", "한국어", null)).toBe("Manga · 한국어");
  expect(
    libraryCardMetadata({
      language_name_local: " ",
      language_name_english: "Korean",
      page_count: 24,
    }),
  ).toBe("Korean · 24페이지");
});

it("only uses the episode count for a grouped series", () => {
  const representative = {
    series_collection_id: 1,
    type: "Manga",
    page_count: 24,
  };
  expect(libraryCardMetadata({ ...representative, series_book_count: 2 })).toBe(
    "2화",
  );
  expect(libraryCardMetadata(representative)).toBe("");
});
