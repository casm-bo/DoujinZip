<script setup lang="ts">
import {
  deleteDuplicateBooks,
  deleteSeriesCollection,
  getSeriesBooks,
} from "@/api";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useQueryClient } from "@tanstack/vue-query";
import { ref } from "vue";
import { toast } from "vue-sonner";

const targets = defineModel<number[]>({ required: true });
const emit = defineEmits<{ completed: [failedSeriesIds: number[]] }>();
const includeGalleries = ref(false);
const busy = ref(false);
const client = useQueryClient();

function close() {
  if (!busy.value) {
    targets.value = [];
    includeGalleries.value = false;
  }
}

async function remove(permanent?: boolean) {
  if (busy.value || !targets.value.length) return;
  busy.value = true;
  const failed: number[] = [];
  let firstError = "";
  try {
    for (const id of targets.value) {
      try {
        if (permanent !== undefined) {
          const books = await getSeriesBooks(id);
          if (!books) throw new Error("소속 갤러리를 불러오지 못했습니다.");
          if (books.length) {
            const result = await deleteDuplicateBooks(
              books.map((book) => book.id),
              permanent,
            );
            if (!result.success)
              throw new Error(
                result.errors?.[0]?.error ||
                  "일부 갤러리를 삭제하지 못했습니다.",
              );
          }
        }
        await deleteSeriesCollection(id);
      } catch (error) {
        failed.push(id);
        firstError ||= (error as Error).message;
      }
    }
    if (!failed.length) includeGalleries.value = false;
    await Promise.all([
      client.invalidateQueries({ queryKey: ["books"] }),
      client.invalidateQueries({ queryKey: ["seriesCollection"] }),
      client.invalidateQueries({ queryKey: ["seriesCollections"] }),
    ]);
    if (failed.length)
      toast.error("일부 시리즈를 처리하지 못했습니다.", {
        description: firstError,
      });
    else
      toast.success(
        permanent === undefined
          ? "시리즈를 해제했습니다."
          : "시리즈와 갤러리를 삭제했습니다.",
      );
    emit("completed", failed);
    targets.value = failed;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AlertDialog :open="targets.length > 0" @update:open="!$event && close()">
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{{
          includeGalleries ? "갤러리 모두 삭제" : "시리즈 삭제"
        }}</AlertDialogTitle>
        <AlertDialogDescription>
          {{
            includeGalleries
              ? "선택한 시리즈에 속한 갤러리의 파일을 삭제합니다. 바로 삭제하면 되돌릴 수 없습니다."
              : `선택한 ${targets.length}개 시리즈의 갤러리도 삭제할까요? 시리즈만 해제하면 갤러리와 파일은 보관됩니다.`
          }}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter v-if="includeGalleries">
        <Button
          variant="outline"
          :disabled="busy"
          @click="includeGalleries = false"
          >뒤로</Button
        >
        <Button variant="outline" :disabled="busy" @click="remove(false)"
          >휴지통으로 이동</Button
        >
        <Button variant="destructive" :disabled="busy" @click="remove(true)"
          >바로 삭제</Button
        >
      </AlertDialogFooter>
      <AlertDialogFooter v-else>
        <Button variant="outline" :disabled="busy" @click="close">취소</Button>
        <Button variant="outline" :disabled="busy" @click="remove()"
          >시리즈만 해제</Button
        >
        <Button
          variant="destructive"
          :disabled="busy"
          @click="includeGalleries = true"
          >갤러리 모두 삭제</Button
        >
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>
