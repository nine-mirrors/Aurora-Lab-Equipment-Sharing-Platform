import nodemailer from 'nodemailer'
import { logBusiness, logBusinessWarn } from './logger.js'

let transporter = null

// RFC 2606 / RFC 6761 保留域名：这些地址永远不可能真实收信，投递只会产生退信
const RESERVED_DOMAINS = ['example.com', 'example.net', 'example.org', 'test', 'invalid', 'localhost']
const RESERVED_SUFFIXES = ['.example', '.test', '.invalid', '.local']

function splitEnvList(value) {
  return String(value || '')
    .split(',')
    .map(item => item.trim().toLowerCase())
    .filter(Boolean)
}

// 种子 / 演示数据里的占位域名，默认即 lab.edu.cn（21 个演示账号的邮箱后缀）
function demoDomains() {
  return splitEnvList(process.env.MAIL_DEMO_DOMAINS || 'lab.edu.cn')
}

// 业务通知白名单，支持完整邮箱（a@b.com）或域名（@b.com）；留空表示不发送任何业务通知邮件
function allowList() {
  return splitEnvList(process.env.MAIL_ALLOWLIST)
}

export function maskEmail(value) {
  const text = String(value || '').trim()
  const at = text.lastIndexOf('@')
  if (at <= 0) return text ? '***' : ''
  return `${text.slice(0, Math.min(2, at))}***@${text.slice(at + 1)}`
}

/**
 * 验证码通道的收件人校验：只拦格式错误与明显不存在的演示/保留域名，
 * 真实邮箱一律放行，保证注册、找回密码能正常收到验证码。
 */
export function checkMailAddress(to) {
  const email = String(to || '').trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { deliverable: false, reason: 'invalid_format' }
  }

  const domain = email.slice(email.lastIndexOf('@') + 1)
  const blockedDomains = [...RESERVED_DOMAINS, ...demoDomains()]
  if (blockedDomains.includes(domain) || RESERVED_SUFFIXES.some(suffix => domain.endsWith(suffix))) {
    return { deliverable: false, reason: 'demo_domain' }
  }

  return { deliverable: true, reason: '' }
}

/**
 * 业务通知通道的收件人校验：在地址校验之上再要求命中 MAIL_ALLOWLIST。
 * 白名单为空时默认不发，避免任何演示数据触发真实对外投递。
 */
export function checkNotificationRecipient(to) {
  const base = checkMailAddress(to)
  if (!base.deliverable) return base

  const allow = allowList()
  if (!allow.length) return { deliverable: false, reason: 'allowlist_empty' }

  const email = String(to || '').trim().toLowerCase()
  const domain = email.slice(email.lastIndexOf('@') + 1)
  const matched = allow.some(entry =>
    entry.startsWith('@') ? domain === entry.slice(1) : email === entry
  )

  return matched
    ? { deliverable: true, reason: '' }
    : { deliverable: false, reason: 'not_in_allowlist' }
}

function logSkip({ to, kind, reason }) {
  logBusiness('mail.skip', { kind, to: maskEmail(to), reason })
}

function smtpConfig() {
  const host = process.env.SMTP_HOST || ''
  const user = process.env.SMTP_USER || ''
  const pass = process.env.SMTP_PASS || ''
  const port = Number(process.env.SMTP_PORT) || 465
  const secure = process.env.SMTP_SECURE
    ? String(process.env.SMTP_SECURE) !== 'false'
    : port === 465

  return {
    host,
    port,
    secure,
    user,
    pass,
    fromName: process.env.SMTP_FROM_NAME || '极光实验室'
  }
}

export function isMailConfigured() {
  const { host, user, pass } = smtpConfig()
  return Boolean(host && user && pass)
}

function getTransporter() {
  if (transporter) return transporter
  const { host, port, secure, user, pass } = smtpConfig()

  transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass }
  })

  return transporter
}

function codeEmailHtml({ code, type }) {
  const isReset = type === 'reset_password'
  const isLogin = type === 'login'
  const title = isReset ? '重置密码验证码' : isLogin ? '登录验证码' : '注册验证码'
  const action = isReset ? '重置密码' : isLogin ? '登录' : '完成注册'

  return `<!doctype html>
<html lang="zh-CN">
  <body style="margin:0;padding:0;background:#f3f6ef;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Microsoft YaHei',sans-serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="520" cellspacing="0" cellpadding="0" style="max-width:520px;background:#ffffff;border-radius:18px;border:1px solid #e3ebdd;overflow:hidden;">
            <tr>
              <td style="padding:26px 30px 10px;">
                <div style="font-size:12px;letter-spacing:3px;color:#0e7c66;font-weight:600;">AURORA LAB</div>
                <h1 style="margin:10px 0 6px;font-size:22px;color:#14251c;">极光实验室 · ${title}</h1>
                <p style="margin:0;font-size:13px;line-height:1.8;color:#6b7d72;">
                  你正在${action}，请在 10 分钟内输入下面的验证码。若非本人操作，请忽略本邮件。
                </p>
              </td>
            </tr>
            <tr>
              <td style="padding:18px 30px;">
                <div style="padding:18px;text-align:center;border-radius:14px;background:#eef7f2;border:1px solid #cfe8dd;">
                  <span style="font-size:34px;font-weight:700;letter-spacing:10px;color:#0e7c66;font-family:'Courier New',monospace;">${code}</span>
                </div>
              </td>
            </tr>
            <tr>
              <td style="padding:0 30px 26px;">
                <p style="margin:0;font-size:12px;line-height:1.8;color:#8a9a90;">
                  验证码仅可使用一次，请勿转发给他人。如多次收到邮件，请检查是否有人尝试使用你的邮箱。
                </p>
              </td>
            </tr>
            <tr>
              <td style="padding:14px 30px;background:#f7faf4;border-top:1px solid #eaf0e6;font-size:11px;color:#9aa9a0;">
                极光实验室设备共享平台 · 自动发送，请勿直接回复
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function notificationEmailHtml({ title, content, link }) {
  const safeTitle = escapeHtml(title)
  const safeContent = escapeHtml(content)
  const safeLink = link ? escapeHtml(link) : ''

  return `<!doctype html>
<html lang="zh-CN">
  <body style="margin:0;padding:0;background:#f3f6ef;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Microsoft YaHei',sans-serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="520" cellspacing="0" cellpadding="0" style="max-width:520px;background:#ffffff;border-radius:18px;border:1px solid #e3ebdd;overflow:hidden;">
            <tr>
              <td style="padding:26px 30px 10px;">
                <div style="font-size:12px;letter-spacing:3px;color:#0e7c66;font-weight:600;">AURORA LAB</div>
                <h1 style="margin:10px 0 6px;font-size:20px;color:#14251c;">${safeTitle}</h1>
                <p style="margin:0;font-size:13px;line-height:1.8;color:#6b7d72;">${safeContent}</p>
              </td>
            </tr>
            ${
              safeLink
                ? `<tr><td style="padding:8px 30px 22px;"><a href="${safeLink}" style="display:inline-block;padding:9px 16px;border-radius:9px;background:#0e7c66;color:#fff;text-decoration:none;font-size:12px;">查看详情</a></td></tr>`
                : ''
            }
            <tr>
              <td style="padding:14px 30px;background:#f7faf4;border-top:1px solid #eaf0e6;font-size:11px;color:#9aa9a0;">
                极光实验室设备共享平台 · 自动发送，请勿直接回复
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`
}

/** 业务通知通道：严格模式，仅投递给通过地址校验且命中 MAIL_ALLOWLIST 的邮箱 */
export async function sendNotificationEmail({ to, title, content, link = '' }) {
  if (process.env.MAIL_DISABLED === '1') return false
  if (!isMailConfigured() || !to) return false

  const check = checkNotificationRecipient(to)
  if (!check.deliverable) {
    logSkip({ to, kind: 'notification', reason: check.reason })
    return false
  }

  const { user, fromName } = smtpConfig()
  const base = String(process.env.APP_BASE_URL || 'http://localhost:3100').replace(/\/$/, '')
  const url = link ? `${base}${link}` : ''

  try {
    const info = await getTransporter().sendMail({
      from: `"${fromName}" <${user}>`,
      to,
      subject: `【极光实验室】${title}`,
      text: `${title}\n${content}${url ? `\n${url}` : ''}`,
      html: notificationEmailHtml({ title, content, link: url })
    })
    logBusiness('mail.sent', { kind: 'notification', to: maskEmail(to), messageId: info.messageId })
    return true
  } catch (error) {
    logBusinessWarn('mail.failed', {
      kind: 'notification',
      to: maskEmail(to),
      error: error.message
    })
    return false
  }
}

/** 验证码通道：真实邮箱直接投递，仅拦截格式错误与演示/保留域名 */
export async function sendVerificationCode({ to, code, type = 'register' }) {
  if (!isMailConfigured()) {
    throw new Error('SMTP 未配置')
  }

  const check = checkMailAddress(to)
  if (!check.deliverable) {
    logSkip({ to, kind: 'verification', reason: check.reason })
    return false
  }

  const { user, fromName } = smtpConfig()
  const isReset = type === 'reset_password'
  const action = isReset ? '重置密码' : type === 'login' ? '登录' : '注册'

  try {
    const info = await getTransporter().sendMail({
      from: `"${fromName}" <${user}>`,
      to,
      subject: `【极光实验室】${action}验证码：${code}`,
      text: `你的验证码是 ${code}，10 分钟内有效。若非本人操作请忽略本邮件。`,
      html: codeEmailHtml({ code, type })
    })
    logBusiness('mail.sent', { kind: 'verification', to: maskEmail(to), messageId: info.messageId })
    return true
  } catch (error) {
    logBusinessWarn('mail.failed', {
      kind: 'verification',
      to: maskEmail(to),
      error: error.message
    })
    throw error
  }
}
