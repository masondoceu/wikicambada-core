export function publicName(value: unknown, privateValues: unknown[] = []): string | null {
  if (typeof value !== 'string') return null
  const name = value.trim()
  if (!name || /[\x00-\x1f\x7f]/.test(name) || /^(?:editor|moderator|admin|super_admin|anonymous|an[oô]nimo)$/.test(name)) return null
  if (privateValues.some(item => typeof item === 'string' && item.trim().toLowerCase() === name.toLowerCase())) return null
  if (/[^\s<>@]+@[^\s<>@]+|\b(?:\d{1,3}\.){3}\d{1,3}\b|(?:^|[^\w])(?:[a-f\d]{0,4}:){2,}[a-f\d]{0,4}(?![\w:])/i.test(name)) return null
  if (/\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b|\b[\da-f]{24,}\b|\beyJ[\w.-]{20,}\b/i.test(name)) return null
  return name
}

export function revisionAttribution(stored: unknown, profile: unknown, email: unknown, id: unknown) {
  const privateValues = [email, id]
  const profileName = publicName(profile, privateValues)
  const credit = typeof stored === 'string' && stored.match(/^(.*?) \(Sugerido por (.+)\)$/)
  const name = credit
    ? suggestionCredit(publicName(credit[1], privateValues) || profileName, /^IP não informado$/i.test(credit[2]) ? null : publicName(credit[2], privateValues))
    : typeof stored === 'string' && /^(?:anonymous|(?:um )?an[oô]nimo)$/i.test(stored.trim()) ? null : publicName(stored, privateValues) || profileName
  return { author: name || 'editor', authorName: name }
}

export function suggestionCredit(reviewer: string | null, contributor: string | null) {
  return `${reviewer || 'editor'} (Sugerido por ${contributor || 'um anônimo'})`
}
