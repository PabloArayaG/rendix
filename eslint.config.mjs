import { FlatCompat } from '@eslint/eslintrc'
import js from '@eslint/js'
import { defineConfig } from 'eslint/config'
import rules from './.eslintrc.cjs'

// Keep the project's existing TypeScript and React rules during the ESLint 9 migration.
const compat = new FlatCompat({ recommendedConfig: js.configs.recommended })
const { root, ignorePatterns, ...config } = rules

export default defineConfig([
  { ignores: ['dist/**', '**/.*', '**/node_modules/**'] },
  { files: ['**/*.{ts,tsx}'], extends: compat.config(config) },
])
