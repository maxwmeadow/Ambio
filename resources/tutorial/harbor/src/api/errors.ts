import type { NextFunction, Request, Response } from 'express'
import { log } from '../shared/logger'

export function handleErrors(error: Error, _request: Request, response: Response, _next: NextFunction): void {
  log('error', error.message)
  response.status(500).json({ error: 'Something went wrong' })
}
