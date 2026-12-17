import type { Book } from "../../types/ipc";

export function galleryCardMetadata(
  type?: string | null,
  language?: string | null,
  pageCount?: number | null,
) {
  return [
    type?.trim(),
    language?.trim(),
    pageCount != null && pageCount > 0 ? `${pageCount}페이지` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function libraryCardMetadata(
  book: Pick<
    Book,
    | "series_collection_id"
    | "series_book_count"
    | "type"
    | "language_name_local"
    | "language_name_english"
    | "page_count"
  >,
) {
  if (book.series_collection_id) {
    const count = book.series_book_count;
    return count != null && count > 0 ? `${count}화` : "";
  }
  return galleryCardMetadata(
    book.type,
    book.language_name_local?.trim() || book.language_name_english,
    book.page_count,
  );
}
