import { describe, expect, it } from "vitest";
import { findClosingParenByte, findSemicolonByte } from "../../../src/parser/extractors/sql-end-scanner.js";

// A terminator inside a literal or a comment would cut the symbol's source short.
describe("SQL end finding", () => {
  it.each([
    ["a string with a doubled quote", "SELECT 'it''s; here';"],
    ["a quoted identifier", 'SELECT "a;b";'],
    ["a backtick identifier", "SELECT `a;b`;"],
    ["a line comment holding a quote", "SELECT 1 -- don't; stop\n;"],
    ["a block comment", "SELECT 1 /* a; b */;"],
    ["a $$ body", "CREATE FUNCTION f() AS $$ BEGIN a := 'x'; END; $$ LANGUAGE plpgsql;"],
    ["a tagged body holding $$", "CREATE FUNCTION f() AS $body$ SELECT $$;$$; $body$;"],
  ])("skips the semicolon inside %s", (_name, sql) => {
    expect(findSemicolonByte(sql, 0)).toBe(sql.length - 1);
  });

  it.each([
    ["a string", "t (a text DEFAULT ')');"],
    ["a line comment", "t (a int, -- )\n b int);"],
    ["a block comment", "t (a int, /* ) ; */ b int);"],
  ])("skips the closing paren inside %s", (_name, sql) => {
    expect(findClosingParenByte(sql, 0)).toBe(sql.length - 1);
  });

  it.each([
    ["an identifier", "SELECT v$a$ FROM t; SELECT v$a$;"],
    ["a template placeholder", "SELECT * FROM $db$.a; SELECT * FROM $db$.b;"],
  ])("does not read $ in %s as an opening quote", (_name, sql) => {
    expect(findSemicolonByte(sql, 0)).toBe(sql.indexOf(";"));
  });
});
