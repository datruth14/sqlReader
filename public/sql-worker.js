/**
 * sql-worker.js — Web Worker for streaming SQL parsing
 *
 * Runs in a background thread so the UI stays responsive even for 2GB+ files.
 * Reads the file in chunks via ReadableStream, processes line-by-line,
 * and posts progress + results back to the main thread.
 *
 * Messages received from main thread:
 *   { type: 'parse', file: File }
 *
 * Messages posted to main thread:
 *   { type: 'progress', bytesRead: number, totalBytes: number, tablesFound: number }
 *   { type: 'done', tables: Record<string, { columns, rows }> }
 *   { type: 'error', message: string }
 */

// ─── State Machine ────────────────────────────────────────────────────────────

const CHUNK_SIZE = 4 * 1024 * 1024; // 4MB read chunks
const PROGRESS_INTERVAL = 16 * 1024 * 1024; // Report progress every 16MB

// Parser state shared across chunks
let tables = {};
let lineBuffer = ''; // Accumulates partial lines across chunk boundaries
let bytesRead = 0;
let lastProgressReport = 0;
let totalBytes = 0;

// INSERT accumulation state (an INSERT can span multiple lines)
let inInsert = false;
let insertAccum = '';

// ─── Entry Point ──────────────────────────────────────────────────────────────

self.onmessage = async function (e) {
    if (e.data.type !== 'parse') return;

    const file = e.data.file;
    totalBytes = file.size;
    tables = {};
    lineBuffer = '';
    bytesRead = 0;
    lastProgressReport = 0;
    inInsert = false;
    insertAccum = '';

    try {
        const stream = file.stream();
        const reader = stream.getReader();
        const decoder = new TextDecoder('utf-8', { fatal: false });

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            bytesRead += value.byteLength;

            // Decode chunk and prepend any leftover from previous chunk
            const text = lineBuffer + decoder.decode(value, { stream: true });
            const lines = text.split('\n');

            // Last element may be an incomplete line — save for next chunk
            lineBuffer = lines.pop();

            for (const line of lines) {
                processLine(line);
            }

            // Report progress periodically
            if (bytesRead - lastProgressReport >= PROGRESS_INTERVAL) {
                lastProgressReport = bytesRead;
                self.postMessage({
                    type: 'progress',
                    bytesRead,
                    totalBytes,
                    tablesFound: Object.keys(tables).length,
                });
            }
        }

        // Process any remaining buffered content
        if (lineBuffer) {
            processLine(lineBuffer);
            lineBuffer = '';
        }

        // Flush any open INSERT accumulation (file without trailing semicolon)
        if (insertAccum.trim()) {
            tryParseInsert(insertAccum + ';');
        }

        self.postMessage({ type: 'done', tables });
    } catch (err) {
        self.postMessage({ type: 'error', message: err.message || String(err) });
    }
};

// ─── Line Processor ───────────────────────────────────────────────────────────

function processLine(rawLine) {
    // Strip single-line comments
    const line = rawLine.replace(/--.*$/, '').trimEnd();
    if (!line) return;

    // Strip block comment fragments (simple, non-nested)
    const stripped = line.replace(/\/\*.*?\*\//g, '').trim();
    if (!stripped) return;

    const upper = stripped.toUpperCase();

    if (inInsert) {
        insertAccum += '\n' + stripped;
        // Check if this line ends the INSERT (semicolon found)
        if (stripped.includes(';')) {
            tryParseInsert(insertAccum);
            inInsert = false;
            insertAccum = '';
        }
    } else if (upper.startsWith('INSERT')) {
        // Start accumulating an INSERT statement
        inInsert = true;
        insertAccum = stripped;
        // If the INSERT is complete on one line, parse immediately
        if (stripped.includes(';')) {
            tryParseInsert(insertAccum);
            inInsert = false;
            insertAccum = '';
        }
    }
    // All other statements (CREATE, ALTER, DROP, etc.) are ignored
}

// ─── INSERT Parser ────────────────────────────────────────────────────────────

const INSERT_RE = /INSERT\s+INTO\s+([`"]?[\w.]+[`"]?|'[\w.]+')\s*(?:\(([^)]*)\))?\s*VALUES\s*((?:\s*\((?:[^)(]|\((?:[^)(]|\([^)(]*\))*\))*\)\s*,?\s*)+)/i;

function tryParseInsert(sql) {
    const match = INSERT_RE.exec(sql);
    if (!match) return;

    try {
        let tableName = match[1].replace(/[`"']/g, '');
        const parts = tableName.split('.');
        tableName = parts[parts.length - 1];

        const columnsStr = match[2] || '';
        let columns = columnsStr
            ? columnsStr.split(',').map(c => c.trim().replace(/[`"']/g, ''))
            : [];

        const rows = parseValuesList(match[3]);
        if (rows.length === 0) return;

        if (columns.length === 0) {
            columns = Array.from({ length: rows[0].length }, (_, i) => `column_${i + 1}`);
        }

        if (!tables[tableName]) {
            tables[tableName] = { tableName, columns, rows: [] };
        }
        tables[tableName].rows.push(...rows);
    } catch (_) {
        // Silently skip malformed INSERT
    }
}

// ─── Values Parser ────────────────────────────────────────────────────────────

function parseValuesList(valuesStr) {
    const rows = [];
    let i = 0;
    const len = valuesStr.length;

    while (i < len) {
        while (i < len && valuesStr[i] !== '(') i++;
        if (i >= len) break;
        i++; // skip '('

        const cells = [];
        let cell = '';
        let inStr = false;
        let strChar = '';

        while (i < len) {
            const ch = valuesStr[i];

            if (inStr) {
                if (ch === '\\' && i + 1 < len) {
                    i++;
                    cell += valuesStr[i];
                } else if (ch === strChar) {
                    if (valuesStr[i + 1] === strChar) {
                        cell += ch;
                        i++;
                    } else {
                        inStr = false;
                    }
                } else {
                    cell += ch;
                }
            } else {
                if (ch === "'" || ch === '"') {
                    inStr = true;
                    strChar = ch;
                } else if (ch === ',') {
                    cells.push(coerce(cell));
                    cell = '';
                } else if (ch === ')') {
                    cells.push(coerce(cell));
                    break;
                } else {
                    cell += ch;
                }
            }
            i++;
        }

        if (cells.length > 0) rows.push(cells);
        i++;
    }

    return rows;
}

function coerce(raw) {
    const t = raw.trim();
    if (t.toUpperCase() === 'NULL') return null;
    if (t !== '' && !isNaN(Number(t))) return Number(t);
    return t;
}
