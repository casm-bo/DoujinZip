import { describe, expect, it } from "vitest";
import type { Book } from "../../../src/main/db/types";
import { detectAndroidStyleSeriesCandidates } from "../../../src/main/services/seriesDetection/seriesDetector";

function book(id: number, title: string, artists: string[]): Book {
  return {
    id,
    title,
    volume: null,
    path: `C:/books/${id}`,
    cover_path: null,
    page_count: 1,
    added_at: "2026-07-16T00:00:00.000Z",
    last_read_at: null,
    current_page: null,
    is_favorite: false,
    artists: artists.map((name, index) => ({ id: index + 1, name })),
  };
}

describe("Android-compatible desktop series detection", () => {
  it("groups normalized similar titles only when the books share an artist", async () => {
    const result = await detectAndroidStyleSeriesCandidates([
      book(1, "만화1 전편", ["ABC"]),
      book(2, "만화2 중편", ["ABC", "bcd"]),
      book(3, "만화3 후편", ["ABC"]),
      book(4, "만화4 완결", ["different artist"]),
    ]);

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].books.map(({ book: item }) => item.id)).toEqual(
      [1, 2, 3],
    );
  });

  it("does not group identical title stems when there is no shared artist", async () => {
    const result = await detectAndroidStyleSeriesCandidates([
      book(1, "Comic 1", ["artist A"]),
      book(2, "Comic 2", ["artist B"]),
    ]);

    expect(result.candidates).toHaveLength(0);
  });

  it("uses a multilingual representative even when it is listed last", async () => {
    const artist = ["fixture artist"];
    const result = await detectAndroidStyleSeriesCandidates([
      book(2, "Moonlit Garden ch2", artist),
      book(3, "달빛 정원 3화", artist),
      book(4, "月光庭園 第4話", artist),
      book(9, "달빛 정원 ｜ Moonlit Garden Ch. 1 | 月光庭園 第1話", artist),
    ]);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].seriesName).toBe(
      "달빛 정원 | Moonlit Garden | 月光庭園",
    );
    expect(
      result.candidates[0].books.map(({ book, volumeNumber }) => [
        book.id,
        volumeNumber,
      ]),
    ).toEqual([
      [9, 1],
      [2, 2],
      [3, 3],
      [4, 4],
    ]);
  });

  it("does not guess translations, ignore title numbers, or group by generic labels", async () => {
    const artist = ["fixture artist"];
    const result = await detectAndroidStyleSeriesCandidates([
      book(1, "달빛 정원 1", artist),
      book(2, "Moonlit Garden ch2", artist),
      book(3, "Planet 1984 Chronicles Ch. 1 | 외전", artist),
      book(4, "Planet 1985 Chronicles Ch. 2 | 외전", artist),
    ]);
    expect(result.candidates).toEqual([]);
  });

  it("skips webtoons and books that already belong to a series", async () => {
    const artist = ["fixture artist"];
    const result = await detectAndroidStyleSeriesCandidates([
      book(1, "Moonlit Garden Ch. 1", artist),
      { ...book(2, "Moonlit Garden Ch. 2", artist), series_collection_id: 1 },
      {
        ...book(3, "Moonlit Garden Ch. 3", artist),
        tags: [{ id: 1, name: "webtoon", color: null }],
      },
    ]);
    expect(result.candidates).toEqual([]);
  });

  it("keeps existing names intact and makes a unique name for a new series", async () => {
    const result = await detectAndroidStyleSeriesCandidates(
      [book(1, "Comic 2", ["artist"]), book(2, "Comic 1", ["artist"])],
      ["Comic"],
    );

    expect(result.candidates[0].seriesName).toBe("Comic (2)");
    expect(result.candidates[0].books.map(({ book: item }) => item.id)).toEqual(
      [2, 1],
    );
    expect(result.candidates[0].books.map((item) => item.orderIndex)).toEqual([
      1, 2,
    ]);
  });
});
