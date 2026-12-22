import { check, find, integer, serve, text } from "./support.ts";
type Product = {
  id: number;
  sku: string;
  name: string;
  threshold: number;
  stock: number;
};
type Movement = {
  id: number;
  productId: number;
  direction: string;
  quantity: number;
  stockAfter: number;
  createdAt: string;
  note?: string;
};
serve(
  { products: [] as Product[], movements: [] as Movement[] },
  (
    { products, movements },
    { method, parts: [kind, id, action], body: b, q },
  ) => {
    check(kind === "products", 404);
    if (method === "GET" && !id) {
      const page = integer(Number(q.get("page") ?? 1)),
        term = (q.get("q") ?? "").toLowerCase();
      const matches = products.filter(
        (p) =>
          (p.sku.toLowerCase().includes(term) ||
            p.name.toLowerCase().includes(term)) &&
          (q.get("lowStock") !== "true" || p.stock <= p.threshold),
      );
      return {
        total: matches.length,
        items: matches.slice((page - 1) * 5, page * 5),
        page,
        pageSize: 5,
      };
    }
    if (!id || method === "PUT") {
      check(!("stock" in b));
      const fields = {
        sku: text(b.sku),
        name: text(b.name),
        threshold: integer(b.threshold, 0),
      };
      check(
        !products.some((p) => p.sku === fields.sku && p.id !== Number(id)),
        409,
      );
      if (id) return Object.assign(find(products, id), fields);
      const p = { ...fields, stock: 0, id: products.length + 1 };
      products.push(p);
      return p;
    }
    const product = find(products, id);
    if (method === "GET")
      return {
        product,
        movements: movements
          .filter((m) => m.productId === product.id)
          .reverse()
          .slice(0, 10),
      };
    check(action === "movements" && method === "POST", 404);
    const quantity = integer(b.quantity),
      direction = b.direction;
    check(direction === "in" || direction === "out");
    const stockAfter =
      product.stock + (direction === "in" ? quantity : -quantity);
    check(stockAfter >= 0, 409);
    product.stock = stockAfter;
    const movement = {
      id: movements.length + 1,
      productId: product.id,
      direction,
      quantity,
      stockAfter,
      createdAt: new Date().toISOString(),
      note: typeof b.note === "string" ? b.note.trim() : undefined,
    };
    movements.push(movement);
    return { product, movement };
  },
);
