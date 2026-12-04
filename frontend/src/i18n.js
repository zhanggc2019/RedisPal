import zh from './locales/zh-CN.js'
import en from './locales/en-US.js'

/** Keep inline translations working while shared messages move to locale files. */
export function createTranslator(getLanguage) {
  return (zh, en) => getLanguage() === 'en' ? en : zh
}

/** Resolve shared messages by key, keeping Chinese available when a translation is missing. */
export function createKeyedTranslator(getLanguage) {
  return key => {
    const messages = getLanguage() === 'en' ? en : zh
    if (Object.hasOwn(messages, key)) return messages[key]
    if (import.meta.env?.DEV) console.warn('Missing translation:', key)
    return Object.hasOwn(zh, key) ? zh[key] : key
  }
}
