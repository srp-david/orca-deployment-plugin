// 패널 ↔ 워커 약속. src/panel.tsx 와 src/worker.ts 가 같이 읽는다.
import type { Job, JobStep } from './engine/jobs.ts'
import type { CheckItem, PrInfo } from './engine/plan.ts'
import type { PrunePlan } from './engine/prune.ts'
import type { Target } from './engine/target.ts'
import type { RunView } from './engine/view.ts'
import type { ConnVerdict } from './conn-verdict.ts'

export type { CheckItem, ConnVerdict, Job, JobStep, PrInfo, PrunePlan, RunView, Target }

export type TargetSummary = {
  id: string
  label: string
  host: string
  port: number
  root: string
  repo: string
  test: boolean
}

export type Workspace = {
  /** 작업공간 저장소로 고른 대상. 못 고르면 null. */
  target: string | null
  /** 이 저장소를 쓰는 (시험용 아닌) 대상들. */
  candidates: string[]
  /** 작업공간 경로를 알아냈는가. false 면 "작업공간 저장소를 알 수 없음". */
  known: boolean
  name: string | null
  path: string | null
}

export type PreflightView = {
  ok: boolean
  items: CheckItem[]
  subject: string | null
  tip: string | null
  pr: PrInfo | null
}

export type RunSummary = {
  id: string
  status: RunView['status']
  statusLabel: string
  verifyFailed: boolean
  total: number
  uploaded: number
  createdAt: number
  subject: string
  /** run 기록 화면에서 숨김(파일·안전 검사에는 그대로 있음). */
  hidden: boolean
  /** 백업 정리로 백업 파일을 지움. */
  backupPruned: boolean
}

/** 최근 병합된 PR 과, 이 대상에서 그 PR 로 만든 run 중 가장 앞선 상태. */
export type RecentPr = {
  number: number
  title: string
  mergedAt: string
  /** 'deployed' 업로드됨(대조 포함), 'partial' 부분 업로드, 'planned' 목록·백업까지, null 이 패널로 만든 run 없음. */
  deploy: 'deployed' | 'partial' | 'planned' | null
}

export type TargetDetail = {
  target: Target
  /** 자격 증명 관리자에 있는 사용자 이름. 없으면 null. */
  credUser: string | null
  /** 옮기는 동안의 netrc 가 있는가(내용은 읽지 않음). */
  netrc: boolean
}

declare module 'orca' {
  interface PluginRequests {
    'targets.list': { output: TargetSummary[] }
    'target.get': { input: { id: string }; output: TargetDetail }
    /**
     * 검사를 통과하면 저장. 잘못이 있으면 그 목록을 돌려준다.
     * 비워 둔 표시 이름은 대상 이름으로, 새 대상의 비워 둔 run 기록 폴더는 기본 위치로 채워 저장한다. filled 는 그렇게 채운 값.
     */
    'target.save': {
      input: { target: Target; previousId: string | null }
      output: { errors: string[]; filled?: { label: string; runs: string } }
    }
    /**
     * 접속 확인: 저장된 설정과 저장된 접속 정보로 로그인해 운영 루트의 목록을 받아 본다(운영 읽기만, 사람이 누를 때만).
     * 성공은 로그인과 목록 조회까지를 뜻한다. 폴더 내용은 돌려주지 않는다.
     */
    'conn.check': { input: { id: string }; output: ConnVerdict }
    'target.delete': { input: { id: string }; output: null }
    'target.validate': { input: { target: Target }; output: { errors: string[] } }
    /** 팀이 같이 쓰는 설정만 담은 글자. 개인 경로·접속 정보·빌드 명령은 들어가지 않는다. */
    'target.export': { input: { id: string }; output: { text: string } }
    /** 받은 글자를 검사해 새 대상의 초안을 만든다(저장하지 않는다). notes 는 받은 사람이 확인할 것. */
    'target.import': { input: { text: string }; output: { errors: string[]; draft: Target | null; notes: string[] } }
    /**
     * 저장소에서 채우기: 화면의 설정 초안(target)의 메인 체크아웃을 읽어 경로 매핑·Java 빌드 출력·손 처리 규칙을 제안한다.
     * 이 PC 의 폴더만 읽고, 저장하지 않는다. 있는 값은 바꾸지 않고 빠진 것만 넣은 초안과, 무엇을 넣었는지를 돌려준다.
     * tidy: 막 "새 대상"으로 연 빈 초안 — 기본으로 들어 있던 값도 저장소에 맞춘다.
     */
    'target.suggest': { input: { target: Target; tidy: boolean }; output: { errors: string[]; draft: Target | null; notes: string[] } }
    'creds.set': { input: { id: string; user: string; password: string }; output: { user: string } }
    'creds.delete': { input: { id: string }; output: null }
    'workspace.detect': { output: Workspace }
    'check': { input: { target: string; spec: string }; output: PreflightView }
    'job.start': {
      /** plan 에 backup: true 면 이어서 백업까지(반영 목록 만들기). */
      input: { step: JobStep; target: string; spec?: string; run?: string; code?: string; backup?: boolean; purpose?: 'configCheck' }
      output: { jobId: string }
    }
    /** 대상 저장소 main 에 최근 병합된 PR (병합 시각 최신순). */
    'prs.recent': { input: { target: string }; output: RecentPr[] }
    'job.get': { input: { id: string }; output: Job | null }
    'jobs.recent': { output: Job[] }
    'runs.list': { input: { target: string }; output: RunSummary[] }
    /** run 기록 화면에서 숨기기(hidden: true 면 보이는 run 모두, 부분 업로드는 빼고) / 다시 보이기(모두). */
    'runs.hide': { input: { target: string; hidden: boolean }; output: { count: number; kept: number } }
    /** 백업 정리로 지울 수 있는 run 과 크기(읽기만). runs 에는 빼고 남기는 run 도 알려 준다. */
    'backups.prunePlan': { input: { target: string }; output: PrunePlan }
    /** 백업 정리: ids 중 지금도 지울 수 있는 run 의 백업만 지운다(사람이 본 목록보다 더 지우지 않음). */
    'backups.prune': {
      input: { target: string; ids: string[] }
      /** failed: 지우다 실패한 run 과 오류(일부 남음, 다음 정리에서 다시 판단해 지울 수 있으면 마저 지움). */
      output: { count: number; bytes: number; skipped: string[]; failed: { id: string; error: string }[] }
    }
    'run.get': { input: { id: string }; output: { view: RunView; log: string[] } }
    /** 끝난 작업이 남긴 잠금을 푼다. 살아 있는 작업의 잠금이면 거절. */
    'lock.clear': { input: { target: string }; output: { message: string } }
    /** 패널이 지금 사람에게 보이는지. 상태 표시줄을 누를 때 열지·닫을지 정하는 데 쓴다. */
    'panel.visible': { input: { visible: boolean }; output: { ok: true } }
    /** 상태 표시줄을 처음 모양(운영 반영)으로. 도는 작업이 있으면 그대로 둔다. */
    'status.reset': { output: { ok: true } }
  }
  interface PluginPanelEvents {
    /** 워커가 띄운 작업의 진행이 바뀜. */
    'job.changed': Job
  }
}
