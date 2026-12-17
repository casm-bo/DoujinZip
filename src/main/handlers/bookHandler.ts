import { ipcMain, shell } from "electron";
import fs from "fs/promises";
import type { Knex } from "knex";
import type { EditableBookMetadata, FilterParams } from "../../types/ipc.js";
import db from "../db/index.js";
import { console } from "../main.js";
import { sortImageFiles } from "../utils/imageFiles.js";
import { getZipPageNames } from "../utils/zipPages.js";
import { normalizeArtistName } from "../utils/artistName.js";
import { normalizeTagName } from "../utils/tagName.js";
import { DesktopCompanionSyncService } from "../services/companion/companionSyncService.js";
import { notifyCompanionLibraryChanged } from "../services/companion/companionSyncSignal.js";
import {
  DesktopPresentationService,
  isPresentationCoverPath,
} from "../services/companion/presentationService.js";
import { store as configStore } from "./configHandler.js";
import { getPresentationService } from "./presentationHandler.js";
import { parsePresentationMutation } from "../../types/presentation.js";
import { extractKoreanTitle } from "../../shared/title.js";

export { extractKoreanTitle } from "../../shared/title.js";

export interface ExcludeTerms {
  titleTerms: string[];
  idTerms: string[];
  artistTerms: string[];
  tagTerms: string[];
  seriesTerms: string[];
  groupTerms: string[];
  typeTerms: string[];
  languageTerms: string[];
  characterTerms: string[];
}

export interface ParsedSearchTerms extends ExcludeTerms {
  exclude: ExcludeTerms;
}

const PREFIXED_TERM_REGEX =
  /(-?)artist:(.+?)(?=\s*-?(?:id|artist|group|type|language|series|character|tag|male|female):|$)|(-?)(id|group|type|language|series|character|tag):\s*(\S+)/g;

const isNumericTerm = (term: string): boolean => /^\d+$/.test(term);

// 검색어 문자열을 프리픽스별로 분류하여 반환
export function parseSearchQuery(searchQuery: string): ParsedSearchTerms {
  const result: ParsedSearchTerms = {
    titleTerms: [],
    idTerms: [],
    artistTerms: [],
    tagTerms: [],
    seriesTerms: [],
    groupTerms: [],
    typeTerms: [],
    languageTerms: [],
    characterTerms: [],
    exclude: {
      titleTerms: [],
      idTerms: [],
      artistTerms: [],
      tagTerms: [],
      seriesTerms: [],
      groupTerms: [],
      typeTerms: [],
      languageTerms: [],
      characterTerms: [],
    },
  };

  if (!searchQuery) return result;

  const lowerCaseQuery = searchQuery.toLowerCase();
  const rawTitleTerms: string[] = [];

  let lastIndex = 0;
  let match;

  while ((match = PREFIXED_TERM_REGEX.exec(lowerCaseQuery)) !== null) {
    const isArtist = match[2] !== undefined;
    const isNegated = (isArtist ? match[1] : match[3]) === "-";
    const prefix = isArtist ? "artist" : match[4];
    const value = (isArtist ? match[2] : match[5]).trim();

    const leadingText = lowerCaseQuery.substring(lastIndex, match.index).trim();
    if (leadingText) {
      rawTitleTerms.push(...leadingText.split(" ").filter((t) => t.length > 0));
    }

    const target = isNegated ? result.exclude : result;
    switch (prefix) {
      case "id":
        target.idTerms.push(value);
        break;
      case "artist":
        target.artistTerms.push(normalizeArtistName(value));
        break;
      case "group":
        target.groupTerms.push(value);
        break;
      case "type":
        target.typeTerms.push(value);
        break;
      case "language":
        target.languageTerms.push(value);
        break;
      case "series":
        target.seriesTerms.push(value);
        break;
      case "character":
        target.characterTerms.push(value);
        break;
      case "tag":
        target.tagTerms.push(normalizeTagName(value));
        break;
    }
    lastIndex = PREFIXED_TERM_REGEX.lastIndex;
  }

  const remainingText = lowerCaseQuery.substring(lastIndex).trim();
  if (remainingText) {
    rawTitleTerms.push(...remainingText.split(" ").filter((t) => t.length > 0));
  }

  // male:/female: 접두사가 있는 항목은 tagTerms로 이동, - 접두사는 제외 조건으로 분류
  for (const term of rawTitleTerms) {
    if (term.startsWith("-")) {
      const stripped = term.slice(1);
      if (stripped.startsWith("male:") || stripped.startsWith("female:")) {
        result.exclude.tagTerms.push(stripped);
      } else if (stripped) {
        result.exclude.titleTerms.push(stripped);
      }
    } else if (term.startsWith("male:") || term.startsWith("female:")) {
      result.tagTerms.push(term);
    } else {
      result.titleTerms.push(term);
    }
  }

  return result;
}

function isPlaceholderCover(coverPath: string): boolean {
  try {
    return new URL(coverPath).hostname === "via.placeholder.com";
  } catch {
    return false;
  }
}

const withRelationAggregates = (query: Knex.QueryBuilder) =>
  query
    .leftJoin("BookArtist", "Book.id", "BookArtist.book_id")
    .leftJoin("Artist", "BookArtist.artist_id", "Artist.id")
    .leftJoin("BookTag", "Book.id", "BookTag.book_id")
    .leftJoin("Tag", "BookTag.tag_id", "Tag.id")
    .leftJoin("BookSeries", "Book.id", "BookSeries.book_id")
    .leftJoin("Series", "BookSeries.series_id", "Series.id")
    .leftJoin("BookGroup", "Book.id", "BookGroup.book_id")
    .leftJoin("Group", "BookGroup.group_id", "Group.id")
    .leftJoin("BookCharacter", "Book.id", "BookCharacter.book_id")
    .leftJoin("Character", "BookCharacter.character_id", "Character.id")
    .groupBy("Book.id");

async function fetchBookRelations(bookIds: number[]) {
  const relations = new Map<number, Record<string, string | null>>();
  if (bookIds.length === 0) return relations;

  const rows = await withRelationAggregates(
    db("Book")
      .select(
        "Book.id",
        db.raw("GROUP_CONCAT(DISTINCT Artist.name) as artists"),
        db.raw("GROUP_CONCAT(DISTINCT Tag.name) as tags"),
        db.raw("GROUP_CONCAT(DISTINCT Series.name) as series"),
        db.raw("GROUP_CONCAT(DISTINCT `Group`.name) as groups"),
        db.raw("GROUP_CONCAT(DISTINCT `Character`.name) as characters"),
      )
      .whereIn("Book.id", bookIds),
  );

  for (const row of rows) relations.set(row.id, row);
  return relations;
}

const toNameList = (value: string | null | undefined) =>
  value ? value.split(",").map((name: string) => ({ name })) : [];

function buildFilteredQuery(
  filter: FilterParams | null,
  { withArtists = false }: { withArtists?: boolean } = {},
) {
  const {
    searchQuery = "",
    readStatus = "all",
    isFavorite = false,
    libraryPath = "",
    offlineStatus = "all",
    seriesStatus = "all",
  } = filter || {};

  const subquery = db("Book")
    .select(
      "Book.*",
      "SeriesCollection.name as series_collection_name",
      "SeriesCollection.description as series_collection_description",
      "SeriesCollection.is_favorite as series_is_favorite",
      db.raw(`(
        SELECT COUNT(*) FROM Book AS SeriesBook
        WHERE SeriesBook.series_collection_id = Book.series_collection_id
      ) as series_book_count`),
      db.raw(`(
        SELECT COUNT(*) FROM Book AS SeriesBook
        WHERE SeriesBook.series_collection_id = Book.series_collection_id
          AND SeriesBook.is_read = 1
      ) as series_read_count`),
    )
    .leftJoin(
      "SeriesCollection",
      "Book.series_collection_id",
      "SeriesCollection.id",
    );

  if (withArtists) {
    subquery
      .select(db.raw("GROUP_CONCAT(DISTINCT Artist.name) as artists"))
      .leftJoin("BookArtist", "Book.id", "BookArtist.book_id")
      .leftJoin("Artist", "BookArtist.artist_id", "Artist.id")
      .groupBy("Book.id");
  }

  const mainQuery = db(subquery.as("sub"));

  if (libraryPath && libraryPath !== "all") {
    mainQuery.where("sub.path", "like", `${libraryPath}%`);
  }

  if (seriesStatus === "series") {
    mainQuery.whereNotNull("sub.series_collection_id");
  } else if (seriesStatus === "standalone") {
    mainQuery.whereNull("sub.series_collection_id");
  }

  if (searchQuery) {
    const {
      titleTerms,
      idTerms,
      artistTerms,
      tagTerms,
      seriesTerms,
      groupTerms,
      typeTerms,
      languageTerms,
      characterTerms,
      exclude,
    } = parseSearchQuery(searchQuery);

    if (idTerms.length > 0) {
      mainQuery.whereIn("sub.hitomi_id", idTerms);
    }
    if (artistTerms.length > 0) {
      for (const artist of artistTerms) {
        mainQuery.whereExists(function () {
          this.from("BookArtist")
            .innerJoin("Artist", "BookArtist.artist_id", "Artist.id")
            .whereRaw("BookArtist.book_id = sub.id")
            .whereRaw("LOWER(REPLACE(Artist.name, ' ', '_')) = ?", [artist]);
        });
      }
    }
    if (groupTerms.length > 0) {
      for (const group of groupTerms) {
        mainQuery.whereExists(function () {
          this.from("BookGroup")
            .innerJoin("Group", "BookGroup.group_id", "Group.id")
            .whereRaw("BookGroup.book_id = sub.id")
            .whereRaw("LOWER(`Group`.name) = ?", [group]);
        });
      }
    }
    if (typeTerms.length > 0) {
      for (const type of typeTerms) {
        mainQuery.whereRaw("LOWER(sub.type) LIKE ?", [`%${type}%`]);
      }
    }
    if (languageTerms.length > 0) {
      for (const language of languageTerms) {
        mainQuery.whereRaw(
          "LOWER(sub.language_name_english) LIKE ? OR LOWER(sub.language_name_local) LIKE ?",
          [`%${language}%`, `%${language}%`],
        );
      }
    }
    if (characterTerms.length > 0) {
      for (const character of characterTerms) {
        mainQuery.whereExists(function () {
          this.from("BookCharacter")
            .innerJoin(
              "Character",
              "BookCharacter.character_id",
              "Character.id",
            )
            .whereRaw("BookCharacter.book_id = sub.id")
            .whereRaw("LOWER(`Character`.name) = ?", [character]);
        });
      }
    }
    if (tagTerms.length > 0) {
      for (const tag of tagTerms) {
        mainQuery.whereExists(function () {
          this.from("BookTag")
            .innerJoin("Tag", "BookTag.tag_id", "Tag.id")
            .whereRaw("BookTag.book_id = sub.id")
            .whereRaw("LOWER(REPLACE(Tag.name, ' ', '_')) = ?", [tag]);
        });
      }
    }
    if (seriesTerms.length > 0) {
      for (const seriesName of seriesTerms) {
        mainQuery.whereExists(function () {
          this.from("BookSeries")
            .innerJoin("Series", "BookSeries.series_id", "Series.id")
            .whereRaw("BookSeries.book_id = sub.id")
            .whereRaw("LOWER(Series.name) = ?", [seriesName]);
        });
      }
    }
    if (titleTerms.length > 0) {
      for (const titleTerm of titleTerms) {
        mainQuery.where((builder) => {
          builder
            .whereRaw("LOWER(sub.title) LIKE ?", [`%${titleTerm}%`])
            .orWhereRaw("LOWER(sub.series_collection_name) LIKE ?", [
              `%${titleTerm}%`,
            ]);
          if (isNumericTerm(titleTerm)) {
            builder.orWhere("sub.hitomi_id", titleTerm);
          }
        });
      }
    }

    // 제외 조건 적용
    if (exclude.idTerms.length > 0) {
      mainQuery.whereNotIn("sub.hitomi_id", exclude.idTerms);
    }
    if (exclude.artistTerms.length > 0) {
      for (const artist of exclude.artistTerms) {
        mainQuery.whereNotExists(function () {
          this.from("BookArtist")
            .innerJoin("Artist", "BookArtist.artist_id", "Artist.id")
            .whereRaw("BookArtist.book_id = sub.id")
            .whereRaw("LOWER(REPLACE(Artist.name, ' ', '_')) = ?", [artist]);
        });
      }
    }
    if (exclude.groupTerms.length > 0) {
      for (const group of exclude.groupTerms) {
        mainQuery.whereNotExists(function () {
          this.from("BookGroup")
            .innerJoin("Group", "BookGroup.group_id", "Group.id")
            .whereRaw("BookGroup.book_id = sub.id")
            .whereRaw("LOWER(`Group`.name) = ?", [group]);
        });
      }
    }
    if (exclude.typeTerms.length > 0) {
      for (const type of exclude.typeTerms) {
        mainQuery.whereRaw("LOWER(sub.type) NOT LIKE ?", [`%${type}%`]);
      }
    }
    if (exclude.languageTerms.length > 0) {
      for (const language of exclude.languageTerms) {
        mainQuery.whereRaw(
          "LOWER(sub.language_name_english) NOT LIKE ? AND LOWER(sub.language_name_local) NOT LIKE ?",
          [`%${language}%`, `%${language}%`],
        );
      }
    }
    if (exclude.characterTerms.length > 0) {
      for (const character of exclude.characterTerms) {
        mainQuery.whereNotExists(function () {
          this.from("BookCharacter")
            .innerJoin(
              "Character",
              "BookCharacter.character_id",
              "Character.id",
            )
            .whereRaw("BookCharacter.book_id = sub.id")
            .whereRaw("LOWER(`Character`.name) = ?", [character]);
        });
      }
    }
    if (exclude.tagTerms.length > 0) {
      for (const tag of exclude.tagTerms) {
        mainQuery.whereNotExists(function () {
          this.from("BookTag")
            .innerJoin("Tag", "BookTag.tag_id", "Tag.id")
            .whereRaw("BookTag.book_id = sub.id")
            .whereRaw("LOWER(REPLACE(Tag.name, ' ', '_')) = ?", [tag]);
        });
      }
    }
    if (exclude.seriesTerms.length > 0) {
      for (const seriesName of exclude.seriesTerms) {
        mainQuery.whereNotExists(function () {
          this.from("BookSeries")
            .innerJoin("Series", "BookSeries.series_id", "Series.id")
            .whereRaw("BookSeries.book_id = sub.id")
            .whereRaw("LOWER(Series.name) = ?", [seriesName]);
        });
      }
    }
    if (exclude.titleTerms.length > 0) {
      for (const titleTerm of exclude.titleTerms) {
        mainQuery.whereRaw(
          "LOWER(sub.title) NOT LIKE ? AND (sub.series_collection_name IS NULL OR LOWER(sub.series_collection_name) NOT LIKE ?)",
          [`%${titleTerm}%`, `%${titleTerm}%`],
        );
        if (isNumericTerm(titleTerm)) {
          mainQuery.whereRaw("(sub.hitomi_id IS NULL OR sub.hitomi_id != ?)", [
            titleTerm,
          ]);
        }
      }
    }
  }

  if (filter?.groupSeries === false) {
    if (readStatus !== "all")
      mainQuery.where("sub.is_read", readStatus === "read" ? 1 : 0);
    if (isFavorite) mainQuery.where("sub.is_favorite", 1);
  } else {
    if (readStatus === "read") {
      mainQuery.whereRaw(`(
      (sub.series_collection_id IS NULL AND sub.is_read = 1)
      OR
      (sub.series_collection_id IS NOT NULL AND sub.series_book_count > 0 AND sub.series_read_count = sub.series_book_count)
    )`);
    } else if (readStatus === "unread") {
      mainQuery.whereRaw(`(
      (sub.series_collection_id IS NULL AND sub.is_read = 0)
      OR
      (sub.series_collection_id IS NOT NULL AND (sub.series_book_count <= 0 OR sub.series_read_count < sub.series_book_count))
    )`);
    }

    if (isFavorite) {
      mainQuery.whereRaw(`(
      (sub.series_collection_id IS NULL AND sub.is_favorite = 1)
      OR
      (sub.series_collection_id IS NOT NULL AND sub.series_is_favorite = 1)
    )`);
    }
  }

  // 오프라인 상태 필터 (외장하드 분리 등으로 접근 불가한 책)
  if (offlineStatus === "online") {
    mainQuery.where("sub.is_offline", false);
  } else if (offlineStatus === "offline") {
    mainQuery.where("sub.is_offline", true);
  }

  return mainQuery;
}

// Quadratic hash over a 31-bit prime. Every intermediate stays below SQLite's
// signed 64-bit integer limit, unlike the upstream 32-bit multiply sequence.
export const seededShuffleOrderSql = (
  seed: unknown,
  idRef = "sub.id",
): string | null => {
  if (
    typeof seed !== "number" ||
    !Number.isInteger(seed) ||
    seed < 0 ||
    seed >= 2 ** 30
  ) {
    return null;
  }

  const prime = 2147483647;
  const value = `(((${idRef} % ${prime}) + ${seed}) % ${prime})`;
  return `((${value}) * (${value}) + (${value}) * 1103515245 + 12345) % ${prime}`;
};

export const SORTABLE_COLUMNS = [
  "title",
  "added_at",
  "file_mtime",
  "last_read_at",
  "artists",
  "page_count",
  "hitomi_id",
  "random",
] as const;

export type SortableColumn = (typeof SORTABLE_COLUMNS)[number];

export const normalizeSortBy = (value: unknown): SortableColumn =>
  SORTABLE_COLUMNS.includes(value as SortableColumn)
    ? (value as SortableColumn)
    : "added_at";

export const normalizeSortOrder = (value: unknown): "asc" | "desc" =>
  value === "asc" ? "asc" : "desc";

export const handleGetBooks = async (
  params: FilterParams & { pageParam?: number; pageSize?: number },
) => {
  const { pageParam = 0, pageSize = 50 } = params;
  const sortBy = normalizeSortBy(params.sortBy);
  const sortOrder = normalizeSortOrder(params.sortOrder);

  const mainQuery = buildFilteredQuery(params, {
    withArtists: sortBy === "artists",
  });

  // 시리즈는 정렬 순서상 첫 책만 대표 카드로 노출합니다.
  if (params.groupSeries !== false)
    mainQuery.where((builder) => {
      builder.whereNull("sub.series_collection_id").orWhereRaw(`sub.id = (
      SELECT SeriesBook.id FROM Book AS SeriesBook
      WHERE SeriesBook.series_collection_id = sub.series_collection_id
      ORDER BY COALESCE(SeriesBook.series_order_index, 2147483647), SeriesBook.id
      LIMIT 1
    )`);
    });

  // 3. 필터가 적용된 상태에서 전체 카운트 계산
  const totalCountQuery = mainQuery.clone().count("* as count").first();
  const totalBooks = await totalCountQuery;

  // 4. 정렬 및 페이지네이션 적용
  if (sortBy === "random") {
    const shuffleSql = seededShuffleOrderSql(params.randomSeed);
    mainQuery.orderByRaw(shuffleSql ? `${shuffleSql}, sub.id` : "RANDOM()");
  } else if (sortBy === "hitomi_id") {
    mainQuery.orderByRaw(
      `CAST(sub.hitomi_id AS INTEGER) ${sortOrder}, sub.id ${sortOrder}`,
    );
  } else if (sortBy === "added_at" && params.groupSeries !== false) {
    mainQuery
      .select("sub.*")
      .leftJoin(
        "Book as latest",
        "latest.id",
        db.raw(`(
        SELECT member.id FROM Book AS member
        WHERE member.series_collection_id = sub.series_collection_id
        ORDER BY member.added_at DESC, member.id DESC
        LIMIT 1
      )`),
      )
      .orderByRaw(
        `COALESCE(latest.added_at, sub.added_at) ${sortOrder}, COALESCE(latest.id, sub.id) ${sortOrder}`,
      );
  } else {
    mainQuery.orderBy(`sub.${sortBy}`, sortOrder).orderBy("sub.id", sortOrder);
  }
  mainQuery.offset(pageParam * pageSize).limit(pageSize);

  const books = await mainQuery;

  const prioritizeKoreanTitles = configStore.get(
    "prioritizeKoreanTitles",
    false,
  );

  const relations = await fetchBookRelations(books.map((book) => book.id));
  const formattedBooks = await Promise.all(
    books.map(async (book) => {
      const presentation = book.series_collection_name
        ? await getPresentationService().getSeries(book.series_collection_name)
        : null;
      const related = relations.get(book.id);
      return {
        ...book,
        ...(params.groupSeries === false
          ? { series_collection_id: null, series_collection_name: null }
          : {}),
        series_display_title:
          params.groupSeries === false
            ? undefined
            : presentation?.display_title,
        series_cover_path:
          params.groupSeries === false ? undefined : presentation?.coverPath,
        title: extractKoreanTitle(book.title, prioritizeKoreanTitles),
        artists: toNameList(related?.artists),
        tags: toNameList(related?.tags),
        series: toNameList(related?.series),
        groups: toNameList(related?.groups),
        characters: toNameList(related?.characters),
      };
    }),
  );

  return {
    data: formattedBooks,
    hasNextPage: (pageParam + 1) * pageSize < Number(totalBooks?.count || 0),
    nextPage: pageParam + 1,
    totalCount: Number(totalBooks?.count || 0),
  };
};

export const handleGetBook = async (bookId: number) => {
  const book = await buildFilteredQuery({}).where("sub.id", bookId).first();

  if (!book) {
    return null;
  }

  const prioritizeKoreanTitles = configStore.get(
    "prioritizeKoreanTitles",
    false,
  );
  const related = (await fetchBookRelations([book.id])).get(book.id);

  return {
    ...book,
    title: extractKoreanTitle(book.title, prioritizeKoreanTitles),
    artists: toNameList(related?.artists),
    tags: toNameList(related?.tags),
    series: toNameList(related?.series),
    groups: toNameList(related?.groups),
    characters: toNameList(related?.characters),
  };
};

export const handleUpdateBookMetadata = async ({
  bookId,
  metadata,
}: {
  bookId: number;
  metadata: EditableBookMetadata;
}) => {
  const checked = parsePresentationMutation({
    mutationId: "validate",
    baseVersion: 0,
    value: {
      key: metadata.hitomi_id?.trim()
        ? `hitomi:${metadata.hitomi_id.trim()}`
        : "sync:validate",
      title: metadata.title,
      metadata: {
        ...metadata,
        hitomiId: metadata.hitomi_id,
        galleryType: metadata.type,
        language: metadata.language_name_local,
      },
    },
  });
  if (!checked)
    return {
      success: false,
      error: "제목·Hitomi ID·메타데이터 형식이나 길이를 확인하세요.",
    };
  const title = checked.value.title;

  try {
    await db.transaction(async (trx) => {
      const currentBook = await trx("Book").where("id", bookId).first();
      if (!currentBook) {
        throw new Error("책을 찾을 수 없습니다");
      }
      if (metadata.presentationVersion !== undefined) {
        const key = currentBook.hitomi_id
          ? `hitomi:${currentBook.hitomi_id}`
          : `sync:${currentBook.sync_id}`;
        const current = await trx("GalleryPresentation")
          .where("resource_key", key)
          .first();
        if ((current?.version ?? 0) !== metadata.presentationVersion)
          throw new Error(
            "다른 기기에서 변경했습니다. 편집을 취소한 뒤 다시 열어 최신 내용을 확인하세요.",
          );
      }
      await trx("Book")
        .where("id", bookId)
        .update({
          title,
          custom_title: title,
          state_version: trx.raw("coalesce(state_version, 0) + 1"),
          state_updated_at: trx.fn.now(),
          hitomi_id: metadata.hitomi_id?.trim() || null,
          type: metadata.type?.trim() || null,
          language_name_local: metadata.language_name_local?.trim() || null,
        });

      const relations = [
        ["Artist", "BookArtist", "artist_id", metadata.artists],
        ["Tag", "BookTag", "tag_id", metadata.tags],
        ["Series", "BookSeries", "series_id", metadata.series],
        ["Group", "BookGroup", "group_id", metadata.groups],
        ["Character", "BookCharacter", "character_id", metadata.characters],
      ] as const;
      for (const [
        entityTable,
        junctionTable,
        foreignKey,
        values,
      ] of relations) {
        await trx(junctionTable).where("book_id", bookId).delete();
        for (const name of [
          ...new Set(
            values
              .map((value) =>
                entityTable === "Artist"
                  ? normalizeArtistName(value)
                  : entityTable === "Tag"
                    ? normalizeTagName(value)
                    : value.trim(),
              )
              .filter(Boolean),
          ),
        ]) {
          let entity =
            entityTable === "Artist"
              ? await trx(entityTable)
                  .whereRaw("LOWER(REPLACE(name, ' ', '_')) = ?", [
                    name.toLowerCase(),
                  ])
                  .first()
              : await trx(entityTable).where("name", name).first();
          if (!entity) {
            const [id] = await trx(entityTable).insert({ name });
            entity = { id };
          }
          await trx(junctionTable).insert({
            book_id: bookId,
            [foreignKey]: entity.id,
          });
        }
      }
      await new DesktopPresentationService(db, "").captureDesktopEdit(
        bookId,
        trx,
      );
    });
    const editedBook = await db("Book").where("id", bookId).first();
    notifyCompanionLibraryChanged(
      true,
      editedBook.hitomi_id
        ? `hitomi:${editedBook.hitomi_id}`
        : `sync:${editedBook.sync_id}`,
    );
    return { success: true };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
};

export const handleGetTags = async () => {
  return await db("Tag").select("*");
};

export const handleGetArtists = async () => {
  return await db("Artist").select("*");
};

export const handleGetSeries = async () => {
  return await db("Series").select("*");
};

export const handleGetGroups = async () => {
  return await db("Group").select("*");
};

export const handleGetCharacters = async () => {
  return await db("Character").select("*");
};

export const handleGetTypes = async () => {
  return await db("Book").distinct("type").whereNotNull("type").select("type");
};

export const handleGetLanguages = async () => {
  const languages = await db("Book")
    .distinct("language_name_english", "language_name_local")
    .whereNotNull("language_name_english")
    .orWhereNotNull("language_name_local")
    .select("language_name_english", "language_name_local");

  const uniqueLanguages = new Set<string>();
  languages.forEach(
    (lang: {
      language_name_english?: string;
      language_name_local?: string;
    }) => {
      if (lang.language_name_english)
        uniqueLanguages.add(lang.language_name_english);
      if (lang.language_name_local)
        uniqueLanguages.add(lang.language_name_local);
    },
  );
  return Array.from(uniqueLanguages).map((name) => ({ name }));
};

export const handleGetBookPagePaths = async (bookId: number) => {
  try {
    const book = await db("Book").where("id", bookId).first();

    if (!book || !book.path) {
      console.error(
        `[Main] Book not found or path missing for bookId: ${bookId}`,
      );
      return { success: false, error: "Book not found or path missing" };
    }

    const bookPath = book.path;
    const pagePaths: string[] = [];

    // 폴더인 경우
    const isDirectory = await fs
      .stat(bookPath)
      .then((stat) => stat.isDirectory())
      .catch(() => false);
    if (isDirectory) {
      const imageFiles = sortImageFiles(await fs.readdir(bookPath));
      for (let i = 0; i < imageFiles.length; i++) {
        pagePaths.push(`doujinzip://page/${bookId}/${i}`);
      }
      return {
        success: true,
        data: pagePaths,
        title: book.title,
        is_favorite: book.is_favorite,
      };
    } else if (/.(cbz|zip)$/i.exec(bookPath)) {
      const fileNames = await getZipPageNames(bookPath);
      for (let i = 0; i < fileNames.length; i++) {
        pagePaths.push(`doujinzip://page/${bookId}/${i}`);
      }
      return {
        success: true,
        data: pagePaths,
        title: book.title,
        is_favorite: book.is_favorite,
      };
    } else {
      console.warn(
        `[Main] Unsupported book format for bookId: ${bookId}, path: ${bookPath}`,
      );
      return { success: false, error: "Unsupported book format" };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `[Main] Error getting book page paths for bookId ${bookId}:`,
      error,
    );
    return { success: false, error: message };
  }
};

export const handleUpdateBookCurrentPage = async ({
  bookId,
  currentPage,
}: {
  bookId: number;
  currentPage: number;
}) => {
  try {
    const book = await db("Book")
      .select("page_count")
      .where("id", bookId)
      .first();
    const completed =
      Number(book?.page_count || 0) > 0 &&
      currentPage >= Number(book.page_count);
    const result = await new DesktopCompanionSyncService(db).applyDesktopChange(
      bookId,
      {
        currentPage,
        ...(completed ? { isRead: true } : {}),
      },
    );
    if (result.status === "applied") notifyCompanionLibraryChanged(false);
    return result.status === "not_found"
      ? { success: false, error: "Book not found" }
      : { success: true };
  } catch (error) {
    console.error("Failed to update current page:", error);
    return { success: false, error };
  }
};

export const handleSetBookRead = async ({
  bookId,
  isRead,
}: {
  bookId: number;
  isRead: boolean;
}) => {
  const result = await new DesktopCompanionSyncService(db).applyDesktopChange(
    bookId,
    { isRead },
  );
  if (result.status === "applied") notifyCompanionLibraryChanged(false);
  return result.status === "not_found"
    ? { success: false, error: "Book not found" }
    : { success: true, is_read: isRead };
};

export const handleSetSeriesRead = async ({
  seriesId,
  isRead,
}: {
  seriesId: number;
  isRead: boolean;
}) => {
  const books = await db("Book")
    .select("id")
    .where("series_collection_id", seriesId);
  if (books.length === 0) return { success: false, error: "Series is empty" };
  const sync = new DesktopCompanionSyncService(db);
  await Promise.all(
    books.map((book) => sync.applyDesktopChange(Number(book.id), { isRead })),
  );
  notifyCompanionLibraryChanged(false);
  return { success: true, is_read: isRead };
};

export const handleGetBookCurrentPage = async (bookId: number) => {
  try {
    const book = await db("Book").where("id", bookId).first();
    return { success: true, currentPage: book?.current_page || 1 };
  } catch (error) {
    console.error("Failed to get current page:", error);
    return { success: false, error };
  }
};

export const handleGetLibraryFolderStats = async (folderPath: string) => {
  try {
    const [books, scan] = await Promise.all([
      db("Book")
        .where("path", "like", `${folderPath}%`)
        .count("* as bookCount")
        .first(),
      db("LibraryScanHistory")
        .select("last_scanned_at")
        .where("folder", folderPath)
        .first(),
    ]);
    return {
      success: true,
      data: {
        bookCount: Number(books?.bookCount ?? 0),
        lastScanned: scan?.last_scanned_at ?? null,
      },
    };
  } catch (error) {
    console.error(`Failed to get stats for folder ${folderPath}:`, error);
    return { success: false, error };
  }
};

export const handleGetNextBook = async ({
  currentBookId,
  mode,
  filter,
}: {
  currentBookId: number;
  mode: "next" | "random";
  filter: FilterParams | null;
}) => {
  try {
    const sortBy = normalizeSortBy(filter?.sortBy);
    const sortOrder = normalizeSortOrder(filter?.sortOrder);
    const mainQuery = buildFilteredQuery(filter, {
      withArtists: sortBy === "artists",
    });

    const viewerExcludeCompleted = configStore.get("viewerExcludeCompleted");
    if (viewerExcludeCompleted) {
      mainQuery.where((builder) =>
        builder
          .whereNull("sub.page_count")
          .orWhere("sub.page_count", 0)
          .orWhereNull("sub.current_page")
          .orWhereRaw("sub.current_page < sub.page_count"),
      );
    }

    const shuffleSql =
      sortBy === "random" ? seededShuffleOrderSql(filter?.randomSeed) : null;

    if (mode === "random" || (sortBy === "random" && !shuffleSql)) {
      const randomBook = await mainQuery
        .whereNot("sub.id", currentBookId)
        .orderByRaw("RANDOM()")
        .first();
      if (randomBook) {
        return {
          success: true,
          nextBookId: randomBook.id,
          nextBookTitle: randomBook.title,
        };
      }
      return { success: true, nextBookId: null };
    }

    if (sortBy === "random" && shuffleSql) {
      const currentHashSql = seededShuffleOrderSql(
        filter?.randomSeed,
        "Book.id",
      )!;
      const nextBook = await mainQuery
        .whereRaw(
          `(${shuffleSql}, sub.id) > ((SELECT ${currentHashSql} FROM Book WHERE Book.id = ?), ?)`,
          [currentBookId, currentBookId],
        )
        .orderByRaw(`${shuffleSql}, sub.id`)
        .first();
      return nextBook
        ? {
            success: true,
            nextBookId: nextBook.id,
            nextBookTitle: nextBook.title,
          }
        : { success: true, nextBookId: null };
    }

    // Sequential mode
    const currentBook = await buildFilteredQuery(null, {
      withArtists: sortBy === "artists",
    })
      .where("sub.id", currentBookId)
      .first();
    if (!currentBook) {
      return { success: false, error: "Current book not found" };
    }

    if (sortBy === "hitomi_id") {
      // CAST(NULL AS INTEGER) = NULL 이라 0 비교로 매칭되지 않으므로, hitomi_id가 NULL인 책은
      // SQLite 정렬 규칙(asc=최소·맨 앞, desc=최대·맨 뒤)에 맞춰 별도 분기한다.
      const rawHitomiId = currentBook.hitomi_id;
      const isNullValue = rawHitomiId === null || rawHitomiId === undefined;
      if (isNullValue) {
        if (sortOrder === "desc") {
          // desc 그리드: 값 있는 책(CAST desc) → NULL 그룹(id desc). 다음은 같은 NULL 그룹 내 id가 더 작은 책.
          mainQuery
            .whereNull("sub.hitomi_id")
            .where("sub.id", "<", currentBookId);
          mainQuery.orderByRaw(
            "CAST(sub.hitomi_id AS INTEGER) DESC, sub.id DESC",
          );
        } else {
          // asc 그리드: NULL 그룹(id asc)이 맨 앞. 다음은 같은 NULL 그룹 내 id가 더 큰 책,
          // 또는 값 있는 모든 책(NULL이 가장 작으므로 뒤에 옴).
          mainQuery.where((builder) =>
            builder
              .whereNotNull("sub.hitomi_id")
              .orWhere((b) =>
                b
                  .whereNull("sub.hitomi_id")
                  .where("sub.id", ">", currentBookId),
              ),
          );
          mainQuery.orderByRaw(
            "CAST(sub.hitomi_id AS INTEGER) ASC, sub.id ASC",
          );
        }
      } else {
        const sortValue = Number(rawHitomiId);
        if (sortOrder === "desc") {
          mainQuery.where((builder) =>
            builder
              .where(db.raw("CAST(sub.hitomi_id AS INTEGER)"), "<", sortValue)
              .orWhere((b) =>
                b
                  .where(
                    db.raw("CAST(sub.hitomi_id AS INTEGER)"),
                    "=",
                    sortValue,
                  )
                  .where("sub.id", "<", currentBookId),
              )
              .orWhereNull("sub.hitomi_id"),
          );
          mainQuery.orderByRaw(
            "CAST(sub.hitomi_id AS INTEGER) DESC, sub.id DESC",
          );
        } else {
          mainQuery.where((builder) =>
            builder
              .where(db.raw("CAST(sub.hitomi_id AS INTEGER)"), ">", sortValue)
              .orWhere((b) =>
                b
                  .where(
                    db.raw("CAST(sub.hitomi_id AS INTEGER)"),
                    "=",
                    sortValue,
                  )
                  .where("sub.id", ">", currentBookId),
              ),
          );
          mainQuery.orderByRaw(
            "CAST(sub.hitomi_id AS INTEGER) ASC, sub.id ASC",
          );
        }
      }
    } else {
      const sortColumn = `sub.${sortBy}`;
      const sortValue = currentBook[sortBy];
      // 정렬 값이 NULL인 책(예: 작가/태그 메타데이터가 없는 책)도 커서 비교가 깨지지 않도록
      // NULL을 SQLite 정렬 규칙(asc=최소, desc=최대)에 맞춰 별도 분기로 처리한다.
      const isNullValue = sortValue === null || sortValue === undefined;
      if (sortOrder === "desc") {
        // desc 그리드 순서: 값 있는 책(col desc) → NULL 그룹(id desc)
        if (isNullValue) {
          // 현재 책이 NULL 그룹 → 다음은 같은 NULL 그룹 내 id가 더 작은 책뿐
          mainQuery.whereNull(sortColumn).where("sub.id", "<", currentBookId);
        } else {
          mainQuery.where((builder) =>
            builder
              .where(sortColumn, "<", sortValue)
              .orWhere((b) =>
                b
                  .where(sortColumn, "=", sortValue)
                  .where("sub.id", "<", currentBookId),
              )
              .orWhereNull(sortColumn),
          );
        }
        mainQuery.orderBy(sortColumn, "desc").orderBy("sub.id", "desc");
      } else {
        // asc 그리드 순서: NULL 그룹(id asc) → 값 있는 책(col asc)
        if (isNullValue) {
          // 현재 책이 NULL 그룹(맨 앞) → 다음은 같은 NULL 그룹 내 id가 더 큰 책,
          // 또는 정렬 값이 있는 모든 책(NULL이 가장 작으므로 뒤에 옴)
          mainQuery.where((builder) =>
            builder
              .whereNotNull(sortColumn)
              .orWhere((b) =>
                b.whereNull(sortColumn).where("sub.id", ">", currentBookId),
              ),
          );
        } else {
          mainQuery.where((builder) =>
            builder
              .where(sortColumn, ">", sortValue)
              .orWhere((b) =>
                b
                  .where(sortColumn, "=", sortValue)
                  .where("sub.id", ">", currentBookId),
              ),
          );
        }
        mainQuery.orderBy(sortColumn, "asc").orderBy("sub.id", "asc");
      }
    }

    const nextBook = await mainQuery.first();

    if (nextBook) {
      return {
        success: true,
        nextBookId: nextBook.id,
        nextBookTitle: nextBook.title,
      };
    } else {
      return { success: true, nextBookId: null };
    }
  } catch (error) {
    console.error("Failed to get next book:", error);
    return { success: false, error: (error as Error).message };
  }
};

export const handleGetPrevBook = async ({
  currentBookId,
  filter,
}: {
  currentBookId: number;
  filter: FilterParams | null;
}) => {
  try {
    const sortBy = normalizeSortBy(filter?.sortBy);
    const sortOrder = normalizeSortOrder(filter?.sortOrder);
    const mainQuery = buildFilteredQuery(filter, {
      withArtists: sortBy === "artists",
    });

    const shuffleSql =
      sortBy === "random" ? seededShuffleOrderSql(filter?.randomSeed) : null;

    if (sortBy === "random" && !shuffleSql) {
      const randomBook = await mainQuery
        .whereNot("sub.id", currentBookId)
        .orderByRaw("RANDOM()")
        .first();
      if (randomBook) {
        return {
          success: true,
          prevBookId: randomBook.id,
          prevBookTitle: randomBook.title,
        };
      }
      return { success: true, prevBookId: null };
    }

    if (sortBy === "random" && shuffleSql) {
      const currentHashSql = seededShuffleOrderSql(
        filter?.randomSeed,
        "Book.id",
      )!;
      const prevBook = await mainQuery
        .whereRaw(
          `(${shuffleSql}, sub.id) < ((SELECT ${currentHashSql} FROM Book WHERE Book.id = ?), ?)`,
          [currentBookId, currentBookId],
        )
        .orderByRaw(`${shuffleSql} DESC, sub.id DESC`)
        .first();
      return prevBook
        ? {
            success: true,
            prevBookId: prevBook.id,
            prevBookTitle: prevBook.title,
          }
        : { success: true, prevBookId: null };
    }

    const currentBook = await buildFilteredQuery(null, {
      withArtists: sortBy === "artists",
    })
      .where("sub.id", currentBookId)
      .first();
    if (!currentBook) {
      return { success: false, error: "Current book not found" };
    }

    if (sortBy === "hitomi_id") {
      // hitomi_id가 NULL인 책도 커서 비교가 깨지지 않도록 SQLite 정렬 규칙에 맞춰 처리.
      const rawHitomiId = currentBook.hitomi_id;
      const isNullValue = rawHitomiId === null || rawHitomiId === undefined;
      if (isNullValue) {
        if (sortOrder === "desc") {
          // desc 그리드 역순 정렬로 first → 현재 직전.
          // 앞 = 값 있는 모든 책(NULL보다 앞) 또는 같은 NULL 그룹 내 id가 더 큰 책(desc 그리드에서 id가 클수록 앞).
          mainQuery.where((builder) =>
            builder
              .whereNotNull("sub.hitomi_id")
              .orWhere((b) =>
                b
                  .whereNull("sub.hitomi_id")
                  .where("sub.id", ">", currentBookId),
              ),
          );
          mainQuery.orderByRaw(
            "CAST(sub.hitomi_id AS INTEGER) ASC, sub.id ASC",
          );
        } else {
          // asc 그리드 역순 정렬로 first. 앞 = 같은 NULL 그룹 내 id가 더 작은 책뿐.
          mainQuery
            .whereNull("sub.hitomi_id")
            .where("sub.id", "<", currentBookId);
          mainQuery.orderByRaw(
            "CAST(sub.hitomi_id AS INTEGER) DESC, sub.id DESC",
          );
        }
      } else {
        const sortValue = Number(rawHitomiId);
        if (sortOrder === "desc") {
          mainQuery.where((builder) =>
            builder
              .where(db.raw("CAST(sub.hitomi_id AS INTEGER)"), ">", sortValue)
              .orWhere((b) =>
                b
                  .where(
                    db.raw("CAST(sub.hitomi_id AS INTEGER)"),
                    "=",
                    sortValue,
                  )
                  .where("sub.id", ">", currentBookId),
              ),
          );
          mainQuery.orderByRaw(
            "CAST(sub.hitomi_id AS INTEGER) ASC, sub.id ASC",
          );
        } else {
          mainQuery.where((builder) =>
            builder
              .where(db.raw("CAST(sub.hitomi_id AS INTEGER)"), "<", sortValue)
              .orWhere((b) =>
                b
                  .where(
                    db.raw("CAST(sub.hitomi_id AS INTEGER)"),
                    "=",
                    sortValue,
                  )
                  .where("sub.id", "<", currentBookId),
              )
              .orWhereNull("sub.hitomi_id"),
          );
          mainQuery.orderByRaw(
            "CAST(sub.hitomi_id AS INTEGER) DESC, sub.id DESC",
          );
        }
      }
    } else {
      const sortColumn = `sub.${sortBy}`;
      const sortValue = currentBook[sortBy];
      // 정렬 값이 NULL인 책도 커서 비교가 깨지지 않도록 SQLite 정렬 규칙에 맞춰 처리.
      const isNullValue = sortValue === null || sortValue === undefined;
      if (sortOrder === "desc") {
        // desc 그리드 순서: 값 있는 책(col desc) → NULL 그룹(id desc)
        if (isNullValue) {
          // 현재 책이 NULL 그룹 → 이전은 값 있는 모든 책(NULL보다 앞) 또는
          // 같은 NULL 그룹 내 id가 더 큰 책(desc 그리드에서 id가 클수록 앞)
          mainQuery.where((builder) =>
            builder
              .whereNotNull(sortColumn)
              .orWhere((b) =>
                b.whereNull(sortColumn).where("sub.id", ">", currentBookId),
              ),
          );
        } else {
          mainQuery.where((builder) =>
            builder
              .where(sortColumn, ">", sortValue)
              .orWhere((b) =>
                b
                  .where(sortColumn, "=", sortValue)
                  .where("sub.id", ">", currentBookId),
              ),
          );
        }
        mainQuery.orderBy(sortColumn, "asc").orderBy("sub.id", "asc");
      } else {
        // asc 그리드 순서: NULL 그룹(id asc) → 값 있는 책(col asc)
        if (isNullValue) {
          // 현재 책이 NULL 그룹(맨 앞) → 이전은 같은 NULL 그룹 내 id가 더 작은 책뿐
          mainQuery.whereNull(sortColumn).where("sub.id", "<", currentBookId);
        } else {
          mainQuery.where((builder) =>
            builder
              .where(sortColumn, "<", sortValue)
              .orWhere((b) =>
                b
                  .where(sortColumn, "=", sortValue)
                  .where("sub.id", "<", currentBookId),
              )
              .orWhereNull(sortColumn),
          );
        }
        mainQuery.orderBy(sortColumn, "desc").orderBy("sub.id", "desc");
      }
    }

    const prevBook = await mainQuery.first();

    if (prevBook) {
      return {
        success: true,
        prevBookId: prevBook.id,
        prevBookTitle: prevBook.title,
      };
    } else {
      return { success: true, prevBookId: null };
    }
  } catch (error) {
    console.error("Failed to get previous book:", error);
    return { success: false, error: (error as Error).message };
  }
};

export const handleGetRandomBook = async (filter: FilterParams | null) => {
  try {
    const mainQuery = buildFilteredQuery(filter);

    const viewerExcludeCompleted = configStore.get("viewerExcludeCompleted");
    if (viewerExcludeCompleted) {
      mainQuery.where((builder) =>
        builder
          .whereNull("sub.page_count")
          .orWhere("sub.page_count", 0)
          .orWhereNull("sub.current_page")
          .orWhereRaw("sub.current_page < sub.page_count"),
      );
    }

    const randomBook = await mainQuery.orderByRaw("RANDOM()").first();
    if (randomBook) {
      return {
        success: true,
        bookId: randomBook.id,
        bookTitle: randomBook.title,
      };
    }
    return { success: false, error: "No books found in the library." };
  } catch (error) {
    console.error("Failed to get random book:", error);
    return { success: false, error };
  }
};

export const handleToggleBookFavorite = async ({
  bookId,
  isFavorite,
}: {
  bookId: number;
  isFavorite: boolean;
}) => {
  try {
    const result = await new DesktopCompanionSyncService(db).applyDesktopChange(
      bookId,
      {
        isFavorite,
      },
    );
    if (result.status === "applied") notifyCompanionLibraryChanged(false);
    return result.status === "not_found"
      ? { success: false, error: "Book not found" }
      : { success: true, is_favorite: isFavorite };
  } catch (error) {
    console.error(`Failed to toggle favorite for book ${bookId}:`, error);
    return { success: false, error };
  }
};

export const handleOpenBookFolder = async (bookPath: string) => {
  try {
    // shell.showItemInFolder는 파일 관리자에서 해당 항목을 보여줍니다.
    // 파일 경로를 제공하면 해당 파일이 선택(포커스)됩니다.
    shell.showItemInFolder(bookPath);
    return { success: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Error showing item in folder ${bookPath}:`, error);
    return { success: false, error: message };
  }
};

export const handleCheckBookExistsByHitomiId = async (hitomiId: number) => {
  try {
    if (!hitomiId) {
      return { success: false, error: "Hitomi ID is required." };
    }
    const book = await db("Book")
      .where("hitomi_id", hitomiId.toString())
      .first();
    return { success: true, exists: !!book, bookId: book ? book.id : null };
  } catch (error) {
    console.error(
      `Failed to check book existence for hitomi_id ${hitomiId}:`,
      error,
    );
    return { success: false, error };
  }
};

export const handleCheckBooksExistByHitomiIds = async (hitomiIds: number[]) => {
  try {
    const uniqueIds = [
      ...new Set(hitomiIds.filter((id) => Number.isInteger(id) && id > 0)),
    ];
    const result: Record<number, number> = {};

    for (let offset = 0; offset < uniqueIds.length; offset += 500) {
      const rows = await db("Book")
        .whereIn("hitomi_id", uniqueIds.slice(offset, offset + 500).map(String))
        .orderBy("id", "asc")
        .select("id", "hitomi_id");
      for (const row of rows) {
        const hitomiId = Number(row.hitomi_id);
        if (Number.isInteger(hitomiId) && result[hitomiId] === undefined) {
          result[hitomiId] = row.id;
        }
      }
    }

    return { success: true, data: result };
  } catch (error) {
    console.error("Failed to check book existence by Hitomi IDs:", error);
    return { success: false, error: (error as Error).message };
  }
};

export const handleDeleteBook = async (
  bookId: number,
  options?: { permanent?: boolean },
) => {
  try {
    const book = await db("Book").where("id", bookId).first();

    if (!book) {
      return { success: false, error: "Book not found." };
    }

    // 실제 파일/폴더 삭제 — 기본은 휴지통 이동, permanent 옵션 시 영구 삭제.
    // 휴지통 이동 실패 시 DB 레코드를 보존해야 하므로 파일 삭제를 먼저 수행한다.
    if (book.path) {
      try {
        const stats = await fs.stat(book.path);
        if (options?.permanent) {
          if (stats.isDirectory()) {
            await fs.rm(book.path, { recursive: true, force: true });
          } else if (stats.isFile()) {
            await fs.unlink(book.path);
          }
        } else {
          await shell.trashItem(book.path);
        }
      } catch (fileError) {
        const code = (fileError as NodeJS.ErrnoException).code;
        // 파일이 이미 없으면(ENOENT) 정상 진행 — DB만 정리
        if (code !== "ENOENT") {
          // 파일 삭제 실패(영구/휴지통 공통): DB 레코드를 보존하고 실패 반환.
          // 파일과 DB가 항상 함께 유지되거나 함께 삭제되도록 일관성을 보장한다.
          const action = options?.permanent ? "영구 삭제" : "휴지통으로 이동";
          console.error(
            `[Main] Failed to delete physical file/folder ${book.path}:`,
            fileError,
          );
          return {
            success: false,
            error: `파일을 ${action}하지 못했습니다.`,
          };
        }
      }
    }

    await db.transaction(async (trx) => {
      // 연관 테이블 먼저 삭제
      await trx("BookArtist").where("book_id", bookId).del();
      await trx("BookTag").where("book_id", bookId).del();
      await trx("BookSeries").where("book_id", bookId).del();
      await trx("BookGroup").where("book_id", bookId).del();
      await trx("BookCharacter").where("book_id", bookId).del();
      await trx("BookHistory").where("book_id", bookId).del();

      // 마지막으로 책 레코드 삭제
      await trx("Book").where("id", bookId).del();
    });

    // 썸네일은 캐시 파일이므로 즉시 삭제 (플레이스홀더 제외)
    if (
      book.cover_path &&
      !isPlaceholderCover(book.cover_path) &&
      !isPresentationCoverPath(book.cover_path)
    ) {
      try {
        await fs.unlink(book.cover_path);
      } catch {
        // ENOENT는 무시 (이미 삭제됨)
      }
    }

    notifyCompanionLibraryChanged();
    return { success: true };
  } catch (error) {
    console.error(`[Main] Failed to delete book ${bookId}:`, error);
    return {
      success: false,
      error: (error as Error).message || "Unknown error",
    };
  }
};

export function registerBookHandlers() {
  ipcMain.handle("get-books", (_event, params) => handleGetBooks(params));
  ipcMain.handle("get-book", (_event, bookId) => handleGetBook(bookId));
  ipcMain.handle("get-tags", (_event) => handleGetTags());
  ipcMain.handle("get-artists", (_event) => handleGetArtists());
  ipcMain.handle("get-series", (_event) => handleGetSeries());
  ipcMain.handle("get-groups", (_event) => handleGetGroups());
  ipcMain.handle("get-characters", (_event) => handleGetCharacters());
  ipcMain.handle("get-types", (_event) => handleGetTypes());
  ipcMain.handle("get-languages", (_event) => handleGetLanguages());
  ipcMain.handle("get-book-page-paths", (_event, bookId) =>
    handleGetBookPagePaths(bookId),
  );
  ipcMain.handle("update-book-current-page", (_event, params) =>
    handleUpdateBookCurrentPage(params),
  );
  ipcMain.handle("set-book-read", (_event, params) =>
    handleSetBookRead(params),
  );
  ipcMain.handle("set-series-read", (_event, params) =>
    handleSetSeriesRead(params),
  );
  ipcMain.handle("get-book-current-page", (_event, bookId) =>
    handleGetBookCurrentPage(bookId),
  );
  ipcMain.handle("get-library-folder-stats", (_event, folderPath) =>
    handleGetLibraryFolderStats(folderPath),
  );
  ipcMain.handle("get-next-book", (_event, params) =>
    handleGetNextBook(params),
  );
  ipcMain.handle("get-prev-book", (_event, params) =>
    handleGetPrevBook(params),
  );
  ipcMain.handle("get-random-book", (_event, filter) =>
    handleGetRandomBook(filter),
  );
  ipcMain.handle("toggle-book-favorite", (_event, params) =>
    handleToggleBookFavorite(params),
  );
  ipcMain.handle("open-book-folder", (_event, bookPath) =>
    handleOpenBookFolder(bookPath),
  );
  ipcMain.handle("check-book-exists-by-hitomi-id", (_event, hitomiId) =>
    handleCheckBookExistsByHitomiId(hitomiId),
  );
  ipcMain.handle("check-books-exist-by-hitomi-ids", (_event, hitomiIds) =>
    handleCheckBooksExistByHitomiIds(hitomiIds),
  );
  ipcMain.handle("delete-book", (_event, { bookId, permanent }) =>
    handleDeleteBook(bookId, { permanent }),
  );
  ipcMain.handle("update-book-metadata", (_event, params) =>
    handleUpdateBookMetadata(params),
  );
}
