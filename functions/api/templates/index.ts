import { globalSettingEnabled, listContentTemplates, type Env } from '../_lib/d1'
import { failure, json } from '../_lib/response'

type Context = EventContext<Env, string, Record<string, never>>

export async function onRequestGet({ env }: Context) {
  if (!(await globalSettingEnabled(env, 'templates'))) return json([])
  try {
    const templates = await listContentTemplates(env, { role: 'guest' })
    return json(templates.map(template => ({ ...template, createdByEmail: '', updatedByEmail: '' })))
  } catch (exception) {
    return failure(exception)
  }
}
