/**
 * Persistent workspace index + hybrid (lexical + semantic) retrieve.
 * Incremental by file hash; vectors in vectors.f32; lexical postings in memory.
 */

import * as crypto from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as vscode from 'vscode';
import { codeIndexDir, ensureDir } from '../storage/paths';
import { readAiPref } from '../settings/agentPrefs';
import { embedTexts, hasEmbeddingsEndpoint } from './embeddings';
import { chunkFile, type CodeChunk } from './chunker';
import { queryTerms, scoreFileText, minTermsRequired } from './lexicalScore';
import { parseKeepIndices, buildRerankPrompt } from './rerank';

export interface RetrieveHit {
	path: string;
	startLine: number;
	endLine?: number;
	text: string;
	score?: number;
	source?: 'lexical' | 'semantic' | 'hybrid';
	symbol?: string;
}

export interface IndexEntry {
	path: string;
	hash: string;
	mtimeMs: number;
	size: number;
	preview?: string;
}

interface ChunkMeta {
	path: string;
	startLine: number;
	endLine: number;
	symbol?: string;
	header: string;
	text: string;
	/** Offset into vectors.f32 (in floats); -1 if no embedding. */
	vecOffset: number;
	dim: number;
}

interface IndexFile {
	workspace: string;
	updatedAt: string;
	version: 3;
	entries: IndexEntry[];
	chunks: ChunkMeta[];
	vectorDim: number;
	vectorCount: number;
}

const EXCLUDE =
	'**/{node_modules,.git,bin,obj,dist,out,.vs,coverage,.next,target,.CodeForge}/**';
const CODE_GLOB = '**/*.{ts,tsx,js,jsx,cs,py,go,rs,md}';
/**
 * Index file for the current format. The earlier `index.json` (v2) is never read: on a
 * workspace that contains the editor source it could be tens of MB and was parsed before the
 * first model call. A v2 file left on disk is removed after the first v3 write.
 */
const INDEX_FILE = 'index.v3.json';
const LEGACY_INDEX_FILE = 'index.json';
/** Vendored editor source and build output: never part of what the user is coding on. */
const VENDORED_EDITOR_ROOT = 'vscode/';
const BUILD_OUTPUT_ROOTS = ['VSCode-win32-x64/'];

/**
 * Paths the index never takes. The editor tree is excluded only when this workspace really holds
 * it (`vscode/product.json`); a `vscode/` folder of any other project stays indexed.
 */
export function isExcludedFromIndex(rel: string, editorTreePresent: boolean): boolean {
	const p = rel.replace(/\\/g, '/');
	if (p.includes('/.CodeForge/') || p.startsWith('.CodeForge/')) return true;
	if (BUILD_OUTPUT_ROOTS.some(root => p.startsWith(root))) return true;
	return editorTreePresent && p.startsWith(VENDORED_EDITOR_ROOT);
}

async function pathExists(p: string): Promise<boolean> {
	try {
		await fs.access(p);
		return true;
	} catch {
		return false;
	}
}
const SCAN_FILE_CAP = 3000;
const SCAN_BYTES_CAP = 200_000;
const EMBED_BATCH = 64;
const BINARY_EXT =
	/\.(png|jpe?g|gif|ico|webp|bmp|pdf|zip|gz|7z|tar|exe|dll|pdb|so|dylib|bin|woff2?|ttf|otf|eot|mp[34]|wav|db|sqlite|lock|nupkg|snk|pfx)$/i;

let memoryPaths: string[] = [];
let chunkMetas: ChunkMeta[] = [];
let vectorBuffer: Float32Array = new Float32Array(0);
let vectorDim = 0;
let indexRoot: string | undefined;
/** term → chunk indices */
let lexicalPostings = new Map<string, number[]>();
let indexReady = false;

export function pathsNeedingReindex(
	prev: Array<{ path: string; hash: string }>,
	next: Array<{ path: string; hash: string }>
): string[] {
	const prevByPath = new Map(prev.map(e => [e.path, e.hash]));
	return next.filter(e => prevByPath.get(e.path) !== e.hash).map(e => e.path);
}

let indexInflight: Promise<{ indexed: number }> | undefined;

export async function ensureWorkspaceIndex(): Promise<{ indexed: number }> {
	if (indexInflight) return indexInflight;
	indexInflight = buildWorkspaceIndex().finally(() => {
		indexInflight = undefined;
	});
	return indexInflight;
}

async function buildWorkspaceIndex(): Promise<{ indexed: number }> {
	const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
	if (!folder) {
		memoryPaths = [];
		chunkMetas = [];
		return { indexed: 0 };
	}
	indexRoot = await ensureDir(codeIndexDir(folder));
	const files = await vscode.workspace.findFiles(CODE_GLOB, EXCLUDE, SCAN_FILE_CAP);
	const editorTreePresent = await pathExists(path.join(folder, VENDORED_EDITOR_ROOT, 'product.json'));
	const entries: IndexEntry[] = [];
	for (const uri of files) {
		try {
			if (BINARY_EXT.test(uri.fsPath)) continue;
			const stat = await vscode.workspace.fs.stat(uri);
			if (stat.size > SCAN_BYTES_CAP) continue;
			const rel = vscode.workspace.asRelativePath(uri);
			if (isExcludedFromIndex(rel, editorTreePresent)) continue;
			const bytes = await vscode.workspace.fs.readFile(uri);
			const hash = crypto.createHash('sha1').update(bytes).digest('hex').slice(0, 12);
			const text = Buffer.from(bytes).toString('utf8');
			entries.push({
				path: rel,
				hash,
				mtimeMs: stat.mtime,
				size: stat.size,
				preview: text.slice(0, 400),
			});
		} catch {
			/* skip */
		}
	}
	memoryPaths = entries.map(e => e.path);

	// Only the v3 file is read. Anything else (missing, unreadable, another version) is rebuilt.
	let prev: IndexFile | null = null;
	try {
		prev = JSON.parse(await fs.readFile(path.join(indexRoot, INDEX_FILE), 'utf8')) as IndexFile;
	} catch {
		/* ok */
	}
	const prevV3 = prev?.version === 3 ? prev : null;

	// Load existing vectors if present. Chunks are kept either way: the lexical index does not
	// need vectors, and dropping chunks here made a rebuild over an unchanged workspace empty.
	if (prevV3 && prevV3.vectorCount > 0 && prevV3.vectorDim > 0) {
		try {
			const buf = await fs.readFile(path.join(indexRoot, 'vectors.f32'));
			vectorBuffer = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
			vectorDim = prevV3.vectorDim;
			chunkMetas = prevV3.chunks ?? [];
		} catch {
			vectorBuffer = new Float32Array(0);
			vectorDim = 0;
			chunkMetas = chunksWithoutVectors(prevV3.chunks);
		}
	} else {
		vectorBuffer = new Float32Array(0);
		vectorDim = 0;
		chunkMetas = chunksWithoutVectors(prevV3?.chunks);
	}

	const prevEntries = prevV3?.entries ?? [];
	const prevByPath = new Map(prevEntries.map(e => [e.path, e]));
	const nextByPath = new Map(entries.map(e => [e.path, e]));
	const keepChunks = chunkMetas.filter(c => {
		const pe = prevByPath.get(c.path);
		const ne = nextByPath.get(c.path);
		return pe && ne && pe.hash === ne.hash;
	});

	// Re-chunk files whose hash changed, and any file with no chunk left (heals an index that
	// was saved without its chunks).
	const changedPaths = new Set(pathsNeedingReindex(prevEntries, entries));
	const keptPaths = new Set(keepChunks.map(c => c.path));
	for (const e of entries) {
		if (!keptPaths.has(e.path)) changedPaths.add(e.path);
	}
	const changed = entries.filter(e => changedPaths.has(e.path));

	const newChunks: ChunkMeta[] = [...keepChunks];
	for (const e of changed) {
		try {
			const uri = vscode.Uri.file(
				path.isAbsolute(e.path)
					? e.path
					: path.join(folder, e.path)
			);
			const bytes = await vscode.workspace.fs.readFile(uri);
			const text = Buffer.from(bytes).toString('utf8');
			// Blank-line blocks only. LSP symbols cost one language-server round trip per file on
			// the first model call; the `symbols` tool still asks the editor when it is needed.
			const parts = chunkFile(e.path, text);
			for (const part of parts) {
				newChunks.push(chunkToMeta(part, -1, 0));
			}
		} catch {
			/* skip */
		}
	}

	chunkMetas = newChunks;
	rebuildLexicalPostings();

	const payload: IndexFile = {
		workspace: folder,
		updatedAt: new Date().toISOString(),
		version: 3,
		entries,
		chunks: chunkMetas,
		vectorDim,
		vectorCount: vectorDim > 0 ? Math.floor(vectorBuffer.length / vectorDim) : 0,
	};
	await fs.writeFile(path.join(indexRoot, INDEX_FILE), JSON.stringify(payload), 'utf8');
	await fs.rm(path.join(indexRoot, LEGACY_INDEX_FILE), { force: true });
	indexReady = true;
	return { indexed: entries.length };
}

/** Saved chunks without their embeddings (vectors missing or never built). */
function chunksWithoutVectors(chunks: ChunkMeta[] | undefined): ChunkMeta[] {
	return (chunks ?? []).map(c => ({ ...c, vecOffset: -1, dim: 0 }));
}

function chunkToMeta(c: CodeChunk, vecOffset: number, dim: number): ChunkMeta {
	return {
		path: c.path,
		startLine: c.startLine,
		endLine: c.endLine,
		symbol: c.symbol,
		header: c.header,
		text: c.text,
		vecOffset,
		dim,
	};
}

function rebuildLexicalPostings(): void {
	lexicalPostings = new Map();
	chunkMetas.forEach((c, i) => {
		const terms = queryTerms(c.text, 40);
		for (const t of terms) {
			const list = lexicalPostings.get(t) ?? [];
			list.push(i);
			lexicalPostings.set(t, list);
		}
	});
}

export function contextBadge(
	keyPaths: string[],
	retrieved: string[],
	openRel?: string
): { indexed: number; inContext: number } {
	const set = new Set(
		[...keyPaths, ...retrieved, openRel]
			.filter(Boolean)
			.map(p => p!.replace(/\\/g, '/').toLowerCase())
	);
	return { indexed: memoryPaths.length, inContext: set.size };
}

export function getIndexedCount(): number {
	return memoryPaths.length;
}

export function hasSemanticEmbeddings(): boolean {
	return vectorDim > 0 && vectorBuffer.length >= vectorDim;
}

export function getChunkCount(): number {
	return chunkMetas.length;
}

export async function retrieveSnippets(
	query: string,
	k = 6,
	opts?: {
		rerank?: boolean;
		candidateK?: number;
		rerankFn?: (prompt: string) => Promise<string>;
	}
): Promise<RetrieveHit[]> {
	if (!indexReady && !chunkMetas.length) {
		await ensureWorkspaceIndex().catch(() => undefined);
		await loadIndexFromDisk().catch(() => undefined);
	}

	const candidateK = opts?.candidateK ?? Math.max(k * 4, 30);
	const lexical = lexicalRetrieveFromPostings(query, candidateK);
	const semantic = await semanticRetrieve(query, Math.max(2, Math.floor(candidateK / 2)));
	const merged = new Map<string, RetrieveHit>();
	for (const h of [...semantic, ...lexical]) {
		const key = `${h.path}:${h.startLine}`;
		const prev = merged.get(key);
		if (!prev || (h.score ?? 0) > (prev.score ?? 0)) {
			merged.set(key, {
				...h,
				source:
					prev && prev.source !== h.source
						? 'hybrid'
						: h.source,
			});
		}
	}
	let ranked = Array.from(merged.values()).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

	let configRerank = true;
	try {
		configRerank =
			readAiPref<boolean>('retrieveRerank', true) !== false;
	} catch {
		configRerank = true;
	}
	const wantRerank =
		opts?.rerank !== false &&
		ranked.length > k &&
		(opts?.rerank === true || configRerank);

	if (wantRerank && opts?.rerankFn) {
		try {
			const candidates = ranked.slice(0, candidateK);
			const prompt = buildRerankPrompt(
				query,
				candidates.map(c => ({
					path: c.path,
					startLine: c.startLine,
					endLine: c.endLine,
					symbol: c.symbol,
					text: c.text,
				})),
				k
			);
			const raw = await Promise.race([
				opts.rerankFn(prompt),
				new Promise<string>((_, rej) =>
					setTimeout(() => rej(new Error('rerank timeout')), 4000)
				),
			]);
			const keep = parseKeepIndices(raw, candidates.length);
			if (keep.length) {
				ranked = keep.map(i => candidates[i]).filter(Boolean);
			}
		} catch {
			/* keep score order */
		}
	}

	return ranked.slice(0, k);
}

/**
 * A chunk's text is `header\nbody`, and `scoreFileText` reports its window with line 1 = header.
 * Map that window back to file lines so the snippet shows the lines that matched, not the chunk head.
 */
function lexicalHitFromWindow(meta: ChunkMeta, h: { startLine: number; text: string; score: number }): RetrieveHit {
	const windowLines = h.text.split('\n');
	const includesHeader = h.startLine <= 1;
	const body = includesHeader ? windowLines.slice(1) : windowLines;
	if (!body.length) {
		return {
			path: meta.path,
			startLine: meta.startLine,
			endLine: meta.endLine,
			text: meta.text.slice(0, 800),
			score: h.score,
			source: 'lexical',
			symbol: meta.symbol,
		};
	}
	const startLine = includesHeader ? meta.startLine : Math.max(meta.startLine, meta.startLine + h.startLine - 2);
	return {
		path: meta.path,
		startLine,
		endLine: Math.min(meta.endLine, startLine + body.length - 1),
		text: body.join('\n').slice(0, 800),
		score: h.score,
		source: 'lexical',
		symbol: meta.symbol,
	};
}

function lexicalRetrieveFromPostings(query: string, k: number): RetrieveHit[] {
	const terms = queryTerms(query);
	if (!terms.length || !chunkMetas.length) return [];

	const candidateIdx = new Set<number>();
	for (const t of terms) {
		for (const i of lexicalPostings.get(t) ?? []) {
			candidateIdx.add(i);
		}
	}
	// Relax: if nothing, score all chunks lightly via path terms only
	const files = (
		candidateIdx.size
			? [...candidateIdx]
			: chunkMetas.map((_, i) => i)
	).map(i => ({
		path: chunkMetas[i].path,
		text: chunkMetas[i].text,
		meta: chunkMetas[i],
	}));

	const need = minTermsRequired(terms.length);
	const hits: RetrieveHit[] = [];
	for (const f of files) {
		const scored = scoreFileText(
			{ path: f.path, text: f.text },
			terms,
			{ phrase: query, minTerms: need, maxHits: 1 }
		);
		for (const h of scored) {
			hits.push(lexicalHitFromWindow(f.meta, h));
		}
	}
	if (!hits.length && need > 1) {
		for (const f of files.slice(0, 200)) {
			const scored = scoreFileText(
				{ path: f.path, text: f.text },
				terms,
				{ phrase: query, minTerms: 1, maxHits: 1 }
			);
			for (const h of scored) {
				hits.push(lexicalHitFromWindow(f.meta, h));
			}
		}
	}
	return hits.sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, k);
}

async function semanticRetrieve(query: string, k: number): Promise<RetrieveHit[]> {
	if (!hasSemanticEmbeddings() || !chunkMetas.length) return [];
	try {
		const [qVec] = await embedTexts([query]);
		if (!qVec?.length || qVec.length !== vectorDim) return [];
		const scored: Array<{ i: number; score: number }> = [];
		for (let i = 0; i < chunkMetas.length; i++) {
			const c = chunkMetas[i];
			if (c.vecOffset < 0 || c.dim !== vectorDim) continue;
			const score = cosineSlice(qVec, vectorBuffer, c.vecOffset, vectorDim);
			scored.push({ i, score });
		}
		return scored
			.sort((a, b) => b.score - a.score)
			.slice(0, k)
			.map(s => {
				const c = chunkMetas[s.i];
				return {
					path: c.path,
					startLine: c.startLine,
					endLine: c.endLine,
					text: c.text.slice(0, 800),
					score: s.score,
					source: 'semantic' as const,
					symbol: c.symbol,
				};
			});
	} catch {
		return [];
	}
}

function cosineSlice(q: number[], buf: Float32Array, offset: number, dim: number): number {
	let dot = 0;
	let na = 0;
	let nb = 0;
	for (let i = 0; i < dim; i++) {
		const a = q[i];
		const b = buf[offset + i];
		dot += a * b;
		na += a * a;
		nb += b * b;
	}
	const d = Math.sqrt(na) * Math.sqrt(nb);
	return d ? dot / d : 0;
}

async function loadIndexFromDisk(): Promise<void> {
	const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
	if (!folder) return;
	try {
		const raw = await fs.readFile(path.join(codeIndexDir(folder), INDEX_FILE), 'utf8');
		const data = JSON.parse(raw) as IndexFile;
		memoryPaths = (data.entries ?? []).map(e => e.path);
		chunkMetas = data.chunks ?? [];
		vectorDim = data.vectorDim ?? 0;
		if (data.version === 3 && data.vectorCount > 0 && vectorDim > 0) {
			const buf = await fs.readFile(path.join(codeIndexDir(folder), 'vectors.f32'));
			vectorBuffer = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
		}
		rebuildLexicalPostings();
		indexReady = true;
	} catch {
		/* empty */
	}
}

/**
 * Build / refresh semantic embeddings for changed chunks (incremental by hash via ensureWorkspaceIndex).
 * Pass forceAll to re-embed every chunk.
 */
export async function indexEmbeddings(maxFiles = 3000, forceAll = false): Promise<number> {
	const folder = vscode.workspace.workspaceFolders?.[0];
	if (!folder) return 0;
	// No separate embeddings endpoint: stay lexical and send no /embeddings request.
	if (!hasEmbeddingsEndpoint()) return 0;
	await ensureWorkspaceIndex();

	const needEmbedIdx = forceAll
		? chunkMetas.map((_, i) => i)
		: chunkMetas.map((c, i) => (c.vecOffset < 0 ? i : -1)).filter(i => i >= 0);

	if (!needEmbedIdx.length && hasSemanticEmbeddings()) {
		return chunkMetas.filter(c => c.vecOffset >= 0).length;
	}

	const byPath = new Set<string>();
	const toEmbed: number[] = [];
	const source = needEmbedIdx.length ? needEmbedIdx : chunkMetas.map((_, i) => i);
	for (const i of source) {
		const p = chunkMetas[i].path;
		if (!byPath.has(p) && byPath.size >= maxFiles) continue;
		byPath.add(p);
		toEmbed.push(i);
	}

	const embedSet = new Set(toEmbed);
	const texts = toEmbed.map(i => chunkMetas[i].text.slice(0, 2000));
	const allVectors: number[][] = [];
	for (let b = 0; b < texts.length; b += EMBED_BATCH) {
		const batch = texts.slice(b, b + EMBED_BATCH);
		try {
			const vectors = await embedTexts(batch);
			allVectors.push(...vectors);
		} catch {
			return 0;
		}
	}

	const dim = allVectors.find(v => v.length)?.length ?? 0;
	if (!dim) return 0;

	const newBuf: number[] = [];
	let embedIdx = 0;
	const updated: ChunkMeta[] = chunkMetas.map((c, i) => {
		if (embedSet.has(i)) {
			const vec = allVectors[embedIdx++] ?? [];
			if (!vec.length) {
				return { ...c, vecOffset: -1, dim: 0 };
			}
			const offset = newBuf.length;
			newBuf.push(...vec);
			return { ...c, vecOffset: offset, dim };
		}
		if (c.vecOffset >= 0 && c.dim > 0 && c.dim === vectorDim && vectorBuffer.length) {
			const offset = newBuf.length;
			for (let j = 0; j < c.dim; j++) {
				newBuf.push(vectorBuffer[c.vecOffset + j]);
			}
			return { ...c, vecOffset: offset, dim: c.dim };
		}
		return { ...c, vecOffset: -1, dim: 0 };
	});

	vectorDim = dim;
	vectorBuffer = new Float32Array(newBuf);
	chunkMetas = updated;
	rebuildLexicalPostings();

	indexRoot = await ensureDir(codeIndexDir(folder.uri.fsPath));
	let entries: IndexEntry[] = [];
	try {
		const prev = JSON.parse(
			await fs.readFile(path.join(indexRoot, INDEX_FILE), 'utf8')
		) as IndexFile;
		entries = prev.entries ?? [];
	} catch {
		/* ok */
	}

	const payload: IndexFile = {
		workspace: folder.uri.fsPath,
		updatedAt: new Date().toISOString(),
		version: 3,
		entries,
		chunks: chunkMetas,
		vectorDim: dim,
		vectorCount: Math.floor(vectorBuffer.length / dim),
	};
	await fs.writeFile(path.join(indexRoot, INDEX_FILE), JSON.stringify(payload), 'utf8');
	const ab = Buffer.from(vectorBuffer.buffer, vectorBuffer.byteOffset, vectorBuffer.byteLength);
	await fs.writeFile(path.join(indexRoot, 'vectors.f32'), ab);

	return chunkMetas.filter(c => c.vecOffset >= 0).length;
}

export function formatRetrievedBlock(hits: RetrieveHit[]): string {
	if (!hits.length) return '';
	return [
		'### RETRIEVED',
		...hits.map(h => {
			const end = h.endLine ?? h.startLine;
			const limit = Math.max(1, end - h.startLine + 1);
			const sym = h.symbol ? ` ${h.symbol}` : '';
			return `#### ${h.path}:${h.startLine}-${end}${sym} (${h.source ?? 'lexical'}${
				h.score !== undefined ? ` score=${h.score.toFixed(3)}` : ''
			})\n\`\`\`\n${h.text.slice(0, 600)}\n\`\`\`\n→ read { path: "${h.path}", startLine: ${h.startLine}, limit: ${limit} }`;
		}),
	].join('\n\n');
}

/** Test helpers */
export function resetWorkspaceIndexForTests(): void {
	memoryPaths = [];
	chunkMetas = [];
	vectorBuffer = new Float32Array(0);
	vectorDim = 0;
	lexicalPostings = new Map();
	indexReady = false;
	indexRoot = undefined;
}

export function seedChunksForTests(chunks: CodeChunk[]): void {
	chunkMetas = chunks.map(c => chunkToMeta(c, -1, 0));
	memoryPaths = [...new Set(chunks.map(c => c.path))];
	rebuildLexicalPostings();
	indexReady = true;
}
