import { stripe } from './stripeClient'
import type { Cents } from '../shared/money'

export async function chargeCard(cardToken: string, amount: Cents, orderId: string): Promise<string> {
  const intent = await stripe.paymentIntents.create({
    amount,
    currency: 'usd',
    payment_method: cardToken,
    confirm: true,
    metadata: { orderId },
  })
  return intent.id
}
