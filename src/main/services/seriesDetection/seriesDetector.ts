import type { Book } from "../../db/types.js";
import path from "node:path";
import type { FolderSeriesSuggestion } from "../../../types/ipc.js";
import {
  calculateBookConfidence,
  calculateCandidateConfidence,
} from "./confidenceScorer.js";
import {
  getCommonTagsFromBooks,
  hasSameArtists,
} from "./similarityCalculator.js";
import {
  computeComparisonKey,
  findCommonPrefix,
  parseTitlePattern,
  shouldGroupTitles,
  UnionFind,
} from "./titlePatternMatcher.js";
import type {
  BookWithScore,
  DetectionOptions,
  DetectionReason,
  DetectionResult,
  IncrementalDetectionResult,
  SeriesCandidate,
} from "./types.js";

// 기본 감지 옵션
const DEFAULT_OPTIONS: DetectionOptions = {
  minConfidence: 0.7,
  minBooks: 2,
  requireArtistMatch: false,
  protectManualEdits: true,
};

/**
 * 권수 없는 책을 1권으로 처리하고, 정렬 후 orderIndex를 재계산합니다.
 * detectSeriesCandidates(2곳)와 detectSeriesForBook에서 공통 사용합니다.
 */
function sortAndIndexBooks(booksWithScore: BookWithScore[]): void {
  // 숫자 없는 책을 1권으로 처리하는 로직
  const booksWithVolume = booksWithScore.filter((b) => b.volumeNumber !== null);
  const booksWithoutVolume = booksWithScore.filter(
    (b) => b.volumeNumber === null,
  );

  // 권수 없는 책이 있고, 명시적 1권이 없을 때 첫 번째 비스핀오프 책을 1권으로 처리
  if (booksWithoutVolume.length >= 1 && booksWithVolume.length > 0) {
    const hasExplicitVolumeOne = booksWithVolume.some(
      (b) => b.volumeNumber === 1,
    );

    if (!hasExplicitVolumeOne) {
      // 외전/오마케가 아닌 첫 번째 권수 없는 책을 1권으로 설정
      const firstNonSpinOff = booksWithoutVolume.find((b) => {
        const parseResult = parseTitlePattern(b.book.title);
        const isSpinOff =
          parseResult.volumeNumber === null && parseResult.confidence >= 0.7;
        return !isSpinOff;
      });

      if (firstNonSpinOff) {
        firstNonSpinOff.volumeNumber = 1;
        firstNonSpinOff.orderIndex = 1;
      }
    }
  }

  booksWithScore.sort((a, b) => {
    if (a.volumeNumber !== null && b.volumeNumber !== null) {
      return a.volumeNumber - b.volumeNumber;
    }
    if (a.volumeNumber !== null) return -1;
    if (b.volumeNumber !== null) return 1;
    return a.book.title.localeCompare(b.book.title);
  });

  // 정렬 후 orderIndex를 실제 정렬 순서에 맞게 재계산
  booksWithScore.forEach((b, i) => {
    b.orderIndex = i + 1;
  });
}

// 성능 최적화: 최대 그룹 크기 (이 이상이면 건너뜀)
const MAX_GROUP_SIZE = 500;

const ANDROID_TITLE_SIMILARITY_THRESHOLD = 0.82;
const episodeSuffix =
  /(?:\b(?:vol(?:ume)?|ch(?:apter)?|episode|ep|part)\.?\s*#?(\d{1,3}(?:\.\d+)?)|(?<!\d)(?:第|제)?\s*(\d{1,3}(?:\.\d+)?)\s*(?:[화권장話巻章回]|[전중후상하]편|완결|특별편|외전)|[\s_#-]+#?(\d{1,3}(?:\.\d+)?))\s*$/iu;
const genericTitles = new Set([
  "외전",
  "완결",
  "특별편",
  "전편",
  "중편",
  "후편",
  "상편",
  "하편",
  "extra",
  "special",
  "finale",
]);

function normalizeAndroidSeriesText(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function parseAndroidSeriesTitle<T extends Pick<Book, "title" | "artists">>(
  book: T,
) {
  const aliases = new Map<
    string,
    { display: string; key: string; numbers: string }
  >();
  const episodes = new Set<number>();
  for (const part of book.title.normalize("NFKC").split("|")) {
    const title = part.replace(/^\s*\[[^\]]+\]\s*/u, "").trim();
    const suffix = title.match(episodeSuffix);
    const display = (suffix ? title.slice(0, suffix.index) : title).replace(
      /^[\s\-_.:]+|[\s\-_.:]+$/gu,
      "",
    );
    const key = normalizeAndroidSeriesText(display);
    if (suffix) episodes.add(Number(suffix[1] ?? suffix[2] ?? suffix[3]));
    if (
      Array.from(key).length >= 2 &&
      !genericTitles.has(key) &&
      !aliases.has(key)
    ) {
      aliases.set(key, {
        display,
        key,
        numbers: (key.match(/\d+/gu) ?? []).join("|"),
      });
    }
  }
  const artists = new Map<string, string>();
  for (const artist of book.artists ?? []) {
    const key = normalizeAndroidSeriesText(artist.name);
    if (key) artists.set(key, artist.name);
  }
  return {
    book,
    aliases: [...aliases.values()],
    artists,
    episode: episodes.size === 1 ? [...episodes][0] : null,
  };
}

function parseCbzEpisode(stem: string) {
  const title = stem.normalize("NFKC").replace(/_/gu, " ").trim();
  const suffix =
    title.match(episodeSuffix) ??
    title.match(/(?:^|(?<=\p{L}))(\d{1,3}(?:\.\d+)?)$/u);
  if (!suffix) return { episode: null, base: "" };
  const base = title.slice(0, suffix.index).replace(/[\s_#.:\-]+$/u, "");
  return {
    episode: Number(suffix[1] ?? suffix[2] ?? suffix[3]),
    base: /^(?:vol(?:ume)?|ch(?:apter)?|episode|ep|part)$/iu.test(base)
      ? ""
      : base,
  };
}

export function suggestFolderSeries(
  books: (Pick<Book, "id" | "title" | "path" | "series_collection_id"> & {
    seriesName?: string | null;
  })[],
  newBookIds?: ReadonlySet<number>,
): FolderSeriesSuggestion[] {
  const groups = new Map<
    string,
    {
      name: string;
      entries: { book: (typeof books)[number]; episode: number }[];
    }
  >();
  for (const book of books) {
    const directory = path.dirname(book.path);
    const extension = path.extname(book.path);
    const isCbz = extension.toLowerCase() === ".cbz";
    if (
      extension.toLowerCase() === ".zip" ||
      (!isCbz && book.series_collection_id)
    )
      continue;
    if (!isCbz && !newBookIds) continue;

    const stem = path.basename(book.path, isCbz ? extension : undefined);
    let episode: number | null;
    let base: string;
    if (isCbz) {
      ({ episode, base } = parseCbzEpisode(stem));
    } else {
      const parsed = parseAndroidSeriesTitle({ title: stem });
      if (parsed.aliases.length !== 1) continue;
      episode = parsed.episode;
      base = parsed.aliases[0].display;
    }
    if (episode === null) continue;
    const name = base || path.basename(directory);
    if (!name) continue;
    const key = JSON.stringify([
      directory,
      isCbz,
      normalizeAndroidSeriesText(base),
    ]);
    const group = groups.get(key) ?? { name, entries: [] };
    group.entries.push({ book, episode });
    groups.set(key, group);
  }

  const suggestions: FolderSeriesSuggestion[] = [];
  for (const { name, entries } of groups.values()) {
    if (
      entries.length < 2 ||
      (newBookIds && !entries.some(({ book }) => newBookIds.has(book.id))) ||
      new Set(entries.map(({ episode }) => episode)).size !== entries.length
    )
      continue;
    const assigned = entries.filter(
      ({ book }) => book.series_collection_id != null,
    );
    const seriesId = assigned[0]?.book.series_collection_id;
    if (assigned.some(({ book }) => book.series_collection_id !== seriesId))
      continue;
    const unassigned = entries.filter(
      ({ book }) =>
        book.series_collection_id == null &&
        (seriesId == null || !newBookIds || newBookIds.has(book.id)),
    );
    if (!unassigned.length) continue;
    unassigned.sort((a, b) => a.episode - b.episode);
    suggestions.push({
      name: assigned[0]?.book.seriesName ?? name,
      ...(seriesId != null ? { seriesId } : {}),
      books: unassigned.map(({ book: { id, title } }) => ({ id, title })),
    });
  }
  return suggestions;
}

function androidDiceSimilarity(left: string, right: string): number {
  if (left === right) return 1;
  const leftChars = Array.from(left);
  const rightChars = Array.from(right);
  const leftBigrams = new Map<string, number>();
  for (let index = 0; index < leftChars.length - 1; index += 1) {
    const bigram = leftChars[index] + leftChars[index + 1];
    leftBigrams.set(bigram, (leftBigrams.get(bigram) ?? 0) + 1);
  }

  let intersection = 0;
  for (let index = 0; index < rightChars.length - 1; index += 1) {
    const bigram = rightChars[index] + rightChars[index + 1];
    const count = leftBigrams.get(bigram) ?? 0;
    if (count > 0) {
      intersection += 1;
      leftBigrams.set(bigram, count - 1);
    }
  }

  return (2 * intersection) / (leftChars.length + rightChars.length - 2);
}

/** Android 앱과 동일하게, 같은 대표작의 제목과 직접 일치하는 책을 묶습니다. */
export async function detectAndroidStyleSeriesCandidates(
  books: Book[],
  existingSeriesNames: Iterable<string> = [],
): Promise<DetectionResult> {
  const startTime = Date.now();
  const remaining = books
    .filter(
      (book) =>
        book.series_collection_id == null &&
        book.type?.trim().toLowerCase() !== "webtoon" &&
        !book.tags?.some(({ name }) => name.trim().toLowerCase() === "webtoon"),
    )
    .map(parseAndroidSeriesTitle)
    .filter(({ aliases, artists }) => aliases.length > 0 && artists.size > 0)
    .sort(
      (left, right) =>
        right.aliases.length - left.aliases.length ||
        left.book.id - right.book.id,
    );
  const groupedIds = new Set<number>();
  const usedNames = new Set(existingSeriesNames);
  const candidates: SeriesCandidate[] = [];
  for (const anchor of remaining) {
    if (groupedIds.has(anchor.book.id)) continue;
    let commonArtists = [...anchor.artists.keys()];
    const group = [anchor];
    for (const candidate of remaining) {
      if (candidate === anchor || groupedIds.has(candidate.book.id)) continue;
      const sharedArtists = commonArtists.filter((artist) =>
        candidate.artists.has(artist),
      );
      if (sharedArtists.length === 0) continue;
      const titleMatches = anchor.aliases.some((left) =>
        candidate.aliases.some(
          (right) =>
            left.numbers === right.numbers &&
            androidDiceSimilarity(left.key, right.key) >=
              ANDROID_TITLE_SIMILARITY_THRESHOLD,
        ),
      );
      if (!titleMatches) continue;
      commonArtists = sharedArtists;
      group.push(candidate);
    }
    if (group.length < 2) continue;
    group.forEach(({ book }) => groupedIds.add(book.id));

    const baseName = anchor.aliases.map(({ display }) => display).join(" | ");
    let seriesName = baseName;
    let suffix = 2;
    while (usedNames.has(seriesName)) {
      seriesName = baseName + " (" + suffix + ")";
      suffix += 1;
    }
    usedNames.add(seriesName);
    group.sort(
      (left, right) =>
        (left.episode ?? Infinity) - (right.episode ?? Infinity) ||
        left.book.title.localeCompare(right.book.title, undefined, {
          sensitivity: "base",
        }) ||
        left.book.id - right.book.id,
    );

    candidates.push({
      seriesName,
      confidence: 1,
      detectionReason: [
        { type: "title_pattern", pattern: baseName },
        {
          type: "artist_match",
          artistName: anchor.artists.get(commonArtists[0])!,
        },
      ],
      books: group.map(({ book, episode }, index) => ({
        book,
        confidence: 1,
        volumeNumber: episode,
        orderIndex: index + 1,
      })),
    });
  }

  return {
    candidates,
    processedBooks: books.length,
    duration: Date.now() - startTime,
  };
}

/**
 * 책들을 분석하여 시리즈 후보 그룹들을 생성
 */
export async function detectSeriesCandidates(
  books: Book[],
  options: Partial<DetectionOptions> = {},
): Promise<DetectionResult> {
  const startTime = Date.now();
  const opts = { ...DEFAULT_OPTIONS, ...options };

  const candidates: SeriesCandidate[] = [];
  const processedBookIds = new Set<number>();

  // 1. LCP 비교 기반 그룹화
  const patternGroups = groupByComparison(books);

  for (const group of patternGroups) {
    if (group.books.length < opts.minBooks) continue;
    // 성능 최적화: 너무 큰 그룹은 건너뜀
    if (group.books.length > MAX_GROUP_SIZE) {
      continue;
    }

    // 작가 일치 필터링 (옵션)
    let filteredBooks = group.books;
    if (opts.requireArtistMatch) {
      filteredBooks = filterByArtistMatch(group.books);
      if (filteredBooks.length < opts.minBooks) continue;
    }

    // 각 책의 신뢰도 계산
    const booksWithScore: BookWithScore[] = filteredBooks.map((book, index) => {
      const parseResult = parseTitlePattern(book.title);
      const confidence = calculateBookConfidence(book, filteredBooks);

      return {
        book,
        confidence,
        volumeNumber: parseResult.volumeNumber,
        orderIndex: parseResult.volumeNumber || index + 1,
      };
    });

    sortAndIndexBooks(booksWithScore);

    // 감지 근거 수집
    const detectionReasons: DetectionReason[] = [];
    detectionReasons.push({ type: "title_pattern", pattern: group.seriesName });

    // 작가 일치 확인
    const allHaveSameArtist = checkAllHaveSameArtist(filteredBooks);
    if (allHaveSameArtist && filteredBooks[0].artists?.[0]) {
      detectionReasons.push({
        type: "artist_match",
        artistName: filteredBooks[0].artists[0].name,
      });
    }

    // 권수 연속성 확인
    const volumeNumbers = booksWithScore
      .map((b) => b.volumeNumber)
      .filter((v): v is number => v !== null);
    if (volumeNumbers.length >= 2) {
      detectionReasons.push({
        type: "volume_sequence",
        sequence: volumeNumbers,
      });
    }

    // 공통 태그 확인
    const commonTags = getCommonTagsFromBooks(filteredBooks);
    if (commonTags.length > 0) {
      detectionReasons.push({ type: "tag_similarity", commonTags });
    }

    // 후보 생성
    // 시리즈명은 파싱된 접두사 사용 (원본 제목 대신)
    const candidate: SeriesCandidate = {
      seriesName: group.seriesName,
      books: booksWithScore,
      confidence: 0, // 나중에 계산
      detectionReason: detectionReasons,
    };

    // 최종 신뢰도 계산
    candidate.confidence = calculateCandidateConfidence(candidate);

    // 신뢰도 임계값 확인
    if (candidate.confidence >= opts.minConfidence) {
      candidates.push(candidate);
      booksWithScore.forEach((b) => processedBookIds.add(b.book.id));
    }
  }

  // 2. 작가 + 제목 유사도 기반 그룹화 (패턴 매칭에서 누락된 책들)
  const remainingBooks = books.filter((b) => !processedBookIds.has(b.id));
  const artistGroups = groupByArtistAndSimilarity(remainingBooks);

  for (const group of artistGroups) {
    if (group.books.length < opts.minBooks) continue;

    // 유사도 기반 그룹에 대해서도 제목 패턴 기반과 동일한 로직을 적용
    const booksWithScore: BookWithScore[] = group.books.map((book, index) => {
      const parseResult = parseTitlePattern(book.title);
      const confidence = calculateBookConfidence(book, group.books);

      return {
        book,
        confidence,
        volumeNumber: parseResult.volumeNumber,
        orderIndex: parseResult.volumeNumber || index + 1,
      };
    });

    sortAndIndexBooks(booksWithScore);

    const detectionReasons: DetectionReason[] = [];
    if (group.books[0].artists?.[0]) {
      detectionReasons.push({
        type: "artist_match",
        artistName: group.books[0].artists[0].name,
      });
    }

    // 시리즈명은 공통 접두사 사용
    const candidate: SeriesCandidate = {
      seriesName: group.seriesName,
      books: booksWithScore,
      confidence: 0,
      detectionReason: detectionReasons,
    };

    candidate.confidence = calculateCandidateConfidence(candidate);

    if (candidate.confidence >= opts.minConfidence) {
      candidates.push(candidate);
      booksWithScore.forEach((b) => processedBookIds.add(b.book.id));
    }
  }

  const duration = Date.now() - startTime;

  return {
    candidates,
    processedBooks: processedBookIds.size,
    duration,
  };
}

/**
 * LCP 비교 기반 그룹화
 * 정렬 후 인접한 제목 쌍의 공통 접두사를 분석하여 그룹화
 */
function groupByComparison(
  books: Book[],
): Array<{ seriesName: string; books: Book[] }> {
  if (books.length < 2) return [];

  // 비교 키 + 권수 정보 계산
  const entries = books.map((book) => ({
    book,
    key: computeComparisonKey(book.title),
    volumeInfo: parseTitlePattern(book.title),
  }));

  // 비교 키로 정렬
  entries.sort((a, b) => a.key.full.localeCompare(b.key.full));

  // Union-Find 초기화
  const uf = new UnionFind(entries.length);

  // 인접 쌍 비교
  for (let i = 0; i < entries.length - 1; i++) {
    if (
      shouldGroupTitles(
        entries[i].key,
        entries[i + 1].key,
        entries[i].volumeInfo.volumeNumber,
        entries[i + 1].volumeInfo.volumeNumber,
      )
    ) {
      uf.union(i, i + 1);
    }
  }

  // 그룹 추출
  const groups: Array<{ seriesName: string; books: Book[] }> = [];
  for (const [, indices] of uf.getGroups()) {
    if (indices.length < 2) continue;
    const groupBooks = indices.map((i) => entries[i].book);

    // 시리즈명: 원본 제목과 한글 추출 제목 중 더 유의미한 것 선택
    const originalPrefix =
      findCommonPrefix(groupBooks.map((b) => b.title)) || groupBooks[0].title;

    // | 가 있는 제목들의 한글 부분으로도 시리즈명 계산
    const koreanTitles = groupBooks.map((b) => {
      const pipeIdx = b.title.indexOf("|");
      if (pipeIdx !== -1) {
        const korean = b.title.substring(pipeIdx + 1).trim();
        return korean.length > 0 ? korean : null;
      }
      return null;
    });
    if (koreanTitles.every((t) => t !== null)) {
      const koreanPrefix = findCommonPrefix(koreanTitles as string[]);
      // 한글 접두사가 더 길면 한글 시리즈명 사용
      if (koreanPrefix && koreanPrefix.length > originalPrefix.length) {
        groups.push({ seriesName: koreanPrefix, books: groupBooks });
        continue;
      }
    }

    groups.push({ seriesName: originalPrefix, books: groupBooks });
  }

  return groups;
}

/**
 * 작가 일치 기준으로 필터링
 */
function filterByArtistMatch(books: Book[]): Book[] {
  if (books.length === 0) return [];

  // 가장 많이 등장하는 작가를 찾음
  const artistCounts = new Map<string, number>();

  for (const book of books) {
    const artists = book.artists?.map((a) => a.name.toLowerCase()) || [];
    for (const artist of artists) {
      artistCounts.set(artist, (artistCounts.get(artist) || 0) + 1);
    }
  }

  const [primaryArtist] =
    Array.from(artistCounts.entries()).sort((a, b) => b[1] - a[1])[0] || [];

  if (!primaryArtist) return books;

  // 해당 작가의 작품만 필터링
  return books.filter((book) =>
    book.artists?.some((a) => a.name.toLowerCase() === primaryArtist),
  );
}

/**
 * 모든 책이 같은 작가인지 확인
 */
function checkAllHaveSameArtist(books: Book[]): boolean {
  if (books.length <= 1) return false;

  const firstArtists = books[0].artists?.map((a) => a.name.toLowerCase()) || [];
  if (firstArtists.length === 0) return false;

  return books.every((book) =>
    book.artists?.some((a) => firstArtists.includes(a.name.toLowerCase())),
  );
}

/**
 * 작가와 제목 유사도로 그룹화
 */
function groupByArtistAndSimilarity(
  books: Book[],
): Array<{ seriesName: string; books: Book[] }> {
  const groups: Array<{ seriesName: string; books: Book[] }> = [];

  // 작가별로 먼저 분류 (대소문자 무시)
  const artistGroups = new Map<string, Book[]>();

  for (const book of books) {
    const artists = book.artists?.map((a) => a.name) || [];
    for (const artist of artists) {
      const key = artist.toLowerCase();
      if (!artistGroups.has(key)) {
        artistGroups.set(key, []);
      }
      artistGroups.get(key)!.push(book);
    }
  }

  // 각 작가 그룹 내에서 제목 공통 부분 찾기
  for (const [, artistBooks] of artistGroups) {
    if (artistBooks.length < 2) continue;

    const titles = artistBooks.map((b) => b.title);
    const commonPrefix = findCommonPrefix(titles);

    if (commonPrefix && commonPrefix.length > 2) {
      groups.push({
        seriesName: commonPrefix,
        books: artistBooks,
      });
    }
  }

  return groups;
}

/**
 * 특정 책에 대해서만 시리즈 감지 (증분 모드)
 * LCP 비교 기반으로 대상 책과 비슷한 책들을 찾음
 */
export async function detectSeriesForBook(
  targetBook: Book,
  allBooks: Book[],
  options: Partial<DetectionOptions> = {},
): Promise<SeriesCandidate | null> {
  const opts = { ...DEFAULT_OPTIONS, ...options };

  const targetKey = computeComparisonKey(targetBook.title);
  const targetVol = parseTitlePattern(targetBook.title);

  // 대상 책과 LCP가 유의미한 다른 책들 찾기
  const similarBooks = allBooks.filter((book) => {
    if (book.id === targetBook.id) return false;

    const otherKey = computeComparisonKey(book.title);
    const otherVol = parseTitlePattern(book.title);

    if (
      !shouldGroupTitles(
        targetKey,
        otherKey,
        targetVol.volumeNumber,
        otherVol.volumeNumber,
      )
    ) {
      return false;
    }

    // 작가 일치 확인 (옵션)
    if (opts.requireArtistMatch && !hasSameArtists(targetBook, book)) {
      return false;
    }

    return true;
  });

  if (similarBooks.length < opts.minBooks - 1) {
    return null;
  }

  const candidateBooks = [targetBook, ...similarBooks];

  const booksWithScore: BookWithScore[] = candidateBooks.map((book) => {
    const parse = parseTitlePattern(book.title);
    return {
      book,
      confidence: calculateBookConfidence(book, candidateBooks),
      volumeNumber: parse.volumeNumber,
      orderIndex: parse.volumeNumber || 0,
    };
  });

  sortAndIndexBooks(booksWithScore);

  const seriesName =
    findCommonPrefix(candidateBooks.map((b) => b.title)) || targetBook.title;

  const candidate: SeriesCandidate = {
    seriesName,
    books: booksWithScore,
    confidence: 0,
    detectionReason: [{ type: "title_pattern", pattern: seriesName }],
  };

  candidate.confidence = calculateCandidateConfidence(candidate);

  if (candidate.confidence >= opts.minConfidence) {
    return candidate;
  }

  return null;
}

/**
 * 증분 감지: PrefixIndex를 활용하여 새 책들을 기존 시리즈에 매칭
 * 전체 재감지 없이 O(1) 조회로 새 책을 처리합니다.
 *
 * @param newBooks - 새로 추가된 책 목록
 * @param prefixIndex - 접두사 인덱스
 * @param options - 감지 옵션
 * @returns 매칭 결과 (DB 저장은 호출자가 담당)
 */
export async function detectSeriesIncremental(
  newBooks: Book[],
  prefixIndex: {
    addBook(book: Book): {
      prefix: string;
      existingBookIds: number[];
      seriesId: number | null;
    };
  },
  options: Partial<DetectionOptions> = {},
): Promise<IncrementalDetectionResult> {
  const startTime = Date.now();
  const opts = { ...DEFAULT_OPTIONS, ...options };

  let addedToExisting = 0;
  let newSeriesCreated = 0;
  let unmatched = 0;

  // 접두사별로 새 책 그룹화
  const newBookGroups = new Map<string, Book[]>();

  for (const book of newBooks) {
    const result = prefixIndex.addBook(book);

    if (result.seriesId !== null) {
      // 기존 시리즈에 추가 가능
      addedToExisting++;
    } else if (result.existingBookIds.length > 0) {
      // 기존 미할당 책과 매칭 → 새 시리즈 후보
      const key = result.prefix.toLowerCase();
      if (!newBookGroups.has(key)) {
        newBookGroups.set(key, []);
      }
      newBookGroups.get(key)!.push(book);
    } else {
      // 매칭 없음 → 새 접두사
      const key = result.prefix.toLowerCase();
      if (!newBookGroups.has(key)) {
        newBookGroups.set(key, []);
      }
      newBookGroups.get(key)!.push(book);
    }
  }

  // 새 책끼리 시리즈를 형성할 수 있는지 확인
  for (const [, books] of newBookGroups) {
    if (books.length >= opts.minBooks) {
      // 파싱 신뢰도 확인
      const highConfBooks = books.filter((b) => {
        const parseResult = parseTitlePattern(b.title);
        return parseResult.confidence >= 0.6;
      });

      if (highConfBooks.length >= opts.minBooks) {
        newSeriesCreated++;
      } else {
        unmatched += books.length;
      }
    } else {
      unmatched += books.length;
    }
  }

  return {
    addedToExisting,
    newSeriesCreated,
    unmatched,
    duration: Date.now() - startTime,
  };
}
