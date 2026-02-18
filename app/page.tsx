'use client';

import { useState, useCallback, useRef } from 'react';
import { generateCSV } from '@/lib/generateCSV';
import { SQLTable } from '@/lib/parseSQL';

const ROWS_PER_PAGE = 15;

interface ParseResult {
  tables: Record<string, SQLTable>;
  originalFileName: string;
}

interface Progress {
  bytesRead: number;
  totalBytes: number;
  tablesFound: number;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return (bytes / 1e9).toFixed(1) + ' GB';
  if (bytes >= 1e6) return (bytes / 1e6).toFixed(1) + ' MB';
  if (bytes >= 1e3) return (bytes / 1e3).toFixed(1) + ' KB';
  return bytes + ' B';
}

export default function Home() {
  const [isDragging, setIsDragging] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ParseResult | null>(null);
  const [selectedTable, setSelectedTable] = useState<string>('');
  const [currentPage, setCurrentPage] = useState(1);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const workerRef = useRef<Worker | null>(null);

  const handleFile = useCallback((file: File) => {
    if (!file.name.toLowerCase().endsWith('.sql')) {
      setError('Invalid file type. Please upload a .sql file.');
      return;
    }
    if (file.size === 0) {
      setError('File is empty.');
      return;
    }

    setError(null);
    setResult(null);
    setProgress(null);
    setIsLoading(true);

    // Terminate any existing worker
    if (workerRef.current) {
      workerRef.current.terminate();
    }

    const worker = new Worker('/sql-worker.js');
    workerRef.current = worker;

    worker.onmessage = (e) => {
      const msg = e.data;

      if (msg.type === 'progress') {
        setProgress({
          bytesRead: msg.bytesRead,
          totalBytes: msg.totalBytes,
          tablesFound: msg.tablesFound,
        });
      } else if (msg.type === 'done') {
        worker.terminate();
        workerRef.current = null;
        setIsLoading(false);
        setProgress(null);

        const tables = msg.tables as Record<string, SQLTable>;
        if (Object.keys(tables).length === 0) {
          setError('No INSERT INTO statements found in the file.');
          return;
        }

        const originalFileName = file.name.replace(/\.sql$/i, '');
        setResult({ tables, originalFileName });
        setSelectedTable(Object.keys(tables)[0]);
        setCurrentPage(1);
      } else if (msg.type === 'error') {
        worker.terminate();
        workerRef.current = null;
        setIsLoading(false);
        setProgress(null);
        setError(msg.message || 'An error occurred while parsing the file.');
      }
    };

    worker.onerror = (e) => {
      worker.terminate();
      workerRef.current = null;
      setIsLoading(false);
      setProgress(null);
      setError('Worker error: ' + e.message);
    };

    worker.postMessage({ type: 'parse', file });
  }, []);

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) handleFile(file);
  }, [handleFile]);

  const onDragOver = (e: React.DragEvent) => { e.preventDefault(); setIsDragging(true); };
  const onDragLeave = () => setIsDragging(false);

  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) handleFile(file);
    e.target.value = '';
  };

  const handleCancel = () => {
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
    setIsLoading(false);
    setProgress(null);
    setError('Parsing cancelled.');
  };

  const handleDownloadCSV = () => {
    if (!result || !selectedTable) return;
    const table = result.tables[selectedTable];
    const csv = generateCSV(table);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${result.originalFileName}_${selectedTable}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleReset = () => {
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
    setResult(null);
    setError(null);
    setSelectedTable('');
    setCurrentPage(1);
    setProgress(null);
    setIsLoading(false);
  };

  const currentTable = result?.tables[selectedTable];
  const totalPages = currentTable ? Math.ceil(currentTable.rows.length / ROWS_PER_PAGE) : 0;
  const paginatedRows = currentTable
    ? currentTable.rows.slice((currentPage - 1) * ROWS_PER_PAGE, currentPage * ROWS_PER_PAGE)
    : [];

  const progressPct = progress && progress.totalBytes > 0
    ? Math.round((progress.bytesRead / progress.totalBytes) * 100)
    : 0;

  return (
    <main className="app-container">
      {/* Header */}
      <header className="header">
        <div className="header-inner">
          <div className="logo">
            <span className="logo-icon">⚡</span>
            <span className="logo-text">SQL<span className="logo-accent">Reader</span></span>
          </div>
          <p className="header-subtitle">Upload any .sql file and explore your data instantly</p>
        </div>
      </header>

      <div className="content">
        {/* Upload Zone */}
        {!result && (
          <div className="upload-section">
            <div
              className={`drop-zone ${isDragging ? 'dragging' : ''} ${isLoading ? 'loading' : ''}`}
              onDrop={onDrop}
              onDragOver={onDragOver}
              onDragLeave={onDragLeave}
              onClick={() => !isLoading && fileInputRef.current?.click()}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".sql"
                onChange={onFileChange}
                style={{ display: 'none' }}
              />

              {isLoading ? (
                <div className="loading-state">
                  {progress ? (
                    <>
                      <div className="progress-ring-wrap">
                        <svg className="progress-ring" viewBox="0 0 80 80">
                          <circle className="ring-bg" cx="40" cy="40" r="34" />
                          <circle
                            className="ring-fill"
                            cx="40" cy="40" r="34"
                            strokeDasharray={`${2 * Math.PI * 34}`}
                            strokeDashoffset={`${2 * Math.PI * 34 * (1 - progressPct / 100)}`}
                          />
                        </svg>
                        <span className="ring-pct">{progressPct}%</span>
                      </div>
                      <p className="loading-text">
                        {formatBytes(progress.bytesRead)} / {formatBytes(progress.totalBytes)}
                      </p>
                      {progress.tablesFound > 0 && (
                        <p className="loading-sub">{progress.tablesFound} table{progress.tablesFound !== 1 ? 's' : ''} found so far…</p>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="spinner" />
                      <p className="loading-text">Reading file…</p>
                    </>
                  )}
                  <button className="btn-cancel" onClick={(e) => { e.stopPropagation(); handleCancel(); }}>
                    Cancel
                  </button>
                </div>
              ) : (
                <div className="upload-state">
                  <div className="upload-icon">🗄️</div>
                  <h2 className="upload-title">Drop your SQL file here</h2>
                  <p className="upload-sub">or <span className="link-text">click to browse</span></p>
                  <div className="upload-meta">
                    <span className="badge">.sql only</span>
                    <span className="badge">No size limit</span>
                  </div>
                </div>
              )}
            </div>

            {error && (
              <div className="error-box">
                <span className="error-icon">⚠️</span>
                <span>{error}</span>
              </div>
            )}

            <div className="features-grid">
              <div className="feature-card">
                <span className="feature-icon">🔍</span>
                <h3>Smart Parsing</h3>
                <p>Detects INSERT INTO statements from any SQL dialect</p>
              </div>
              <div className="feature-card">
                <span className="feature-icon">🚀</span>
                <h3>Streaming</h3>
                <p>Handles 2GB+ files via Web Worker — no memory limits</p>
              </div>
              <div className="feature-card">
                <span className="feature-icon">📥</span>
                <h3>CSV Export</h3>
                <p>Download any table as a properly formatted CSV</p>
              </div>
            </div>
          </div>
        )}

        {/* Results */}
        {result && (
          <div className="results-section">
            {/* Toolbar */}
            <div className="toolbar">
              <div className="toolbar-left">
                <button className="btn-ghost" onClick={handleReset}>← Upload New File</button>
              </div>
              <div className="toolbar-right">
                {Object.keys(result.tables).length > 1 && (
                  <div className="select-wrapper">
                    <select
                      className="table-select"
                      value={selectedTable}
                      onChange={(e) => { setSelectedTable(e.target.value); setCurrentPage(1); }}
                    >
                      {Object.keys(result.tables).map(name => (
                        <option key={name} value={name}>{name}</option>
                      ))}
                    </select>
                  </div>
                )}
                <button className="btn-primary" onClick={handleDownloadCSV}>↓ Download CSV</button>
              </div>
            </div>

            {/* Table Info */}
            {currentTable && (
              <div className="table-info">
                <span className="table-name-badge">📋 {selectedTable}</span>
                <span className="table-stats">{currentTable.rows.length.toLocaleString()} rows · {currentTable.columns.length} columns</span>
              </div>
            )}

            {/* Data Table */}
            {currentTable && (
              <div className="table-wrapper">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th className="row-num">#</th>
                      {currentTable.columns.map((col, i) => <th key={i}>{col}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {paginatedRows.map((row, rowIdx) => (
                      <tr key={rowIdx} className={rowIdx % 2 === 0 ? 'even' : 'odd'}>
                        <td className="row-num">{(currentPage - 1) * ROWS_PER_PAGE + rowIdx + 1}</td>
                        {row.map((cell, cellIdx) => (
                          <td key={cellIdx} className={cell === null ? 'null-cell' : ''}>
                            {cell === null ? <span className="null-label">NULL</span> : String(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="pagination">
                <button className="page-btn" onClick={() => setCurrentPage(1)} disabled={currentPage === 1}>«</button>
                <button className="page-btn" onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage === 1}>‹</button>
                {Array.from({ length: Math.min(7, totalPages) }, (_, i) => {
                  let page: number;
                  if (totalPages <= 7) page = i + 1;
                  else if (currentPage <= 4) page = i + 1;
                  else if (currentPage >= totalPages - 3) page = totalPages - 6 + i;
                  else page = currentPage - 3 + i;
                  return (
                    <button key={page} className={`page-btn ${currentPage === page ? 'active' : ''}`} onClick={() => setCurrentPage(page)}>{page}</button>
                  );
                })}
                <button className="page-btn" onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))} disabled={currentPage === totalPages}>›</button>
                <button className="page-btn" onClick={() => setCurrentPage(totalPages)} disabled={currentPage === totalPages}>»</button>
              </div>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
