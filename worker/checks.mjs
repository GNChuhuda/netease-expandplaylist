// Expose only errors constructed with a safe message, never upstream payloads.
export class Failure extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export function check(value, status = 400, message = '请求内容有误，请重试') {
  if (!value) throw new Failure(status, message)
  return value
}

export function validId(n) {
  return (
    (typeof n === 'string' || typeof n === 'number') &&
    /^[1-9]\d*$/.test(n) &&
    Number.isSafeInteger(Number(n))
  )
}

export const verified = (x, message = '网易云暂未返回完整数据，请稍后再试') =>
  check(x, 502, message)
