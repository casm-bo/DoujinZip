import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Knex } from "knex";
import { createHash } from "crypto";
import fs from "fs/promises";
import os from "os";
import path from "path";
import sharp from "sharp";
import { DesktopCompanionSyncService } from "../../../src/main/services/companion/companionSyncService.js";
import {
  createTestDb,
  seedBook,
  truncateAll,
} from "../../../src/main/db/test-utils.js";
import {
  seriesPresentationKey,
  seriesCoverPresentationKey,
  DesktopPresentationService,
} from "../../../src/main/services/companion/presentationService.js";
import {
  parsePresentationMutation,
  type GalleryPresentation,
} from "../../../src/types/presentation.js";

const value = (key = "hitomi:123"): GalleryPresentation => ({
  key,
  title: "Edited",
  coverHash: null,
  webtoon: true,
  version: 0,
  revision: 0,
  metadata: {
    hitomiId: key.startsWith("hitomi:") ? key.slice(7) : null,
    artists: ["Some Artist"],
    groups: [],
    series: ["Original IP"],
    characters: [],
    tags: [],
    galleryType: "manga",
    language: "English",
    publishedDate: "2026-10-01",
  },
});

describe("presentation storage and transfer", () => {
  let db: Knex;
  let directory: string;
  let service: DesktopPresentationService;
  beforeAll(async () => {
    db = await createTestDb();
    directory = await fs.mkdtemp(path.join(os.tmpdir(), "presentation-test-"));
    service = new DesktopPresentationService(db, directory);
  });
  beforeEach(async () => {
    await truncateAll(db);
  });
  it("cleans replaced and orphaned covers while preserving shared ones", async () => {
    const storage = new DesktopPresentationService(
      db,
      path.join(directory, "cleanup"),
    );
    await storage.apply("phone", {
      mutationId: "initial",
      baseVersion: 0,
      value: value(),
    });
    const image = (background: string) =>
      sharp({
        create: { width: 8, height: 8, channels: 3, background },
      })
        .png()
        .toBuffer();
    const key = seriesCoverPresentationKey("Series");
    const first = await storage.changeCover(
      "hitomi:123",
      "Book",
      await image("red"),
    );
    await storage.changeCover(key, "Series", await image("red"));
    const second = await storage.changeCover(
      "hitomi:123",
      "Book",
      await image("blue"),
    );
    expect(await storage.hasCover(first.value.coverHash!)).toBe(true);
    await storage.changeCover("hitomi:123", "Book", await image("green"));
    expect(await storage.hasCover(second.value.coverHash!)).toBe(false);
    const orphan = await image("white");
    const hash = createHash("sha256").update(orphan).digest("hex");
    await storage.putCover(hash, orphan);
    expect(await storage.cleanUnusedCovers()).toBe(1);
    expect(await storage.hasCover(hash)).toBe(false);
    expect(await storage.hasCover(first.value.coverHash!)).toBe(true);
  });
  it("changes desktop covers without replacing metadata and isolates series covers", async () => {
    const book = await seedBook(db, { hitomi_id: "123" });
    const initial = await service.apply("phone", {
      mutationId: "initial",
      baseVersion: 0,
      value: value(),
    });
    const image = await sharp({
      create: { width: 2400, height: 3600, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    const result = await service.changeCover(
      "hitomi:123",
      "Ignored title",
      image,
    );
    expect(result.status).toBe("applied");
    expect(result.value.title).toBe("Edited");
    expect(result.value.metadata).toEqual(initial.value.metadata);
    const coverPath = path.join(directory, `${result.value.coverHash}.image`);
    expect((await db("Book").where("id", book.id).first()).cover_path).toBe(
      coverPath,
    );
    expect(await sharp(coverPath).metadata()).toMatchObject({
      width: 1600,
      height: 2400,
      format: "jpeg",
    });
    const seriesKey = seriesCoverPresentationKey("My series");
    const series = await service.changeCover(seriesKey, "My series", image);
    expect(series.status).toBe("applied");
    expect((await service.getSeries("My series")).coverPath).toBe(coverPath);
    expect(await service.get(seriesPresentationKey("My series"))).toBeNull();
    await expect(
      service.changeCover("hitomi:123", "Edited", Buffer.from("invalid")),
    ).rejects.toThrow();
    expect((await service.get("hitomi:123"))?.version).toBe(
      result.value.version,
    );
  });
  it("resets every target cover link, preserves metadata and deletes an unshared file", async () => {
    const book = await seedBook(db, { hitomi_id: "123" });
    await service.apply("phone", {
      mutationId: "reset-initial",
      baseVersion: 0,
      value: value(),
    });
    const image = await sharp({
      create: { width: 10, height: 10, channels: 3, background: "blue" },
    })
      .png()
      .toBuffer();
    const custom = await service.changeCover("hitomi:123", "Ignored", image);
    const file = path.join(directory, `${custom.value.coverHash}.image`);
    expect(await service.resetCover(["hitomi:123"], book.id)).toEqual([
      book.id,
    ]);
    expect(
      (await db("Book").where("id", book.id).first()).cover_path,
    ).toBeNull();
    expect(await service.get("hitomi:123")).toMatchObject({
      title: "Edited",
      coverHash: null,
      metadata: custom.value.metadata,
      version: custom.value.version + 1,
    });
    await expect(fs.stat(file)).rejects.toThrow();
  });
  it("clears both series cover keys and preserves files still used by another target", async () => {
    await seedBook(db, { hitomi_id: "123" });
    await service.apply("phone", {
      mutationId: "shared-initial",
      baseVersion: 0,
      value: value(),
    });
    const image = await sharp({
      create: { width: 10, height: 10, channels: 3, background: "green" },
    })
      .png()
      .toBuffer();
    const bookCover = await service.changeCover("hitomi:123", "Ignored", image);
    const seriesKey = seriesCoverPresentationKey("Series");
    const legacyKey = seriesPresentationKey("Series");
    await service.changeCover(seriesKey, "Series", image);
    await service.apply("phone", {
      mutationId: "legacy-cover",
      baseVersion: 0,
      value: { ...value(legacyKey), coverHash: bookCover.value.coverHash },
    });
    const [seriesId] = await db("SeriesCollection").insert({
      name: "Series",
      cover_image: path.join(directory, `${bookCover.value.coverHash}.image`),
    });
    await service.resetCover([seriesKey, legacyKey], undefined, seriesId);
    expect(
      (await db("SeriesCollection").where("id", seriesId).first()).cover_image,
    ).toBeNull();
    expect((await service.getSeries("Series")).coverPath).toBeNull();
    expect((await service.get("hitomi:123"))?.coverHash).toBe(
      bookCover.value.coverHash,
    );
    expect(await service.hasCover(bookCover.value.coverHash!)).toBe(true);
    await service.resetCover(["hitomi:123"]);
    expect(await service.hasCover(bookCover.value.coverHash!)).toBe(false);
  });
  it("clears custom paths when receiving a synced cover reset", async () => {
    const book = await seedBook(db, { hitomi_id: "123" });
    await db("Book")
      .where("id", book.id)
      .update({
        cover_path: path.join(
          directory,
          "presentation-covers",
          `${"a".repeat(64)}.image`,
        ),
      });
    await service.apply("phone", {
      mutationId: "synced-reset",
      baseVersion: 0,
      value: value(),
    });
    expect(
      (await db("Book").where("id", book.id).first()).cover_path,
    ).toBeNull();
  });
  it("resets once per request and rejects stale reset versions", async () => {
    await seedBook(db, { hitomi_id: "123" });
    await service.apply("phone", {
      mutationId: "reset-version-initial",
      baseVersion: 0,
      value: value(),
    });
    const image = await sharp({
      create: { width: 10, height: 10, channels: 3, background: "yellow" },
    })
      .png()
      .toBuffer();
    const cover = await service.changeCover("hitomi:123", "Ignored", image);
    const request = {
      deviceId: "synthetic-device",
      mutationId: "synthetic-reset",
      versions: [cover.value.version],
    };
    await service.resetCover(["hitomi:123"], undefined, undefined, request);
    const version = (await service.get("hitomi:123"))!.version;
    await service.resetCover(["hitomi:123"], undefined, undefined, request);
    expect((await service.get("hitomi:123"))!.version).toBe(version);
    const newer = await service.changeCover("hitomi:123", "Ignored", image);
    await service.resetCover(["hitomi:123"], undefined, undefined, request);
    expect((await service.get("hitomi:123"))!.coverHash).toBe(
      newer.value.coverHash,
    );
    await expect(
      service.resetCover(["hitomi:123"], undefined, undefined, {
        ...request,
        mutationId: "another-reset",
      }),
    ).rejects.toThrow("Cover changed");
  });
  afterAll(async () => {
    await db.destroy();
    await fs.rm(directory, { recursive: true, force: true });
  });

  it("publishes legacy title edits through the metadata feed without replacing tags", async () => {
    const book = await seedBook(db, { hitomi_id: "123" });
    await service.apply("phone", {
      mutationId: "metadata",
      baseVersion: 0,
      value: value(),
    });
    const current = await db("Book").where("id", book.id).first();
    await new DesktopCompanionSyncService(db).applyMutations("old-client", [
      {
        mutationId: "rename",
        bookSyncId: current.sync_id,
        baseVersion: current.state_version,
        customTitle: "Legacy renamed",
      },
    ]);
    const snapshot = (await service.changes()).values[0];
    expect(snapshot.title).toBe("Legacy renamed");
    expect(snapshot.metadata.series).toEqual(["Original IP"]);
    expect(snapshot.version).toBe(2);
  });

  it("applies once, reports conflicts and preserves separate episode membership", async () => {
    const book = await seedBook(db, { hitomi_id: "123" });
    const edit = { mutationId: "first", baseVersion: 0, value: value() };
    const first = await service.apply("phone", edit);
    expect(first.status).toBe("applied");
    expect((await service.apply("phone", edit)).status).toBe("already_applied");
    await expect(
      service.apply("phone", {
        ...edit,
        value: { ...edit.value, title: "Different" },
      }),
    ).rejects.toThrow("reused");
    expect(
      (await service.apply("pc", { ...edit, mutationId: "other" })).status,
    ).toBe("conflict");
    const stored = await db("Book").where("id", book.id).first();
    expect(stored).toMatchObject({
      title: "Edited",
      custom_title: "Edited",
      published_date: "2026-10-01",
      series_collection_id: null,
    });
    expect(await db("Tag").pluck("name")).toEqual(["webtoon"]);
    expect(first.value.metadata.tags).toEqual([]);
    expect((await service.changes()).values).toHaveLength(1);
  });

  it("stores online edits before import, preserves them on rescan, and captures desktop edits", async () => {
    const first = await service.apply("phone", {
      mutationId: "online",
      baseVersion: 0,
      value: value(),
    });
    expect(await db("Book").count("id as n").first()).toMatchObject({ n: 0 });
    const book = await seedBook(db, { hitomi_id: "123", title: "Raw scan" });
    await db.transaction((trx) => service.preserveScannedBook(trx, book.id));
    expect((await db("Book").where("id", book.id).first()).title).toBe(
      "Edited",
    );
    await db.transaction(async (trx) => {
      await trx("Book")
        .where("id", book.id)
        .update({ title: "PC edit", custom_title: "PC edit" });
      await service.captureDesktopEdit(book.id, trx);
    });
    const delta = await service.changes(first.value.revision, 1);
    expect(delta.values[0]).toMatchObject({
      title: "PC edit",
      version: 2,
      metadata: { tags: [] },
    });
    expect(delta.hasMore).toBe(false);
  });

  it("serializes simultaneous same-base edits and pages changes without losing edits", async () => {
    const results = await Promise.all(
      ["a", "b"].map((mutationId) =>
        service.apply(mutationId, {
          mutationId,
          baseVersion: 0,
          value: value(),
        }),
      ),
    );
    expect(results.map((result) => result.status).sort()).toEqual([
      "applied",
      "conflict",
    ]);
    await service.apply("a", {
      mutationId: "second",
      baseVersion: 0,
      value: value("hitomi:456"),
    });
    const first = await service.changes(0, 1);
    expect(first.hasMore).toBe(true);
    expect((await service.changes(first.cursor, 1)).values[0].key).toBe(
      "hitomi:456",
    );
  });

  it("validates binary covers and keeps content-addressed files immutable", async () => {
    const bytes = await sharp({
      create: { width: 10, height: 20, channels: 3, background: "blue" },
    })
      .png()
      .toBuffer();
    const hash = createHash("sha256").update(bytes).digest("hex");
    await Promise.all([
      service.putCover(hash, bytes),
      service.putCover(hash, bytes),
    ]);
    expect((await service.getCover(hash))?.contentType).toBe("image/png");
    await expect(service.putCover("a".repeat(64), bytes)).rejects.toThrow();
    await expect(service.putCover("../escape", bytes)).rejects.toThrow();
    const invalid = Buffer.from("not an image");
    await expect(
      service.putCover(
        createHash("sha256").update(invalid).digest("hex"),
        invalid,
      ),
    ).rejects.toThrow();
    const edited = { ...value(), coverHash: hash };
    await service.apply("phone", {
      mutationId: "cover",
      baseVersion: 0,
      value: edited,
    });
    const book = await seedBook(db, { hitomi_id: "123" });
    await db.transaction((trx) => service.preserveScannedBook(trx, book.id));
    expect((await db("Book").where("id", book.id).first()).cover_path).toBe(
      path.join(directory, `${hash}.image`),
    );
  });

  it("applies chosen page JPEGs and external PNGs to existing books and detects their MIME despite the image extension", async () => {
    const book = await seedBook(db, { hitomi_id: "123" });
    let version = 0;
    for (const format of ["jpeg", "png"] as const) {
      const bytes = await sharp({
        create: { width: 16, height: 24, channels: 3, background: "blue" },
      })
        .toFormat(format)
        .toBuffer();
      const hash = createHash("sha256").update(bytes).digest("hex");
      await service.putCover(hash, bytes);
      const result = await service.apply("synthetic-phone", {
        mutationId: `cover-${format}`,
        baseVersion: version,
        value: { ...value(), coverHash: hash },
      });
      version = result.value.version;
      expect((await db("Book").where("id", book.id).first()).cover_path).toBe(
        path.join(directory, `${hash}.image`),
      );
      const cover = await service.getCover(hash);
      expect(cover?.contentType).toBe(`image/${format}`);
      const chunks: Buffer[] = [];
      for await (const chunk of cover!.stream) chunks.push(Buffer.from(chunk));
      expect(Buffer.concat(chunks)).toEqual(bytes);
    }
  });

  it("keeps series metadata and covers independent from episodes and round-trips PC/phone versions", async () => {
    const name = "Synthetic Series";
    const key = seriesPresentationKey(name);
    expect(key).toBe(
      "sync:series_" + createHash("sha256").update(name).digest("hex"),
    );
    expect(seriesPresentationKey(name + " ")).not.toBe(key);
    const book = await seedBook(db, {
      sync_id: key.slice(5),
      title: "Episode",
    });
    const bytes = await sharp({
      create: { width: 8, height: 12, channels: 3, background: "blue" },
    })
      .png()
      .toBuffer();
    const hash = createHash("sha256").update(bytes).digest("hex");
    await service.putCover(hash, bytes);
    await service.apply("phone", {
      mutationId: "series-cover",
      baseVersion: 0,
      value: { ...value(seriesCoverPresentationKey(name)), coverHash: hash },
    });
    const pc = await service.apply("desktop", {
      mutationId: "series-edit",
      baseVersion: 0,
      value: { ...value(key), title: "PC Series" },
    });
    expect(await service.getSeries(name)).toMatchObject({
      display_title: "PC Series",
      coverPath: path.join(directory, hash + ".image"),
    });
    expect((await db("Book").where("id", book.id).first()).title).toBe(
      "Episode",
    );
    expect(
      (
        await service.apply("phone", {
          mutationId: "stale-series",
          baseVersion: 0,
          value: value(key),
        })
      ).status,
    ).toBe("conflict");
    const phone = await service.apply("phone", {
      mutationId: "fresh-series",
      baseVersion: pc.value.version,
      value: { ...pc.value, title: "Phone Series" },
    });
    expect((await service.changes(pc.value.revision)).values).toEqual([
      phone.value,
    ]);
    expect((await service.getSeries(name)).coverPath).toBe(
      path.join(directory, hash + ".image"),
    );
  });

  it("rejects malformed identities and overlong fields while allowing explicit empty facets", () => {
    const valid = { mutationId: "valid", baseVersion: 0, value: value() };
    expect(parsePresentationMutation(valid)?.value.metadata.tags).toEqual([]);
    expect(parsePresentationMutation({ ...valid, baseVersion: -1 })).toBeNull();
    expect(
      parsePresentationMutation({
        ...valid,
        value: { ...valid.value, key: "sync:../../file" },
      }),
    ).toBeNull();
    expect(
      parsePresentationMutation({
        ...valid,
        value: { ...valid.value, title: "x".repeat(501) },
      }),
    ).toBeNull();
  });
});
