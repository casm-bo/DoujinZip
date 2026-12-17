import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable("LibraryScanHistory", (table) => {
    table.text("fingerprint");
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable("LibraryScanHistory", (table) => {
    table.dropColumn("fingerprint");
  });
}
