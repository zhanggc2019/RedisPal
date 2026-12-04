import globals from 'globals'
import vueParser from 'vue-eslint-parser'

const rules = {
  'no-debugger': 'error',
  'no-dupe-keys': 'error',
  'no-unreachable': 'error',
  'no-undef': 'error',
}

export default [
  {
    files: ['src/**/*.js', 'src/**/*.vue'],
    languageOptions: { globals: globals.browser },
    rules,
  },
  {
    files: ['src/**/*.vue'],
    languageOptions: { parser: vueParser },
  },
  {
    files: ['test/**/*.js', 'e2e/**/*.js'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules,
  },
]
