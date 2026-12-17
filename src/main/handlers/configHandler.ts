import crypto from "crypto";
import { app, BrowserWindow, dialog, ipcMain } from "electron";
import Store from "electron-store";
import { existsSync } from "fs";
import fs from "fs/promises";
import knex from "knex";
import os from "os";
import PQueue from "p-queue";
import path from "path";
import db, { closeDbConnection } from "../db/index.js";
import { filterLibraryPathRows } from "../utils/libraryPath.js";
import { DEFAULT_DOWNLOAD_PATTERN } from "../utils/index.js";
import {
  broadcastScanProgress,
  cleanupMissingBooks,
  forgetBooksUnderPath,
  markBooksOfflineUnderPath,
  scanDirectory,
} from "./directoryHandler.js";
import { handleGenerateThumbnail } from "./thumbnailHandler.js";
import type {
  LibraryScanProgress,
  MetadataRescanMode,
} from "../../types/ipc.js";
import {
  DEFAULT_GALLERY_BORDERS,
  isGalleryBorders,
  type GalleryBorders,
} from "../../types/galleryBorders.js";

// 라이브러리 뷰 설정 타입
export interface LibraryViewSettings {
  groupSeries?: boolean;
  sortBy: string;
  sortOrder: "asc" | "desc";
  readStatus: "all" | "read" | "unread";
  viewMode: "grid" | "list";
}

// 시리즈 감지 설정 타입
export interface SeriesDetectionSettings {
  minConfidence: number;
  minBooks: number;
}

// 시리즈 뷰 설정 타입
export interface SeriesViewSettings {
  sortBy: string;
  sortOrder: "asc" | "desc";
  viewMode: "grid" | "list";
}

// 설정 파일의 타입을 정의합니다.
export interface Config {
  theme?: "light" | "dark" | "auto";
  colorTheme?: string; // 모든 tweakcn 테마 지원
  galleryBorders?: GalleryBorders;
  autoLoadLibrary?: boolean;
  scanLibraryOnFocus?: boolean;
  libraryFolders?: string[];
  archivedLibraryFolders?: { path: string; removedAt: string }[];
  viewerReadingDirection?: "ltr" | "rtl" | "webtoon";
  viewerDoublePageView?: boolean;
  viewerAutoFitZoom?: boolean;
  viewerRestoreLastSession?: boolean;
  downloadPath?: string;
  downloaderLanguage?: string;
  downloadPattern?: string;
  createInfoTxtFile?: boolean;
  compressDownload?: boolean;
  compressFormat?: "cbz" | "zip";
  downloaderBlacklistTags?: string[];
  downloaderPopularity?: "" | "day" | "week" | "month" | "year";
  subscriptionEnabled?: boolean;
  capitalizeNames?: boolean;
  libraryViewSettings?: LibraryViewSettings;
  seriesDetectionSettings?: SeriesDetectionSettings;
  seriesViewSettings?: SeriesViewSettings;
  prioritizeKoreanTitles?: boolean;
  hideLibraryTags?: boolean;
  useAppLock?: boolean;
  appLockPassword?: string; // salt:hash
  viewerExcludeCompleted?: boolean;
  screenRotation?: 0 | 90 | 180 | 270; // 화면 회전 각도
  viewerHideNavigationOverlay?: boolean; // 네비게이션 오버레이 숨김
  viewerOpenInFullscreen?: boolean; // 뷰어 진입 시 자동 전체 화면
  viewerHidePageNumber?: boolean; // 페이지 번호 숨김
  viewerHideToast?: boolean; // 토스트 숨김
  externalImageViewerPath?: string; // 이미지 뷰어 경로
  externalArchiveViewerPath?: string; // 압축파일 뷰어 경로
  keybindingOverrides?: { actionId: string; keys: string[] }[]; // 키 바인딩 사용자 재정의
  viewerAutoPlayInterval?: number; // 자동 재생 간격 (ms)
  viewerAutoNextBook?: boolean; // 자동 다음 책 이동
  viewerAutoNextBookMode?: "next" | "random"; // 자동 다음 책 모드
  viewerAutoPlayStopPage?: number | null; // 자동 재생 정지 페이지
  viewerShowCoverAlone?: boolean; // 표지 단독 표시
  viewerReadingMode?: "ltr" | "rtl" | "webtoon"; // 뷰어 읽기 모드
  lastSeenChangelog?: string; // 마지막으로 확인한 체인지로그 버전
  companionEnabled?: boolean;
  companionPort?: number;
}

const defaults: Config = {
  theme: "auto",
  colorTheme: "android-default",
  galleryBorders: DEFAULT_GALLERY_BORDERS,
  autoLoadLibrary: true,
  scanLibraryOnFocus: false,
  libraryFolders: [],
  archivedLibraryFolders: [],
  viewerReadingDirection: "rtl",
  viewerDoublePageView: true,
  viewerAutoFitZoom: true,
  viewerRestoreLastSession: true,
  viewerExcludeCompleted: false,
  downloadPath: "",
  downloaderLanguage: "all",
  downloadPattern: DEFAULT_DOWNLOAD_PATTERN,
  createInfoTxtFile: true,
  compressDownload: false,
  compressFormat: "cbz",
  downloaderBlacklistTags: [],
  downloaderPopularity: "",
  subscriptionEnabled: true,
  capitalizeNames: false,
  libraryViewSettings: {
    groupSeries: true,
    sortBy: "added_at",
    sortOrder: "desc",
    readStatus: "all",
    viewMode: "grid",
  },
  seriesDetectionSettings: {
    minConfidence: 0.7,
    minBooks: 2,
  },
  seriesViewSettings: {
    sortBy: "name",
    sortOrder: "asc",
    viewMode: "grid",
  },
  prioritizeKoreanTitles: false,
  hideLibraryTags: false,
  useAppLock: false,
  appLockPassword: "",
  screenRotation: 0,
  viewerHideNavigationOverlay: false,
  viewerOpenInFullscreen: false,
  viewerHidePageNumber: false,
  viewerHideToast: false,
  companionEnabled: false,
  companionPort: 47831,
};

export const store = new Store<Config>({
  defaults,
});

const legacyDownloadPattern = store.get("downloadPattern");
if (
  legacyDownloadPattern === "[%artist%] %title% (%id%)" ||
  legacyDownloadPattern === "%artist% - %title%"
) {
  store.set("downloadPattern", DEFAULT_DOWNLOAD_PATTERN);
}

// externalProgramPath → externalImageViewerPath 마이그레이션
const legacyStore = store as unknown as {
  get: (key: string, defaultValue: string) => string;
  delete: (key: string) => void;
};
legacyStore.delete("hddDownloadMode");
const legacyPath = legacyStore.get("externalProgramPath", "");
if (legacyPath) {
  store.set("externalImageViewerPath", legacyPath);
  legacyStore.delete("externalProgramPath");
}

const isDevelopment = process.env.NODE_ENV === "development";
const DEV_RESTART_EXIT_CODE = 75;
const getDbPath = () => {
  if (isDevelopment) {
    return path.resolve(process.cwd(), "dev.sqlite3");
  } else {
    return path.join(app.getPath("userData"), "database.db");
  }
};

export const restartApp = (development = isDevelopment) => {
  if (development) {
    app.exit(DEV_RESTART_EXIT_CODE);
    return;
  }
  app.relaunch();
  setTimeout(() => app.quit(), 100);
};

const validateBackupDatabase = async (databasePath: string) => {
  const backup = knex({
    client: "better-sqlite3",
    connection: {
      filename: databasePath,
    },
    useNullAsDefault: true,
  });
  try {
    const result = await backup.raw("PRAGMA quick_check");
    const integrity = Object.values(result[0] || {})[0];
    if (integrity !== "ok") {
      throw new Error(`Backup database integrity check failed: ${integrity}`);
    }
    const tables = await backup("sqlite_master")
      .select("name")
      .where("type", "table")
      .whereIn("name", ["Book", "knex_migrations"]);
    if (tables.length !== 2) {
      throw new Error("Backup database does not contain the required schema.");
    }
    // Only the staged copy is modified; restored versions must not reuse old image caches.
    const columns = await backup.raw("PRAGMA table_info(Book)");
    if (
      columns.some(
        (column: { name: string }) => column.name === "content_token",
      )
    ) {
      await backup.raw(
        'UPDATE "Book" SET "content_token" = NULL, "content_manifest" = ?',
        [JSON.stringify({ source: "pending", pages: [] })],
      );
    }
  } finally {
    await backup.destroy();
  }
};

export const handleGetConfig = async () => {
  return store.store;
};

export const handleGetConfigValue = async (key: keyof Config) => {
  return store.get(key);
};

export const handleSetConfig = async <T extends keyof Config>({
  key,
  value,
}: {
  key: T;
  value: Config[T];
}) => {
  try {
    if (key === "galleryBorders" && !isGalleryBorders(value)) {
      throw new Error("테두리는 두께 0~6과 올바른 색상이 필요합니다.");
    }
    store.set(key, value);
    return { success: true };
  } catch (error) {
    console.error(
      `[ConfigHandler] Failed to set config for key "${key}":`,
      error,
    );
    return { success: false, error: (error as Error).message };
  }
};

export const handleSetLockPassword = async (password: string) => {
  try {
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = crypto
      .pbkdf2Sync(password, salt, 1000, 64, "sha512")
      .toString("hex");
    store.set("appLockPassword", `${salt}:${hash}`);
    return { success: true };
  } catch (error) {
    console.error(`[ConfigHandler] Failed to set lock password:`, error);
    return { success: false, error: (error as Error).message };
  }
};

export const handleClearLockPassword = async () => {
  try {
    store.delete("appLockPassword");
    return { success: true };
  } catch (error) {
    console.error(`[ConfigHandler] Failed to clear lock password:`, error);
    return { success: false, error: (error as Error).message };
  }
};

export const handleVerifyLockPassword = async (password: string) => {
  try {
    const storedPassword = store.get("appLockPassword");
    if (!storedPassword) {
      return { success: false, error: "Password not set." };
    }

    const [salt, hash] = storedPassword.split(":");
    const verifyHash = crypto
      .pbkdf2Sync(password, salt, 1000, 64, "sha512")
      .toString("hex");

    if (verifyHash === hash) {
      return { success: true };
    } else {
      return { success: false, error: "Invalid password." };
    }
  } catch (error) {
    console.error(`[ConfigHandler] Failed to verify lock password:`, error);
    return { success: false, error: (error as Error).message };
  }
};

export const handleRescanAllMetadata = async (mode: MetadataRescanMode) => {
  const libraryFolders = store.get("libraryFolders", []);
  let processed = 0;
  let failed = true;
  const report = (
    phase: LibraryScanProgress["phase"],
    details?: LibraryScanProgress,
  ) =>
    broadcastScanProgress({
      operation: "metadata-rescan",
      phase,
      folderPath: details?.folderPath ?? "",
      currentFile: details?.currentFile ?? null,
      progress:
        phase === "completed" && !failed
          ? 100
          : Math.min(
              99,
              Math.round(
                ((processed + (details?.progress ?? 0) / 100) /
                  Math.max(1, libraryFolders.length)) *
                  100,
              ),
            ),
      processedCount: processed,
      totalCount: libraryFolders.length,
      addedCount: 0,
      updatedCount: 0,
      deletedCount: 0,
      failed: phase === "completed" && failed,
    });
  report("counting");
  try {
    const completedScans: {
      folderPath: string;
      foundPaths: Set<string>;
    }[] = [];
    for (const folderPath of libraryFolders) {
      // 사용자 명시적 전체 재스캔 → 캐시 무시 (force)
      const result = await scanDirectory(folderPath, {
        force: true,
        preserveMissingSyncIds: true,
        metadataMode: mode,
        onProgress: (progress) => report("scanning", progress),
      });
      completedScans.push({ folderPath, foundPaths: result.foundPaths });
      const candidates = await db("Book")
        .select("id", "path")
        .whereLike("path", `${folderPath}%`)
        .and.where("cover_path", null);
      const books = filterLibraryPathRows(candidates, folderPath);
      const thumbnailQueue = new PQueue({
        concurrency: Math.min(4, os.cpus().length),
      });
      await thumbnailQueue.addAll(
        books.map((book) => () => handleGenerateThumbnail(book.id)),
      );
      processed++;
    }
    for (const { folderPath, foundPaths } of completedScans) {
      await cleanupMissingBooks(folderPath, foundPaths);
    }
    failed = false;
    return { success: true };
  } catch (error) {
    console.error(`[ConfigHandler] Failed to rescan all metadata:`, error);
    return { success: false, error: (error as Error).message };
  } finally {
    report("completed");
  }
};

export const handleAddLibraryFolder = async () => {
  const { filePaths } = await dialog.showOpenDialog({
    title: "라이브러리 폴더 선택",
    properties: ["openDirectory", "multiSelections"],
  });

  if (!filePaths || filePaths.length === 0) {
    return { success: false, error: "No folder selected." };
  }

  const currentFolders = store.get("libraryFolders", []);
  const addedFolders: string[] = [];
  const alreadyExistsFolders: string[] = [];

  for (const folderPath of filePaths) {
    if (!currentFolders.includes(folderPath)) {
      currentFolders.push(folderPath);
      addedFolders.push(folderPath);
    } else {
      alreadyExistsFolders.push(folderPath);
    }
  }

  store.set("libraryFolders", currentFolders);

  if (addedFolders.length > 0) {
    const added = new Set(addedFolders);
    store.set(
      "archivedLibraryFolders",
      store
        .get("archivedLibraryFolders", [])
        .filter((folder) => !added.has(folder.path)),
    );
  }

  if (addedFolders.length > 0) {
    return {
      success: true,
      folders: currentFolders,
      added: addedFolders,
      alreadyExists: alreadyExistsFolders,
    };
  } else {
    return {
      success: false,
      error: "All selected folders already exist.",
      alreadyExists: alreadyExistsFolders,
    };
  }
};

export const handleRemoveLibraryFolder = async (folderPath: string) => {
  const currentFolders = store.get("libraryFolders", []);
  if (!currentFolders.includes(folderPath)) {
    return { success: false, error: "Library folder not found." };
  }
  const newFolders = currentFolders.filter((p) => p !== folderPath);

  try {
    const archivedBooks = await markBooksOfflineUnderPath(folderPath);
    const archivedFolders = store
      .get("archivedLibraryFolders", [])
      .filter((folder) => folder.path !== folderPath);
    archivedFolders.push({
      path: folderPath,
      removedAt: new Date().toISOString(),
    });
    store.set("archivedLibraryFolders", archivedFolders);
    store.set("libraryFolders", newFolders);
    return { success: true, folders: newFolders, archivedBooks };
  } catch (error) {
    console.error(
      `[ConfigHandler] Failed to remove library folder ${folderPath} or associated books:`,
      error,
    );
    return { success: false, error: (error as Error).message };
  }
};

export const handleRestoreLibraryFolder = async (folderPath: string) => {
  try {
    const currentFolders = store.get("libraryFolders", []);
    const archivedFolders = store.get("archivedLibraryFolders", []);
    if (!archivedFolders.some((folder) => folder.path === folderPath)) {
      return { success: false, error: "Archived library folder not found." };
    }
    const newFolders = currentFolders.includes(folderPath)
      ? currentFolders
      : [...currentFolders, folderPath];
    store.set("libraryFolders", newFolders);
    store.set(
      "archivedLibraryFolders",
      archivedFolders.filter((folder) => folder.path !== folderPath),
    );
    return { success: true, folders: newFolders };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
};

export const handleForgetLibraryFolder = async (folderPath: string) => {
  try {
    const archivedFolders = store.get("archivedLibraryFolders", []);
    if (!archivedFolders.some((folder) => folder.path === folderPath)) {
      return { success: false, error: "Archived library folder not found." };
    }
    const removedBooks = await forgetBooksUnderPath(folderPath);
    store.set(
      "archivedLibraryFolders",
      archivedFolders.filter((folder) => folder.path !== folderPath),
    );
    return { success: true, removedBooks };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
};

export const handleSelectExternalImageViewer = async (
  event: Electron.IpcMainInvokeEvent,
) => {
  const webContents = event.sender;
  const { filePaths } = await dialog.showOpenDialog(
    BrowserWindow.fromWebContents(webContents)!,
    {
      title: "이미지 뷰어 선택",
      properties: ["openFile"],
      filters: [{ name: "실행 파일", extensions: ["exe"] }],
    },
  );

  if (!filePaths || filePaths.length === 0) {
    return { success: false, error: "No program selected." };
  }

  const programPath = filePaths[0];
  store.set("externalImageViewerPath", programPath);
  return { success: true, data: programPath };
};

export const handleSelectExternalArchiveViewer = async (
  event: Electron.IpcMainInvokeEvent,
) => {
  const webContents = event.sender;
  const { filePaths } = await dialog.showOpenDialog(
    BrowserWindow.fromWebContents(webContents)!,
    {
      title: "압축파일 뷰어 선택",
      properties: ["openFile"],
      filters: [{ name: "실행 파일", extensions: ["exe"] }],
    },
  );

  if (!filePaths || filePaths.length === 0) {
    return { success: false, error: "No program selected." };
  }

  const programPath = filePaths[0];
  store.set("externalArchiveViewerPath", programPath);
  return { success: true, data: programPath };
};

export const handleBackupDatabase = async (
  event: Electron.IpcMainInvokeEvent,
) => {
  const webContents = event.sender;
  const { filePaths } = await dialog.showOpenDialog(
    BrowserWindow.fromWebContents(webContents)!,
    {
      title: "백업 저장 폴더 선택",
      properties: ["openDirectory", "createDirectory"],
    },
  );

  if (!filePaths || filePaths.length === 0) {
    return { success: false, error: "No backup location selected." };
  }

  const backupDir = filePaths[0];
  try {
    // wal 파일 커밋
    await db.raw(`PRAGMA wal_checkpoint(TRUNCATE);`);

    const dbPath = getDbPath();
    const dbFileName = isDevelopment ? "dev.sqlite3" : "database.db";
    const backupDbPath = path.join(backupDir, dbFileName);
    await fs.copyFile(dbPath, backupDbPath);

    const configPath = path.join(app.getPath("userData"), "config.json");
    const backupConfigPath = path.join(backupDir, "config.json");
    if (existsSync(configPath)) {
      await fs.copyFile(configPath, backupConfigPath);
    }

    const coversPath = path.join(
      app.getPath("userData"),
      "presentation-covers",
    );
    if (existsSync(coversPath)) {
      await fs.cp(coversPath, path.join(backupDir, "presentation-covers"), {
        recursive: true,
      });
    }

    return { success: true };
  } catch (error) {
    console.error("[ConfigHandler] Failed to backup data:", error);
    return { success: false, error: (error as Error).message };
  }
};

export const handleRestoreDatabase = async (
  event: Electron.IpcMainInvokeEvent,
) => {
  const webContents = event.sender;
  const { filePaths } = await dialog.showOpenDialog(
    BrowserWindow.fromWebContents(webContents)!,
    {
      title: "복원할 백업 폴더 선택",
      properties: ["openDirectory"],
    },
  );

  if (!filePaths || filePaths.length === 0) {
    return { success: false, error: "No backup folder selected." };
  }

  const backupDir = filePaths[0];
  const dbPath = getDbPath();
  const dbFileName = isDevelopment ? "dev.sqlite3" : "database.db";
  const backupDbPath = path.join(backupDir, dbFileName);
  const stagedDbPath = `${dbPath}.restore.tmp`;
  const previousDbPath = `${dbPath}.restore.bak`;
  const configPath = path.join(app.getPath("userData"), "config.json");
  const backupConfigPath = path.join(backupDir, "config.json");
  const stagedConfigPath = `${configPath}.restore.tmp`;
  const previousConfigPath = `${configPath}.restore.bak`;
  let databaseClosed = false;

  try {
    if (!existsSync(backupDbPath)) {
      return {
        success: false,
        error: `Backup database file not found: ${backupDbPath}`,
      };
    }

    await fs.rm(stagedDbPath, { force: true });
    await fs.copyFile(backupDbPath, stagedDbPath);
    await validateBackupDatabase(stagedDbPath);
    if (existsSync(backupConfigPath)) {
      await fs.rm(stagedConfigPath, { force: true });
      await fs.copyFile(backupConfigPath, stagedConfigPath);
    }

    const backupCoversPath = path.join(backupDir, "presentation-covers");
    if (existsSync(backupCoversPath)) {
      // Cover filenames are content hashes; merge before swapping the DB without replacing existing files.
      await fs.cp(
        backupCoversPath,
        path.join(app.getPath("userData"), "presentation-covers"),
        { recursive: true, force: false, errorOnExist: false },
      );
    }

    await closeDbConnection();
    databaseClosed = true;

    await fs.rm(previousDbPath, { force: true });
    if (existsSync(dbPath)) await fs.rename(dbPath, previousDbPath);
    await fs.rename(stagedDbPath, dbPath);
    if (existsSync(stagedConfigPath)) {
      await fs.rm(previousConfigPath, { force: true });
      if (existsSync(configPath)) {
        await fs.rename(configPath, previousConfigPath);
      }
      await fs.rename(stagedConfigPath, configPath);
    }

    restartApp();
    return { success: true };
  } catch (error) {
    console.error("[ConfigHandler] Failed to restore data:", error);
    if (databaseClosed) {
      try {
        if (existsSync(previousDbPath)) {
          await fs.rm(dbPath, { force: true });
          await fs.rename(previousDbPath, dbPath);
        }
        if (existsSync(previousConfigPath)) {
          await fs.rm(configPath, { force: true });
          await fs.rename(previousConfigPath, configPath);
        }
      } catch (rollbackError) {
        console.error(
          "[ConfigHandler] Failed to roll back restore:",
          rollbackError,
        );
      }
      restartApp();
    }
    return { success: false, error: (error as Error).message };
  } finally {
    await fs.rm(stagedDbPath, { force: true }).catch(() => undefined);
    await fs.rm(stagedConfigPath, { force: true }).catch(() => undefined);
  }
};

export const handleResetAllData = async () => {
  let databaseClosed = false;
  try {
    await closeDbConnection();
    databaseClosed = true;

    const dbPath = getDbPath();
    if (existsSync(dbPath)) {
      await fs.unlink(dbPath);
    }

    const configPath = path.join(app.getPath("userData"), "config.json");
    if (existsSync(configPath)) {
      await fs.unlink(configPath);
    }

    const thumbnailDir = path.join(app.getPath("userData"), "thumbnails");
    if (existsSync(thumbnailDir)) {
      await fs.rm(thumbnailDir, { recursive: true, force: true });
    }

    return { success: true };
  } catch (error) {
    console.error("[ConfigHandler] Failed to reset all data:", error);
    return { success: false, error: (error as Error).message };
  } finally {
    if (databaseClosed) restartApp();
  }
};

/**
 * 설정 관련 IPC 통신 핸들러를 등록합니다.
 */
export function registerConfigHandlers() {
  // 전체 설정 불러오기
  ipcMain.handle("get-config", (_event) => handleGetConfig());
  // 특정 설정 값 불러오기
  ipcMain.handle("get-config-value", (_event, key) =>
    handleGetConfigValue(key),
  );
  // 설정 저장하기
  ipcMain.handle("set-config", (_event, params) => handleSetConfig(params));
  // 전체 메타데이터 재스캔
  ipcMain.handle("rescan-all-metadata", (_event, mode) =>
    handleRescanAllMetadata(mode),
  );
  // 라이브러리 폴더 추가
  ipcMain.handle("add-library-folder", (_event) => handleAddLibraryFolder());
  // 라이브러리 폴더 삭제
  ipcMain.handle("remove-library-folder", (_event, folderPath) =>
    handleRemoveLibraryFolder(folderPath),
  );
  ipcMain.handle("restore-library-folder", (_event, folderPath) =>
    handleRestoreLibraryFolder(folderPath),
  );
  ipcMain.handle("forget-library-folder", (_event, folderPath) =>
    handleForgetLibraryFolder(folderPath),
  );
  // 데이터베이스 백업
  ipcMain.handle("backup-database", (event) => handleBackupDatabase(event));
  // 데이터베이스 복원
  ipcMain.handle("restore-database", (event) => handleRestoreDatabase(event));
  // 모든 데이터 초기화
  ipcMain.handle("reset-all-data", (_event) => handleResetAllData());
  // 비밀번호 설정
  ipcMain.handle("set-lock-password", (_event, password) =>
    handleSetLockPassword(password),
  );
  // 비밀번호 초기화
  ipcMain.handle("clear-lock-password", (_event) => handleClearLockPassword());
  // 비밀번호 검증
  ipcMain.handle("verify-lock-password", (_event, password) =>
    handleVerifyLockPassword(password),
  );
  // 이미지 뷰어 선택
  ipcMain.handle("select-external-image-viewer", (event) =>
    handleSelectExternalImageViewer(event),
  );
  // 압축파일 뷰어 선택
  ipcMain.handle("select-external-archive-viewer", (event) =>
    handleSelectExternalArchiveViewer(event),
  );
}
