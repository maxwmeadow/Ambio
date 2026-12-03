import express from 'express'
import { loadConfig } from '../shared/config'
import { log } from '../shared/logger'
import { handleErrors } from './errors'
import { routes } from './routes'

const app = express()
app.use(express.json())
app.use('/api', routes)
app.use(handleErrors)

const { port } = loadConfig()
app.listen(port, () => log('info', 'Harbor is listening', { port }))
