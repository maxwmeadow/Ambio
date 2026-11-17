import Stripe from 'stripe'
import { loadConfig } from '../shared/config'

export const stripe = new Stripe(loadConfig().stripeKey)
