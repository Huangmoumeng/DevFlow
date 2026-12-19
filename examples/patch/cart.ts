type Item = { unitPrice: number; quantity: number };

export function subtotal(items: Item[]) {
  console.debug("Calculating subtotal");
  return items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
}
