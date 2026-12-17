import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable("LibraryScanHistory", (table) => {
    table.text("folder").primary();
    table.text("last_scanned_at").notNullable();
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable("LibraryScanHistory");
}
