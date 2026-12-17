<script setup lang="ts">
import {
  deleteDuplicateBooks,
  dismissMissingIdBooks,
  dismissTitleDuplicates,
  getDuplicateGroups,
  getThumbnailUrl,
} from "@/api";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@iconify/vue";
import { selectBookRange } from "../feature/librarySelection";
import PageHeader from "../layout/PageHeader.vue";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";
import { toast } from "vue-sonner";
import type { DuplicateGroup } from "../../../types/ipc";

const queryClient = useQueryClient();

// 중복 그룹 목록 조회
const { data, status } = useQuery<DuplicateGroup[]>({
  queryKey: ["duplicateGroups"],
  queryFn: getDuplicateGroups,
});

const categories = [
  { type: "title", label: "제목 일치" },
  { type: "missing_id", label: "ID 없음" },
  { type: "hitomi_id", label: "ID 일치" },
] as const;
const activeCategory = ref<DuplicateGroup["matchType"] | null>(null);
const category = computed(() => activeCategory.value ?? "title");
watch(
  data,
  (loadedGroups) => {
    if (loadedGroups)
      activeCategory.value ??= loadedGroups[0]?.matchType ?? "title";
  },
  { immediate: true },
);
const groups = computed(() =>
  (data.value ?? []).filter((group) => group.matchType === category.value),
);

// 선택된 책 ID 집합 (반응성 보장을 위해 토글 시 new Set으로 교체)
const selectedIds = ref<Set<number>>(new Set());
const selectionAnchor = ref<string | null>(null);
const rowKey = (group: DuplicateGroup, bookId: number) =>
  `${group.matchType}:${group.key}:${bookId}`;
const selectableRows = computed(() =>
  groups.value.flatMap((group) =>
    group.books
      .filter((book) => !book.is_offline)
      .map((book) => ({ id: book.id, key: rowKey(group, book.id) })),
  ),
);
const selectableBookIds = computed(() => [
  ...new Set(selectableRows.value.map((row) => row.id)),
]);
const allSelected = computed(
  () =>
    selectableBookIds.value.length > 0 &&
    selectableBookIds.value.every((id) => selectedIds.value.has(id)),
);
watch(groups, () => {
  selectionAnchor.value = null;
  const available = new Set(selectableBookIds.value);
  selectedIds.value = new Set(
    [...selectedIds.value].filter((id) => available.has(id)),
  );
});
const selectCategory = (type: DuplicateGroup["matchType"]) => {
  if (isBusy.value || type === category.value) return;
  selectedIds.value = new Set();
  activeCategory.value = type;
};
const toggleAll = () => {
  if (isBusy.value) return;
  selectedIds.value = allSelected.value
    ? new Set()
    : new Set(selectableBookIds.value);
  selectionAnchor.value = null;
};

// 삭제 진행 중 여부
const isDeleting = ref(false);
const isReviewing = ref(false);
const isBusy = computed(() => isDeleting.value || isReviewing.value);
const titleReviews = computed(() =>
  category.value === "title"
    ? groups.value
        .map((group) => ({
          title: group.key,
          bookIds: group.books
            .filter(
              (book) => !book.is_offline && selectedIds.value.has(book.id),
            )
            .map((book) => book.id),
        }))
        .filter(({ bookIds }) => bookIds.length >= 2)
    : [],
);
const canDismissSelection = computed(() =>
  category.value === "missing_id"
    ? selectedIds.value.size > 0
    : titleReviews.value.length > 0,
);

// 확인 다이얼로그 상태
const isTrashDialogOpen = ref(false);
const isPermanentDialogOpen = ref(false);

// 커버 이미지 URL (없으면 placeholder)
const getCoverUrl = (coverPath: string | null) => {
  return getThumbnailUrl(coverPath) || "https://via.placeholder.com/256x384";
};

// 매치 타입 라벨
const getMatchTypeLabel = (matchType: DuplicateGroup["matchType"]) => {
  if (matchType === "missing_id") return "ID 없음";
  return matchType === "hitomi_id" ? "ID 일치" : "제목 일치";
};

// 선택 토글 (오프라인 책은 호출되지 않음 — 체크박스 비활성화)
const toggleSelect = (
  bookId: number,
  group: DuplicateGroup,
  event: MouseEvent,
) => {
  if (isBusy.value || !selectableBookIds.value.includes(bookId)) return;
  const key = rowKey(group, bookId);
  const rows = selectableRows.value;
  const anchorIndex = rows.findIndex(
    (row) => row.key === selectionAnchor.value,
  );
  if (event.ctrlKey && event.shiftKey && anchorIndex >= 0) {
    const indices = selectBookRange(
      rows.map((_, index) => index),
      anchorIndex,
      rows.findIndex((row) => row.key === key),
    );
    selectedIds.value = new Set([
      ...selectedIds.value,
      ...[...indices].map((index) => rows[index].id),
    ]);
  } else {
    const next = new Set(selectedIds.value);
    if (!next.delete(bookId)) next.add(bookId);
    selectedIds.value = next;
  }
  if (selectedIds.value.has(bookId)) selectionAnchor.value = key;
  else if (selectedIds.value.size === 0) selectionAnchor.value = null;
};

const isSelected = (bookId: number) => selectedIds.value.has(bookId);

// 선택 개수
const selectedCount = computed(() => selectedIds.value.size);

// 그룹 전체가 선택되었는지 여부 (원본까지 전부 삭제 — 경고 대상)
const isGroupFullySelected = (group: DuplicateGroup) => {
  if (group.matchType === "missing_id") return false;
  return group.books.every((book) => selectedIds.value.has(book.id));
};

// 전체 선택 중 그룹 전부 선택된 그룹이 하나라도 있는지
const hasFullySelectedGroup = computed(() => {
  return groups.value.some(
    (group) => group.books.length > 0 && isGroupFullySelected(group),
  );
});

// 휴지통/영구 삭제 실행
const performDelete = async (permanent: boolean) => {
  if (isBusy.value) return;
  const bookIds = Array.from(selectedIds.value);
  if (bookIds.length === 0) {
    return;
  }

  isDeleting.value = true;
  try {
    const result = await deleteDuplicateBooks(bookIds, permanent);

    // 부분 실패 처리: errors가 있으면 경고 토스트
    if (result.errors && result.errors.length > 0) {
      toast.warning(
        `${result.deletedCount}개 삭제 완료, ${result.failedCount}개 실패`,
      );
    } else {
      toast.success(
        permanent
          ? `${result.deletedCount}개 영구 삭제 완료`
          : `${result.deletedCount}개 휴지통으로 이동 완료`,
      );
    }

    // 선택 초기화 및 캐시 무효화
    selectedIds.value = new Set();
    queryClient.invalidateQueries({ queryKey: ["duplicateGroups"] });
    queryClient.invalidateQueries({ queryKey: ["books"] });
  } catch (error) {
    // IPC 자체 오류
    console.error("중복 책 삭제 실패:", error);
    toast.error("삭제 중 오류가 발생했습니다.");
  } finally {
    isDeleting.value = false;
    isTrashDialogOpen.value = false;
    isPermanentDialogOpen.value = false;
  }
};

const confirmTrash = () => performDelete(false);
const confirmPermanent = () => performDelete(true);

const dismissSelection = async () => {
  if (isBusy.value || !canDismissSelection.value) return;
  isReviewing.value = true;
  try {
    const remainingIds = new Set(selectedIds.value);
    if (category.value === "missing_id") {
      const count = await dismissMissingIdBooks([...remainingIds]);
      toast.success(`${count}개를 중복 아님으로 처리했습니다.`);
      remainingIds.clear();
    } else {
      const reviews = titleReviews.value;
      const results = await Promise.allSettled(
        reviews.map(({ title, bookIds }) =>
          dismissTitleDuplicates(title, bookIds),
        ),
      );
      let saved = 0;
      for (const [index, result] of results.entries()) {
        if (result.status === "rejected") continue;
        saved++;
        for (const id of reviews[index].bookIds) remainingIds.delete(id);
      }
      const failed = reviews.length - saved;
      if (failed)
        toast.warning(`제목 묶음 ${saved}개 처리, ${failed}개 저장 실패`);
      else toast.success(`제목 묶음 ${saved}개를 중복 아님으로 처리했습니다.`);
    }
    selectedIds.value = remainingIds;
    await queryClient.invalidateQueries({ queryKey: ["duplicateGroups"] });
  } catch (error) {
    toast.error(
      error instanceof Error ? error.message : "검토 저장에 실패했습니다.",
    );
  } finally {
    isReviewing.value = false;
  }
};
</script>

<template>
  <div class="flex min-h-full min-w-0 flex-col gap-4">
    <PageHeader icon="solar:copy-linear" title="중복·ID 검토" />

    <div class="flex flex-wrap gap-2" role="group" aria-label="검토 유형">
      <Button
        v-for="{ type, label } in categories"
        :key="type"
        :variant="category === type ? 'default' : 'outline'"
        :aria-pressed="category === type"
        :disabled="isBusy"
        @click="selectCategory(type)"
      >
        {{ label }}
      </Button>
    </div>

    <div class="flex flex-wrap items-center justify-between gap-3">
      <p class="text-muted-foreground text-sm">
        Ctrl+Shift+클릭으로 마지막 선택부터 범위를 선택합니다.
      </p>
      <Button
        variant="outline"
        :disabled="isBusy || selectableBookIds.length === 0"
        @click="toggleAll"
        >{{ allSelected ? "전체 선택 해제" : "전체 선택" }}</Button
      >
    </div>
    <!-- 본문 (스크롤 영역) -->
    <div class="min-w-0 flex-grow">
      <!-- 로딩 -->
      <div v-if="status === 'pending'" class="p-4 text-center">
        <p>중복 목록을 불러오는 중...</p>
      </div>

      <!-- 에러 -->
      <div
        v-else-if="status === 'error'"
        class="text-destructive p-4 text-center"
      >
        <p>중복 목록을 불러오는 중 오류가 발생했습니다.</p>
      </div>

      <!-- 빈 상태 (중복 없음) -->
      <div
        v-else-if="groups.length === 0"
        class="text-muted-foreground flex h-full flex-col items-center justify-center gap-3 p-4 text-center"
      >
        <Icon
          icon="solar:check-circle-bold-duotone"
          class="h-16 w-16 opacity-50"
        />
        <p>이 유형에 검토할 항목이 없습니다.</p>
      </div>

      <!-- 중복 그룹 목록 -->
      <div v-else class="space-y-4">
        <Card
          v-for="group in groups"
          :key="`${group.matchType}:${group.key}`"
          class="p-4"
        >
          <!-- 그룹 헤더 (전체 선택 경고를 같은 줄에 표시해 본문 레이아웃 시프팅 방지) -->
          <div class="mb-3 flex flex-wrap items-center gap-2">
            <Badge
              :variant="group.matchType === 'title' ? 'secondary' : 'default'"
            >
              {{ getMatchTypeLabel(group.matchType) }}
            </Badge>
            <span class="text-muted-foreground text-sm">
              {{ group.books.length }}개의 책
            </span>
            <span
              v-if="isGroupFullySelected(group)"
              class="text-destructive ml-auto flex items-center gap-1 text-sm font-medium whitespace-nowrap"
            >
              <Icon
                icon="solar:danger-triangle-bold-duotone"
                class="h-4 w-4 flex-shrink-0"
              />
              모든 책 선택됨 · 원본까지 삭제
            </span>
          </div>

          <p
            v-if="group.matchType === 'missing_id'"
            class="text-muted-foreground mb-3 text-sm"
          >
            히토미 ID가 없어 확인이 필요한 작품입니다. 서로 중복이라는 뜻은
            아닙니다. 보관할 작품을 선택하고 '중복 아님'을 누르면 이 목록에서
            제외됩니다. ID·제목 일치 검사는 계속 적용됩니다.
          </p>

          <!-- 그룹 내 책 목록 -->
          <div class="space-y-2">
            <div
              v-for="book in group.books"
              :key="book.id"
              :data-book-id="book.id"
              :class="[
                'flex items-center gap-4 rounded-xl p-3 transition-colors select-none',
                book.is_offline
                  ? 'cursor-not-allowed opacity-70'
                  : 'cursor-pointer',
                isSelected(book.id) ? 'bg-accent/40' : 'hover:bg-accent/20',
              ]"
              @click="!book.is_offline && toggleSelect(book.id, group, $event)"
            >
              <!-- 체크박스 (오프라인 책은 비활성화). 행 전체 클릭으로 토글되므로 체크박스 직접 클릭은 전파를 막아 이중 토글을 방지 -->
              <Checkbox
                :model-value="isSelected(book.id)"
                :aria-label="`${book.title} 선택`"
                :disabled="book.is_offline || isBusy"
                @click.stop="
                  !book.is_offline && toggleSelect(book.id, group, $event)
                "
              />

              <!-- 커버 (오프라인/파일 접근 불가 시 placeholder로 폴백) -->
              <img
                :src="getCoverUrl(book.cover_path)"
                :alt="book.title"
                class="bg-muted aspect-[0.72] w-40 max-w-[30%] shrink-0 rounded-xl object-cover"
                @error="
                  ($event.target as HTMLImageElement).src =
                    'https://via.placeholder.com/256x384'
                "
              />

              <!-- 정보 -->
              <div class="min-w-0 flex-grow">
                <div class="flex items-center gap-2">
                  <p class="truncate font-semibold">{{ book.title }}</p>
                  <Badge
                    v-if="book.is_offline"
                    variant="outline"
                    class="flex-shrink-0"
                  >
                    오프라인
                  </Badge>
                  <Icon
                    v-if="book.is_favorite"
                    icon="solar:heart-bold"
                    class="text-destructive h-4 w-4 flex-shrink-0"
                  />
                </div>
                <p class="text-muted-foreground truncate text-xs">
                  {{ book.path }}
                </p>
                <div
                  class="text-muted-foreground mt-1 flex items-center gap-3 text-xs"
                >
                  <span v-if="book.page_count !== null">
                    {{ book.page_count }}페이지
                  </span>
                  <span class="flex items-center gap-1">
                    <Icon
                      :icon="
                        book.isArchive
                          ? 'solar:archive-bold-duotone'
                          : 'solar:folder-bold-duotone'
                      "
                      class="h-3.5 w-3.5"
                    />
                    {{ book.isArchive ? "압축파일" : "폴더" }}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </Card>
      </div>
    </div>

    <!-- 하단 고정 액션 바 -->
    <div
      class="bg-background sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-4 border-t py-4"
    >
      <div class="flex items-center gap-2">
        <span class="text-sm font-medium"> {{ selectedCount }}개 선택됨 </span>
        <span
          v-if="hasFullySelectedGroup"
          class="text-destructive flex items-center gap-1 text-xs"
        >
          <Icon icon="solar:danger-triangle-bold-duotone" class="h-4 w-4" />
          원본 포함 삭제 주의
        </span>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          :disabled="!canDismissSelection || isBusy"
          @click="dismissSelection"
        >
          중복 아님
        </Button>
        <Button
          variant="outline"
          :disabled="selectedCount === 0 || isBusy"
          @click="isTrashDialogOpen = true"
        >
          <Icon icon="solar:trash-bin-trash-bold-duotone" class="h-5 w-5" />
          휴지통으로 이동
        </Button>
        <Button
          variant="destructive"
          :disabled="selectedCount === 0 || isBusy"
          @click="isPermanentDialogOpen = true"
        >
          <Icon
            icon="solar:trash-bin-minimalistic-bold-duotone"
            class="h-5 w-5"
          />
          영구 삭제
        </Button>
      </div>
    </div>

    <!-- 휴지통 이동 확인 다이얼로그 -->
    <AlertDialog
      :open="isTrashDialogOpen"
      @update:open="isTrashDialogOpen = $event"
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>휴지통으로 이동하시겠습니까?</AlertDialogTitle>
          <AlertDialogDescription>
            선택한 {{ selectedCount }}개의 책을 휴지통으로 이동합니다.
            휴지통에서 복원할 수 있습니다.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel :disabled="isDeleting">취소</AlertDialogCancel>
          <AlertDialogAction :disabled="isDeleting" @click="confirmTrash">
            휴지통으로 이동
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    <!-- 영구 삭제 확인 다이얼로그 -->
    <AlertDialog
      :open="isPermanentDialogOpen"
      @update:open="isPermanentDialogOpen = $event"
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle class="text-destructive">
            영구적으로 삭제하시겠습니까?
          </AlertDialogTitle>
          <AlertDialogDescription>
            선택한 {{ selectedCount }}개의 책을 디스크에서 영구적으로
            삭제합니다.
            <strong class="text-destructive"
              >이 작업은 되돌릴 수 없습니다.</strong
            >
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel :disabled="isDeleting">취소</AlertDialogCancel>
          <AlertDialogAction
            class="bg-destructive hover:bg-destructive/90 text-white"
            :disabled="isDeleting"
            @click="confirmPermanent"
          >
            영구 삭제
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
