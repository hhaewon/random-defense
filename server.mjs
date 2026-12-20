import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const app = express();
const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 8787);
// Accept either the site origin or an origin ending in /api/v4.
// The endpoint paths below already include /api/v4, so avoid duplicating it.
const API_BASE = (process.env.SOLVEDAC_API_BASE || 'https://solved.ac')
  .replace(/\/+$/, '')
  .replace(/\/api\/v4$/i, '');
const CLIENT_ID = process.env.SOLVEDAC_CLIENT_ID;
const CLIENT_SECRET = process.env.SOLVEDAC_CLIENT_SECRET;

// Persistent application state is stored in a local SQLite database.
const dataDir = path.join(here, 'data');
mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(path.join(dataDir, 'gold-defense.sqlite'));
db.exec(`
  CREATE TABLE IF NOT EXISTS app_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    payload TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )
`);
// Only problems whose BOJ page conclusively returned 404 or 410 belong here.
// Transient failures must never poison the random-draw pool.
db.exec(`
  CREATE TABLE IF NOT EXISTS invalid_boj_problems (
    problem_id INTEGER PRIMARY KEY CHECK (problem_id > 0),
    http_status INTEGER NOT NULL CHECK (http_status IN (404, 410)),
    detected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )
`);
const readState = db.prepare('SELECT payload, updated_at FROM app_state WHERE id = 1');
const writeState = db.prepare(`
  INSERT INTO app_state (id, payload, updated_at) VALUES (1, ?, CURRENT_TIMESTAMP)
  ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = CURRENT_TIMESTAMP
`);
const readInvalidProblemIds = db.prepare('SELECT problem_id, http_status FROM invalid_boj_problems');
const saveInvalidProblem = db.prepare(`
  INSERT INTO invalid_boj_problems (problem_id, http_status) VALUES (?, ?)
  ON CONFLICT(problem_id) DO UPDATE SET http_status = excluded.http_status, detected_at = CURRENT_TIMESTAMP
`);
const invalidBojProblems = new Map(
  readInvalidProblemIds.all().map(row => [Number(row.problem_id), Number(row.http_status)])
);

function excludeInvalidBojProblem(problemId, httpStatus) {
  if (httpStatus !== 404 && httpStatus !== 410) return;
  saveInvalidProblem.run(problemId, httpStatus);
  invalidBojProblems.set(problemId, httpStatus);
}

app.use(express.json({ limit: '2mb' }));

app.get('/api/state', (_req, res) => {
  try {
    const row = readState.get();
    res.json(row ? { state: JSON.parse(row.payload), updatedAt: row.updated_at } : { state: null });
  } catch (error) {
    res.status(500).json({ error: `DB에서 진행 상황을 읽지 못했습니다: ${error.message}` });
  }
});

app.put('/api/state', (req, res) => {
  const snapshot = req.body?.state;
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return res.status(400).json({ error: '저장할 상태 데이터가 올바르지 않습니다.' });
  }
  try {
    writeState.run(JSON.stringify(snapshot));
    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: `DB에 진행 상황을 저장하지 못했습니다: ${error.message}` });
  }
});

function normalizeProblem(raw) {
  const problemId = Number(raw?.problemId ?? raw?.id);
  if (!Number.isInteger(problemId) || problemId <= 0) return null;

  const tags = Array.isArray(raw.tags)
    ? raw.tags.map(tag => String(typeof tag === 'string' ? tag : tag?.key || '').toLowerCase()).filter(Boolean)
    : [];
  const titles = Array.isArray(raw.titles) ? raw.titles : [];
  const titleEntry = titles.find(item => item.language === 'ko')
    || titles.find(item => item.isOriginal)
    || titles[0];
  const title = titleEntry?.title || `문제 ${problemId}`;

  return {
    problemId,
    title,
    level: Number(raw.level || 0),
    tags,
    userStatus: raw.userStatus ?? null,
    acceptedUserCount: raw.acceptedUserCount == null && raw.solvedUserCount == null
      ? null : Number(raw.acceptedUserCount ?? raw.solvedUserCount),
    url: `https://www.acmicpc.net/problem/${problemId}`
  };
}

async function solvedAcGet(pathname, params = {}) {
  if (!CLIENT_ID || !CLIENT_SECRET) {
    const error = new Error('서버 .env에 SOLVEDAC_CLIENT_ID와 SOLVEDAC_CLIENT_SECRET을 설정하세요.');
    error.status = 503;
    throw error;
  }

  const url = new URL(`${API_BASE}${pathname}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      url.searchParams.set(key, String(value));
    }
  }

  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'x-client-id': CLIENT_ID,
      'x-client-secret': CLIENT_SECRET
    }
  });

  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { message: text.slice(0, 500) };
  }

  if (!response.ok) {
    const apiError = body?.error;
    const message = apiError?.message || body?.message || `HTTP ${response.status}`;
    const code = apiError?.code ? ` [${apiError.code}]` : '';
    const error = new Error(`solved.ac API 요청 실패 (${response.status})${code}: ${message} (요청 주소: ${url.origin}${url.pathname})`);
    error.status = response.status;
    error.retryAfter = response.headers.get('Retry-After');
    throw error;
  }

  return body;
}

function escapeHandle(handle) {
  return handle.replace(/\\/g, '\\\\').replace(/([()|&!~])/g, '\\$1');
}

async function searchProblems(handle, tag, minLevel, maxLevel, minAcceptedCount, page, seed, customQuery = '') {
  const tierCode = level => `${['b','s','g','p','d','r'][Math.floor((level - 1) / 5)]}${5 - ((level - 1) % 5)}`;
  // 먼저 검색 서버에서 해결자 수 조건을 적용합니다. 응답에 인원 필드가
  // 없는 경우 0으로 간주해 정상적인 검색 결과를 버리지 않습니다.
  const q = `*${tierCode(minLevel)}..${tierCode(maxLevel)} -@${escapeHandle(handle)} #${tag}${minAcceptedCount ? ' s#100..' : ''}${customQuery ? ` (${customQuery})` : ''}`;
  const body = await solvedAcGet('/api/v4/problems', { q, page, sort: 'random', seed });
  if (!Array.isArray(body.problems)) {
    throw new Error('solved.ac API 응답에 problems 배열이 없습니다.');
  }
  const problems = body.problems.map(normalizeProblem)
    .filter(p => p && p.level >= minLevel && p.level <= maxLevel &&
      (!minAcceptedCount || p.acceptedUserCount === null ||
        (Number.isFinite(p.acceptedUserCount) && p.acceptedUserCount >= minAcceptedCount)))
    .map(p => ({...p, tags: [...new Set([...p.tags, tag])]}));
  return { problems, hasMore: body.problems.length > 0 };
}


// BOJ 페이지 유효성 검사: 명확한 404/410만 무효로 판정합니다.
// 타임아웃·차단·일시적 서버 오류는 '확인 불가'로 처리해 추첨을 막지 않습니다.
const bojValidationCache = new Map();
async function validateBojProblem(problemId) {
  const storedStatus = invalidBojProblems.get(problemId);
  if (storedStatus) return { valid: false, httpStatus: storedStatus };

  const cached = bojValidationCache.get(problemId);
  if (cached && cached.expiresAt > Date.now()) return cached.result;

  try {
    const response = await fetch(`https://www.acmicpc.net/problem/${problemId}`, {
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'User-Agent': 'Mozilla/5.0 (compatible; RandomDefense/1.0)'
      },
      signal: AbortSignal.timeout(7000),
      redirect: 'follow'
    });

    if (response.status === 404 || response.status === 410) {
      const result = { valid: false, httpStatus: response.status };
      excludeInvalidBojProblem(problemId, response.status);
      bojValidationCache.set(problemId, { result, expiresAt: Date.now() + 60 * 60 * 1000 });
      return result;
    }
    if (!response.ok) {
      const result = { valid: null, httpStatus: response.status };
      bojValidationCache.set(problemId, { result, expiresAt: Date.now() + 30 * 1000 });
      return result;
    }

    const html = await response.text();
    const hasProblemTitle = /id=["']problem_title["']/.test(html);
    const isExpectedPage = new URL(response.url).pathname === `/problem/${problemId}`;
    // 페이지 구조가 예상과 다르면 삭제 판정하지 않고 확인 불가로 둡니다.
    if (!hasProblemTitle || !isExpectedPage) {
      const result = { valid: null };
      bojValidationCache.set(problemId, { result, expiresAt: Date.now() + 30 * 1000 });
      return result;
    }

    const result = { valid: true };
    bojValidationCache.set(problemId, { result, expiresAt: Date.now() + 30 * 60 * 1000 });
    return result;
  } catch (error) {
    // BOJ 접속 지연/네트워크 오류는 추첨 실패 사유가 아닙니다.
    const result = { valid: null };
    bojValidationCache.set(problemId, { result, expiresAt: Date.now() + 30 * 1000 });
    return result;
  }
}

app.get('/api/problem/validate', async (req, res) => {
  const problemId = Number(req.query.id);
  if (!Number.isSafeInteger(problemId) || problemId <= 0) {
    return res.status(400).json({ error: '올바른 문제 번호가 아닙니다.' });
  }
  try {
    const result = await validateBojProblem(problemId);
    res.json({ problemId, valid: result.valid, verified: result.valid !== null, httpStatus: result.httpStatus });
  } catch (error) {
    res.status(error.status || 503).json({ error: `BOJ 문제 유효성을 확인하지 못했습니다: ${error.message}` });
  }
});

app.get('/api/status', (_req, res) => {
  res.json({
    configured: Boolean(CLIENT_ID && CLIENT_SECRET),
    handle: process.env.SOLVEDAC_HANDLE || 'godsuncircle',
    apiVersion: 'v4'
  });
});

app.get('/api/health', (_req, res) => res.json({ ok: true }));

app.get('/api/problems', async (req, res) => {
  const handle = String(req.query.handle || process.env.SOLVEDAC_HANDLE || 'godsuncircle').trim();
  if (!/^[\w.-]{1,64}$/.test(handle)) {
    return res.status(400).json({ error: '올바른 solved.ac 핸들이 아닙니다.' });
  }
  const minLevel = Number(req.query.minLevel ?? 11);
  const maxLevel = Number(req.query.maxLevel ?? 15);
  if (!Number.isInteger(minLevel) || !Number.isInteger(maxLevel) || minLevel < 1 || maxLevel > 30 || minLevel > maxLevel) {
    return res.status(400).json({ error: '난이도 범위는 Bronze V(1)부터 Ruby I(30) 사이여야 합니다.' });
  }
  const minAcceptedCount = Number(req.query.minAcceptedCount || 0);
  if (![0, 100].includes(minAcceptedCount)) return res.status(400).json({ error: '푼 사람 수 조건이 올바르지 않습니다.' });
  const rawTags = String(req.query.tags || 'dp,greedy').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean);
  const tags = [...new Set(rawTags)].slice(0, 6);
  if (!tags.length || tags.some(tag=>!/^[a-z0-9_-]{1,40}$/.test(tag))) {
    return res.status(400).json({ error: '태그는 solved.ac 태그 키 형식으로 1~6개 선택해야 합니다.' });
  }
  const page = Number(req.query.page || 1);
  const seed = String(req.query.seed || randomUUID());
  if (req.query.query !== undefined && typeof req.query.query !== 'string') {
    return res.status(400).json({ error: '검색어가 올바르지 않습니다.' });
  }
  const customQuery = (req.query.query || '').trim();
  if (customQuery.length > 500 || /[\x00-\x1f\x7f]/.test(customQuery)) {
    return res.status(400).json({ error: '검색어는 500자 이내의 한 줄로 입력하세요.' });
  }
  if (!Number.isSafeInteger(page) || page < 1 || !/^[a-zA-Z0-9_-]{1,80}$/.test(seed)) {
    return res.status(400).json({ error: '검색 페이지 또는 seed가 올바르지 않습니다.' });
  }
  try {
    const lists = await Promise.all(tags.map(tag=>searchProblems(handle, tag, minLevel, maxLevel, minAcceptedCount, page, seed, customQuery)));
    const byId = new Map();
    for (const problem of lists.flatMap(list=>list.problems)) {
      if (invalidBojProblems.has(problem.problemId)) continue;
      const previous = byId.get(problem.problemId);
      byId.set(problem.problemId, previous ? { ...previous, tags: [...new Set([...previous.tags, ...problem.tags])] } : problem);
    }
    res.json({ handle, count: byId.size, problems: [...byId.values()], tags, minAcceptedCount, page, seed, remainingTags: tags.filter((_,i)=>lists[i].hasMore), source: 'solved.ac API v4' });
  } catch (error) {
    const status = error.status && error.status >= 400 && error.status < 600 ? error.status : 502;
    res.status(status).json({ error: error.message, retryAfter: error.retryAfter || undefined });
  }
});

if (process.env.NODE_ENV === 'production') {
  app.use(express.static(path.join(here, 'dist')));
} else {
  app.use(express.static(here));
}
app.get('*', (_req, res) => {
  res.sendFile(path.join(here, process.env.NODE_ENV === 'production' ? 'dist/index.html' : 'index.html'));
});

app.listen(port, () => console.log(`Random Defense running at http://localhost:${port}`));
