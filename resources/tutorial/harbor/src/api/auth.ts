import type { NextFunction, Request, Response } from 'express'
import { findCustomer } from '../storage/customersRepo'

export async function requireCustomer(request: Request, response: Response, next: NextFunction): Promise<void> {
  const id = request.header('x-customer-id')
  const customer = id ? await findCustomer(id) : null
  if (!customer) {
    response.status(401).json({ error: 'Sign in first' })
    return
  }
  response.locals.customer = customer
  next()
}
