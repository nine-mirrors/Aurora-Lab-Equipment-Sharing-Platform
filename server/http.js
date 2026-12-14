/**
 * 统一响应工具：业务错误必须同时体现在 HTTP 状态码与 body.code 上。
 * 调用方只需要给出语义状态码，前端即可按 HTTP 语义统一处理。
 */
export function ok(res, data = null, message = '操作成功') {
  return res.status(200).json({ code: 200, message, data })
}

export function fail(res, message, code = 400) {
  const status = Number.isInteger(code) && code >= 400 && code <= 599 ? code : 400
  return res.status(status).json({ code: status, message: message || '请求失败', data: null })
}
