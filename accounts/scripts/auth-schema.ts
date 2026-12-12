// Prints the SQL for Better Auth's tables, from the same configuration the
// Worker uses, against an empty SQLite database. Run after changing plugins:
//   node scripts/auth-schema.ts > migrations/NNNN_auth.sql
import { DatabaseSync } from 'node:sqlite'
import { getMigrations } from 'better-auth/db/migration'
import { createAuth } from '../src/auth.ts'

const options = createAuth({ DB: new DatabaseSync(':memory:') as never, BASE_URL: 'http://localhost', AUTH_SECRET: 'x'.repeat(32), ENTITLEMENT_KEY: '', USAGE_SECRET: '', APPLE_AUDIENCES: 'app' }).options
const { compileMigrations } = await getMigrations({ ...options, database: new DatabaseSync(':memory:') } as never)
process.stdout.write(`-- Better Auth's tables (scripts/auth-schema.ts).\n${await compileMigrations()}\n`)
