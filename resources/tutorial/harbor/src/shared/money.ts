/** Money is kept in whole cents so sums never drift. */
export type Cents = number

export function cents(dollars: number): Cents {
  return Math.round(dollars * 100)
}

export function formatCents(amount: Cents): string {
  return '$' + (amount / 100).toFixed(2)
}

export function sum(amounts: Cents[]): Cents {
  return amounts.reduce((total, amount) => total + amount, 0)
}
