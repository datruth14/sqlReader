import { SQLTable } from './parseSQL';

/**
 * Converts a table's data to CSV format.
 * @param table The SQLTable object containing columns and rows.
 * @returns A CSV string.
 */
export function generateCSV(table: SQLTable): string {
    const header = table.columns.map(escapeCSV).join(',');
    const rows = table.rows.map(row =>
        row.map(cell => escapeCSV(cell)).join(',')
    ).join('\n');

    return `${header}\n${rows}`;
}

/**
 * Escapes a single cell value for CSV.
 * Handles strings with commas, quotes, newlines.
 */
function escapeCSV(cell: string | number | null): string {
    if (cell === null || cell === undefined) return '';
    const cellStr = String(cell);

    let needsQuote = false;
    if (cellStr.includes(',') || cellStr.includes('"') || cellStr.includes('\n')) {
        needsQuote = true;
    }

    if (needsQuote) {
        return `"${cellStr.replace(/"/g, '""')}"`;
    }

    return cellStr;
}
