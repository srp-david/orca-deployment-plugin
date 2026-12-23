// git·gh 호출. 저장소 경로는 Windows 형식(C:/...)을 받는다.
import { exec, Stop, toNative, type ExecResult } from './util.ts'

export function git(repo: string, args: string[], input?: string): Promise<ExecResult> {
  return exec('git', ['-C', toNative(repo), '-c', 'core.quotePath=false', ...args], { input })
}

export async function gitText(repo: string, args: string[]): Promise<string> {
  const r = await git(repo, args)
  if (r.code !== 0) throw new Stop(`git ${args.join(' ')} 실패: ${r.err.trim()}`)
  return r.out.toString('utf8').trim()
}

export async function gitOk(repo: string, args: string[]): Promise<boolean> {
  return (await git(repo, args)).code === 0
}

/** 커밋 이름 → 전체 해시. 없으면 null. */
export async function revParse(repo: string, rev: string): Promise<string | null> {
  const r = await git(repo, ['rev-parse', '--verify', '-q', `${rev}^{commit}`])
  return r.code === 0 ? r.out.toString('utf8').trim() : null
}

/** `git show <rev>:<path>` 의 바이트. 없으면 null. */
export async function showFile(repo: string, rev: string, path: string): Promise<Buffer | null> {
  const r = await git(repo, ['show', `${rev}:${path}`])
  return r.code === 0 ? r.out : null
}

export type Change = { status: 'A' | 'M' | 'D'; path: string }

/** base..tip 사이에 바뀐 파일. 이름 바꾸기는 지우기+새 파일로 본다(bash 와 같다). */
export async function changedFiles(repo: string, base: string, tip: string): Promise<Change[]> {
  const r = await git(repo, ['diff', '--name-status', '--no-renames', '-z', base, tip])
  if (r.code !== 0) throw new Stop(`git diff 실패: ${r.err.trim()}`)
  const parts = r.out.toString('utf8').split('\0').filter((s) => s !== '')
  const list: Change[] = []
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const s = parts[i][0]
    const status = s === 'A' ? 'A' : s === 'D' ? 'D' : 'M'
    list.push({ status, path: parts[i + 1] })
  }
  return list
}

/** 저장소의 공통 .git 폴더(워크트리여도 같은 값). */
export async function commonDir(dir: string): Promise<string | null> {
  const r = await exec('git', ['-C', toNative(dir), 'rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (r.code !== 0) return null
  return r.out.toString('utf8').trim().replace(/\\/g, '/').replace(/\/$/, '').toLowerCase()
}

export type PullRequest = {
  number: number
  title: string
  url: string
  state: string
  mergeCommit: string | null
  body: string
}

export async function viewPr(repo: string, n: number): Promise<PullRequest> {
  const r = await exec('gh', ['pr', 'view', String(n), '--json', 'number,title,url,state,mergeCommit,body'], {
    cwd: toNative(repo)
  })
  if (r.code !== 0) throw new Stop(`PR #${n} 를 찾지 못함: ${r.err.trim()}`)
  const j = JSON.parse(r.out.toString('utf8'))
  return {
    number: j.number,
    title: j.title ?? '',
    url: j.url ?? '',
    state: j.state ?? '',
    mergeCommit: j.mergeCommit?.oid ?? null,
    body: j.body ?? ''
  }
}

export type MergedPr = { number: number; title: string; mergedAt: string; mergeCommit: string | null }

const MAX_MERGED_PR_PAGES = 10

const MERGED_PRS_QUERY =
  'query($owner:String!,$repo:String!,$base:String!,$limit:Int!,$after:String){repository(owner:$owner,name:$repo){pullRequests(states:[MERGED],baseRefName:$base,orderBy:{field:UPDATED_AT,direction:DESC},first:$limit,after:$after){nodes{number title mergedAt updatedAt mergeCommit{oid}}pageInfo{hasNextPage endCursor}}}}'

function normalizeLimit(limit: number): number {
  if (!Number.isFinite(limit)) return 0
  const n = Math.floor(limit)
  return n > 0 ? n : 0
}

/**
 * 병합 시각 최신순 조회에 쓸 `gh api graphql` 인자.
 * GitHub API 는 mergedAt 정렬을 제공하지 않고 `gh pr list` 기본은 createdAt 순이라, 먼저 열렸다가 나중에
 * 병합된 PR 이 limit 밖으로 잘린다. 병합하면 updatedAt 도 함께 갱신되므로(updatedAt >= mergedAt)
 * UPDATED_AT 내림차순으로 조회하고 필요하면 다음 페이지까지 이어 받은 뒤 mergedAt 내림차순으로 잘라낸다.
 */
export function mergedPrsArgs(base: string, limit = 10, after?: string | null): string[] {
  const count = normalizeLimit(limit)
  const fetchLimit = Math.min(100, Math.max(count * 5, 50))
  const args = [
    'api',
    'graphql',
    '-F',
    'owner={owner}',
    '-F',
    'repo={repo}',
    '-f',
    `base=${base}`,
    '-F',
    `limit=${fetchLimit}`,
    '-f',
    `query=${MERGED_PRS_QUERY}`
  ]
  if (after) args.push('-f', `after=${after}`)
  return args
}

type MergedPrNode = MergedPr & { updatedAt: string | null }
type MergedPrPage = {
  items: MergedPrNode[]
  hasNextPage: boolean
  endCursor: string | null
  lastUpdatedAt: string | null
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function firstGraphqlError(errors: unknown): string | null {
  if (!Array.isArray(errors) || errors.length === 0) return null
  for (const e of errors) {
    if (isRecord(e) && typeof e.message === 'string' && e.message.trim()) return e.message.trim()
  }
  return 'GraphQL 오류'
}

function mergedTimestamp(iso: string): number {
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? -Infinity : ms
}

function compareMergedPr(a: MergedPr, b: MergedPr): number {
  const at = mergedTimestamp(a.mergedAt)
  const bt = mergedTimestamp(b.mergedAt)
  if (at !== bt) return bt > at ? 1 : -1
  return b.number - a.number
}

function parseMergedPrPage(raw: string): MergedPrPage {
  let j: unknown
  try {
    j = JSON.parse(raw)
  } catch {
    throw new Stop('병합된 PR 목록을 받지 못함: 응답을 읽지 못함')
  }
  if (!isRecord(j)) throw new Stop('병합된 PR 목록을 받지 못함: 응답 형식이 올바르지 않음')
  const err = firstGraphqlError(j.errors)
  if (err) throw new Stop(`병합된 PR 목록을 받지 못함: ${err}`)
  const data = isRecord(j.data) ? j.data : null
  const repo = data && isRecord(data.repository) ? data.repository : null
  const prs = repo && isRecord(repo.pullRequests) ? repo.pullRequests : null
  const nodes = prs?.nodes
  if (!Array.isArray(nodes)) throw new Stop('병합된 PR 목록을 받지 못함: 응답 형식이 올바르지 않음')

  const items: MergedPrNode[] = []
  for (const p of nodes) {
    if (!isRecord(p) || typeof p.number !== 'number') continue
    const mc = isRecord(p.mergeCommit) && typeof p.mergeCommit.oid === 'string' ? p.mergeCommit.oid : null
    items.push({
      number: p.number,
      title: typeof p.title === 'string' ? p.title : '',
      mergedAt: typeof p.mergedAt === 'string' ? p.mergedAt : '',
      mergeCommit: mc,
      updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : null
    })
  }
  const pageInfo = isRecord(prs?.pageInfo) ? prs.pageInfo : null
  const hasNextPage = pageInfo?.hasNextPage === true
  const endCursor = typeof pageInfo?.endCursor === 'string' && pageInfo.endCursor !== '' ? pageInfo.endCursor : null
  const lastUpdatedAt = items.length ? items[items.length - 1].updatedAt : null
  return { items, hasNextPage, endCursor, lastUpdatedAt }
}

/** GraphQL 응답을 병합 시각(mergedAt) 최신순(같으면 PR 번호 큰 순)으로 정렬해 상위 limit 개를 돌려준다. */
export function parseMergedPrs(raw: string, limit = 10): MergedPr[] {
  const count = normalizeLimit(limit)
  if (count <= 0) return []
  return parseMergedPrPage(raw)
    .items.map(({ number, title, mergedAt, mergeCommit }) => ({ number, title, mergedAt, mergeCommit }))
    .sort(compareMergedPr)
    .slice(0, count)
}

/** 대상 저장소의 base 브랜치에 최근 병합된 PR (병합 시각 최신순). */
export async function mergedPrs(repo: string, base: string, limit = 10, run: typeof exec = exec): Promise<MergedPr[]> {
  const count = normalizeLimit(limit)
  if (count <= 0) return []
  const byNumber = new Map<number, MergedPr>()
  const seenCursors = new Set<string>()
  let after: string | null = null

  for (let pageNo = 0; pageNo < MAX_MERGED_PR_PAGES; pageNo++) {
    const r = await run('gh', mergedPrsArgs(base, count, after), { cwd: toNative(repo), timeoutMs: 30000 })
    if (r.code !== 0) {
      let why = r.err.trim().split('\n')[0] ?? ''
      if (!why) {
        try {
          const j: unknown = JSON.parse(r.out.toString('utf8'))
          if (isRecord(j)) why = firstGraphqlError(j.errors) ?? ''
        } catch {
          // 출력이 JSON 이 아니면 비워 둔다
        }
      }
      throw new Stop(`병합된 PR 목록을 받지 못함: ${why}`)
    }
    const page = parseMergedPrPage(r.out.toString('utf8'))
    for (const p of page.items) {
      if (!byNumber.has(p.number))
        byNumber.set(p.number, { number: p.number, title: p.title, mergedAt: p.mergedAt, mergeCommit: p.mergeCommit })
    }
    if (!page.hasNextPage || !page.endCursor || seenCursors.has(page.endCursor)) break

    const sorted = [...byNumber.values()].sort(compareMergedPr)
    const nthMergedMs = sorted.length >= count ? mergedTimestamp(sorted[count - 1].mergedAt) : -Infinity
    const lastUpdatedMs = page.lastUpdatedAt ? Date.parse(page.lastUpdatedAt) : Number.NaN
    // 유효 병합 PR 이 아직 count 미만이면 계속 조회한다.
    // count 건 이상 모였고 마지막 노드의 updatedAt < count 번째 mergedAt 이면, 이후 페이지의 모든 PR 은
    // mergedAt <= updatedAt <= lastUpdatedAt < nthMergedAt 이므로 더 조회하지 않고 종료한다.
    if (Number.isFinite(nthMergedMs) && !Number.isNaN(lastUpdatedMs) && lastUpdatedMs < nthMergedMs) break

    seenCursors.add(page.endCursor)
    after = page.endCursor
  }

  return [...byNumber.values()].sort(compareMergedPr).slice(0, count)
}

/** PR 본문에서 "반영 시 주의" 절만 꺼낸다(제목 줄부터 같은 단계 이상의 다음 제목 전까지). */
export function deployNotes(body: string): string | null {
  const lines = body.replace(/\r/g, '').split('\n')
  const start = lines.findIndex((l) => /^#{1,6}\s.*반영\s*시\s*주의/.test(l))
  if (start < 0) return null
  const level = /^(#+)/.exec(lines[start])![1].length
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^(#+)\s/.exec(lines[i])
    if (m && m[1].length <= level) {
      end = i
      break
    }
  }
  const text = lines.slice(start + 1, end).join('\n').trim()
  return text || null
}
