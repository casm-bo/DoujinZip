import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable("LibraryScanCheckpoint", (table) => {
    table.text("folder").notNullable();
    table.boolean("new_only").notNullable();
    table.text("journal").notNullable();
    table.text("cursor").notNullable();
    table.primary(["folder", "new_only"]);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable("LibraryScanCheckpoint");
}
