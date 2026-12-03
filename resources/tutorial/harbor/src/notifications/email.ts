import mail from '@sendgrid/mail'
import { receiptText } from '../billing/receipts'
import { findCustomer } from '../storage/customersRepo'
import { loadConfig } from '../shared/config'
import type { Order } from '../orders/orderTypes'
import { receiptSubject } from './templates'

mail.setApiKey(loadConfig().sendgridKey)

export async function sendReceipt(customerId: string, order: Order): Promise<void> {
  const customer = await findCustomer(customerId)
  if (!customer) return
  await mail.send({ to: customer.email, from: 'receipts@harbor.coffee', subject: receiptSubject(), text: receiptText(order) })
}
