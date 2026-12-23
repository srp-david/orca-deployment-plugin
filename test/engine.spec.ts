// 엔진 단위 시험: node --test test/
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { deployNotes, mergedPrs, mergedPrsArgs, parseMergedPrs } from '../src/engine/git.ts'
import { parseSpec } from '../src/engine/plan.ts'
import { confirmCode } from '../src/engine/runs.ts'
import { findMapping, globMatch, manualReason, remotePathOf, validateTarget, type Target } from '../src/engine/target.ts'
import { toMsys, toNative } from '../src/engine/util.ts'

const example = JSON.parse(readFileSync(new URL('../examples/java-war.json', import.meta.url), 'utf8')) as Target

test('예시 설정은 검사를 통과한다', () => {
  assert.deepEqual(validateTarget(example), [])
})

test('글롭: ** 는 폴더를 넘고 * 는 넘지 않는다', () => {
  assert.ok(globMatch('src/main/webapp/META-INF/**', 'src/main/webapp/META-INF/a/b.xml'))
  assert.ok(globMatch('a/*.js', 'a/x.js'))
  assert.ok(!globMatch('a/*.js', 'a/b/x.js'))
  assert.ok(globMatch('a/**/x.js', 'a/x.js'))
  assert.ok(globMatch('a/**/x.js', 'a/b/c/x.js'))
  assert.ok(!globMatch('a.b', 'aXb'))
  assert.ok(globMatch('a\\b\\*.js', 'a/b/x.js'), '패턴의 역슬래시는 슬래시로 본다')
  assert.ok(!globMatch('a/?.js', 'a//.js'), '? 는 슬래시와 맞지 않는다')
})

/** 예전 구현(글롭 → 정규식). 새 구현이 같은 답을 내는지 견주는 데만 쓴다. */
function oldGlobToRegExp(glob: string): RegExp {
  let re = ''
  const g = glob.replace(/\\/g, '/')
  for (let i = 0; i < g.length; i++) {
    const c = g[i]
    if (c === '*') {
      if (g[i + 1] === '*') {
        i++
        if (g[i + 1] === '/') {
          i++
          re += '(?:.*/)?'
        } else re += '.*'
      } else re += '[^/]*'
    } else if (c === '?') re += '[^/]'
    else re += c.replace(/[.+^${}()|[\]]/g, '\\$&')
  }
  return new RegExp(`^${re}$`)
}

test('글롭: 새 구현은 예전 정규식 구현과 같은 답을 낸다', () => {
  const patterns = [
    '', '*', '**', '**/', '**/*', '*/**', 'a', 'a/*', 'a/**', 'a/**/', 'a/**/b', '**/b', '**/*.xml', '*.xml', 'a/*/c', 'a/?/c',
    'a/**/c/**/e', 'src/main/webapp/WEB-INF/web.xml', 'src/main/webapp/META-INF/**', 'src/main/resources/**', 'libs/**',
    'a.b', 'a+b', 'a(b)', 'a[b]', 'a{b}', 'a$b', 'a^b', 'a|b', '***', 'a***b', '**a', 'a**', '*a*', '?', '??', 'a/**b', '**/**/x', '*/*'
  ]
  const paths = [
    '', 'a', 'b', 'a/', '/a', 'a/b', 'a/b/c', 'a/x/c', 'a/c', 'a/b/c/d/e', 'a/c/e', 'x.xml', 'a/x.xml', 'a/b/x.xml', 'a.b', 'aXb', 'a+b',
    'a(b)', 'a[b]', 'a{b}', 'a$b', 'a^b', 'a|b', 'src/main/webapp/WEB-INF/web.xml', 'src/main/webapp/META-INF/a/b.xml',
    'src/main/resources/logback.xml', 'libs/x.jar', 'ab', 'aab', 'a/bb', 'x', 'xx', 'x/y', 'x/y/z', 'a//c', 'a/b/'
  ]
  for (const p of patterns)
    for (const s of paths) assert.equal(globMatch(p, s), oldGlobToRegExp(p).test(s), `패턴 ${JSON.stringify(p)} 경로 ${JSON.stringify(s)}`)
})

test('글롭: 별표가 많이 이어진 패턴도 바로 끝난다 — 정규식에서는 걸리는 시간이 폭증했다', () => {
  const started = Date.now()
  assert.equal(globMatch('*a'.repeat(26) + 'b', 'a'.repeat(35) + 'c'), false)
  assert.equal(globMatch('**/'.repeat(40) + 'x', 'a/'.repeat(60) + 'y'), false)
  assert.equal(globMatch('*a'.repeat(100), 'a'.repeat(300)), true)
  assert.ok(Date.now() - started < 500, `${Date.now() - started}ms`)
})

test('손 처리 규칙: 위에서부터 처음 맞는 규칙', () => {
  assert.match(manualReason(example, 'src/main/webapp/WEB-INF/web.xml') ?? '', /별도 파일/)
  assert.match(manualReason(example, 'src/main/webapp/META-INF/context.xml') ?? '', /별도 파일/)
  assert.match(manualReason(example, 'src/main/resources/logback.xml') ?? '', /환경별/)
  assert.match(manualReason(example, 'libs/x.jar') ?? '', /jar/)
  assert.equal(manualReason(example, 'src/main/webapp/ui/ws/a.xml'), null)
})

test('경로 매핑: bash 와 같은 운영 경로', () => {
  assert.equal(remotePathOf(example, 'src/main/webapp/ui/ws/a.xml'), '/webapps/ROOT/ui/ws/a.xml')
  assert.equal(remotePathOf(example, 'build/classes/java/main/com/x/A$1.class'), '/webapps/ROOT/WEB-INF/classes/com/x/A$1.class')
  assert.equal(remotePathOf(example, 'README.md'), null)
  assert.equal(remotePathOf(example, 'src/main/webappx/a.xml'), null)
})

test('경로 매핑: 가장 구체적인 매핑이 이긴다', () => {
  const t: Target = { ...example, mappings: [...example.mappings, { local: 'src/main/webapp/static', remote: '/cdn' }] }
  assert.equal(findMapping(t, 'src/main/webapp/static/a.js')?.remote, '/cdn')
  assert.equal(remotePathOf(t, 'src/main/webapp/static/a.js'), '/webapps/ROOT/cdn/a.js')
  assert.equal(remotePathOf(t, 'src/main/webapp/a.js'), '/webapps/ROOT/a.js')
})

test('설정 검사: 매핑 패턴·- 든 이름·class 매핑 없음을 잡는다', () => {
  assert.ok(validateTarget({ ...example, id: 'g-g' }).some((e) => e.includes('- 는')))
  assert.ok(validateTarget({ ...example, mappings: [{ local: 'src/*', remote: '/' }] }).some((e) => e.includes('패턴')))
  assert.ok(validateTarget({ ...example, mappings: [example.mappings[0]] }).some((e) => e.includes('Java 빌드 결과')))
})

test('경로 형식: bash(/c/..) ↔ Windows(C:/..)', () => {
  assert.equal(toMsys('C:/work/repos/my-app'), '/c/work/repos/my-app')
  assert.equal(toMsys('C:\\work\\x'), '/c/work/x')
  assert.equal(toNative('/c/work/repos/my-app/a.xml'), 'C:/work/repos/my-app/a.xml')
  assert.equal(toNative('relative/x'), 'relative/x')
})

test('확인 코드: bash 의 sha256sum 결과와 같다', () => {
  const tsv = 'M\t/c/r/src/main/webapp/a.xml\t/webapps/ROOT/a.xml\taaa\tbbb\t\nA\t/c/r/b.class\t/webapps/ROOT/WEB-INF/classes/b.class\tccc\t-\t\n'
  const bash = execFileSync('bash', ['-c', `{ printf '%s\\n' myapp; printf '%s' "$1"; } | sha256sum | cut -c1-8`, '_', tsv]).toString().trim()
  assert.equal(confirmCode('myapp', tsv), bash)
  assert.notEqual(confirmCode('test', tsv), bash)
})

test('반영 대상 입력: PR·커밋·구간', () => {
  assert.deepEqual(parseSpec('#123'), { kind: 'pr', pr: 123 })
  assert.deepEqual(parseSpec('123'), { kind: 'pr', pr: 123 })
  assert.deepEqual(parseSpec('a1b2c3d4'), { kind: 'commit', rev: 'a1b2c3d4' })
  assert.deepEqual(parseSpec('a1..b2'), { kind: 'range', base: 'a1', tip: 'b2' })
})

test('PR 본문의 "반영 시 주의" 절', () => {
  const body = '## 요약\n바꿈\n\n## 반영 시 주의\n1. SQL 먼저\n2. 톰캣 재기동\n### 세부\n- x\n## 시험\n- y'
  assert.equal(deployNotes(body), '1. SQL 먼저\n2. 톰캣 재기동\n### 세부\n- x')
  assert.equal(deployNotes('## 요약\n없음'), null)
})

test('병합된 PR 조회 인자: UPDATED_AT 내림차순과 플래그(-F/-f)·커서·여유 한도(최대 100)를 정확히 구성한다', () => {
  const flagOf = (args: string[], value: string) => {
    const i = args.indexOf(value)
    return i > 0 ? args[i - 1] : null
  }
  const a10 = mergedPrsArgs('main', 10)
  assert.equal(a10[0], 'api')
  assert.equal(a10[1], 'graphql')
  // {owner}/{repo} 치환과 숫자 limit 은 -F, 문자열 변수 base·after·query 는 -f
  assert.equal(flagOf(a10, 'owner={owner}'), '-F')
  assert.equal(flagOf(a10, 'repo={repo}'), '-F')
  assert.equal(flagOf(a10, 'base=main'), '-f')
  assert.equal(flagOf(a10, 'limit=50'), '-F')
  assert.ok(!a10.some((x) => x.startsWith('after=')))
  const query = a10.find((x) => x.startsWith('query=')) ?? ''
  assert.equal(flagOf(a10, query), '-f')
  assert.match(query, /states:\[MERGED\]/)
  assert.match(query, /orderBy:\{field:UPDATED_AT,direction:DESC\}/)
  assert.match(query, /updatedAt/)
  assert.match(query, /pageInfo\{hasNextPage endCursor\}/)

  const aNext = mergedPrsArgs('main', 30, 'cursor-1')
  assert.equal(flagOf(aNext, 'limit=100'), '-F', 'GraphQL 한 페이지 최대 100건으로 제한한다')
  assert.equal(flagOf(aNext, 'after=cursor-1'), '-f')
})

function graphqlPage(
  nodes: ({ number: number; title?: string; mergedAt?: string | null; updatedAt?: string | null; mergeCommit?: { oid?: string } | null } | null)[],
  pageInfo: { hasNextPage: boolean; endCursor: string | null } = { hasNextPage: false, endCursor: null }
) {
  return {
    code: 0,
    out: Buffer.from(JSON.stringify({ data: { repository: { pullRequests: { nodes, pageInfo } } } }), 'utf8'),
    err: ''
  }
}

test('병합된 PR 목록: 번호가 오래된 PR 이 나중에 병합돼도 누락되지 않고 최상단에 온다', async () => {
  const calls: { cmd: string; args: string[]; cwd?: string }[] = []
  // #40 은 먼저 열렸지만 06-15 09:30 에 가장 최근 병합됨.
  // #12 는 04-01 에 병합됐지만 06-15 11:00 에 댓글이 달려 UPDATED_AT 기준 맨 위에 섞여 내려온 상황을 가정한다.
  const nodes = [
    { number: 12, title: '예전에 병합됐지만 댓글이 달린 PR', mergedAt: '2026-04-01T01:00:00Z', updatedAt: '2026-06-15T11:00:00Z', mergeCommit: { oid: '0000012' } },
    { number: 40, title: '오래 열린 뒤 최근 병합된 PR', mergedAt: '2026-06-15T09:30:00Z', updatedAt: '2026-06-15T09:30:05Z', mergeCommit: { oid: '0000040' } },
    { number: 55, title: 'PR 55', mergedAt: '2026-06-15T08:00:00Z', updatedAt: '2026-06-15T08:00:05Z', mergeCommit: { oid: '0000055' } },
    { number: 54, title: 'PR 54', mergedAt: '2026-06-14T15:00:00Z', updatedAt: '2026-06-14T15:00:05Z', mergeCommit: { oid: '0000054' } },
    { number: 53, title: 'PR 53', mergedAt: '2026-06-14T12:00:00Z', updatedAt: '2026-06-14T12:00:05Z', mergeCommit: { oid: '0000053' } },
    { number: 52, title: 'PR 52', mergedAt: '2026-06-14T09:00:00Z', updatedAt: '2026-06-14T09:00:05Z', mergeCommit: { oid: '0000052' } },
    { number: 51, title: 'PR 51', mergedAt: '2026-06-14T06:00:00Z', updatedAt: '2026-06-14T06:00:05Z', mergeCommit: { oid: '0000051' } },
    { number: 50, title: 'PR 50', mergedAt: '2026-06-13T18:00:00Z', updatedAt: '2026-06-13T18:00:05Z', mergeCommit: { oid: '0000050' } },
    { number: 49, title: 'PR 49', mergedAt: '2026-06-13T15:00:00Z', updatedAt: '2026-06-13T15:00:05Z', mergeCommit: { oid: '0000049' } },
    { number: 48, title: 'PR 48', mergedAt: '2026-06-13T12:00:00Z', updatedAt: '2026-06-13T12:00:05Z', mergeCommit: { oid: '0000048' } },
    { number: 47, title: 'PR 47', mergedAt: '2026-06-12T10:00:00Z', updatedAt: '2026-06-12T10:00:05Z', mergeCommit: { oid: '0000047' } },
    { number: 46, title: 'PR 46', mergedAt: '2026-06-12T08:00:00Z', updatedAt: '2026-06-12T08:00:05Z', mergeCommit: { oid: '0000046' } }
  ]
  const fakeRun = async (cmd: string, args: string[], opts?: { cwd?: string }) => {
    calls.push({ cmd, args, cwd: opts?.cwd })
    // hasNextPage 가 true 여도 마지막 노드 updatedAt(06-12 08:00:05) < 10번째 mergedAt(06-12 10:00:00) 이므로 1페이지에서 멈춘다
    return graphqlPage(nodes, { hasNextPage: true, endCursor: 'c1' })
  }
  const got = await mergedPrs('/c/work/sample-app', 'main', 10, fakeRun)
  assert.equal(calls.length, 1, 'lastUpdatedAt < nthMergedAt 이면 2페이지를 호출하지 않고 조기 종료한다')
  assert.equal(calls[0].cmd, 'gh')
  assert.equal(calls[0].cwd, 'C:/work/sample-app')
  assert.equal(got.length, 10)
  assert.deepEqual(
    got.map((p) => p.number),
    [40, 55, 54, 53, 52, 51, 50, 49, 48, 47]
  )
  assert.equal(got[0].title, '오래 열린 뒤 최근 병합된 PR')
  assert.equal(got[0].mergeCommit, '0000040')
})

test('병합된 PR 페이지네이션: 최근 갱신된 과거 PR 에 밀려 2페이지에 있는 최신 병합 PR 도 수집한다', async () => {
  const cursors: (string | undefined)[] = []
  // 1페이지: 과거(4월) 병합 PR 50건이 최근 일괄 갱신(06-15 12:00)되어 1페이지를 가득 채운 상황
  const page1 = Array.from({ length: 50 }, (_, i) => ({
    number: 100 + i,
    title: `과거 PR ${100 + i}`,
    mergedAt: `2026-04-01T00:${String(i).padStart(2, '0')}:00Z`,
    updatedAt: '2026-06-15T12:00:00Z',
    mergeCommit: { oid: `old${i}` }
  }))
  // 2페이지: 실제 최근 병합 PR 3건 + 더 오래된 PR (마지막 updatedAt 이 3번째 mergedAt 보다 과거 → 3페이지 안 부름)
  const page2 = [
    { number: 40, title: '최신 1위 PR', mergedAt: '2026-06-15T09:30:00Z', updatedAt: '2026-06-15T09:30:05Z', mergeCommit: { oid: 'c040' } },
    { number: 55, title: '최신 2위 PR', mergedAt: '2026-06-15T08:00:00Z', updatedAt: '2026-06-15T08:00:05Z', mergeCommit: { oid: 'c055' } },
    { number: 54, title: '최신 3위 PR', mergedAt: '2026-06-14T15:00:00Z', updatedAt: '2026-06-14T15:00:05Z', mergeCommit: { oid: 'c054' } },
    { number: 30, title: '예전 PR', mergedAt: '2026-05-01T00:00:00Z', updatedAt: '2026-05-01T00:00:00Z', mergeCommit: { oid: 'c030' } }
  ]
  const fakeRun = async (_cmd: string, args: string[]) => {
    const after = args.find((x) => x.startsWith('after='))?.slice('after='.length)
    cursors.push(after)
    if (!after) return graphqlPage(page1, { hasNextPage: true, endCursor: 'p2' })
    if (after === 'p2') return graphqlPage(page2, { hasNextPage: true, endCursor: 'p3' })
    throw new Error(`예상 밖 3페이지 호출: ${after}`)
  }
  const got = await mergedPrs('C:/repo', 'main', 3, fakeRun)
  assert.deepEqual(cursors, [undefined, 'p2'])
  assert.deepEqual(
    got.map((p) => p.number),
    [40, 55, 54]
  )
})

test('병합된 PR 페이지네이션: lastUpdatedAt === nthMergedAt 동시각이면 2페이지까지 확인해 큰 번호 PR 을 놓치지 않는다', async () => {
  let calls = 0
  const same = '2026-06-15T02:00:00Z'
  const page1 = [
    { number: 30, title: '가장 최신', mergedAt: '2026-06-15T03:00:00Z', updatedAt: '2026-06-15T03:00:00Z', mergeCommit: { oid: '30' } },
    { number: 20, title: '동시각 작은 번호', mergedAt: same, updatedAt: same, mergeCommit: { oid: '20' } }
  ]
  const page2 = [
    { number: 25, title: '동시각 큰 번호', mergedAt: same, updatedAt: same, mergeCommit: { oid: '25' } },
    { number: 10, title: '이전 PR', mergedAt: '2026-06-14T00:00:00Z', updatedAt: '2026-06-14T00:00:00Z', mergeCommit: { oid: '10' } }
  ]
  const fakeRun = async (_cmd: string, args: string[]) => {
    calls++
    const after = args.find((x) => x.startsWith('after='))
    return !after
      ? graphqlPage(page1, { hasNextPage: true, endCursor: 'p2' })
      : graphqlPage(page2, { hasNextPage: false, endCursor: null })
  }
  const got = await mergedPrs('C:/repo', 'main', 2, fakeRun)
  assert.equal(calls, 2)
  assert.deepEqual(
    got.map((p) => p.number),
    [30, 25]
  )
})

test('병합된 PR 페이지네이션: limit 이 100 을 넘어도(105건) 여러 페이지에 걸쳐 정상 반환한다', async () => {
  let calls = 0
  const makeNode = (idx: number) => {
    const t = new Date(Date.UTC(2026, 5, 15, 0, 0, 0) - idx * 60_000).toISOString()
    return { number: 1000 - idx, title: `PR ${1000 - idx}`, mergedAt: t, updatedAt: t, mergeCommit: { oid: `o${idx}` } }
  }
  const page1 = Array.from({ length: 100 }, (_, i) => makeNode(i))
  const page2 = Array.from({ length: 20 }, (_, i) => makeNode(100 + i))
  const fakeRun = async (_cmd: string, args: string[]) => {
    calls++
    const after = args.find((x) => x.startsWith('after='))
    return !after
      ? graphqlPage(page1, { hasNextPage: true, endCursor: 'p2' })
      : graphqlPage(page2, { hasNextPage: false, endCursor: null })
  }
  const got = await mergedPrs('C:/repo', 'main', 105, fakeRun)
  assert.equal(calls, 2)
  assert.equal(got.length, 105)
  assert.equal(got[0].number, 1000)
  assert.equal(got[104].number, 896)
})

test('병합된 PR 파싱: 시간대 표기가 달라도 정확한 시각 순으로 정렬하고, 같은 시각이면 번호가 큰 쪽을 먼저 둔다', () => {
  const raw = JSON.stringify({
    data: {
      repository: {
        pullRequests: {
          nodes: [
            null,
            { number: 10, title: '시각 없음', mergedAt: null, mergeCommit: null },
            { number: 20, title: 'KST 11:30 (UTC 02:30)', mergedAt: '2026-06-15T11:30:00+09:00', mergeCommit: { oid: 'a' } },
            { number: 21, title: 'UTC 02:30 동시각 큰 번호', mergedAt: '2026-06-15T02:30:00Z', mergeCommit: { oid: 'b' } },
            { number: 15, title: 'UTC 02:45 가장 최신', mergedAt: '2026-06-15T02:45:00Z', mergeCommit: { oid: 'c' } }
          ]
        }
      }
    }
  })
  const got = parseMergedPrs(raw, 10)
  assert.deepEqual(
    got.map((p) => p.number),
    [15, 21, 20, 10]
  )
})

test('병합된 PR 목록: GraphQL 오류·부분 오류·null/비객체·깨진 JSON·비양수 limit 방어', async () => {
  let called = 0
  const spy = async () => {
    called++
    return { code: 0, out: Buffer.alloc(0), err: '' }
  }
  for (const badLimit of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0.5]) {
    assert.deepEqual(await mergedPrs('C:/repo', 'main', badLimit, spy), [])
  }
  assert.equal(called, 0)

  await assert.rejects(
    () => mergedPrs('C:/repo', 'main', 10, async () => ({ code: 1, out: Buffer.alloc(0), err: 'auth failed\nmore' })),
    /병합된 PR 목록을 받지 못함: auth failed/
  )
  await assert.rejects(
    () => mergedPrs('C:/repo', 'main', 10, async () => ({ code: 1, out: Buffer.from('null'), err: '' })),
    /병합된 PR 목록을 받지 못함/
  )
  assert.throws(
    () => parseMergedPrs(JSON.stringify({ data: { repository: null }, errors: [{ message: 'Could not resolve to a Repository' }] }), 10),
    /Could not resolve to a Repository/
  )
  assert.throws(
    () =>
      parseMergedPrs(
        JSON.stringify({
          data: { repository: { pullRequests: { nodes: [{ number: 1, title: 'ok', mergedAt: '2026-06-15T00:00:00Z' }] } } },
          errors: [{ message: 'partial failure' }]
        }),
        10
      ),
    /partial failure/,
    'nodes 가 일부 있어도 errors 가 비어 있지 않으면 부분 목록을 반환하지 않고 실패한다'
  )
  assert.throws(() => parseMergedPrs('null', 10), /응답 형식이 올바르지 않음/)
  assert.throws(() => parseMergedPrs('[]', 10), /응답 형식이 올바르지 않음/)
  assert.throws(() => parseMergedPrs('{broken', 10), /응답을 읽지 못함/)
})
