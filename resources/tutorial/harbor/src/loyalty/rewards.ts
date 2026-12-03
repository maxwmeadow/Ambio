import { findCustomer } from '../storage/customersRepo'

export const FREE_DRINK_AT = 100

export async function freeDrinkReady(customerId: string): Promise<boolean> {
  const customer = await findCustomer(customerId)
  return !!customer && customer.points >= FREE_DRINK_AT
}
