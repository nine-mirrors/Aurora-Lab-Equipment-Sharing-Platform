// AI 待确认动作：提交借用等有副作用的操作只生成草稿，必须由用户在前端确认后才落库
const ACTION_TTL = 10 * 60 * 1000

const store = new Map()
let seq = 0

function purge(now = Date.now()) {
  for (const [id, action] of store) {
    if (action.expires_at <= now) store.delete(id)
  }
}

export function createAction(user, payload, summary) {
  purge()
  seq += 1
  const action = {
    id: `act-${Date.now()}-${seq}`,
    user_id: user.id,
    payload,
    summary,
    status: 'pending',
    created_at: Date.now(),
    expires_at: Date.now() + ACTION_TTL
  }
  store.set(action.id, action)
  return action
}

// 只允许动作创建者本人取用；他人访问一律视为不存在
export function getAction(id, userId) {
  purge()
  const action = store.get(String(id || ''))
  if (!action || action.user_id !== userId) return null
  return action
}

export function markAction(id, status) {
  const action = store.get(String(id || ''))
  if (!action) return null
  action.status = status
  return action
}

// 下发给前端的动作视图，不暴露内部用户信息
export function actionView(action) {
  return {
    id: action.id,
    status: action.status,
    device_id: action.payload.device_id,
    device_name: action.payload.device_name,
    borrow_start: action.payload.borrow_start,
    borrow_end: action.payload.borrow_end,
    purpose: action.payload.purpose,
    summary: action.summary,
    expires_at: action.expires_at
  }
}
