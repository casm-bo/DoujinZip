// IPC 통신을 위한 타입 정의
import type { HitomiGalleryDetails } from "./hitomi.js";
import type { Config } from "../main/handlers/configHandler.js";
import type {
  CompanionDeviceInfo,
  CompanionPairingCode,
  CompanionServerStatus,
} from "./companion.js";

export interface FilterParams {
  searchQuery?: string;
  libraryPath?: string;
  readStatus?: "all" | "read" | "unread";
  sortBy?: string; // title, added_at, last_read_at, artists, page_count, hitomi_id, random
  sortOrder?: "asc" | "desc";
  isFavorite?: boolean;
  offlineStatus?: "all" | "online" | "offline";
  seriesStatus?: "all" | "series" | "standalone";
  groupSeries?: boolean;
  randomSeed?: number;
}

export interface Preset {
  id: number;
  name: string;
  query: string;
  sort_order: number;
}

export interface LicenseInfo {
  name: string;
  version: string;
  licenses: string;
  repository?: string;
  publisher?: string;
  licenseText?: string;
}

export interface UpdateCheckResult {
  success: boolean;
  portable: boolean;
  githubReleasesUrl?: string;
  result?: {
    updateAvailable: boolean;
    version: string;
    releaseName: string;
    releaseDate: string;
  };
  error?: string;
}

export interface Book {
  content_token?: string | null;
  sync_id?: string;
  id: number;
  title: string;
  path: string;
  cover_path?: string;
  page_count?: number;
  current_page?: number;
  is_read?: boolean;
  is_favorite: boolean;
  is_offline?: boolean; // 라이브러리 폴더 접근 불가(외장하드 분리 등) 시 true
  last_read_at?: string;
  hitomi_id?: string;
  type?: string;
  added_at?: string;
  series_name?: string;
  series_collection_id?: number;
  series_collection_name?: string;
  series_display_title?: string;
  series_cover_path?: string | null;
  series_collection_description?: string | null;
  series_book_count?: number;
  series_read_count?: number;
  series_is_favorite?: boolean;
  series_order_index?: number;
  language_name_english?: string;
  language_name_local?: string;
  artists: { name: string }[];
  tags: { name: string }[];
  series: { name: string }[];
  groups: { name: string }[];
  characters: { name: string }[];
}

export interface EditableBookMetadata {
  presentationVersion?: number;
  title: string;
  hitomi_id: string | null;
  type: string | null;
  language_name_local: string | null;
  artists: string[];
  tags: string[];
  series: string[];
  groups: string[];
  characters: string[];
}

export type MetadataRescanMode = "soft" | "hard";

export interface BookHistory {
  history_id: number;
  viewed_at: string;
  id: number;
  title: string;
  cover_path?: string;
}

export interface SeriesCollection {
  display_title?: string;
  presentation_key?: string;
  presentation?: import("./presentation.js").GalleryPresentation | null;
  id: number;
  name: string;
  description: string | null;
  cover_image: string | null;
  is_auto_generated: boolean;
  is_manually_edited: boolean;
  confidence_score: number;
  created_at: string;
  updated_at: string;
  book_count?: number;
}

export interface SeriesCollectionWithBooks extends SeriesCollection {
  books: Book[];
}

export type DownloadQueueStatus =
  | "pending"
  | "downloading"
  | "completed"
  | "failed"
  | "paused";

export interface DownloadQueueItem {
  id: number;
  gallery_id: number;
  gallery_title: string;
  gallery_artist?: string;
  thumbnail_url?: string;
  download_path: string;
  resolved_path?: string;
  status: DownloadQueueStatus;
  progress: number;
  total_files: number;
  downloaded_files: number;
  download_speed: number;
  error_message?: string;
  added_at: string;
  started_at?: string;
  completed_at?: string;
  priority: number;
}

export interface Subscription {
  id: number;
  query: string;
  normalized_query: string;
  label?: string | null;
  enabled: boolean;
  last_seen_id: number | null;
  created_at: string;
  last_checked_at: string | null;
  languages?: string[];
}

export interface SubscriptionStatus {
  newCount: number;
  subscriptionCount: number;
  feedTotal: number;
  generation: number;
  lastCheckedAt: string | null;
}

export interface Statistics {
  totalBooks: number;
  readingProgress: {
    read: number;
    reading: number;
    unread: number;
    favorites: number;
  };
  totalPages: number;
  readPages: number;
  averagePages: number;
  topTags: { name: string; count: number }[];
  topArtists: { name: string; count: number }[];
  topGroups: { name: string; count: number }[];
  topCharacters: { name: string; count: number }[];
  topSeries: { name: string; count: number }[];
  topArtistsByViews: { name: string; view_count: number }[];
  topTagsByViews: { name: string; view_count: number }[];
  typeDistribution: { type: string; count: number }[];
  mostViewedBooks: { id: number; title: string; view_count: number }[];
  longestBook?: { id: number; title: string; page_count: number };
  shortestBook?: { id: number; title: string; page_count: number };
  duplicateBooks: {
    byTitle: { title: string; count: number }[];
    byHitomiId: { hitomi_id: string; count: number }[];
  };
}

export interface FolderSeriesSuggestion {
  name: string;
  seriesId?: number;
  books: { id: number; title: string }[];
}

// ========== 중복 책 정리 ==========

// 중복 그룹 내 개별 사본 정보
export interface DuplicateBookInfo {
  id: number;
  title: string;
  path: string;
  isArchive: boolean; // 경로 확장자(.zip/.cbz) 기준 압축파일 여부
  page_count: number | null;
  cover_path: string | null;
  is_offline: boolean;
  is_favorite: boolean;
  current_page: number | null;
  last_read_at: string | null;
}

// 중복 그룹 (hitomi_id 또는 제목 일치)
export interface DuplicateGroup {
  key: string;
  matchType: "hitomi_id" | "title" | "missing_id";
  books: DuplicateBookInfo[];
}

// 중복 일괄 삭제 결과 (전체 성공 시에만 success: true, 부분 실패 시 false + errors에 사유 집계)
export interface DeleteDuplicatesResult {
  success: boolean;
  deletedCount: number;
  failedCount: number;
  errors: { bookId: number; error: string }[];
}

// 라이브러리 스캔 진행률 정보
export interface LibraryScanProgress {
  operation?: "thumbnail-regeneration" | "metadata-rescan";
  failed?: boolean;
  folderPath: string; // 스캔 중인 폴더 경로
  phase: "counting" | "scanning" | "thumbnails" | "series" | "completed"; // 현재 단계
  progress: number; // 0-100 진행률
  currentFile: string | null; // 현재 처리 중인 파일명
  processedCount: number; // 처리된 파일 수
  totalCount: number; // 전체 파일 수
  addedCount: number; // 추가된 책 수
  updatedCount: number; // 업데이트된 책 수
  deletedCount: number; // 삭제된 책 수
}

// IPC 채널 이름과 요청/응답 타입 매핑
export interface IpcChannels {
  "reset-cover": {
    request: { kind: "book" | "series"; id: number };
    response: { success: boolean };
  };
  "change-cover": {
    request: {
      target: { kind: "book" | "series"; id: number };
      source:
        | { kind: "external" }
        | { kind: "page"; bookId: number; pageIndex: number }
        | { kind: "book-cover"; bookId: number };
    };
    response: import("./presentation.js").PresentationMutationResult | null;
  };
  "get-presentation": {
    request: string;
    response: import("./presentation.js").GalleryPresentation | null;
  };
  "save-presentation": {
    request: {
      value: import("./presentation.js").GalleryPresentation;
      baseVersion: number;
    };
    response: import("./presentation.js").PresentationMutationResult;
  };
  // Book handlers
  "get-books": {
    request: FilterParams & { pageParam?: number; pageSize?: number };
    response: {
      data: Book[];
      hasNextPage: boolean;
      nextPage: number;
      totalCount: number;
    };
  };
  "get-book": {
    request: number; // bookId
    response: Book | null;
  };
  "get-tags": {
    request: void;
    response: { id: number; name: string }[];
  };
  "get-artists": {
    request: void;
    response: { id: number; name: string }[];
  };
  "get-series": {
    request: void;
    response: { id: number; name: string }[];
  };
  "get-groups": {
    request: void;
    response: { id: number; name: string }[];
  };
  "get-characters": {
    request: void;
    response: { id: number; name: string }[];
  };
  "get-types": {
    request: void;
    response: { type: string }[];
  };
  "get-languages": {
    request: void;
    response: { name: string }[];
  };
  "get-book-page-paths": {
    request: number; // bookId
    response: {
      success: boolean;
      data?: string[];
      title?: string;
      is_favorite?: boolean;
      error?: string;
    };
  };
  "update-book-current-page": {
    request: { bookId: number; currentPage: number };
    response: { success: boolean; error?: unknown };
  };
  "get-book-current-page": {
    request: number; // bookId
    response: { success: boolean; currentPage?: number; error?: unknown };
  };
  "get-library-folder-stats": {
    request: string; // folderPath
    response: {
      success: boolean;
      data?: { bookCount: number; lastScanned: string | null };
      error?: unknown;
    };
  };
  "get-next-book": {
    request: {
      currentBookId: number;
      mode: "next" | "random";
      filter: FilterParams | null;
    };
    response: {
      success: boolean;
      nextBookId?: number | null;
      nextBookTitle?: string;
      error?: string;
    };
  };
  "get-prev-book": {
    request: {
      currentBookId: number;
      filter: FilterParams | null;
    };
    response: {
      success: boolean;
      prevBookId?: number | null;
      prevBookTitle?: string;
      error?: string;
    };
  };
  "get-random-book": {
    request: FilterParams | null;
    response: {
      success: boolean;
      bookId?: number;
      bookTitle?: string;
      error?: unknown;
    };
  };
  "toggle-book-favorite": {
    request: { bookId: number; isFavorite: boolean };
    response: { success: boolean; is_favorite?: boolean; error?: unknown };
  };
  "toggle-series-favorite": {
    request: number;
    response: { success: boolean; is_favorite?: boolean; error?: unknown };
  };
  "set-book-read": {
    request: { bookId: number; isRead: boolean };
    response: { success: boolean; is_read?: boolean; error?: unknown };
  };
  "set-series-read": {
    request: { seriesId: number; isRead: boolean };
    response: { success: boolean; is_read?: boolean; error?: unknown };
  };
  "open-book-folder": {
    request: string; // bookPath
    response: { success: boolean; error?: string };
  };
  "check-book-exists-by-hitomi-id": {
    request: number; // hitomiId
    response: {
      success: boolean;
      exists?: boolean;
      bookId?: number | null;
      error?: unknown;
    };
  };
  "check-books-exist-by-hitomi-ids": {
    request: number[];
    response: {
      success: boolean;
      data?: Record<number, number>;
      error?: string;
    };
  };
  "delete-book": {
    request: { bookId: number; permanent?: boolean };
    response: { success: boolean; error?: string };
  };
  "update-book-metadata": {
    request: { bookId: number; metadata: EditableBookMetadata };
    response: { success: boolean; error?: string };
  };
  // Statistics handlers
  "get-statistics": {
    request: void;
    response: Statistics;
  };

  // 중복 책 정리 핸들러
  "get-duplicate-groups": {
    request: void;
    response: { success: boolean; groups?: DuplicateGroup[]; error?: string };
  };
  "delete-duplicate-books": {
    request: { bookIds: number[]; permanent: boolean };
    response: DeleteDuplicatesResult;
  };
  "dismiss-missing-id-books": {
    request: number[];
    response: { success: boolean; reviewedCount?: number; error?: string };
  };
  "dismiss-title-duplicates": {
    request: { title: string; bookIds: number[] };
    response: { success: boolean; error?: string };
  };

  "get-library-size": {
    request: void;
    response: number;
  };
  "get-app-usage-stats": {
    request: void;
    response: {
      today: number;
      week: number;
      month: number;
      total: number;
      averageDaily: number;
      firstUsedAt: string | null;
      currentSessionStartTime: string | null;
    };
  };

  // Preset handlers
  "get-presets": {
    request: void;
    response: { success: boolean; data?: Preset[]; error?: string };
  };
  "add-preset": {
    request: Omit<Preset, "id" | "sort_order">;
    response: { success: boolean; data?: Preset; error?: string };
  };
  "update-preset": {
    request: Preset;
    response: { success: boolean; data?: Preset; error?: string };
  };
  "delete-preset": {
    request: number; // id
    response: { success: boolean; data?: { id: number }; error?: string };
  };

  // Config handlers
  "get-config": {
    request: void;
    response: Config;
  };
  "get-config-value": {
    request: string; // key
    response: unknown;
  };
  "set-config": {
    request: { key: string; value: unknown };
    response: { success: boolean; error?: string };
  };
  "rescan-all-metadata": {
    request: MetadataRescanMode;
    response: { success: boolean; error?: string };
  };
  "add-library-folder": {
    request: void;
    response: {
      success: boolean;
      folders?: string[];
      added?: string[];
      alreadyExists?: string[];
      error?: string;
    };
  };
  "remove-library-folder": {
    request: string; // folderPath
    response: {
      success: boolean;
      folders?: string[];
      archivedBooks?: number;
      error?: string;
    };
  };
  "restore-library-folder": {
    request: string;
    response: {
      success: boolean;
      folders?: string[];
      error?: string;
    };
  };
  "forget-library-folder": {
    request: string;
    response: {
      success: boolean;
      removedBooks?: number;
      error?: string;
    };
  };
  "backup-database": {
    request: void;
    response: { success: boolean; error?: string };
  };
  "restore-database": {
    request: void;
    response: { success: boolean; error?: string };
  };
  "reset-all-data": {
    request: void;
    response: { success: boolean; error?: string };
  };
  "set-lock-password": {
    request: string; // password
    response: { success: boolean; error?: string };
  };
  "clear-lock-password": {
    request: void;
    response: { success: boolean; error?: string };
  };
  "verify-lock-password": {
    request: string; // password
    response: { success: boolean; valid?: boolean; error?: string };
  };
  "select-external-image-viewer": {
    request: void;
    response: { success: boolean; data?: string; error?: string };
  };
  "select-external-archive-viewer": {
    request: void;
    response: { success: boolean; data?: string; error?: string };
  };
  "open-with-external-program": {
    request: { bookId: number; pageIndex: number };
    response: { success: boolean; error?: string };
  };
  "open-book-with-external-viewer": {
    request: { bookId: number };
    response: { success: boolean; error?: string };
  };

  // Companion server handlers
  "get-companion-status": {
    request: void;
    response: CompanionServerStatus;
  };
  "get-companion-sync-status": {
    request: void;
    response: {
      state: "idle" | "syncing" | "success" | "error";
      lastSyncedAt: string | null;
      bookCount: number;
      cursor: number;
      error: string | null;
    };
  };
  "run-companion-sync": {
    request: void;
    response: { success: boolean; error?: string };
  };
  "start-companion-server": {
    request: void;
    response: {
      success: boolean;
      data?: CompanionServerStatus;
      error?: string;
    };
  };
  "stop-companion-server": {
    request: void;
    response: { success: boolean; error?: string };
  };
  "create-companion-pairing-code": {
    request: void;
    response: {
      success: boolean;
      data?: CompanionPairingCode;
      error?: string;
    };
  };
  "get-companion-devices": {
    request: void;
    response: CompanionDeviceInfo[];
  };
  "revoke-companion-device": {
    request: string;
    response: { success: boolean };
  };

  // Directory handlers
  "select-folder": {
    request: void;
    response: { success: boolean; path?: string };
  };
  "refresh-library-content": {
    request: void;
    response: { success: boolean; errors: number };
  };
  "rescan-library-folder": {
    request: { folderPath: string; newOnly: boolean; fastScan?: boolean };
    response: {
      success: boolean;
      added?: number;
      updated?: number;
      deleted?: number;
      seriesSuggestions?: FolderSeriesSuggestion[];
      usedFastScan?: boolean;
      offline?: boolean; // 폴더 접근 불가로 오프라인 처리됨
      offlineCount?: number; // 오프라인 처리된 책 수
      error?: string;
    };
  };
  "rescan-book-metadata": {
    request: number; // bookId
    response: { success: boolean; error?: string };
  };

  // Thumbnail handlers
  "regenerate-all-thumbnails": {
    request: void;
    response: {
      success: boolean;
      count?: number;
      failedCount?: number;
      error?: string;
    };
  };

  // Downloader handlers
  "get-hitomi-languages": {
    request: void;
    response: {
      success: boolean;
      data?: { value: string; label: string }[];
      error?: string;
    };
  };
  "search-galleries": {
    request: {
      query?: { searchQuery: string; offset?: number };
      page?: number;
      searchQuery?: string;
      popularityOrderBy?: "" | "day" | "week" | "month" | "year";
      start?: number;
      count?: number;
    };
    response: {
      success: boolean;
      data?: number[];
      hasNextPage?: boolean;
      total?: number;
      generation?: number;
      error?: string;
    };
  };
  "get-gallery-details": {
    request: number; // galleryId
    response: {
      success: boolean;
      data?: HitomiGalleryDetails;
      error?: string;
    };
  };
  "get-gallery-image-urls": {
    request: number; // galleryId
    response: {
      success: boolean;
      data?: string[];
      error?: string;
    };
  };
  "download-temp-thumbnail": {
    request: { url: string; referer: string; galleryId: number };
    response: { success: boolean; data?: string; error?: string };
  };
  // Download Queue handlers
  "get-download-queue": {
    request: void;
    response: { success: boolean; data?: DownloadQueueItem[]; error?: string };
  };
  "add-to-download-queue": {
    request: {
      galleryId: number;
      galleryTitle: string;
      galleryArtist?: string;
      thumbnailUrl?: string;
      downloadPath: string;
    };
    response: { success: boolean; data?: DownloadQueueItem; error?: string };
  };
  "remove-from-download-queue": {
    request: number; // queueId
    response: { success: boolean; error?: string };
  };
  "pause-download": {
    request: number; // queueId
    response: { success: boolean; error?: string };
  };
  "resume-download": {
    request: number; // queueId
    response: { success: boolean; error?: string };
  };
  "retry-download": {
    request: number; // queueId
    response: { success: boolean; error?: string };
  };
  "clear-completed-downloads": {
    request: void;
    response: { success: boolean; error?: string };
  };

  // Subscription handlers
  "mark-subscription-read": {
    request: { galleryId?: number };
    response: { success: boolean; error?: string };
  };
  "get-subscriptions": {
    request: void;
    response: {
      success: boolean;
      data?: Subscription[];
      errors?: Record<number, string>;
      error?: string;
    };
  };
  "add-subscription": {
    request: { query: string; label?: string };
    response: { success: boolean; data?: Subscription; error?: string };
  };
  "update-subscription": {
    request: {
      id: number;
      query?: string;
      label?: string;
      enabled?: boolean;
      languages?: string[];
    };
    response: { success: boolean; error?: string };
  };
  "remove-subscription": {
    request: number;
    response: { success: boolean; error?: string };
  };
  "get-subscription-feed": {
    request: { start: number; count: number };
    response: {
      success: boolean;
      data?: number[];
      total?: number;
      generation?: number;
      error?: string;
    };
  };
  "get-subscription-status": {
    request: void;
    response: { success: boolean; data?: SubscriptionStatus; error?: string };
  };
  "enter-subscription-tab": {
    request: void;
    response: { success: boolean; error?: string };
  };
  "refresh-subscriptions": {
    request: void;
    response: { success: boolean; error?: string };
  };

  // Series Collection handlers
  "get-series-collections": {
    request: {
      page?: number;
      limit?: number;
      filterType?: "all" | "auto" | "manual";
      minConfidence?: number;
      sortBy?:
        | "name"
        | "book_count"
        | "confidence_score"
        | "created_at"
        | "updated_at";
      pickerSearch?: string;
      sortOrder?: "asc" | "desc";
    };
    response: {
      success: boolean;
      data?: {
        collections: SeriesCollection[];
        pagination: {
          page: number;
          limit: number;
          totalCount: number;
          totalPages: number;
        };
      };
      error?: string;
    };
  };
  "get-series-collection-by-id": {
    request: number; // seriesId
    response: {
      success: boolean;
      data?: SeriesCollectionWithBooks;
      error?: string;
    };
  };
  "create-series-collection": {
    request: {
      name: string;
      description?: string;
      cover_image?: string;
      bookIds?: number[];
      replaceExistingSeries?: boolean;
      confidence_score?: number;
      is_auto_generated?: boolean;
      is_manually_edited?: boolean;
      detection_reason?: string;
    };
    response: {
      success: boolean;
      data?: { id: number };
      error?: string;
    };
  };
  "update-series-collection": {
    request: {
      seriesId: number;
      data: {
        name?: string;
        confidence_score?: number;
        is_manually_edited?: boolean;
      };
    };
    response: {
      success: boolean;
      error?: string;
    };
  };
  "delete-series-collection": {
    request: number; // seriesId
    response: {
      success: boolean;
      error?: string;
    };
  };
  "run-series-detection": {
    request: {
      minConfidence?: number;
      minBooks?: number;
    };
    response: {
      success: boolean;
      data?: {
        created_count: number;
        processed_books: number;
        seriesSuggestions?: FolderSeriesSuggestion[];
      };
      error?: string;
    };
  };
  "append-folder-series-books": {
    request: { seriesId: number; bookIds: number[] };
    response: { success: boolean; error?: string };
  };
  "auto-detect-series-for-book": {
    request: number;
    response: {
      success: boolean;
      matched: boolean;
      action?: "added_to_existing" | "new_series";
      error?: string;
    };
  };
  "add-book-to-series": {
    request: {
      bookId: number;
      seriesId: number;
      orderIndex?: number;
    };
    response: {
      success: boolean;
      error?: string;
    };
  };
  "remove-book-from-series": {
    request: number; // bookId
    response: {
      success: boolean;
      error?: string;
    };
  };
  "reorder-books-in-series": {
    request: {
      seriesId: number;
      bookIds: number[];
    };
    response: {
      success: boolean;
      error?: string;
    };
  };
  "get-next-book-in-series": {
    request: number; // currentBookId
    response: {
      success: boolean;
      data?: { id: number; title: string } | null;
      error?: string;
    };
  };
  "get-previous-book-in-series": {
    request: number; // currentBookId
    response: {
      success: boolean;
      data?: { id: number; title: string } | null;
      error?: string;
    };
  };
  "get-series-books": {
    request: number; // seriesId
    response: {
      success: boolean;
      data?: Book[];
      error?: string;
    };
  };

  // Browse handlers
  "get-artists-with-count": {
    request: void;
    response: { name: string; count: number }[];
  };
  "get-tags-with-count": {
    request: void;
    response: { name: string; count: number }[];
  };
  "get-series-with-count": {
    request: void;
    response: { name: string; count: number }[];
  };
  "get-characters-with-count": {
    request: void;
    response: { name: string; count: number }[];
  };
  "get-groups-with-count": {
    request: void;
    response: { name: string; count: number }[];
  };

  // Etc handlers
  "get-app-version": {
    request: void;
    response: string;
  };
  "is-new-window": {
    request: void;
    response: boolean;
  };
  "get-temp-files-size": {
    request: void;
    response: {
      success: boolean;
      data?: string;
      locations?: {
        key: string;
        label: string;
        description: string;
        path: string;
        size: string;
        bytes: number;
      }[];
      error?: string;
    };
  };
  "clear-temp-files": {
    request: void;
    response: { success: boolean; error?: string };
  };
  "generate-missing-info-files": {
    request: string; // pattern
    response: { success: boolean; error?: string };
  };
  "open-folder": {
    request: string; // folderPath
    response: { success: boolean; error?: string };
  };

  // Window handlers
  "get-window-maximized-state": {
    request: void;
    response: boolean;
  };
  "is-fullscreen-window": {
    request: void;
    response: boolean;
  };
  "get-initial-lock-status": {
    request: void;
    response: { locked: boolean };
  };

  // Updater handlers
  "check-for-updates": {
    request: void;
    response: UpdateCheckResult;
  };
  "download-update": {
    request: void;
    response: { success: boolean; error?: string };
  };
  "install-update": {
    request: void;
    response: { success: boolean; error?: string };
  };
}

// IPC send 이벤트 (응답 없음)
export interface IpcSendChannels {
  "open-new-window": string; // url
  "toggle-dev-tools": void;
  "open-external-link": string; // url
  "open-log-folder": void;
  "close-current-window": void;
  "close-window": void;
  "set-window-title": string; // title
  "minimize-window": void;
  "maximize-toggle-window": void;
  "set-fullscreen-window": boolean; // newState
  "fullscreen-toggle-window": void;
  "start-download": {
    url: string;
    galleryId: string;
    downloadPath: string;
    autoZip: boolean;
  };
  "cancel-download": string; // galleryId
  "renderer-ready": void; // 렌더러 준비 완료 신호 (자동 스캔 결과 수신 준비)
}

export interface IpcListenChannels {
  "books-updated": void;
  "presentation-updated": string;
  "subscriptions-updated": void;
  "subscription-new-found": { subscriptionCount: number; newCount: number };
}

// Typed IpcRenderer wrapper
export interface TypedIpcRenderer {
  invoke<K extends keyof IpcChannels>(
    channel: K,
    ...args: IpcChannels[K]["request"] extends void
      ? []
      : [IpcChannels[K]["request"]]
  ): Promise<IpcChannels[K]["response"]>;

  send<K extends keyof IpcSendChannels>(
    channel: K,
    ...args: IpcSendChannels[K] extends void ? [] : [IpcSendChannels[K]]
  ): void;

  on(channel: string, listener: (...args: unknown[]) => void): () => void;
}

declare global {
  interface Window {
    ipcRenderer: TypedIpcRenderer;
  }
}
