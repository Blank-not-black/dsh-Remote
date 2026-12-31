/**
 * 待处理事项：工具审批与用户提问（mux 通道事件）。
 */
export class PendingApproval {
  requestId: number
  generation: number
  rpcId: string
  sessionId: string
  approvalId: string
  toolName: string
  summary: string

  constructor(requestId: number, generation: number, rpcId: string, sessionId: string,
     approvalId: string, toolName: string, summary: string) {
    this.requestId = requestId
    this.generation = generation
    this.rpcId = rpcId
    this.sessionId = sessionId
    this.approvalId = approvalId
    this.toolName = toolName
    this.summary = summary
  }
}

export class PendingQuestion {
  requestId: number
  generation: number
  rpcId: string
  sessionId: string
  questions: Array<Record<string, Object>>
  title: string

  constructor(requestId: number, generation: number, rpcId: string, sessionId: string,
     questions: Array<Record<string, Object>>, title: string) {
    this.requestId = requestId
    this.generation = generation
    this.rpcId = rpcId
    this.sessionId = sessionId
    this.questions = questions
    this.title = title
  }
}