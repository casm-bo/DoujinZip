import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Knex } from "knex";
import { createWriteStream } from "fs";
import fs from "fs/promises";
import os from "os";
import path from "path";
import archiver from "archiver";
import fg from "fast-glob";
import { getLibraryScanSnapshot } from "../../../src/main/services/libraryScanJournal.js";
import {
  cleanupMissingBooks,
  forgetBooksUnderPath,
  handleRescanLibraryFolder,
  isPathAccessible,
  markBooksOfflineUnderPath,
  restoreBooksOnlineUnderPath,
  scanDirectory,
  scanFile,
  refreshLibraryContent,
} from "../../../src/main/handlers/directoryHandler.js";

// electron 모듈 모킹
vi.mock("electron", () => ({
  app: { getPath: () => "/mock/userData", getAppPath: () => "" },
  ipcMain: { handle: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
  shell: {},
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
}));

vi.mock("../../../src/main/services/libraryScanJournal.js", () => ({
  getLibraryScanSnapshot: vi.fn(),
}));

import { BrowserWindow } from "electron";

// console mock (main.ts에서 export)
vi.mock("../../../src/main/main.js", () => ({
  console: { log: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

// 썸네일 핸들러 mock (워커 스레드 실행 방지)
vi.mock("../../../src/main/handlers/thumbnailHandler.js", () => ({
  generateThumbnailForBook: vi.fn(async () => null),
  handleGenerateThumbnail: vi.fn(async () => ({ success: true })),
}));

// 시리즈 감지 핸들러 mock (워커 스레드 실행 방지)
vi.mock("../../../src/main/handlers/seriesCollectionHandler.js", () => ({
  getPrefixIndex: vi.fn(() => ({})), // truthy 반환 → rebuild 생략
  handleAutoDetectSeriesForBook: vi.fn(async () => ({ matched: false })),
  rebuildPrefixIndex: vi.fn(async () => {}),
}));

// DB 모듈을 인메모리 DB로 교체 (getter 패턴)
const dbRef: { current: Knex | null } = { current: null };
vi.mock("../../../src/main/db/index.js", () => ({
  get default() {
    return dbRef.current!;
  },
}));

import {
  createTestDb,
  linkBookArtist,
  linkBookTag,
  seedArtist,
  seedBook,
  seedTag,
  truncateAll,
} from "../../../src/main/db/test-utils.js";

let db: Knex;

async function writeTestArchive(
  filePath: string,
  info = "제목: Android import",
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const output = createWriteStream(filePath);
    const archive = archiver("zip");
    output.once("close", resolve);
    output.once("error", reject);
    archive.once("error", reject);
    archive.pipe(output);
    archive.append(Buffer.from("image"), { name: "001.jpg" });
    archive.append(info, { name: "info.txt" });
    void archive.finalize();
  });
}

describe("오프라인 라이브러리 보존", () => {
  beforeAll(async () => {
    db = await createTestDb();
    dbRef.current = db;
  });

  beforeEach(async () => {
    await truncateAll(db);
  });

  afterAll(async () => {
    await db.destroy();
  });

  it("refreshes changed content without altering metadata or rescanning unchanged books", async () => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), "refresh-content-"));
    try {
      await fs.writeFile(path.join(folder, "1.jpg"), "first");
      const id = await scanFile(folder);
      const original = await db("Book").where("id", id).first();
      expect(original.content_revision).toBe(1);
      expect((await refreshLibraryContent()).success).toBe(true);
      expect((await db("Book").where("id", id).first()).content_token).toBe(
        original.content_token,
      );
      await fs.writeFile(path.join(folder, "2.jpg"), "added");
      expect((await refreshLibraryContent()).success).toBe(true);
      const updated = await db("Book").where("id", id).first();
      expect(updated.content_revision).toBe(2);
      expect(updated.page_count).toBe(2);
      expect(updated.title).toBe(original.title);
      await fs.rm(folder, { recursive: true });
      expect((await refreshLibraryContent()).success).toBe(false);
      expect(await db("Book").where("id", id).first()).toEqual(updated);
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });

  it("keeps an existing gallery identity when all images are removed", async () => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), "empty-content-"));
    try {
      await fs.writeFile(path.join(folder, "1.jpg"), "image");
      const id = await scanFile(folder);
      const original = await db("Book").where("id", id).first();
      await db("Book").where("id", id).update({ is_favorite: true });
      await fs.unlink(path.join(folder, "1.jpg"));
      expect(await scanFile(folder)).toBe(id);
      const updated = await db("Book").where("id", id).first();
      expect(updated.page_count).toBe(0);
      expect(updated.content_revision).toBe(original.content_revision + 1);
      expect(updated.sync_id).toBe(original.sync_id);
      expect(updated.is_favorite).toBe(1);
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });

  describe("마이그레이션", () => {
    it("Book 테이블에 is_offline 컬럼이 기본값 0으로 존재해야 함", async () => {
      const book = await seedBook(db, { path: "C:\\lib\\book1" });
      expect(book.is_offline).toBe(0);
    });
  });

  describe("Android import identity", () => {
    let tmpDir: string;

    beforeEach(async () => {
      tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "android-import-"));
    });

    afterEach(async () => {
      await fs.rm(tmpDir, { recursive: true, force: true });
    });

    it("uses the authenticated sync ID when the archive has no UUID", async () => {
      const archivePath = path.join(tmpDir, "book.cbz");
      const syncId = "123e4567-e89b-42d3-a456-426614174000";
      await writeTestArchive(archivePath);

      await scanFile(archivePath, syncId);

      const stored = await db("Book").where("path", archivePath).first();
      expect(stored.sync_id).toBe(syncId);
    });

    it("relocates an offline copy instead of creating another logical book", async () => {
      const archivePath = path.join(tmpDir, "restored.cbz");
      const syncId = "123e4567-e89b-42d3-a456-426614174001";
      const existing = await seedBook(db, {
        path: path.join(tmpDir, "missing.cbz"),
        sync_id: syncId,
        is_offline: true,
      });
      await writeTestArchive(archivePath);

      await scanFile(archivePath, syncId);

      const copies = await db("Book").where("sync_id", syncId);
      expect(copies).toHaveLength(1);
      expect(copies[0]).toMatchObject({
        id: existing.id,
        path: archivePath,
        is_offline: 0,
      });
    });

    it("consolidates an already indexed destination with its missing UUID source", async () => {
      const archivePath = path.join(tmpDir, "moved.cbz");
      const syncId = "123e4567-e89b-42d3-a456-426614174002";
      const source = await seedBook(db, {
        path: path.join(tmpDir, "missing.cbz"),
        sync_id: syncId,
        current_page: 7,
        is_favorite: true,
        state_version: 3,
      });
      await writeTestArchive(archivePath);
      await seedBook(db, {
        path: archivePath,
        sync_id: syncId,
        state_version: 0,
      });

      await scanFile(archivePath, syncId);

      const copies = await db("Book").where("sync_id", syncId);
      expect(copies).toHaveLength(1);
      expect(copies[0]).toMatchObject({
        id: source.id,
        path: archivePath,
        current_page: 7,
        is_favorite: 1,
      });
    });

    it("keeps a UUID copy when the old storage root is unavailable", async () => {
      const archivePath = path.join(tmpDir, "local.cbz");
      const syncId = "123e4567-e89b-42d3-a456-426614174003";
      await seedBook(db, {
        path: "Z:\\offline-library\\book.cbz",
        sync_id: syncId,
        is_offline: true,
      });
      await writeTestArchive(archivePath);

      await scanFile(archivePath, syncId);

      expect(await db("Book").where("sync_id", syncId)).toHaveLength(2);
    });
  });

  describe("Hitomi ID identity", () => {
    let tmpDir: string;

    beforeEach(async () => {
      tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "hitomi-identity-"));
    });

    afterEach(async () => {
      await fs.rm(tmpDir, { recursive: true, force: true });
    });

    it("moves a missing book record to the new path and preserves its state", async () => {
      const archivePath = path.join(tmpDir, "renamed.cbz");
      const existing = await seedBook(db, {
        path: path.join(tmpDir, "missing.cbz"),
        hitomi_id: "3713170",
        current_page: 9,
        is_favorite: true,
      });
      await writeTestArchive(archivePath, "제목: moved\n갤러리 넘버: 3713170");

      await scanFile(archivePath);

      const copies = await db("Book").where("hitomi_id", "3713170");
      expect(copies).toHaveLength(1);
      expect(copies[0]).toMatchObject({
        id: existing.id,
        path: archivePath,
        current_page: 9,
        is_favorite: 1,
      });
    });

    it("keeps both copies when both paths still exist", async () => {
      const originalPath = path.join(tmpDir, "original.cbz");
      const copyPath = path.join(tmpDir, "copy.cbz");
      await writeTestArchive(originalPath, "갤러리 넘버: 2994679");
      await writeTestArchive(copyPath, "갤러리 넘버: 2994679");
      await seedBook(db, {
        path: originalPath,
        hitomi_id: "2994679",
      });

      await scanFile(copyPath);

      expect(await db("Book").where("hitomi_id", "2994679")).toHaveLength(2);
    });

    it("records supplied downloader metadata even without info.txt", async () => {
      const archivePath = path.join(tmpDir, "no-info.cbz");
      await writeTestArchive(archivePath, "제목: fallback");

      await scanFile(archivePath, undefined, "soft", {
        hitomi_id: "1234567",
        title: "API title",
        artists: [{ name: "API artist" }],
      });

      const stored = await db("Book").where("path", archivePath).first();
      expect(stored).toMatchObject({
        hitomi_id: "1234567",
        title: "API title",
      });
      const artist = await db("Artist").where("name", "API_artist").first();
      expect(
        await db("BookArtist")
          .where({ book_id: stored.id, artist_id: artist.id })
          .first(),
      ).toBeTruthy();
    });
  });

  describe("metadata rescan modes", () => {
    let tmpDir: string;

    beforeEach(async () => {
      tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "metadata-rescan-"));
    });

    afterEach(async () => {
      await fs.rm(tmpDir, { recursive: true, force: true });
    });

    it("soft mode preserves edits and merges missing relationships", async () => {
      const archivePath = path.join(tmpDir, "soft.cbz");
      await writeTestArchive(
        archivePath,
        "제목: info title\n태그: info tag\n갤러리 넘버: 12345",
      );
      const book = await seedBook(db, {
        path: archivePath,
        title: "edited title",
        hitomi_id: null,
      });
      const editedArtist = await seedArtist(db, "edited artist");
      const editedTag = await seedTag(db, "edited tag");
      await linkBookArtist(db, book.id, editedArtist.id);
      await linkBookTag(db, book.id, editedTag.id);

      await scanFile(archivePath, undefined, "soft");

      const stored = await db("Book").where("id", book.id).first();
      expect(stored).toMatchObject({
        title: "edited title",
        hitomi_id: "12345",
      });
      const artists = await db("BookArtist").where("book_id", book.id);
      const tags = await db("BookTag").where("book_id", book.id);
      expect(artists).toHaveLength(1);
      expect(tags).toHaveLength(2);
    });

    it("hard mode replaces metadata and clears absent values", async () => {
      const archivePath = path.join(tmpDir, "hard.cbz");
      await writeTestArchive(archivePath, "제목: info title\n태그: info tag");
      const book = await seedBook(db, {
        path: archivePath,
        title: "edited title",
        hitomi_id: "edited id",
        type: "edited type",
      });
      const editedArtist = await seedArtist(db, "edited artist");
      const editedTag = await seedTag(db, "edited tag");
      await linkBookArtist(db, book.id, editedArtist.id);
      await linkBookTag(db, book.id, editedTag.id);

      await scanFile(archivePath, undefined, "hard");

      const stored = await db("Book").where("id", book.id).first();
      expect(stored).toMatchObject({
        title: "info title",
        hitomi_id: null,
        type: null,
      });
      expect(await db("BookArtist").where("book_id", book.id)).toHaveLength(0);
      expect(await db("BookTag").where("book_id", book.id)).toHaveLength(1);
    });

    it("directory scans apply the selected metadata mode", async () => {
      const bookPath = path.join(tmpDir, "folder-book");
      await fs.mkdir(bookPath);
      await fs.writeFile(path.join(bookPath, "001.jpg"), "image");
      await fs.writeFile(path.join(bookPath, "info.txt"), "제목: disk title");
      const book = await seedBook(db, {
        path: bookPath,
        title: "edited title",
        hitomi_id: "edited id",
      });

      await scanDirectory(tmpDir, {
        force: true,
        preserveMissingSyncIds: true,
        metadataMode: "hard",
      });

      const stored = await db("Book").where("id", book.id).first();
      expect(stored).toMatchObject({ title: "disk title", hitomi_id: null });
    });
  });

  describe("isPathAccessible", () => {
    it("존재하는 폴더는 true", async () => {
      expect(await isPathAccessible(os.tmpdir())).toBe(true);
    });

    it("존재하지 않는 폴더는 false", async () => {
      expect(await isPathAccessible("Z:\\존재하지않는\\폴더\\경로")).toBe(
        false,
      );
    });
  });

  describe("markBooksOfflineUnderPath", () => {
    it("해당 경로 하위 책만 오프라인 처리하고 개수를 반환", async () => {
      await seedBook(db, { path: "C:\\extlib\\book1" });
      await seedBook(db, { path: "C:\\extlib\\book2" });
      await seedBook(db, { path: "D:\\other\\book3" });

      const count = await markBooksOfflineUnderPath("C:\\extlib");

      expect(count).toBe(2);
      const offline = await db("Book").where("is_offline", true);
      expect(offline).toHaveLength(2);
      const other = await db("Book").where("path", "D:\\other\\book3").first();
      expect(other.is_offline).toBe(0);
    });
  });

  describe("restoreBooksOnlineUnderPath", () => {
    it("해당 경로 하위의 오프라인 책을 온라인으로 복귀", async () => {
      await seedBook(db, { path: "C:\\extlib\\book1", is_offline: true });
      await seedBook(db, { path: "D:\\other\\book2", is_offline: true });

      await restoreBooksOnlineUnderPath("C:\\extlib");

      const book1 = await db("Book").where("path", "C:\\extlib\\book1").first();
      const book2 = await db("Book").where("path", "D:\\other\\book2").first();
      expect(book1.is_offline).toBe(0);
      expect(book2.is_offline).toBe(1); // 다른 경로는 영향 없음
    });
  });

  describe("scanDirectory — 루트 접근 불가 가드", () => {
    it("루트가 없으면 삭제하지 않고 전부 오프라인 마킹 후 조기 반환", async () => {
      const missingRoot = "Z:\\분리된외장하드\\library";
      await seedBook(db, { path: `${missingRoot}\\book1` });
      await seedBook(db, { path: `${missingRoot}\\book2` });

      const result = await scanDirectory(missingRoot);

      expect(result.offline).toBe(true);
      expect(result.offlineCount).toBe(2);
      expect(result.deleted).toBe(0);
      const books = await db("Book").select("*");
      expect(books).toHaveLength(2); // 삭제되지 않음
      expect(books.every((b) => b.is_offline === 1)).toBe(true);
    });
  });

  describe("scanDirectory — 루트 접근 가능 시 온라인 복귀", () => {
    let tmpDir: string;

    beforeEach(async () => {
      tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "offline-test-"));
    });

    afterEach(async () => {
      await fs.rm(tmpDir, { recursive: true, force: true });
    });

    it("records scan completion for an empty library and a no-op refresh", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const first = "2026-12-17T08:00:00.000Z";
        vi.setSystemTime(new Date(first));
        await scanDirectory(tmpDir);
        expect(
          await db("LibraryScanHistory").where("folder", tmpDir).first(),
        ).toMatchObject({
          last_scanned_at: first,
        });

        const latest = "2026-12-17T09:00:00.000Z";
        vi.setSystemTime(new Date(latest));
        expect(await handleRescanLibraryFolder(tmpDir, true)).toMatchObject({
          success: true,
          added: 0,
        });
        expect(
          await db("LibraryScanHistory").where("folder", tmpDir).first(),
        ).toMatchObject({
          last_scanned_at: latest,
        });

        const missing = path.join(tmpDir, "missing");
        expect(await scanDirectory(missing)).toMatchObject({ offline: true });
        expect(
          await db("LibraryScanHistory").where("folder", missing).first(),
        ).toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    });

    it("imports new archives and image folders without refreshing registered paths", async () => {
      const existingPath = path.join(tmpDir, "existing.cbz");
      const missingPath = path.join(tmpDir, "missing.cbz");
      await writeTestArchive(existingPath);
      const existingId = await scanFile(existingPath);
      const existing = await db("Book").where("id", existingId).first();
      await seedBook(db, { path: missingPath });

      await writeTestArchive(existingPath, "제목: Changed");
      const nestedFolder = path.join(tmpDir, "nested", "images");
      await fs.mkdir(nestedFolder, { recursive: true });
      await fs.writeFile(path.join(nestedFolder, "001.jpg"), "image");
      const newArchive = path.join(tmpDir, "new.zip");
      await writeTestArchive(newArchive);

      const walk = vi.spyOn(fg, "stream");
      try {
        expect(await handleRescanLibraryFolder(tmpDir, true)).toMatchObject({
          success: true,
          added: 2,
          updated: 0,
          deleted: 0,
        });
        expect(walk).toHaveBeenCalledTimes(1);
      } finally {
        walk.mockRestore();
      }
      expect(await db("Book").where("id", existingId).first()).toEqual(
        existing,
      );
      expect(await db("Book").pluck("path")).toEqual(
        expect.arrayContaining([
          existingPath,
          missingPath,
          nestedFolder,
          newArchive,
        ]),
      );
      expect(await handleRescanLibraryFolder(tmpDir, true)).toMatchObject({
        success: true,
        added: 0,
        updated: 0,
        deleted: 0,
      });
    });

    it("suggests a series for new numbered image folders without creating it", async () => {
      const parent = path.join(tmpDir, "Collection");
      const first = path.join(parent, "Moonlight 1권");
      const second = path.join(parent, "Moonlight 2권");
      const other = path.join(tmpDir, "Other", "Moonlight 3권");
      const different = path.join(parent, "Moonlight 3권.zip");
      for (const folder of [first, second, other]) {
        await fs.mkdir(folder, { recursive: true });
        await fs.writeFile(path.join(folder, "001.jpg"), "image");
      }
      await writeTestArchive(different);
      const firstId = await scanFile(first);

      const result = await handleRescanLibraryFolder(tmpDir, true);
      const secondBook = await db("Book").where("path", second).first();
      expect(result).toMatchObject({
        success: true,
        added: 3,
        seriesSuggestions: [
          {
            name: "Moonlight",
            books: [
              { id: firstId, title: "Moonlight 1권" },
              { id: secondBook.id, title: "Moonlight 2권" },
            ],
          },
        ],
      });
      expect(await db("SeriesCollection").select("id")).toEqual([]);
      expect(secondBook.series_collection_id).toBeNull();
      expect(await handleRescanLibraryFolder(tmpDir, true)).toMatchObject({
        added: 0,
      });
    });

    it("proposes numbered CBZ books by parent folder and only new volumes for an existing series", async () => {
      const folder = path.join(tmpDir, "webtoon", "Gallery 1");
      await fs.mkdir(folder, { recursive: true });
      for (const name of ["chapter 2.cbz", "chapter 1.cbz"]) {
        await writeTestArchive(path.join(folder, name));
      }
      await writeTestArchive(path.join(tmpDir, "new_gallary.cbz"));
      const first = await handleRescanLibraryFolder(tmpDir, true);
      const chapters = first.seriesSuggestions?.[0].books ?? [];
      const bookIds = await Promise.all(
        ["chapter 1.cbz", "chapter 2.cbz"].map(
          async (name) =>
            (await db("Book").where("path", path.join(folder, name)).first())
              .id,
        ),
      );
      expect(first.seriesSuggestions).toHaveLength(1);
      expect(first.seriesSuggestions?.[0].name).toBe("Gallery 1");
      expect(chapters.map(({ id }) => id)).toEqual(bookIds);
      expect(await db("SeriesCollection").select("id")).toEqual([]);

      const [seriesId] = await db("SeriesCollection").insert({
        name: "Existing Gallery",
      });
      await db("Book")
        .whereIn("id", bookIds)
        .update({ series_collection_id: seriesId });
      const chapter13 = path.join(folder, "chapter 13.cbz");
      await writeTestArchive(chapter13);
      const next = await handleRescanLibraryFolder(tmpDir, true);
      const added = await db("Book").where("path", chapter13).first();
      expect(next.seriesSuggestions).toEqual([
        {
          seriesId,
          name: "Existing Gallery",
          books: [{ id: added.id, title: added.title }],
        },
      ]);
      expect(added.series_collection_id).toBeNull();
    });

    it("uses the journal paths without running a full scan or restoring missing books", async () => {
      const unchanged = path.join(tmpDir, "unchanged.cbz");
      const added = path.join(tmpDir, "added [1].zip");
      const missing = path.join(tmpDir, "missing.cbz");
      await writeTestArchive(unchanged);
      await writeTestArchive(added);
      await seedBook(db, { path: missing, is_offline: true });
      const save = vi.fn();
      const read = vi.mocked(getLibraryScanSnapshot);
      read.mockResolvedValueOnce({ changedPaths: [added], save });
      const result = await handleRescanLibraryFolder(tmpDir, false, true);

      expect(read).toHaveBeenCalledWith(tmpDir, false);
      expect(result).toMatchObject({
        success: true,
        usedFastScan: true,
        added: 1,
        deleted: 0,
      });
      expect(await db("Book").where("path", added).first()).toBeDefined();
      expect(await db("Book").where("path", unchanged).first()).toBeUndefined();
      expect(await db("Book").where("path", missing).first()).toMatchObject({
        is_offline: 1,
      });
      expect(save).toHaveBeenCalledWith(true);

      read.mockResolvedValueOnce({ changedPaths: null, save });
      expect(
        await handleRescanLibraryFolder(tmpDir, false, true),
      ).toMatchObject({
        success: true,
        usedFastScan: false,
        added: 1,
        deleted: 0,
      });
      expect(await db("Book").where("path", unchanged).first()).toBeDefined();
      expect(await db("Book").where("path", missing).first()).toMatchObject({
        is_offline: 1,
      });
    });

    it("디스크에 존재하는 오프라인 책은 온라인으로 복귀하고 삭제되지 않음", async () => {
      // 실제 책 폴더 생성 (이미지 1장)
      const bookDir = path.join(tmpDir, "book1");
      await fs.mkdir(bookDir);
      await fs.writeFile(path.join(bookDir, "001.jpg"), "fake-image");

      await seedBook(db, { path: bookDir, is_offline: true });

      const result = await scanDirectory(tmpDir);

      expect(result.offline).toBeFalsy();
      expect(result.deleted).toBe(0);
      const book = await db("Book").where("path", bookDir).first();
      expect(book).toBeDefined();
      expect(book.is_offline).toBe(0); // 온라인 복귀
    });

    it("루트는 정상인데 디스크에 없는 책은 기존처럼 삭제됨", async () => {
      const bookDir = path.join(tmpDir, "book1");
      await fs.mkdir(bookDir);
      await fs.writeFile(path.join(bookDir, "001.jpg"), "fake-image");

      await seedBook(db, { path: bookDir });
      await seedBook(db, { path: path.join(tmpDir, "지워진책") }); // 디스크에 없음

      const result = await scanDirectory(tmpDir);

      expect(result.deleted).toBe(1);
      const books = await db("Book").select("*");
      expect(books).toHaveLength(1);
      expect(books[0].path).toBe(bookDir);
    });

    it("읽기 오류가 난 기존 항목은 누락으로 삭제하지 않음", async () => {
      const archivePath = path.join(tmpDir, "broken.cbz");
      await fs.writeFile(archivePath, "not-a-zip");
      await seedBook(db, { path: archivePath });

      const result = await scanDirectory(tmpDir);

      expect(result.deleted).toBe(0);
      expect(await db("Book").where("path", archivePath).first()).toBeDefined();
    });
  });

  describe("file modification time scanning", () => {
    it("stores folder mtime without a meaningless folder size", async () => {
      const tempRoot = await fs.mkdtemp(
        path.join(os.tmpdir(), "mtime-folder-"),
      );
      try {
        const bookPath = path.join(tempRoot, "book");
        await fs.mkdir(bookPath);
        await fs.writeFile(path.join(bookPath, "001.jpg"), "image");

        await scanDirectory(tempRoot);

        const stat = await fs.stat(bookPath);
        const book = await db("Book").where("path", bookPath).first();
        expect(book.file_mtime).toBe(stat.mtimeMs);
        expect(book.file_size).toBeNull();
      } finally {
        await fs.rm(tempRoot, { recursive: true, force: true });
      }
    });

    it("stores archive mtime and size during an individual scan", async () => {
      const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "mtime-file-"));
      try {
        const archivePath = path.join(tempRoot, "book.cbz");
        await writeTestArchive(archivePath);

        await scanFile(archivePath);

        const stat = await fs.stat(archivePath);
        const book = await db("Book").where("path", archivePath).first();
        expect(book.file_mtime).toBe(stat.mtimeMs);
        expect(book.file_size).toBe(stat.size);
      } finally {
        await fs.rm(tempRoot, { recursive: true, force: true });
      }
    });
  });

  describe("forgetBooksUnderPath", () => {
    it("실제 파일은 유지하고 앱 기록만 제거", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "forget-test-"));
      try {
        const bookDir = path.join(tmpDir, "book");
        await fs.mkdir(bookDir);
        await fs.writeFile(path.join(bookDir, "001.jpg"), "image");
        const book = await seedBook(db, { path: bookDir });
        await db("BookHistory").insert({
          book_id: book.id,
          viewed_at: new Date().toISOString(),
        });

        const removed = await forgetBooksUnderPath(tmpDir);

        expect(removed).toBe(1);
        expect(await db("Book").where("id", book.id).first()).toBeUndefined();
        expect(await db("BookHistory").where("book_id", book.id)).toHaveLength(
          0,
        );
        await expect(fs.stat(bookDir)).resolves.toBeDefined();
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe("오프라인/온라인 전환 시 UI 즉시 갱신 브로드캐스트", () => {
    // 가짜 렌더러 창: webContents.send 호출 여부로 브로드캐스트 검증
    let sendSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      sendSpy = vi.fn();
      vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([
        { webContents: { send: sendSpy } } as unknown as Electron.BrowserWindow,
      ]);
    });

    afterEach(() => {
      vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([]);
    });

    it("오프라인 마킹 시 books-updated를 브로드캐스트", async () => {
      await seedBook(db, { path: "C:\\extlib\\book1" });

      await markBooksOfflineUnderPath("C:\\extlib");

      expect(sendSpy).toHaveBeenCalledWith("books-updated");
    });

    it("온라인 복귀 시 books-updated를 브로드캐스트", async () => {
      await seedBook(db, { path: "C:\\extlib\\book1", is_offline: true });

      await restoreBooksOnlineUnderPath("C:\\extlib");

      expect(sendSpy).toHaveBeenCalledWith("books-updated");
    });

    it("변경된 책이 없으면 브로드캐스트하지 않음", async () => {
      await markBooksOfflineUnderPath("C:\\빈경로");
      await restoreBooksOnlineUnderPath("C:\\빈경로");

      expect(sendSpy).not.toHaveBeenCalledWith("books-updated");
    });
  });

  describe("cleanupMissingBooks — 삭제 직전 재확인", () => {
    it("루트가 접근 가능하면 미발견 책을 삭제", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "cleanup-test-"));
      try {
        await seedBook(db, { path: path.join(tmpDir, "남는책") });
        await seedBook(db, { path: path.join(tmpDir, "지워진책") });

        const found = new Set([path.join(tmpDir, "남는책")]);
        const result = await cleanupMissingBooks(tmpDir, found);

        expect(result.offline).toBe(false);
        expect(result.deleted).toBe(1);
        const books = await db("Book").select("*");
        expect(books).toHaveLength(1);
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("루트가 접근 불가면(스캔 도중 분리) 삭제를 건너뛰고 오프라인 마킹", async () => {
      const missingRoot = "Z:\\스캔도중분리됨";
      await seedBook(db, { path: `${missingRoot}\\book1` });

      const result = await cleanupMissingBooks(missingRoot, new Set());

      expect(result.offline).toBe(true);
      expect(result.deleted).toBe(0);
      const book = await db("Book").first();
      expect(book.is_offline).toBe(1);
    });
  });

  describe("moved-book cleanup ordering", () => {
    it("merges a missing source into an already indexed UUID destination", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "move-order-"));
      const sourceRoot = path.join(tmpDir, "testing");
      const destinationRoot = path.join(tmpDir, "library");
      await fs.mkdir(sourceRoot);
      await fs.mkdir(destinationRoot);

      try {
        const syncId = "123e4567-e89b-42d3-a456-426614174099";
        const source = await seedBook(db, {
          path: path.join(sourceRoot, "moved.cbz"),
          sync_id: syncId,
          current_page: 7,
          is_favorite: true,
          state_version: 3,
        });
        const destinationPath = path.join(destinationRoot, "moved.cbz");
        await writeTestArchive(destinationPath);
        const destination = await seedBook(db, {
          path: destinationPath,
          sync_id: syncId,
          state_version: 0,
        });
        await db("BookHistory").insert({
          book_id: source.id,
          viewed_at: new Date().toISOString(),
          current_page: 7,
        });

        const result = await cleanupMissingBooks(sourceRoot, new Set());

        expect(result.deleted).toBe(1);
        const copies = await db("Book").where("sync_id", syncId);
        expect(copies).toHaveLength(1);
        expect(copies[0]).toMatchObject({
          id: destination.id,
          path: destinationPath,
          current_page: 7,
          is_favorite: 1,
          state_version: 3,
        });
        expect(
          await db("BookHistory").where("book_id", destination.id),
        ).toHaveLength(1);
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("preserves UUID state until a destination is scanned", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "move-first-"));
      const sourceRoot = path.join(tmpDir, "testing");
      const destinationRoot = path.join(tmpDir, "library");
      await fs.mkdir(sourceRoot);
      await fs.mkdir(destinationRoot);

      try {
        const syncId = "123e4567-e89b-42d3-a456-426614174100";
        const source = await seedBook(db, {
          path: path.join(sourceRoot, "moved.cbz"),
          sync_id: syncId,
          current_page: 9,
          is_favorite: true,
          state_version: 4,
        });

        const cleanup = await cleanupMissingBooks(sourceRoot, new Set(), true);
        expect(cleanup.deleted).toBe(0);
        expect(await db("Book").where("id", source.id).first()).toMatchObject({
          is_offline: 1,
          current_page: 9,
        });

        const destinationPath = path.join(destinationRoot, "moved.cbz");
        await writeTestArchive(destinationPath);
        await scanFile(destinationPath, syncId);

        const copies = await db("Book").where("sync_id", syncId);
        expect(copies).toHaveLength(1);
        expect(copies[0]).toMatchObject({
          id: source.id,
          path: destinationPath,
          current_page: 9,
          is_favorite: 1,
          state_version: 4,
          is_offline: 0,
        });
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
