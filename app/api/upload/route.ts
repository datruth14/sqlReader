import { NextRequest, NextResponse } from 'next/server';
import { parseSQL } from '@/lib/parseSQL';

// Max file size: 10MB
const MAX_SIZE = 1024 * 1024 * 1024; // 1GB

export async function POST(request: NextRequest) {
    try {
        const formData = await request.formData();
        const file = formData.get('file') as File | null;

        // Validate file presence
        if (!file) {
            return NextResponse.json({ error: 'No file provided.' }, { status: 400 });
        }

        // Validate file type
        const fileName = file.name.toLowerCase();
        if (!fileName.endsWith('.sql')) {
            return NextResponse.json({ error: 'Invalid file type. Only .sql files are accepted.' }, { status: 400 });
        }

        // Validate file size
        if (file.size > MAX_SIZE) {
            return NextResponse.json({ error: 'File too large. Maximum size is 1GB.' }, { status: 400 });
        }

        // Validate not empty
        if (file.size === 0) {
            return NextResponse.json({ error: 'File is empty.' }, { status: 400 });
        }

        // Read file as text
        let sqlText: string;
        try {
            const buffer = await file.arrayBuffer();
            sqlText = new TextDecoder('utf-8').decode(buffer);
        } catch {
            return NextResponse.json({ error: 'Could not read file. The file may be corrupted or have an unsupported encoding.' }, { status: 400 });
        }

        // Parse the SQL
        const result = parseSQL(sqlText);

        // If no tables found, return error
        if (Object.keys(result.tables).length === 0) {
            const errorMsg = result.errors.length > 0
                ? result.errors.join(' ')
                : 'No INSERT INTO statements found in the file.';
            return NextResponse.json({ error: errorMsg }, { status: 422 });
        }

        // Return structured result
        return NextResponse.json({
            tables: result.tables,
            warnings: result.errors.length > 0 ? result.errors : undefined,
            originalFileName: file.name.replace(/\.sql$/i, ''),
        });

    } catch (err: unknown) {
        console.error('Upload API error:', err);
        return NextResponse.json({ error: 'An unexpected server error occurred.' }, { status: 500 });
    }
}
