// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, nextTick, ref, type App } from "vue";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import DeleteSeriesDialog from "../../../src/renderer/components/feature/DeleteSeriesDialog.vue";

const api = vi.hoisted(() => ({
  deleteDuplicateBooks: vi.fn(),
  deleteSeriesCollection: vi.fn(),
  getSeriesBooks: vi.fn(),
}));
vi.mock("@/api", () => api);
vi.mock("vue-sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/ui/alert-dialog", () => {
  const slot = {
    setup:
      (_: unknown, { slots }: { slots: { default?: () => unknown } }) =>
      () =>
        slots.default?.(),
  };
  return {
    AlertDialog: defineComponent({
      props: { open: Boolean },
      setup:
        (props, { slots }) =>
        () =>
          props.open ? slots.default?.() : null,
    }),
    AlertDialogContent: slot,
    AlertDialogDescription: slot,
    AlertDialogFooter: slot,
    AlertDialogHeader: slot,
    AlertDialogTitle: slot,
  };
});

let app: App;
const mount = () => {
  const target = ref([12]);
  const host = document.createElement("div");
  document.body.append(host);
  app = createApp({
    setup: () => () =>
      h(DeleteSeriesDialog, {
        modelValue: target.value,
        "onUpdate:modelValue": (value: number[]) => {
          target.value = value;
        },
      }),
  });
  app.use(VueQueryPlugin, { queryClient: new QueryClient() });
  app.mount(host);
  return async (label: string) => {
    Array.from(host.querySelectorAll("button"))
      .find((button) => button.textContent?.trim() === label)!
      .click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  };
};

afterEach(() => {
  app?.unmount();
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

it("ungroups a series without deleting its galleries", async () => {
  const click = mount();
  await click("시리즈만 해제");
  expect(api.deleteSeriesCollection).toHaveBeenCalledWith(12);
  expect(api.deleteDuplicateBooks).not.toHaveBeenCalled();
});

it("requires a second choice for gallery deletion and keeps the series on partial failure", async () => {
  api.getSeriesBooks.mockResolvedValue([{ id: 2 }, { id: 3 }]);
  api.deleteDuplicateBooks.mockResolvedValue({
    success: false,
    errors: [{ error: "Offline" }],
  });
  const click = mount();
  await click("갤러리 모두 삭제");
  expect(api.deleteDuplicateBooks).not.toHaveBeenCalled();
  await click("휴지통으로 이동");
  expect(api.deleteDuplicateBooks).toHaveBeenCalledWith([2, 3], false);
  expect(api.deleteSeriesCollection).not.toHaveBeenCalled();
  api.deleteDuplicateBooks.mockResolvedValue({ success: true });
  await click("바로 삭제");
  expect(api.deleteDuplicateBooks).toHaveBeenLastCalledWith([2, 3], true);
  expect(api.deleteSeriesCollection).toHaveBeenCalledWith(12);
});
