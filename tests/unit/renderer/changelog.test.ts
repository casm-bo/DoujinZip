import { changelogData, getChangelog } from "@/lib/changelog";
import { expect, it } from "vitest";
import packageJson from "../../../package.json";

it("lists the current app version first with update details", () => {
  const latest = getChangelog();
  expect(latest?.version).toBe(packageJson.version);
  expect(getChangelog(packageJson.version)).toBe(latest);
  expect(latest?.changes.length).toBeGreaterThan(0);
  for (const change of latest?.changes ?? []) {
    expect(change.title.trim()).not.toBe("");
    expect(change.items.length).toBeGreaterThan(0);
    for (const item of change.items) expect(item.trim()).not.toBe("");
  }
});

it("shows each non-empty category once in Android's display order", () => {
  const displayOrder = ["✨ 기능", "🐞 버그 수정", "🎨 UI 개선"];
  for (const { changes } of changelogData) {
    const titles = changes.map(({ title }) => title);
    expect(titles).toEqual(
      displayOrder.filter((title) => titles.includes(title)),
    );
    for (const { items } of changes) expect(items.length).toBeGreaterThan(0);
  }

  const changes = getChangelog("2.7.0")?.changes;
  expect(changes?.map(({ title, items }) => [title, items.length])).toEqual([
    ["✨ 기능", 12],
    ["🐞 버그 수정", 2],
    ["🎨 UI 개선", 6],
  ]);
  expect(changes?.[0]?.items[0]).toContain(
    "기존 데이터는 자동 이전하지 않습니다.",
  );
});
