import {db} from './db.ts';

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

export function chunkText(text: string, chunkSize = 850, overlap = 120): string[] {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  const chunks: string[] = [];
  let idx = 0;
  while (idx < clean.length) {
    const end = Math.min(clean.length, idx + chunkSize);
    let slice = clean.slice(idx, end);
    if (end < clean.length) {
      const lastBreak = Math.max(slice.lastIndexOf('\n\n'), slice.lastIndexOf('. '), slice.lastIndexOf(' '));
      if (lastBreak > chunkSize * 0.5) {
        slice = slice.slice(0, lastBreak + 1);
      }
    }
    const trimmed = slice.trim();
    if (trimmed) chunks.push(trimmed);
    const step = Math.max(1, slice.length - overlap);
    idx += step;
    if (end >= clean.length) break;
  }
  return chunks;
}

export function indexRagDocument(name: string, mimeType: string, content: string): {id: string; chunkCount: number} {
  const id = `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const chunks = chunkText(content);
  const now = new Date().toISOString();

  const insertDoc = db.prepare(`
    INSERT INTO rag_documents (id, name, mime_type, size_bytes, chunk_count, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const insertChunk = db.prepare(`
    INSERT INTO rag_chunks (id, document_id, chunk_index, content, tokens_json)
    VALUES (?, ?, ?, ?, ?)
  `);

  const tx = db.transaction(() => {
    insertDoc.run(id, name, mimeType || 'text/plain', Buffer.byteLength(content, 'utf8'), chunks.length, now);
    chunks.forEach((chunk, i) => {
      insertChunk.run(`${id}-${i}`, id, i, chunk, JSON.stringify(tokenize(chunk)));
    });
  });
  tx();
  return {id, chunkCount: chunks.length};
}

export function searchRagChunks(query: string, topK = 4): Array<{documentName: string; chunkIndex: number; content: string; score: number}> {
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return [];
  const qSet = new Set(qTokens);

  const rows = db.prepare(`
    SELECT c.chunk_index, c.content, c.tokens_json, d.name as document_name
    FROM rag_chunks c
    JOIN rag_documents d ON d.id = c.document_id
  `).all() as Array<{chunk_index: number; content: string; tokens_json: string; document_name: string}>;

  if (rows.length === 0) return [];

  const docFreq = new Map<string, number>();
  const parsedRows = rows.map((r) => {
    const tokens = JSON.parse(r.tokens_json || '[]') as string[];
    const unique = new Set(tokens);
    for (const tk of unique) {
      if (qSet.has(tk)) docFreq.set(tk, (docFreq.get(tk) || 0) + 1);
    }
    return {row: r, tokens};
  });

  const N = rows.length;
  const scored = parsedRows
    .map(({row, tokens}) => {
      const counts = new Map<string, number>();
      for (const tk of tokens) counts.set(tk, (counts.get(tk) || 0) + 1);
      let score = 0;
      for (const q of qSet) {
        const tf = counts.get(q) || 0;
        if (tf === 0) continue;
        const df = docFreq.get(q) || 1;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        score += idf * ((tf * 2.2) / (tf + 1.2));
      }
      return {
        documentName: row.document_name,
        chunkIndex: row.chunk_index,
        content: row.content,
        score: Math.round(score * 100) / 100,
      };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);

  return scored;
}
