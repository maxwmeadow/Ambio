import { Router } from 'express'
import { menuFor } from '../menu/menuCatalog'
import { Cart } from '../orders/cart'
import { placeOrder } from '../orders/orderService'
import { requireCustomer } from './auth'

export const routes = Router()

routes.get('/shops/:shopId/menu', async (request, response) => {
  response.json(await menuFor(request.params.shopId))
})

routes.post('/shops/:shopId/orders', requireCustomer, async (request, response) => {
  const cart = new Cart()
  for (const line of request.body.lines) cart.add(line.itemId, line.quantity)
  const order = await placeOrder(response.locals.customer.id, request.params.shopId, cart, request.body.cardToken)
  response.status(201).json(order)
})
