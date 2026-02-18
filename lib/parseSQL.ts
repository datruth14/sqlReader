// ─── Types ──────────────────────────────────────────────────────────────────

export interface SQLTable {
    tableName: string;
    columns: string[];
    rows: (string | number | null)[][];
}

export interface ParseResult {
    tables: Record<string, SQLTable>;
    errors: string[];
}

// ─── Main Parser ─────────────────────────────────────────────────────────────

/**
 * Parses raw SQL text and extracts INSERT INTO statements.
 * Does NOT execute any SQL — purely text-based parsing.
 *
 * Supports:
 *  - Multiple INSERT statements
 *  - Multi-row VALUES blocks: INSERT INTO t (a,b) VALUES (1,'x'),(2,'y');
 *  - Quoted identifiers: backtick, double-quote, single-quote
 *  - NULL values
 *  - Strings with commas, escaped quotes (\' and '')
 *  - Multiple tables in one file
 *
 * Ignores: CREATE TABLE, ALTER TABLE, comments, other DDL/DML.
 */
export function parseSQL(sqlText: string): ParseResult {
    const tables: Record<string, SQLTable> = {};
    const errors: string[] = [];

    // Strip single-line comments (-- ...) and block comments (/* ... */)
    const cleaned = sqlText
        .replace(/--[^\n]*/g, '')
        .replace(/\/\*[\s\S]*?\*\//g, '');

    // Match INSERT INTO statements.
    // Group 1: table name (possibly backtick/double-quote quoted)
    // Group 2: optional column list inside parens
    // Group 3: everything after VALUES up to the terminating semicolon
    //
    // We use a greedy match for the VALUES body and require a semicolon
    // terminator (or end of string) to capture all rows in multi-row inserts.
    const insertRegex =
        /INSERT\s+INTO\s+([`"]?[\w.]+[`"]?|'[\w.]+')\s*(?:\(([^)]*)\))?\s*VALUES\s*((?:\s*\((?:[^)(]|\((?:[^)(]|\([^)(]*\))*\))*\)\s*,?\s*)+)/gim;

    let match: RegExpExecArray | null;

    while ((match = insertRegex.exec(cleaned)) !== null) {
        try {
            // ── Table name ──────────────────────────────────────────────────────
            let tableName = match[1].replace(/[`"']/g, '');
            // Handle schema.table → use only table part
            const parts = tableName.split('.');
            tableName = parts[parts.length - 1];

            // ── Columns ─────────────────────────────────────────────────────────
            const columnsStr = match[2] ?? '';
            let columns: string[] = columnsStr
                ? columnsStr.split(',').map((c) => c.trim().replace(/[`"']/g, ''))
                : [];

            // ── Values ──────────────────────────────────────────────────────────
            const valuesStr = match[3];
            const rows = parseValuesList(valuesStr);

            if (rows.length === 0) continue;

            // Auto-generate column names if not provided
            if (columns.length === 0) {
                columns = Array.from({ length: rows[0].length }, (_, i) => `column_${i + 1}`);
            }

            // ── Merge into tables map ────────────────────────────────────────────
            if (!tables[tableName]) {
                tables[tableName] = { tableName, columns, rows: [] };
            }
            tables[tableName].rows.push(...rows);
        } catch (e: unknown) {
            errors.push(
                `Error parsing INSERT at position ${match.index}: ${e instanceof Error ? e.message : String(e)}`
            );
        }
    }

    if (Object.keys(tables).length === 0) {
        errors.push('No valid INSERT INTO statements were found in the file.');
    }

    return { tables, errors };
}

// ─── Values Parser ────────────────────────────────────────────────────────────

/**
 * Parses the VALUES portion of an INSERT statement.
 * Handles: (val1, val2), (val3, 'hello, world'), (NULL, 'it''s fine')
 */
function parseValuesList(valuesStr: string): (string | number | null)[][] {
    const rows: (string | number | null)[][] = [];

    let i = 0;
    const len = valuesStr.length;

    while (i < len) {
        // Find the opening paren of a row
        while (i < len && valuesStr[i] !== '(') i++;
        if (i >= len) break;
        i++; // skip '('

        const cells: (string | number | null)[] = [];
        let cell = '';
        let inStr = false;
        let strChar = '';

        while (i < len) {
            const ch = valuesStr[i];

            if (inStr) {
                if (ch === '\\' && i + 1 < len) {
                    // Backslash escape (MySQL style: \', \", \\)
                    i++;
                    cell += valuesStr[i];
                } else if (ch === strChar) {
                    // Could be end of string, or doubled-quote escape ('')
                    if (valuesStr[i + 1] === strChar) {
                        cell += ch;
                        i++; // skip second quote
                    } else {
                        inStr = false; // end of string
                    }
                } else {
                    cell += ch;
                }
            } else {
                if (ch === "'" || ch === '"') {
                    inStr = true;
                    strChar = ch;
                    // Don't add the quote character to cell value
                } else if (ch === ',') {
                    cells.push(coerceValue(cell));
                    cell = '';
                } else if (ch === ')') {
                    cells.push(coerceValue(cell));
                    break; // end of this row
                } else {
                    cell += ch;
                }
            }

            i++;
        }

        if (cells.length > 0) {
            rows.push(cells);
        }

        i++; // move past ')'
    }

    return rows;
}

// ─── Value Coercion ───────────────────────────────────────────────────────────

function coerceValue(raw: string): string | number | null {
    const trimmed = raw.trim();

    if (trimmed.toUpperCase() === 'NULL') return null;

    // Numeric
    if (trimmed !== '' && !isNaN(Number(trimmed))) {
        return Number(trimmed);
    }

    return trimmed;
}
