// Bundled skills for DSH Remote. Each provider fails independently.
// Registration is best-effort: an older DSH without the skill registry must
// still load the Remote plugin, and the client keeps a prompt-only fallback.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const DOCTOR_SKILL_NAME = 'dsh-remote-doctor'
const DESCRIPTION = 'Diagnose DSH Remote plugin and client problems with read-only evidence. Use when the user reports a DSH Remote connection, gateway, plugin update, mobile/desktop UI, notification, file-transfer, or model/session problem and asks for a cause analysis, troubleshooting steps, or an issue-ready feedback draft.'
const WHEN_TO_USE = 'The user is troubleshooting DSH Remote itself, wants evidence collected on their own machine, or asks whether a problem is a plugin defect.'
export const SKIN_SKILL_NAME = 'dsh-remote-skin'
const BUNDLED_SKILL_RANK = 600

const registrations = new WeakMap()
export const doctorSkillStatus = ctx => registrations.get(ctx) || 'unconfirmed'

function registerProvider(ctx, name, description, whenToUse) {
  const directory = fileURLToPath(new URL('./skills/' + name + '/', import.meta.url))
  const path = join(directory, 'SKILL.md')
  let skills
  try {
    // Cordis may reject access to an optional service before a method can be
    // tested. A missing/undeclared skill registry must not abort Remote.apply.
    skills = ctx?.get?.('skills') ?? ctx?.skills
    if (typeof skills?.registerProvider !== 'function' || typeof ctx?.effect !== 'function') return false
  } catch { return false }
  let content
  try {
    const raw = readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
    content = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim()
    if (!content) throw new Error(name + ' skill body is empty')
  } catch (error) {
    try { ctx.logger?.warn?.(name + ' skill unavailable: ' + (error?.message || String(error))) } catch {}
    return false
  }
  const entry = {
    name, description, whenToUse,
    invocation: { modelInvocable: true, userInvocable: true },
    provider: name, source: 'bundled', path,
    resourceBase: { kind: 'directory', path: directory },
  }
  const provider = {
    name,
    list: async () => [{ ...entry, rank: BUNDLED_SKILL_RANK, locator: path }],
    get: async () => ({ ...entry, content }),
  }
  try {
    ctx.effect(() => skills.registerProvider(() => provider), name + ' skill')
    return true
  } catch (error) {
    try { ctx.logger?.warn?.(name + ' skill registration failed: ' + (error?.message || String(error))) } catch {}
    return false
  }
}

function watchSkill(ctx, name, description, whenToUse, states) {
  // Optional injection declares service access and waits for the registry to
  // become available. True here means the watcher was installed; only the
  // observed registration status proves a provider was registered.
  if (typeof ctx?.inject === 'function') {
    states?.set(ctx, 'waiting')
    ctx.inject(['skills'], child => {
      const registered = registerProvider(child, name, description, whenToUse)
      states?.set(ctx, registered ? 'registered' : 'unavailable')
      if (states) child.effect(() => () => { states?.set(ctx, 'waiting') }, 'dsh-remote: doctor registration state')
    })
    return true
  }
  const registered = registerProvider(ctx, name, description, whenToUse)
  states?.set(ctx, registered ? 'registered' : 'unavailable')
  return registered
}

export function registerDoctorSkill(ctx) {
  return watchSkill(ctx, DOCTOR_SKILL_NAME, DESCRIPTION, WHEN_TO_USE, registrations)
}

export function registerSkinSkill(ctx) {
  return watchSkill(ctx, SKIN_SKILL_NAME,
    '帮你选择主题和风格，说明需要哪些图片，为 DSH Remote 定制配色、壁纸、立绘、头像和小图标，交付 .dshskin.json 皮肤包。',
    '用户想给 DSH Remote 换肤、了解制肤需要哪些素材，或检查、更新及迁移自定义皮肤包。')
}
