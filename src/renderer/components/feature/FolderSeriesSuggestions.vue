<script setup lang="ts">
import { createSeriesCollection, ipcRenderer } from "@/api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useQueryClient } from "@tanstack/vue-query";
import { computed, ref } from "vue";
import { toast } from "vue-sonner";
import type { FolderSeriesSuggestion } from "../../../types/ipc";

const suggestions = defineModel<FolderSeriesSuggestion[]>("suggestions", {
  required: true,
});
const current = computed(() => suggestions.value[0]);
const saving = ref(false);
const queryClient = useQueryClient();

const next = () => {
  suggestions.value = suggestions.value.slice(1);
};
const close = (open: boolean) => {
  if (!open && !saving.value) suggestions.value = [];
};

const confirm = async () => {
  const suggestion = current.value;
  if (!suggestion || saving.value) return;
  saving.value = true;
  try {
    const bookIds = suggestion.books.map(({ id }) => id);
    if (suggestion.seriesId != null) {
      const result = await ipcRenderer.invoke("append-folder-series-books", {
        seriesId: suggestion.seriesId,
        bookIds,
      });
      if (!result.success)
        throw new Error(result.error || "챕터를 추가하지 못했습니다.");
      toast.success(
        `‘${suggestion.name}’에 ${bookIds.length}권을 추가했습니다.`,
      );
    } else {
      await createSeriesCollection({ name: suggestion.name, bookIds });
      toast.success(`‘${suggestion.name}’ 시리즈를 만들었습니다.`);
    }
    next();
    void queryClient.invalidateQueries({ queryKey: ["books"] });
    void queryClient.invalidateQueries({ queryKey: ["seriesCollection"] });
    void queryClient.invalidateQueries({ queryKey: ["seriesCollections"] });
  } catch (error) {
    toast.error(
      error instanceof Error
        ? error.message
        : "시리즈 제안을 적용하지 못했습니다.",
    );
  } finally {
    saving.value = false;
  }
};
</script>

<template>
  <Dialog :open="Boolean(current)" @update:open="close">
    <DialogContent v-if="current" class="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>시리즈 묶음 제안</DialogTitle>
        <DialogDescription>
          {{
            current.seriesId != null
              ? `아래 책을 기존 ‘${current.name}’ 시리즈에 추가할까요?`
              : `아래 책을 ‘${current.name}’ 시리즈로 묶을까요?`
          }}
        </DialogDescription>
      </DialogHeader>
      <ul class="max-h-64 list-disc space-y-1 overflow-y-auto pl-5 text-sm">
        <li v-for="book in current.books" :key="book.id">{{ book.title }}</li>
      </ul>
      <DialogFooter>
        <Button variant="outline" :disabled="saving" @click="next"
          >건너뛰기</Button
        >
        <Button :disabled="saving" @click="confirm">
          {{
            current.seriesId != null ? "기존 시리즈에 추가" : "시리즈 만들기"
          }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
