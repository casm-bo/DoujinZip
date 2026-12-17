import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable("Book", (table) => {
    table.index(["title", "is_offline"]);
  });
  await knex.schema.createTable("TitleDuplicateReview", (table) => {
    table.integer("first_book_id").notNullable().references("Book.id").onDelete("CASCADE");
    table.integer("second_book_id").notNullable().references("Book.id").onDelete("CASCADE");
    table.text("title").notNullable();
    table.primary(["first_book_id", "second_book_id", "title"]);
    table.index(["second_book_id"]);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable("TitleDuplicateReview");
  await knex.schema.alterTable("Book", (table) => {
    table.dropIndex(["title", "is_offline"]);
  });
}
